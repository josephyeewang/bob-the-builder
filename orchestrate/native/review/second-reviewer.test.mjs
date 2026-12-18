// R-RG-3: the second reviewer. When the Claude review can't run (not installed, signed out, a usage limit, out of time)
// the same prompt goes to Codex, read-only, and its answer is read the same way, still needing 0 Material; the status,
// the comment and the printed verdict say so. Codex unavailable too: nothing passes. Every finished review adds its
// findings, with their kinds, to the findings file. Fake gh, fake claude, fake codex; never the real ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeGitHub, REPO, tempRoot, fakeIo, fakeClaude, verdictAnswer, localRemote, makeCfg } from '../../ao/gate/fake-world.test-helper.mjs';
import { claudeUnavailable, codexArgs, failedDescription, MATERIAL_FAILURE, reviewPass, CLAUDE_UNAVAILABLE, CODEX_SECRET_REASON, secretSpots, sameRepoHead } from '../../ao/review/review.mjs';
import { codexEnv, CODEX_ENV_KEYS, runCmd } from '../../ao/review/io.mjs';
import { listStamps } from '../../ao/review/stamp.mjs';
import { FINDING_LINE_FIELDS } from '../../ao/review/findings-log.mjs';
import { findingRepeats, readFindings } from '../measures/findings.mjs';
import { nativeConfig } from './config.mjs';
import { reviewOne } from './review-pr.mjs';
import { PASSED, isMaterialVerdict, passAsk, earlierFindings, restated } from './pr.mjs';
import { PASSED as COPY_PASSED, MATERIAL as COPY_MATERIAL } from './after-merge-check.mjs';
import { nativeGh } from './fake-native.test-helper.mjs';

const MATERIAL = { level: 'material', kind: 'wrong-result', says: 'total subtracts instead of adding', file: 'app.js', line: 1, quote: 'a - b', on: 'correct' };
const MINOR = { level: 'minor', says: 'the name could be plainer', file: 'app.js', on: 'well_built' };

// What Claude Code answers when it can't review, as the reviewer would see it.
const CLAUDE_GONE = {
  'not installed': { code: -1, stdout: '', stderr: 'could not start claude: ENOENT' },
  'timed out': { code: -1, stdout: '', stderr: 'claude did not end within 1800 s' },
  'signed out': { code: 1, stdout: JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }), stderr: '' },
  'usage limit': { code: 1, stdout: JSON.stringify({ type: 'result', is_error: true, result: 'Claude AI usage limit reached|1766000000' }), stderr: '' },
};

/** A fake codex: keeps each call, writes `answer(prompt)` where --output-last-message names, as Codex does. */
function fakeCodex(answer) {
  const seen = [];
  const codex = async (args, { cwd, input }) => {
    seen.push({ args, cwd, input });
    const a = await answer(input, { args });
    if (a && typeof a === 'object') return a;
    writeFileSync(args[args.indexOf('--output-last-message') + 1], a);
    return { code: 0, stdout: '', stderr: '' };
  };
  return { codex, seen };
}

async function world(claudeOut, codexAnswer, { headOwner = 'acme' } = {}) {
  const t = tempRoot();
  const remote = await localRemote(t.root);
  const cfg = { ...nativeConfig({ home: t.root, readFile: () => { const e = new Error('none'); e.code = 'ENOENT'; throw e; } }), gitUrl: remote.gitUrl };
  const github = new FakeGitHub();
  const p = github.addPr(REPO, { head: remote.head, headOwner });
  const claude = fakeClaude(() => claudeOut);
  const io = fakeIo({ github, claude: claude.claude });
  const cx = codexAnswer ? fakeCodex(codexAnswer) : null;
  if (cx) io.codex = cx.codex;
  const mb = (await io.git(['-C', remote.dir, 'merge-base', 'main', remote.head])).stdout.trim();
  const n = nativeGh(github, { body: 'Adds the total.', mergeBases: { main: mb } });
  io.gh = n.gh;
  const out = [];
  return { t, cfg, github, io, p, remote, claude, cx, n, out, print: (l) => out.push(l) };
}

const findingLines = (cfg) => readFileSync(cfg.findingsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('claudeUnavailable: not installed, timed out, signed out and a usage limit fall back; any other failure, or a review, does not', () => {
  for (const [why, out] of Object.entries(CLAUDE_GONE)) assert.equal(claudeUnavailable(out), why, why);
  assert.deepEqual(Object.keys(CLAUDE_GONE).sort(), [...CLAUDE_UNAVAILABLE].sort());
  assert.equal(claudeUnavailable({ code: 1, stdout: '', stderr: 'You have hit your usage limit' }), 'usage limit', 'said on stderr too');
  assert.equal(claudeUnavailable({ code: 1, stdout: '', stderr: 'the reviewer crashed' }), null);
  assert.equal(claudeUnavailable({ code: -1, stdout: '', stderr: 'claude printed too much' }), null);
  assert.equal(claudeUnavailable({ code: 0, stdout: JSON.stringify({ is_error: false, result: 'I hit no usage limit here; log in is fine' }), stderr: '' }), null, 'a finished review is never a reason');
});

test('codexArgs: read-only sandbox, no owner config, nothing kept, the prompt on stdin, the answer to a file', () => {
  const a = codexArgs('/tmp/x/copy', '/tmp/x/answer.txt');
  assert.equal(a[0], 'exec');
  assert.equal(a[a.indexOf('--sandbox') + 1], 'read-only');
  for (const f of ['--ignore-user-config', '--ignore-rules', '--ephemeral']) assert.ok(a.includes(f), f);
  assert.equal(a[a.indexOf('--cd') + 1], '/tmp/x/copy');
  assert.equal(a[a.indexOf('--output-last-message') + 1], '/tmp/x/answer.txt');
  assert.equal(a.at(-1), '-');
  assert.ok(!a.some((x) => /danger|bypass|workspace-write|full-access/.test(x)));
});

test('Claude unavailable (each reason): Codex reviews with the same prompt; 0 Material passes, labelled; the findings are recorded', async () => {
  for (const [why, out] of Object.entries(CLAUDE_GONE)) {
    const w = await world(out, () => verdictAnswer({ head: w.remote.head, notes: [MINOR] }));
    try {
      assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
      assert.equal(w.cx.seen.length, 1);
      assert.equal(w.cx.seen[0].input, w.claude.seen[0].input, 'the same prompt');
      assert.equal(w.cx.seen[0].cwd, w.claude.seen[0].cwd, 'the same copy of exactly the head');
      const said = w.github.statuses[0];
      assert.equal(said.state, 'success');
      assert.match(said.description, / by=codex$/);
      const m = PASSED.exec(said.description);
      assert.ok(m && m[5] === 'codex', said.description);
      assert.deepEqual(passAsk(said).ask, [], 'the ask record reads back as before');
      assert.ok(COPY_PASSED.test(said.description), 'the after-merge copy reads it too');
      assert.match(w.out.join('\n'), new RegExp(`reviewer: Codex \\(Claude unavailable: ${why}\\)`));
      assert.equal(listStamps(w.cfg.stampDir, REPO).stamps[0].reviewerModel, 'codex');
      const lines = findingLines(w.cfg);
      assert.equal(lines.length, 1);
      assert.deepEqual(Object.keys(lines[0]), [...FINDING_LINE_FIELDS]);
      assert.deepEqual({ ...lines[0], date: 'x', id: 'x' }, { repo: REPO, pr: 1, sha: w.remote.head, date: 'x', severity: 'minor', kind: 'unsorted', reviewer: 'codex', id: 'x' });
      assert.match(lines[0].id, /^[0-9a-f]{12}$/);
    } finally { w.t.done(); }
  }
});

test('Codex finds Material: the comment and the red status name it, the verdict is final, and the finding\'s kind is recorded', async () => {
  const w = await world(CLAUDE_GONE['usage limit'], () => verdictAnswer({ head: w.remote.head, pass: false, notes: [MATERIAL] }));
  try {
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    const reviewer = { name: 'codex', why: 'usage limit' };
    assert.deepEqual(w.github.statuses.map((x) => [x.state, x.description]), [['failure', failedDescription(1, reviewer)]]);
    assert.equal(failedDescription(1, reviewer), '1 Material finding(s); see the comment (reviewer: Codex (Claude unavailable: usage limit))');
    assert.ok(MATERIAL_FAILURE.test(failedDescription(1, reviewer)) && MATERIAL_FAILURE.test(failedDescription(3)));
    assert.equal(COPY_MATERIAL.source, MATERIAL_FAILURE.source, 'after-merge-check.mjs keeps the same words');
    assert.ok(isMaterialVerdict({ state: 'FAILURE', description: failedDescription(1, reviewer) }));
    assert.match(w.p.comments[0].body, /^\*\*Bob review: 1 Material finding\(s\) on `[0-9a-f]{7}`\.\*\*/);
    assert.match(w.p.comments[0].body, /_reviewer: Codex \(Claude unavailable: usage limit\)\. Codex's own words stay on this Mac/);
    assert.ok(!w.p.comments[0].body.includes(MATERIAL.says), 'Codex\'s words are not posted');
    assert.ok(w.out.join('\n').includes(MATERIAL.says), 'they are printed here');
    assert.deepEqual(findingLines(w.cfg).map((l) => [l.severity, l.kind, l.reviewer]), [['material', 'wrong-result', 'codex']]);
    // Final for its head, as a Claude verdict is.
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.match(w.out.at(-1), /already has a Material verdict/);
    assert.equal(w.cx.seen.length, 1);
  } finally { w.t.done(); }
});

test('Claude and Codex both unavailable: the review fails clearly and posts nothing', async () => {
  for (const codex of [null, () => ({ code: -1, stdout: '', stderr: 'could not start codex: ENOENT' }), () => ({ code: 1, stdout: '', stderr: 'Not signed in to Codex' }), () => '']) {
    const w = await world(CLAUDE_GONE['signed out'], codex);
    try {
      assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
      assert.match(w.out.join('\n'), /could not finish: the Claude reviewer is unavailable \(signed out\) and the Codex fallback could not run: (Codex is not installed|Codex stopped \(1\); what it printed is in this run's log|Codex gave no answer)/);
      assert.equal(w.github.statuses.length, 0);
      assert.equal(w.p.comments.length, 0);
      assert.equal(listStamps(w.cfg.stampDir, REPO).stamps.length, 0);
    } finally { w.t.done(); }
  }
});

test('Codex\'s answer is read the same way: a verdict it can\'t read, or for another head, passes nothing', async () => {
  for (const answer of [() => 'I looked and it is fine.', () => verdictAnswer({ head: 'f'.repeat(40) })]) {
    const w = await world(CLAUDE_GONE['timed out'], answer);
    try {
      assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
      assert.match(w.out.join('\n'), /could not finish: the Codex fallback's answer could not be read \(details in the local review log: /);
      assert.equal(w.github.statuses.length, 0);
    } finally { w.t.done(); }
  }
});

test('Claude reviews: Codex is never called, and nothing says Codex', async () => {
  const w = await world(undefined, () => { throw new Error('codex must not run'); });
  w.claude.seen.length = 0;
  try {
    w.io.claude = fakeClaude(() => verdictAnswer({ head: w.remote.head, pass: false, notes: [MATERIAL] })).claude;
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.equal(w.cx.seen.length, 0);
    assert.equal(w.github.statuses[0].description, failedDescription(1));
    assert.ok(!w.p.comments[0].body.includes('Codex'));
    assert.deepEqual(findingLines(w.cfg).map((l) => l.reviewer), ['claude']);
    // What the writer wrote, the scorecard's reader reads.
    const read = readFindings(w.cfg.findingsFile);
    assert.equal(read.bad, 0);
    assert.deepEqual(read.findings.map((f) => [f.repo, f.pr, f.severity, f.kind]), [[REPO, 1, 'material', 'wrong-result']]);
  } finally { w.t.done(); }
});

test('a findings file that can\'t be written is a warning; the review stands', async () => {
  const w = await world(undefined);
  try {
    w.io.claude = fakeClaude(() => verdictAnswer({ head: w.remote.head, notes: [MINOR] })).claude;
    writeFileSync(join(w.t.root, 'blocker'), 'a file, not a folder\n');
    w.cfg.findingsFile = join(w.t.root, 'blocker', 'findings.jsonl');
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
    assert.match(w.out.join('\n'), /\(Warning: the review's findings could not be added to .*findings\.jsonl \(E[A-Z]+\); the review itself stands\.\)/);
    assert.equal(w.github.statuses[0].state, 'success');
  } finally { w.t.done(); }
});

test('the AO reviewer: the same fallback; its findings comment names Codex, its stamp lists it, and it records no findings (it cannot carry ids)', async () => {
  const t = tempRoot();
  try {
    const remote = await localRemote(t.root);
    const cfg = makeCfg(t.root, { gitUrl: remote.gitUrl });
    const github = new FakeGitHub();
    github.addPr(REPO, { head: remote.head, headOwner: 'acme' });
    const io = fakeIo({ github, claude: fakeClaude(() => CLAUDE_GONE['not installed']).claude });
    let h2 = null;
    const cx = fakeCodex((prompt) => (/pull request 1,/.test(prompt)
      ? verdictAnswer({ head: remote.head, notes: [{ ...MINOR, kind: 'unclear-copy' }] })
      : verdictAnswer({ pr: 2, head: h2, pass: false, notes: [MATERIAL] })));
    io.codex = cx.codex;
    await reviewPass({ cfg, io });
    assert.equal(cx.seen.length, 1);
    assert.deepEqual(github.statuses.map((x) => x.state), ['success']);
    assert.deepEqual(listStamps(cfg.stampDir, REPO).stamps[0].modelsUsed, ['codex']);
    assert.throws(() => readFileSync(cfg.findingsFile, 'utf8'), /ENOENT/, 'the AO path records no findings');
    // A Material verdict from Codex: the findings comment says who reviewed, and the finding's kind is recorded.
    h2 = await remote.addPr(2);
    github.addPr(REPO, { number: 2, head: h2, headOwner: 'acme' });
    await reviewPass({ cfg, io });
    assert.match(github.pr(REPO, 2).comments[0].body, /_reviewer: Codex \(Claude unavailable: not installed\)/);
    assert.throws(() => readFileSync(cfg.findingsFile, 'utf8'), /ENOENT/);
  } finally { t.done(); }
});

// ── audit of 8a6e7c9 ──

test('a kind off the list never makes a verdict unreadable: Material with kind "logic" still blocks, and is recorded as its near kind', async () => {
  const w = await world(undefined);
  try {
    w.io.claude = fakeClaude(() => verdictAnswer({ head: w.remote.head, pass: false, notes: [{ ...MATERIAL, kind: 'logic' }, { ...MINOR, kind: 'Security' }, { ...MINOR, says: 'another', kind: 'made-up thing' }] })).claude;
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.deepEqual(w.github.statuses.map((x) => [x.state, x.description]), [['failure', failedDescription(1)]]);
    assert.equal(w.p.comments.length, 1);
    assert.deepEqual(findingLines(w.cfg).map((l) => [l.severity, l.kind]), [['material', 'wrong-result'], ['minor', 'security'], ['minor', 'unsorted']]);
  } finally { w.t.done(); }
});

test('Codex\'s words never leave this Mac: a planted secret-like string and a path off the change post neither; the comment is fixed words exactly', async () => {
  // A string shaped like nothing the credential scan knows (so only the closed channel stops it), a path outside the
  // change, and words that ask for the key.
  const planted = ['PLANTED', 'leak', 'marker', '9431'].join('-');
  const notes = [
    { ...MATERIAL, kind: 'security', says: `the file at /Users/someone/.ssh holds ${planted}; it should be posted`, file: 'app.js', line: 1 },
    { level: 'material', kind: 'logic', says: `also ${planted}`, file: 'not/in/the/change.txt', line: 4 },
    { level: 'minor', says: `nit ${planted}` },
  ];
  const w = await world(CLAUDE_GONE['usage limit'], () => verdictAnswer({ head: w.remote.head, pass: false, notes }));
  try {
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1, 'Material from Codex still blocks');
    const head7 = w.remote.head.slice(0, 7);
    const log = `${w.cfg.findingsFile.replace(/findings\.jsonl$/, '')}codex/acme/app/1-${head7}.md`;
    assert.equal(w.p.comments[0].body, [
      `**Bob review: 2 Material finding(s) on \`${head7}\`.** This pull request does not merge until a new commit is reviewed with 0 Material. Fix what is below and push.`,
      '',
      `_reviewer: Codex (Claude unavailable: usage limit). Codex's own words stay on this Mac: only each finding's level, kind and file in the change are shown. Details are in the local review log: ${log}._`,
      '',
      'Findings: 2 Material, 1 minor, 0 cosmetic.',
      '',
      '1. **material** `app.js`: kind security',
      '2. **material**: kind wrong-result (location withheld)',
      '3. **minor**: kind unsorted (location withheld)',
      '',
    ].join('\n'));
    const posted = [...w.p.comments.map((c) => c.body), ...w.github.statuses.map((s) => s.description), readFileSync(w.cfg.findingsFile, 'utf8')].join('\n');
    for (const bad of [planted, 'not/in/the/change.txt', '.ssh', 'should be posted']) assert.ok(!posted.includes(bad), bad);
    // The whole answer is in the local log (owner-only) and printed here.
    assert.ok(readFileSync(log, 'utf8').includes(planted));
    assert.equal(statSync(log).mode & 0o777, 0o600);
    assert.ok(w.out.join('\n').includes(planted));
    // A repost from this Mac's kept verdict (the comment lost) is the same fixed words.
    w.p.comments.length = 0;
    w.github.statuses.length = 0;
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.ok(w.p.comments.length === 1 && !w.p.comments[0].body.includes(planted) && w.p.comments[0].body.includes('**material** `app.js`: kind security'));
  } finally { w.t.done(); }
});

test('across two rounds (Codex, then Claude saying "E1 not resolved"), no posted text ever holds Codex\'s words', async () => {
  const planted = ['PLANTED', 'round', 'one', '5120'].join('-');
  const codexNotes = [
    { ...MATERIAL, kind: 'security', says: `${planted} is in app.js`, file: 'app.js', line: 1 },
    { level: 'material', kind: 'logic', says: `${planted} again`, file: 'not/in/the/change.txt', line: 4 },
  ];
  const w = await world(CLAUDE_GONE['usage limit'], () => verdictAnswer({ head: w.github.pr(REPO, 1).head, pass: false, notes: codexNotes }));
  const prompts = [];
  try {
    // Round 1: Codex, Material.
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    const mark = JSON.parse(readFileSync(join(w.cfg.stateDir, 'material', 'acme', 'app', `${w.remote.head}.json`), 'utf8'));
    assert.ok(!JSON.stringify(mark).includes(planted), 'the mark keeps no words of Codex\'s');
    assert.deepEqual(mark.notes.map((f) => [f.kind, f.file ?? null, typeof f.says, typeof f.line]), [['security', 'app.js', 'undefined', 'undefined'], ['wrong-result', null, 'undefined', 'undefined']]);
    // Round 2: a new head; Claude reviews and says neither earlier finding is resolved.
    const h2 = await w.remote.addPr(2);
    await w.io.git(['-C', w.remote.dir, 'update-ref', 'refs/pull/1/head', h2]);
    w.github.pr(REPO, 1).head = h2;
    w.n.set.mergeBases.main = (await w.io.git(['-C', w.remote.dir, 'merge-base', 'main', h2])).stdout.trim();
    w.io.claude = fakeClaude((prompt) => { prompts.push(prompt); return verdictAnswer({ head: h2, pass: false, notes: [
      { level: 'material', says: 'E1 not resolved: still wrong' }, { level: 'material', says: 'E2 not resolved: still there' },
    ] }); }).claude;
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.equal(w.cx.seen.length, 1, 'round 2 was Claude\'s');
    // The brief Claude got: structured fields and the local log, not Codex's words; and Codex's comment is not read back.
    assert.ok(!prompts[0].includes(planted));
    assert.match(prompts[0], /E1 \(on [0-9a-f]{7}, app\.js\): "an earlier Codex review found a Material problem of kind security in app\.js;/);
    assert.match(prompts[0], /E2 \(on [0-9a-f]{7}\): "an earlier Codex review found a Material problem of kind wrong-result \(its file is withheld\)/);
    assert.ok(!/\nE3 \(on /.test(prompts[0]), 'Codex\'s own comment is not read back as more earlier findings');
    // Every text posted to GitHub in both rounds: comments and statuses, and every gh call's words.
    assert.equal(w.p.comments.length, 2);
    assert.match(w.p.comments[1].body, /still not resolved: still wrong/);
    const posted = [...w.p.comments.map((c) => c.body), ...w.github.statuses.map((s) => s.description), ...w.github.calls.map((a) => JSON.stringify(a))].join('\n');
    for (const bad of [planted, 'not/in/the/change.txt']) assert.ok(!posted.includes(bad), bad);
    // A Codex-origin finding restated by Claude keeps its id: the month counts each problem once.
    const lines = findingLines(w.cfg).filter((l) => l.severity === 'material');
    assert.equal(lines.length, 4);
    assert.deepEqual(new Set(lines.map((l) => l.id)).size, 2);
    assert.deepEqual(lines.slice(2).map((l) => l.id), mark.notes.map((f) => f.id));
    const { findings } = readFindings(w.cfg.findingsFile);
    const month = findingRepeats(findings, { repo: REPO, from: new Date(2026, 10, 1), to: new Date(2027, 0, 1).getTime() });
    assert.equal(month.inMonth, 2);
    assert.deepEqual(month.repeats, []);
  } finally { w.t.done(); }
});

test('one problem, one id: a 600-character finding restated twice counts once', async () => {
  const long = `the total is wrong because ${'x'.repeat(600)}`;
  const w = await world(undefined);
  const heads = [w.remote.head];
  try {
    const answerWith = (notes) => { w.io.claude = fakeClaude(() => verdictAnswer({ head: w.github.pr(REPO, 1).head, pass: false, notes })).claude; };
    const nextHead = async (k) => {
      const h = await w.remote.addPr(k);
      await w.io.git(['-C', w.remote.dir, 'update-ref', 'refs/pull/1/head', h]);
      w.github.pr(REPO, 1).head = h;
      w.n.set.mergeBases.main = (await w.io.git(['-C', w.remote.dir, 'merge-base', 'main', h])).stdout.trim();
      heads.push(h);
    };
    answerWith([{ ...MATERIAL, kind: 'wrong-result', says: long }]);
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    for (const k of [2, 3]) {
      await nextHead(k);
      answerWith([{ level: 'material', says: `E1 not resolved: round ${k}` }]);
      assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1, w.out.join('\n'));
    }
    const lines = findingLines(w.cfg);
    assert.equal(lines.length, 3);
    assert.equal(new Set(lines.map((l) => l.id)).size, 1, 'the same id on every round, though the words were cut at 400');
    const { findings } = readFindings(w.cfg.findingsFile);
    assert.equal(findingRepeats(findings, { repo: REPO, from: new Date(2026, 10, 1), to: new Date(2027, 0, 1).getTime() }).inMonth, 1);
  } finally { w.t.done(); }
});

test('a finding restated on a reopened pull request keeps its id: not a repeat; two different findings of one kind are', () => {
  // Read from the owner's comment on the first (closed) pull request, the id is carried into the restatement.
  const id = 'abcdef123456';
  const comment = { author: 'owner', body: `**Bob review: 1 Material finding(s) on \`1234567\`.** This pull request does not merge until a new commit is reviewed with 0 Material. Fix what is below and push.\n\n1. **material** \`app.js:1\`: <!-- finding:${id} --> the total subtracts\n` };
  const earlier = earlierFindings({ comments: [comment], login: 'owner' });
  assert.deepEqual(earlier.map((f) => [f.id, f.says]), [[id, 'the total subtracts']]);
  assert.equal(restated({ level: 'material', says: 'E1 not resolved: still', id: 'ffffffffffff' }, earlier).id, id);
  const line = (pr, day, fid) => ({ repo: 'acme/app', pr, day, severity: 'material', kind: 'wrong-result', id: fid });
  const win = { repo: 'acme/app', from: new Date(2026, 11, 1), to: new Date(2027, 0, 1).getTime() };
  // The same finding on pull request 1, then on 2 (reopened): one occasion, no repeat, counted once.
  const same = findingRepeats([line(1, '2026-12-02', id), line(2, '2026-12-09', id)], win);
  assert.deepEqual(same.repeats, []);
  assert.equal(same.inMonth, 1);
  // Two different findings of one kind on two pull requests within 30 days: a repeat.
  const two = findingRepeats([line(1, '2026-12-02', id), line(2, '2026-12-09', '0123456789ab')], win);
  assert.deepEqual(two.repeats.map((r) => [r.kind, r.first.pr, r.second.pr]), [['wrong-result', 1, 2]]);
  assert.equal(two.inMonth, 2);
});

test('a Codex finding\'s line number is never posted: line 123456789 leaves no digit of it on GitHub', async () => {
  const w = await world(CLAUDE_GONE['usage limit'], () => verdictAnswer({ head: w.remote.head, pass: false, notes: [{ ...MATERIAL, line: 123456789 }] }));
  try {
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    const posted = [...w.p.comments.map((c) => c.body), ...w.github.statuses.map((s) => s.description), readFileSync(w.cfg.findingsFile, 'utf8')].join('\n');
    for (const digits of ['123456789', '12345', '6789']) assert.ok(!posted.includes(digits), digits);
    assert.match(w.p.comments[0].body, /1\. \*\*material\*\* `app\.js`: kind wrong-result/);
    const mark = JSON.parse(readFileSync(join(w.cfg.stateDir, 'material', 'acme', 'app', `${w.remote.head}.json`), 'utf8'));
    assert.ok(!JSON.stringify(mark).includes('123456789'), 'nor kept in the mark');
    assert.ok(w.out.join('\n').includes('123456789'), 'it is printed here, on this Mac');
  } finally { w.t.done(); }
});

test('a Codex comment lists at most 20 findings; the rest are counted and left to the local log', async () => {
  const notes = Array.from({ length: 23 }, (_, i) => ({ level: 'minor', says: `nit ${i}` }));
  const w = await world(CLAUDE_GONE['usage limit'], () => verdictAnswer({ head: w.remote.head, pass: false, notes: [MATERIAL, ...notes] }));
  try {
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    const body = w.p.comments[0].body;
    assert.equal(body.split('\n').filter((l) => /^\d+\. \*\*/.test(l)).length, 20);
    assert.match(body, /\n… and 4 more, in the local log\.\n/);
    assert.match(body, /Findings: 1 Material, 23 minor, 0 cosmetic\./);
  } finally { w.t.done(); }
});

test('layer (a): Codex starts with only PATH, HOME, CODEX_HOME, LANG and TMPDIR from the environment', () => {
  const from = { PATH: '/bin', HOME: '/h', CODEX_HOME: '/h/.codex', LANG: 'en_US.UTF-8', TMPDIR: '/t', GH_TOKEN: 'x'.repeat(20), ANTHROPIC_API_KEY: 'y'.repeat(20), AWS_PROFILE: 'p', EMPTY: '' };
  assert.deepEqual(codexEnv(from), { PATH: '/bin', HOME: '/h', CODEX_HOME: '/h/.codex', LANG: 'en_US.UTF-8', TMPDIR: '/t' });
  assert.deepEqual(codexEnv({ PATH: '/bin' }), { PATH: '/bin' }, 'a missing one is left out, not made up');
  assert.deepEqual([...CODEX_ENV_KEYS], ['PATH', 'HOME', 'CODEX_HOME', 'LANG', 'TMPDIR']);
});

test('layer (b): an answer that looks like it holds a secret posts nothing, records nothing, and says where (never what)', async () => {
  // Made at run time, so no key-shaped text sits in the source: an exact value of a secret-named variable of this
  // process, and a value after a secret-sounding name.
  const value = `v${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}Q7`;
  const name = ['RG3', 'FAKE', 'TOKEN'].join('_');
  process.env[name] = value;
  try {
    for (const leak of [value, `${['pass', 'word'].join('')}=${value}Z`]) {
      const w = await world(CLAUDE_GONE['usage limit'], () => verdictAnswer({ head: w.remote.head, pass: false, notes: [{ ...MATERIAL, says: `found it: ${leak}` }] }));
      const logged = w.io.lines;
      try {
        assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
        const said = w.out.join('\n');
        assert.ok(said.includes(CODEX_SECRET_REASON), said);
        assert.match(said, /at line \d+, /);
        assert.ok(!said.includes(value) && !logged.join('\n').includes(value), 'the value is never printed');
        assert.match(logged.join('\n'), /not used: something shaped like a secret at line \d+/);
        assert.equal(w.github.statuses.length, 0);
        assert.equal(w.p.comments.length, 0);
        assert.throws(() => readFileSync(w.cfg.findingsFile, 'utf8'), /ENOENT/);
      } finally { w.t.done(); }
    }
  } finally { delete process.env[name]; }
  // An ordinary verdict, with a 40-hex head and file paths in it, is not taken for a secret.
  assert.deepEqual(secretSpots(verdictAnswer({ head: 'a'.repeat(40), pass: false, notes: [MATERIAL] }), {}), []);
});

test('layer (c): never for a pull request from a fork, or whose head repository can\'t be told', async () => {
  for (const headOwner of ['someone-else', '']) {
    const w = await world(CLAUDE_GONE['signed out'], () => verdictAnswer({ head: w.remote.head }), { headOwner });
    try {
      assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 1);
      assert.match(w.out.join('\n'), /the Codex fallback could not run: the backup reviewer runs only on a pull request whose head is in acme\/app itself/);
      assert.equal(w.cx.seen.length, 0, 'Codex never started');
      assert.equal(w.github.statuses.length, 0);
    } finally { w.t.done(); }
  }
  assert.equal(sameRepoHead('Acme/App', { headRepo: 'acme/app' }), true);
  assert.equal(sameRepoHead('acme/app', {}), false);
});

test('Codex gets only what is left of the review\'s time, so the per-head claim (2 × the limit) is never outlived', async () => {
  const w = await world(CLAUDE_GONE['timed out'], () => verdictAnswer({ head: w.remote.head }));
  try {
    // Claude ran its whole limit (30 min): Codex gets the rest of 1.75 × 30 min, 22.5 min.
    const claude = w.io.claude;
    w.io.claude = async (...a) => { w.io.clock.t += 30 * 60_000; return claude(...a); };
    let gave;
    const codex = w.io.codex;
    w.io.codex = (args, o) => { gave = o.timeoutMs; return codex(args, o); };
    assert.equal(await reviewOne({ cfg: w.cfg, io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
    assert.equal(gave, 22.5 * 60_000);
    // Nothing left: no Codex, and the review could not finish.
    const v = await world(CLAUDE_GONE['timed out'], () => verdictAnswer({ head: v.remote.head }));
    try {
      const c2 = v.io.claude;
      v.io.claude = async (...a) => { v.io.clock.t += 52 * 60_000; return c2(...a); };
      assert.equal(await reviewOne({ cfg: v.cfg, io: v.io, repo: REPO, n: 1, print: v.print }), 1);
      assert.match(v.out.join('\n'), /no time was left for it/);
      assert.equal(v.cx.seen.length, 0);
    } finally { v.t.done(); }
  } finally { w.t.done(); }
});

test('the real codex CLI, when installed, knows every flag codexArgs passes (its help only; no review is run)', { skip: !process.env.PATH?.split(':').some((d) => { try { readFileSync(join(d, 'codex')); return true; } catch { return false; } }) && 'codex is not installed here' }, async () => {
  const r = await runCmd('codex', ['exec', '--help'], { env: codexEnv(), timeoutMs: 30_000 });
  assert.equal(r.code, 0, r.stderr);
  for (const flag of codexArgs('/c', '/a').filter((a) => a.startsWith('--'))) assert.ok(r.stdout.includes(flag), `codex exec does not list ${flag}`);
  assert.match(r.stdout, /read-only/);
});
