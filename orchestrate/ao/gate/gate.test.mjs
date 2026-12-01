import test from 'node:test';
import assert from 'node:assert/strict';
import * as gate from './gate.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checksGreen } from './github.mjs';
import { GATE_SCENARIOS } from './scenarios.test-helper.mjs';
import { writeStamp } from '../review/stamp.mjs';
import { FakeGitHub, REPO, fakeIo, makeCfg, tempRoot } from './fake-world.test-helper.mjs';

for (const [name, run] of GATE_SCENARIOS) test(name, () => run(gate));

test('globMatch: * stays in one folder, ** crosses folders', () => {
  assert.ok(gate.globMatch('**/migrations/**', 'db/migrations/1.sql'));
  assert.ok(gate.globMatch('**/migrations/**', 'migrations/1.sql'));
  assert.ok(gate.globMatch('vercel.json', 'vercel.json'));
  assert.ok(!gate.globMatch('vercel.json', 'apps/vercel.json'));
  assert.ok(gate.globMatch('public/*.html', 'public/index.html'));
  assert.ok(!gate.globMatch('public/*.html', 'public/a/index.html'));
});

test('checksGreen: cancelled, timed out and action-required are not green', () => {
  for (const conclusion of ['CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']) {
    assert.equal(checksGreen([{ __typename: 'CheckRun', name: 'x', status: 'COMPLETED', conclusion }]).green, false, conclusion);
  }
  assert.equal(checksGreen([{ __typename: 'CheckRun', name: 'x', status: 'COMPLETED', conclusion: 'SKIPPED' }, { __typename: 'StatusContext', context: 'ci', state: 'SUCCESS' }]).green, true);
});

test('ownerSaidMerge: only the owner, only after the stamp, only a /merge line', () => {
  const t = '2026-11-30T12:00:00Z';
  const now = Date.parse('2026-11-30T12:05:00Z');
  const c = (author, body, at) => ({ author, body, at });
  assert.ok(gate.ownerSaidMerge([c('o', '/merge', '2026-11-30T12:01:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('o', '/merge', '2026-11-30T11:59:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('x', '/merge', '2026-11-30T12:01:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('o', 'please do not /merge', '2026-11-30T12:01:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('o', '/merged already?', '2026-11-30T12:01:00Z')], 'o', t, now));
});

// 1 Dec run 3 (#129): gh merged, then failed to delete the branch (HTTP 500), and the gate called it refused, so the
// card's row never ticked. And a GraphQL "Something went wrong" cost a whole pass.
function mergeWorld(failMerge) {
  const t = tempRoot();
  const cfg = makeCfg(t.root);
  const clock = { t: Date.parse('2026-12-01T14:40:00Z') };
  const github = new FakeGitHub({ now: () => new Date(clock.t) });
  const p = github.addPr(REPO, { branch: 'idea/x/C-01' });
  writeStamp(cfg.stampDir, { repo: REPO, pr: p.number, sha: p.head, time: new Date(clock.t - 60_000).toISOString(), reviewerModel: 'opus', role: 'reviewer', ask: [] });
  const real = github.gh;
  let tries = 0;
  const deletes = [];
  github.gh = async (args, o) => {
    if (args[0] === 'pr' && args[1] === 'merge') {
      tries += 1;
      const f = failMerge(tries);
      if (f) {
        if (f.merged) await real(args, o); else github.calls.push({ args });
        return { code: 1, stdout: '', stderr: f.stderr };
      }
    }
    if (args[0] === 'api' && args[1] === '-X' && args[2] === 'DELETE') { deletes.push(args[3]); return { code: 0, stdout: '', stderr: '' }; }
    return real(args, o);
  };
  const io = { ...fakeIo({ github, clock }), sleep: async (ms) => { clock.slept = (clock.slept ?? 0) + ms; } };
  return { t, cfg, github, io, p, tries: () => tries, deletes, clock };
}
const mergedLog = (cfg) => { try { return readFileSync(join(cfg.stateDir, 'merged.jsonl'), 'utf8'); } catch { return ''; } };

test('merged, but the branch delete failed: it counts as merged (logged for the tick), the branch is tried once more', async () => {
  const w = mergeWorld((n) => (n === 1 ? { merged: true, stderr: 'failed to delete remote branch idea/x/C-01: HTTP 500: Internal Server Error' } : null));
  try {
    const r = await gate.gatePr({ cfg: w.cfg, io: w.io, rc: w.cfg.repos[0], n: 1 });
    assert.equal(r.action, 'merged', r.why);
    assert.match(r.why, /its branch was deleted on a second try/);
    assert.equal(w.tries(), 1, 'never merged twice');
    assert.deepEqual(w.deletes, ['repos/acme/app/git/refs/heads/idea/x/C-01']);
    assert.match(mergedLog(w.cfg), /"pr":1/);
    assert.equal(w.github.issues.length, 0, 'no merge-refused alert');
  } finally { w.t.done(); }
});

test('a passing GitHub error on the merge is tried once more ~3 s later, with the same head; nothing else is', async () => {
  const w = mergeWorld((n) => (n === 1 ? { stderr: 'GraphQL: Something went wrong while executing your query. (mergePullRequest)' } : null));
  try {
    const r = await gate.gatePr({ cfg: w.cfg, io: w.io, rc: w.cfg.repos[0], n: 1 });
    assert.equal(r.action, 'merged', r.why);
    assert.equal(w.tries(), 2);
    assert.equal(w.clock.slept, gate.MERGE_RETRY_MS);
    const merges = w.github.calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'merge');
    for (const m of merges) assert.equal(m.args[m.args.indexOf('--match-head-commit') + 1], w.p.head);
  } finally { w.t.done(); }
  for (const stderr of ['GraphQL: Pull request is not mergeable', 'GraphQL: Head branch was modified. Review and try the merge again.']) {
    const x = mergeWorld(() => ({ stderr }));
    try {
      assert.equal((await gate.gatePr({ cfg: x.cfg, io: x.io, rc: x.cfg.repos[0], n: 1 })).action, 'refused');
      assert.equal(x.tries(), 1, stderr);
      assert.equal(mergedLog(x.cfg), '');
    } finally { x.t.done(); }
  }
  // Still failing on the retry: refused after two tries, never more.
  const y = mergeWorld(() => ({ stderr: 'HTTP 502: Bad Gateway' }));
  try {
    assert.equal((await gate.gatePr({ cfg: y.cfg, io: y.io, rc: y.cfg.repos[0], n: 1 })).action, 'refused');
    assert.equal(y.tries(), 2);
  } finally { y.t.done(); }
  assert.ok(!gate.isTransient('GraphQL: Base branch was modified'));
});

// 1 Dec run 4: #133's stamp landed 1 s after the pass had passed it ("not reviewed at this commit yet"), and #133 waited a
// whole extra pass while the others merged. A stamp that comes in during the pass is taken in that same pass.
test('a stamp written during the pass, after its pull request\'s turn, merges in that same pass, at its stamped head', async () => {
  const t = tempRoot();
  const cfg = makeCfg(t.root);
  const clock = { t: Date.parse('2026-12-01T15:45:07Z') };
  const github = new FakeGitHub({ now: () => new Date(clock.t) });
  const early = github.addPr(REPO, { number: 133, head: 'b'.repeat(40) });
  const kicked = github.addPr(REPO, { number: 134, head: 'c'.repeat(40) });
  const stamp = (p) => writeStamp(cfg.stampDir, { repo: REPO, pr: p.number, sha: p.head, time: new Date(clock.t).toISOString(), reviewerModel: 'opus', role: 'reviewer', ask: [] });
  stamp(kicked);
  const real = github.gh;
  github.gh = async (args, o) => {
    if (args[0] === 'pr' && args[1] === 'merge' && args[2] === '134') stamp(early); // #133's review finishes mid-pass
    return real(args, o);
  };
  try {
    const said = await gate.gatePass({ cfg, io: fakeIo({ github, clock }) });
    assert.deepEqual(github.merges.map((m) => m.number), [134, 133], said.join('\n'));
    assert.equal(github.merges[1].args[github.merges[1].args.indexOf('--match-head-commit') + 1], early.head);
    assert.ok(said.includes(`${REPO}#133: wait: ${gate.NOT_REVIEWED}`), said.join('\n'));
    assert.ok(said.includes(`${REPO}#133: its stamp came in during this pass: tried again now`), said.join('\n'));
  } finally { t.done(); }
});

// 1 Dec run 5: #175 and #176 were reviewed and blocked (1 Material each), and every pass logged "not reviewed" all the same.
test('a pull request the review blocked at its head waits "blocked by review", not "not reviewed"', async () => {
  const t = tempRoot();
  const cfg = makeCfg(t.root);
  const github = new FakeGitHub();
  const p = github.addPr(REPO, { number: 175, head: 'f'.repeat(40) });
  const io = fakeIo({ github, clock: { t: Date.parse('2026-12-01T16:54:00Z') } });
  try {
    assert.deepEqual(await gate.gatePr({ cfg, io, rc: cfg.repos[0], n: 175 }), { action: 'wait', why: gate.NOT_REVIEWED }, 'no review yet');
    const f = join(cfg.stateDir, 'reviewed', ...REPO.split('/'), `${p.head}.json`);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify({ pr: 175, result: 'material', material: 1, time: '2026-12-01T16:52:03.277Z' }));
    assert.deepEqual(await gate.gatePr({ cfg, io, rc: cfg.repos[0], n: 175 }), { action: 'wait', why: 'blocked by review: 1 Material problem(s) at fffffff' });
    assert.equal(github.merges.length, 0);
  } finally { t.done(); }
});
