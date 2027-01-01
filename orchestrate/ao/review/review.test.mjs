import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, chmodSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as review from './review.mjs';
import { REVIEW_SCENARIOS } from './scenarios.test-helper.mjs';
import { readAnswer } from './prompt.mjs';
import { parseConfig, DEFAULT_ASK_TYPES } from './config.mjs';
import { ownerDir, writeStamp, listStamps } from './stamp.mjs';
import { tempRoot, sha, verdictAnswer, REPO, localRemote, makeCfg, FakeGitHub, fakeClaude, fakeIo } from '../gate/fake-world.test-helper.mjs';
import { reviewThenKick, kickGate } from './run.mjs';
import { rerunFile } from '../gate/gate.mjs';
import { ideaPath } from '../front-door/cards-store.mjs';
import { cardContext, findingsComment } from './review.mjs';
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

test('a head whose last review died: taking its claim over counts one failed try, and it stops after maxAttempts', async () => {
  const ended = spawnSync(process.execPath, ['-e', '']).pid; // a process that has ended
  const leave = (w) => {
    const dir = join(w.cfg.stateDir, 'reviewing', `${REPO.replace('/', '__')}__${w.heads[1]}.lock`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'holder.json'), JSON.stringify({ pid: ended, pid_start: null, nonce: 'gone' }));
  };
  const w = await manyPrs([1], { answer: (pr, heads) => verdictAnswer({ pr, head: heads[pr] }) });
  try {
    leave(w);
    const lines = await review.reviewPass({ cfg: w.cfg, io: w.io });
    assert.ok(lines.some((l) => /failed \(try 1\): an earlier review of this commit died without finishing/.test(l)), lines.join('\n'));
    assert.equal(w.reviewer.seen.length, 1, 'it is then reviewed, under the claim taken over');
    assert.equal(listStamps(w.cfg.stampDir, REPO).stamps.length, 1);
  } finally { w.t.done(); }
  // One try short of the limit: the takeover is the last try, and no review starts.
  const x = await manyPrs([1], { cfg: { reviewer: { maxAttempts: 1 } }, answer: (pr, heads) => verdictAnswer({ pr, head: heads[pr] }) });
  try {
    leave(x);
    const lines = await review.reviewPass({ cfg: x.cfg, io: x.io });
    assert.ok(lines.some((l) => /failed \(try 1\)/.test(l)), lines.join('\n'));
    assert.equal(x.reviewer.seen.length, 0);
    assert.equal(review.readReviewed(x.cfg, REPO, x.heads[1]).attempts, 1);
    assert.equal(listStamps(x.cfg.stampDir, REPO).stamps.length, 0);
  } finally { x.t.done(); }
});

test('a stamp starts the gate\'s own launchd job at once and the pass never waits for merges; a Material finding does not', async () => {
  for (const pass of [true, false]) {
    const w = await manyPrs([1], { answer: (pr, heads) => verdictAnswer({ pr, head: heads[pr], pass, notes: pass ? [] : [{ level: 'material', says: 'wrong sum', on: 'correct' }] }) });
    try {
      const lines = await reviewThenKick({ cfg: w.cfg, io: w.io });
      assert.deepEqual(w.io.kicks, pass ? [['kickstart', `gui/${process.getuid()}/local.bob.ao-gate`]] : []);
      assert.equal(existsSync(rerunFile(w.cfg)), pass, 'a gate already running makes one more pass');
      assert.equal(w.github.merges.length, 0, 'no merge runs inside the review pass');
      assert.ok(!lines.some((l) => l.startsWith('gate:')), lines.join('\n'));
    } finally { w.t.done(); }
  }
});

test('a kick that fails says the gate\'s 60 s pass will merge it', async () => {
  const w = await manyPrs([1], { answer: (pr, heads) => verdictAnswer({ pr, head: heads[pr] }) });
  try {
    w.io.launchctl = async () => ({ code: 113, stdout: '', stderr: 'Could not find service "local.bob.ao-gate" in domain' });
    const lines = await reviewThenKick({ cfg: w.cfg, io: w.io });
    assert.ok(lines.some((l) => /^gate: the gate could not be started now \(launchctl ended 113: Could not find service/.test(l) && l.endsWith('its own 60 s pass will merge it')), lines.join('\n'));
    assert.equal(await kickGate({ cfg: w.cfg, io: w.io, uid: 501 }), 'the gate could not be started now (launchctl ended 113: Could not find service "local.bob.ao-gate" in domain); its own 60 s pass will merge it');
  } finally { w.t.done(); }
});

// 1 Dec run: two ideas both had C-01..C-10; the reviewer blocked parallel-timing-test-2's C-10 against the other idea's row.
test('the reviewer is told the idea, card, row and dependencies from the branch; card ids alone never pick them', async () => {
  const w = await manyPrs([1], { answer: (pr, heads) => verdictAnswer({ pr, head: heads[pr] }) });
  try {
    const card = (row, extra = {}) => ({ rev: 1, doc: { state: 'started', module: 'M1', depends_on: [], row, ...extra } });
    const write = (idea, cards) => {
      const f = ideaPath(w.cfg.frontDoor.stateDir, REPO, idea);
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(f, JSON.stringify({ idea, repo: REPO, said: 'x', plan_sha256: 'x', milestone: null, cards }));
    };
    write('timing', { 'C-02': card('R-M1-timing-C-02'), 'C-10': card('R-M1-timing-C-10', { depends_on: ['C-02'], prs: [1] }) });
    write('timing-2', {
      'C-02': card('R-M1-timing-2-C-02', { state: 'merged', merged: { number: 78 } }),
      'C-10': card('R-M1-timing-2-C-10', { depends_on: ['C-02'] }),
    });
    w.github.pr(REPO, 1).branch = 'idea/timing-2/C-10';
    await review.reviewPass({ cfg: w.cfg, io: w.io });
    const prompt = w.reviewer.seen[0].input;
    assert.match(prompt, /This pull request builds card C-10 of the idea "timing-2" \(known from its branch "idea\/timing-2\/C-10"\)\. Its roadmap row is R-M1-timing-2-C-10 \(docs\/blueprint\/rows\/R-M1-timing-2-C-10\.yaml\)\./);
    assert.match(prompt, /C-02 of the same idea \(row R-M1-timing-2-C-02\): merged \(pull request 78\)/);
    assert.ok(!prompt.includes('R-M1-timing-C-10') && !prompt.includes('R-M1-timing-C-02'), 'nothing from the other idea with the same card ids');
    // A branch not in the idea/ form: the card file's pull request number, and nothing else.
    const byNumber = await cardContext({ cfg: w.cfg, repo: REPO, pr: { number: 1, branch: 'feature' } });
    assert.equal(byNumber.idea, 'timing');
    assert.equal(byNumber.row, 'R-M1-timing-C-10');
    // Neither: today's review, and it says so in the prompt and on the findings.
    const none = await cardContext({ cfg: w.cfg, repo: REPO, pr: { number: 9, branch: 'feature' } });
    assert.equal(none.scoped, false);
    assert.match(none.text, /could not be told: its branch "feature" is not idea\/<idea>\/<card>.*say in that finding that the match is a guess/);
    assert.match(findingsComment({ head: sha('a'), role: 'reviewer', material: 1, notes: [], scoped: false }), /matched by card id alone, which repeats across ideas/);
    assert.doesNotMatch(findingsComment({ head: sha('a'), role: 'reviewer', material: 1, notes: [] }), /card id alone/);
  } finally { w.t.done(); }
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
