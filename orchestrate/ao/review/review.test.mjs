import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, chmodSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as review from './review.mjs';
import { REVIEW_SCENARIOS } from './scenarios.test-helper.mjs';
import { readAnswer } from './prompt.mjs';
import { parseConfig, DEFAULT_ASK_TYPES } from './config.mjs';
import { ownerDir, writeStamp, listStamps } from './stamp.mjs';
import { tempRoot, sha, verdictAnswer, REPO } from '../gate/fake-world.test-helper.mjs';

for (const [name, run] of REVIEW_SCENARIOS) test(name, () => run(review));

const ask = DEFAULT_ASK_TYPES;

test('readAnswer: the last verdict line counts; unknown ask classes are dropped', () => {
  const head = sha('c');
  const text = `${verdictAnswer({ head, pass: false, notes: [{ level: 'material', says: 'x' }] })}\n${verdictAnswer({ head, ask: ['deletes', 'made up'] })}`;
  const r = readAnswer(text, { role: 'reviewer', pr: 1, head, askTypes: ask });
  assert.equal(r.ok, true);
  assert.equal(r.passed, true);
  assert.deepEqual(r.ask, ['deletes']);
});

test('readAnswer: a Material checklist line with pass false is not passed', () => {
  const head = sha('c');
  const v = { entity: 'verdict', card: 'pr-1', expectRev: 0, fields: { head, pass: false, checklist: { correct: 'material', well_built: 'clean', works_for_user: 'clean', holds_up: 'clean' }, notes: [] } };
  const r = readAnswer(JSON.stringify(v), { role: 'reviewer', pr: 1, head, askTypes: ask });
  assert.equal(r.passed, false);
  assert.equal(r.material, 1);
});

test('readAnswer: a verdict for another pull request is refused', () => {
  const head = sha('c');
  assert.equal(readAnswer(verdictAnswer({ pr: 2, head }), { role: 'reviewer', pr: 1, head, askTypes: ask }).ok, false);
});

test('config: refuses what is off, fills defaults', () => {
  const t = tempRoot();
  try {
    const base = { ownerLogin: 'o', repos: ['a/b'], stampDir: join(t.root, 's'), stateDir: join(t.root, 'st'), alerts: { repo: 'a/alerts', tokenFile: join(t.root, 'tok') } };
    const c = parseConfig(base);
    assert.equal(c.repos[0].base, 'main');
    assert.equal(c.reviewer.model, 'opus');
    assert.equal(c.askTypes.length, 5);
    for (const bad of [{ ownerLogin: '' }, { repos: [] }, { repos: ['not a repo'] }, { stampDir: 'relative' }, { alerts: {} }, { merge: { method: 'yolo' } },
      { gitUrl: 'https://x-access-token:abc@github.com/{repo}.git' }, { gitUrl: 'https://github.com/a/b.git' }]) {
      assert.throws(() => parseConfig({ ...base, ...bad }), /config:/);
    }
    // L1374: no second login's token, no config; the reason says why in plain words.
    assert.throws(() => parseConfig({ ...base, alerts: { repo: 'a/alerts' } }), /second GitHub login.*never notifies you of your own posts/);
  } finally { t.done(); }
});

test('stamp folder: refused when others can write it or it is a link', () => {
  const t = tempRoot();
  try {
    const open = join(t.root, 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    assert.throws(() => ownerDir(open), /chmod 700/);
    symlinkSync(t.root, join(t.root, 'link'));
    assert.throws(() => ownerDir(join(t.root, 'link')), /real folder/);
  } finally { t.done(); }
});

test('stamp: a file whose content names another commit than its name does not count', () => {
  const t = tempRoot();
  try {
    const dir = join(t.root, 'stamps');
    writeStamp(dir, { repo: REPO, pr: 1, sha: sha('a'), time: new Date().toISOString(), reviewerModel: 'opus', ask: [] });
    assert.equal(listStamps(dir, REPO).stamps.length, 1);
    const fake = JSON.parse(readFileSync(join(dir, 'acme', 'app', `${sha('a')}.json`), 'utf8'));
    writeFileSync(join(dir, 'acme', 'app', `${sha('b')}.json`), JSON.stringify(fake), { mode: 0o600 });
    const seen = listStamps(dir, REPO);
    assert.deepEqual(seen.stamps.map((s) => s.sha), [sha('a')]);
    assert.deepEqual(seen.bad, [`${sha('b')}.json`]);
    assert.throws(() => writeStamp(dir, { repo: REPO, pr: 1, sha: 'short', time: new Date().toISOString(), reviewerModel: 'opus', ask: [] }));
  } finally { t.done(); }
});

test('claudeArgs: read-only tools, restricted, no MCP, no saved session', () => {
  const a = review.claudeArgs({ reviewer: { model: 'opus' } }, '/x/package');
  for (const f of ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(a.includes(f), f);
  assert.equal(a[a.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(a[a.indexOf('--add-dir') + 1], '/x/package');
});
