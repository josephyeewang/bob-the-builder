import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, chmodSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as review from './review.mjs';
import { REVIEW_SCENARIOS } from './scenarios.test-helper.mjs';
import { readAnswer } from './prompt.mjs';
import { parseConfig, DEFAULT_ASK_TYPES } from './config.mjs';
import { ownerDir, writeStamp, listStamps } from './stamp.mjs';
import { tempRoot, sha, verdictAnswer, REPO, localRemote, makeCfg, FakeGitHub, fakeClaude, fakeIo } from '../gate/fake-world.test-helper.mjs';
import { reviewThenGate, serialGate } from './run.mjs';
import { JOBS, plist } from '../gate/launchd.mjs';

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

// ── speed (1 Dec timed test): reviews side by side, oldest first, each head once, and the gate right after a stamp ──

/** `n` pull requests, each with its own head; added to the fake GitHub in `order` (gh lists newest first). */
async function manyPrs(numbers, { order = numbers, cfg: over = {}, answer } = {}) {
  const t = tempRoot();
  const remote = await localRemote(t.root);
  const heads = { 1: remote.head };
  for (const m of numbers) if (m !== 1) heads[m] = await remote.addPr(m);
  const cfg = makeCfg(t.root, { gitUrl: remote.gitUrl, ...over });
  const github = new FakeGitHub();
  for (const m of order) github.addPr(REPO, { number: m, head: heads[m] });
  const prOf = (prompt) => Number(/pull request (\d+),/.exec(prompt)[1]);
  const reviewer = fakeClaude((prompt) => answer(prOf(prompt), heads));
  return { t, cfg, github, io: fakeIo({ github, claude: reviewer.claude }), reviewer, heads, prOf };
}
const pause = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

test('reviews run side by side, up to reviewer.concurrency at once (default 8)', async () => {
  for (const [concurrency, want] of [[undefined, 3], [2, 2]]) {
    let now = 0;
    let most = 0;
    const w = await manyPrs([1, 2, 3], {
      cfg: concurrency ? { reviewer: { concurrency } } : {},
      answer: async (pr, heads) => {
        now += 1; most = Math.max(most, now);
        for (let i = 0; i < 40 && now < want; i += 1) await pause(25); // wait for the others to start, if they will
        await pause(20);
        now -= 1;
        return verdictAnswer({ pr, head: heads[pr] });
      },
    });
    try {
      assert.equal(w.cfg.reviewer.concurrency, concurrency ?? 8);
      await review.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(most, want, `at most ${want} reviews at once`);
      assert.equal(listStamps(w.cfg.stampDir, REPO).stamps.length, 3, 'every pull request is reviewed in the one pass');
    } finally { w.t.done(); }
  }
});

test('the oldest pull request is reviewed first, though gh lists the newest first', async () => {
  const w = await manyPrs([1, 2, 3], { order: [3, 2, 1], cfg: { reviewer: { concurrency: 1 } }, answer: (pr, heads) => verdictAnswer({ pr, head: heads[pr] }) });
  try {
    await review.reviewPass({ cfg: w.cfg, io: w.io });
    assert.deepEqual(w.reviewer.seen.map((s) => w.prOf(s.input)), [1, 2, 3]);
  } finally { w.t.done(); }
});

test('two passes that overlap never review the same head twice', async () => {
  const w = await manyPrs([1], { answer: async (pr, heads) => { await pause(150); return verdictAnswer({ pr, head: heads[pr] }); } });
  try {
    await Promise.all([review.reviewPass({ cfg: w.cfg, io: w.io }), review.reviewPass({ cfg: w.cfg, io: w.io })]);
    assert.equal(w.reviewer.seen.length, 1);
    assert.equal(listStamps(w.cfg.stampDir, REPO).stamps.length, 1);
    assert.deepEqual(w.github.statuses.map((s) => s.state), ['success']);
  } finally { w.t.done(); }
});

test('a stamp runs the merge gate straight away; a Material finding does not', async () => {
  for (const pass of [true, false]) {
    const w = await manyPrs([1], { answer: (pr, heads) => verdictAnswer({ pr, head: heads[pr], pass, notes: pass ? [] : [{ level: 'material', says: 'wrong sum', on: 'correct' }] }) });
    try {
      const gates = [];
      const lines = await reviewThenGate({ cfg: w.cfg, io: w.io, gate: async (a) => { gates.push(a.retries); return ['acme/app#1: merged: merged at aaaaaaa']; } });
      assert.equal(gates.length, pass ? 1 : 0);
      if (pass) {
        assert.deepEqual(gates, [6], 'it waits for a gate pass launchd is running rather than leave the stamp to the next minute');
        assert.ok(lines.includes('gate: acme/app#1: merged: merged at aaaaaaa'), lines.join('\n'));
      }
    } finally { w.t.done(); }
  }
});

test('serialGate: a stamp written while the gate runs gets one more gate pass', async () => {
  let runs = 0;
  let release;
  const trigger = serialGate(async () => { runs += 1; if (runs === 1) await new Promise((ok) => { release = ok; }); });
  trigger();
  trigger();
  trigger();
  release();
  await trigger.idle();
  assert.equal(runs, 2);
});

test('the reviewer\'s launchd job runs every 15 s', () => {
  assert.equal(JOBS.review.every, 15);
  assert.match(plist({ job: 'review', configFile: '/c.json', stateDir: '/s', node: '/n' }), /<key>StartInterval<\/key><integer>15<\/integer>/);
});

test('claudeArgs: read-only tools, restricted, no MCP, no saved session', () => {
  const a = review.claudeArgs({ reviewer: { model: 'opus' } }, '/x/package');
  for (const f of ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(a.includes(f), f);
  assert.equal(a[a.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(a[a.indexOf('--add-dir') + 1], '/x/package');
});
