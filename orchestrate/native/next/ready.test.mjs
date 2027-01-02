import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../shared/test-tmp.mjs';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterCheck, rankRows, sortRows, loadRows, ready, render, main, runPlan, planLines, sharesFile, rowFromBranch, knownFilesOf, runningClaimOf, machineLoad, statusPaths, topRecordLine, withMerged, mergedIds } from './ready.mjs';
import { fakeIo, tempCheckout, row } from './fake.test-helper.mjs';
import { stampStarted, startedHold, startedRows, readStarted, START_GRACE_MS } from './common.mjs';
import { main as startedMain, parseStarted } from './started.mjs';
import { existsSync, rmSync } from 'node:fs';
import { tempDir } from '../../shared/test-tmp.mjs';
import { FakeGitHub, REPO, sha, green } from '../../ao/gate/fake-world.test-helper.mjs';
import { nativeGh } from '../review/fake-native.test-helper.mjs';
import { runScript } from '../../ao/blueprint/rows.mjs';
import { KINDS } from '../review/stuck.mjs';
import { idleReady } from '../measures/maximizer.mjs';
// main reads ~/.bob/review/stuck.json by default; the tests never do.
const NO_STUCK = '/nonexistent/.bob/review/stuck.json';

const TODAY = '2026-12-16';
const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ids = (list) => list.map((r) => r.id);
const R = (id, f = {}) => ({ id, what: id, status: 'building', ...f });
const STAMP = { __typename: 'StatusContext', context: 'bob/review', state: 'SUCCESS' };

test('rankRows: late first, then value for size as the Blueprint page ranks, unsized last', () => {
  const rows = [
    R('R-UNSIZED'),
    R('R-L5', { value: '5', size: 'L' }), // 1.25
    R('R-S3', { value: '3', size: 'S' }), // 3
    R('R-M4-late', { value: '4', size: 'M', date: '2026-12-01' }), // 2, late
    R('R-M4-dated', { value: '4', size: 'M', date: '2027-01-05' }), // 2, dated
    R('R-M4-undated', { value: '4', size: 'M' }), // 2, undated
    R('R-done-old', { value: '5', size: 'S', date: '2026-01-01', status: 'done' }), // a closed row is never late
  ];
  assert.deepEqual(ids(rankRows(rows, TODAY)), ['R-M4-late', 'R-done-old', 'R-S3', 'R-M4-dated', 'R-M4-undated', 'R-L5', 'R-UNSIZED']);
});

test('sortRows: building rows start, wait on after: rows, wait on the owner, or are in a pull request; planned rows need a go', () => {
  const rows = [
    R('R-FREE', { value: '4', size: 'S' }),
    R('R-WAITS', { after: ['R-OPEN', 'R-GONE'] }),
    R('R-AFTER-DONE', { after: ['R-DONE'] }),
    R('R-ASKS', { waiting_on_owner: 'the sign-in key' }),
    R('R-PLACEHOLDER-ASK', { waiting_on_owner: '<what the owner must give>' }),
    R('R-IN-PR'),
    R('R-OPEN', { status: 'planned', value: '2', size: 'S' }),
    R('R-PLAN-LATE', { status: 'planned', date: '2026-12-10' }),
    R('R-DONE', { status: 'done' }),
    R('R-PARKED', { status: 'parked' }),
  ];
  const s = sortRows(rows, { named: new Map([['R-IN-PR', [12]]]), today: TODAY });
  assert.deepEqual(ids(s.start), ['R-FREE', 'R-AFTER-DONE', 'R-PLACEHOLDER-ASK']);
  // A missing row it waits on can't be waited out: the owner decides (M9 depsCheck's rule).
  assert.deepEqual(s.waiting, []);
  assert.deepEqual(s.stuck.map((w) => [w.id, w.waitsOn]), [['R-ASKS', ['you: the sign-in key']], ['R-WAITS', ['R-GONE (no such row)', 'R-OPEN (planned)']]]);
  assert.deepEqual(s.inPr.map((w) => [w.id, w.prs]), [['R-IN-PR', [12]]]);
  assert.deepEqual(ids(s.needsGo), ['R-PLAN-LATE', 'R-OPEN']);
  assert.equal(s.needsGo[0].late, true);
});

test('withMerged: a row a merge just finished counts as done here, and is named; closed rows and unknown ids are left as they are', () => {
  const rows = [R('R-A'), R('R-B', { after: ['R-A'] }), R('R-C', { status: 'planned' }), R('R-D', { status: 'dropped' })];
  const m = withMerged(rows, ['R-A', 'R-C', 'R-D', 'R-NOPE']);
  assert.deepEqual(m.justMerged, ['R-A', 'R-C']);
  assert.deepEqual(m.rows.map((r) => r.status), ['done', 'building', 'done', 'dropped']);
  assert.equal(rows[0].status, 'building', 'the rows given are not changed');
  const s = sortRows(m.rows, { named: new Map(), today: TODAY });
  assert.deepEqual([ids(s.start), ids(s.needsGo), s.waiting], [['R-B'], [], []]);
  assert.deepEqual(withMerged(rows).justMerged, []);
  assert.deepEqual(mergedIds(' R-A, ,R-B '), ['R-A', 'R-B']);
  assert.deepEqual(mergedIds(undefined), []);
  const line = render({ repo: 'o/r', today: TODAY, blueprint: true, rowProblems: [], github: { reachable: true }, start: [], waiting: [], inPr: [], justMerged: ['R-A', 'R-C'], merge: [], notYet: [], needsGo: [], yes: [], stuck: [] }).find((l) => /left out/.test(l));
  assert.equal(line, '  left out: R-A, R-C (just merged; their ticks are not in this checkout yet, so they count as done here)');
});

test('afterCheck: an open row is a wait, a dropped one or a loop goes to the owner, done rows pass', () => {
  const rows = [
    R('R-1', { after: ['R-2'] }), R('R-2', { status: 'planned' }),
    R('R-3', { after: ['R-4'] }), R('R-4', { status: 'dropped' }),
    R('R-5', { after: ['R-6'] }), R('R-6', { after: ['R-5'] }),
    R('R-7', { after: ['R-8'] }), R('R-8', { status: 'done' }),
  ];
  const by = new Map(rows.map((r) => [r.id, r]));
  assert.deepEqual(afterCheck(by.get('R-1'), by), { ok: false, waiting: true, why: ['R-2 (planned)'] });
  assert.deepEqual(afterCheck(by.get('R-3'), by), { ok: false, waiting: false, why: ['R-4 (dropped)'] });
  assert.match(afterCheck(by.get('R-5'), by).why[0], /loop back to R-5/);
  assert.deepEqual(afterCheck(by.get('R-7'), by), { ok: true });
  const s = sortRows(rows, { named: new Map(), today: TODAY });
  assert.deepEqual(s.waiting.map((x) => x.id), ['R-1']);
  assert.deepEqual(s.stuck.map((x) => x.id).sort(), ['R-3', 'R-5', 'R-6']);
  assert.match(render({ repo: 'a/b', today: TODAY, blueprint: true, rowProblems: [], github: { reachable: false }, prsKnown: true, start: [], waiting: [], stuck: s.stuck, inPr: [], needsGo: [], merge: [], yes: [], notYet: [] }).join('\n'), /NEEDS YOUR GO\n.*R-3 can't start: it waits on R-4 \(dropped\)/);
});

test('a row with after: passes the Blueprint schema check, and ready.mjs reads it', () => {
  const root = tempCheckout();
  cpSync(join(BOB, 'docs', 'blueprint'), join(root, 'docs', 'blueprint'), { recursive: true });
  const put = (id, extra) => writeFileSync(join(root, 'docs', 'blueprint', 'rows', `${id}.yaml`), [
    `id: "${id}"`, `what: "sample work ${id}"`, 'module: "LS"', 'milestone:', 'capability:', 'owner: "sample owner"', 'date:', 'trigger: "when the sample is ready"',
    // Bob's own Blueprint sets rows_must_serve: an open row names what it serves (D-052).
    'done_when: "it works"', 'serves: [quality]', ...extra, 'receipts: []', '',
  ].join('\n'));
  put('R-NEXT-B', ['status: "planned"']);
  put('R-NEXT-A', ['after: [R-NEXT-B]', 'status: "building"']);
  const check = runScript('schema-check.mjs', [root]);
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
  const { rows, problems } = loadRows(root);
  assert.deepEqual(problems, []);
  const a = sortRows(rows, { named: new Map(), today: TODAY });
  assert.deepEqual(a.waiting.map((x) => [x.id, x.waitsOn]), [['R-NEXT-A', ['R-NEXT-B (planned)']]]);
  assert.ok(!ids(a.start).includes('R-NEXT-A'));
  // Once the row it waits on is done, it is ready to start.
  put('R-NEXT-B', ['status: "done"']);
  assert.equal(runScript('schema-check.mjs', [root]).status, 0);
  assert.ok(ids(sortRows(loadRows(root).rows, { named: new Map(), today: TODAY }).start).includes('R-NEXT-A'));
});

/**
 * A checkout with three rows and a GitHub with nine pull requests, read through merge-pr's own fakes (FakeGitHub and
 * nativeGh), so READY TO MERGE is merge-pr's own decision on them.
 */
function world({ settings = {}, prs = null } = {}) {
  const root = tempCheckout({
    'docs/blueprint/blueprint.yaml': 'product: "Sample"\n',
    'docs/blueprint/rows/R-A.yaml': row('R-A', { value: '5', size: 'S' }),
    'docs/blueprint/rows/R-B.yaml': row('R-B', { value: '3', size: 'S' }),
    'docs/blueprint/rows/R-C.yaml': row('R-C', { status: 'planned' }),
  });
  const github = new FakeGitHub();
  const n = nativeGh(github, { messages: { [sha('8')]: 'change\n\n[skip ci]' }, ...settings });
  const checks = [...green(), STAMP];
  const list = prs ?? [
    { number: 1, head: sha('1'), title: 'passed and routine', pass: true },
    { number: 2, head: sha('2'), title: 'checks still running', checks: [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS' }], pass: true },
    { number: 3, head: sha('3'), title: 'a draft', draft: true, pass: true },
    { number: 4, head: sha('4'), title: 'not reviewed', body: 'Builds it.\n\nRow: R-B\n' },
    { number: 5, head: sha('5'), title: 'passed by someone else', pass: 'someone-else' },
    { number: 6, head: sha('6'), title: 'deletes a file', files: [{ status: 'removed', filename: 'old.mjs' }], pass: true },
    { number: 7, head: sha('7'), title: 'into another branch', base: 'feat-x', pass: true },
    { number: 8, head: sha('8'), title: 'skip marker in its commit', pass: true },
    { number: 9, head: sha('9'), title: 'skip marker in the title [skip ci]', pass: true },
  ];
  for (const p of list) {
    const { pass, body, ...pr } = p;
    // Every merge names its roadmap row or says it has none (merge-pr.mjs), so the stand-ins say "No row".
    github.addPr(REPO, { checks, ...pr, branch: pr.branch ?? `feat-${p.number}`, body: body ?? 'No row: a test change on no roadmap row' });
    if (pass) n.plant(REPO, p.head, 'success', pass === true ? {} : { by: pass });
  }
  const gh = async (args, o) => {
    // The descriptions listing ready.mjs adds (FakeGitHub's own pr list carries no body).
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('number,body,author')) {
      return { code: 0, stdout: JSON.stringify([...github.prs.values()].filter((p) => p.state === 'OPEN').map((p) => ({ number: p.number, body: p.body, author: { login: github.login } }))), stderr: '' };
    }
    return n.gh(args, o);
  };
  const io = { ...fakeIo({ remote: `git@github.com:${REPO}.git` }), gh };
  return { root, io, github };
}

test('ready: rows and pull requests sorted into the three lists by merge-pr\'s own decision, and nothing written to GitHub', async () => {
  const { root, io, github } = world();
  const r = await ready({ root, io });
  assert.equal(r.repo, REPO);
  assert.equal(r.github.reachable, true, r.github.why);
  assert.deepEqual(ids(r.start), ['R-A']);
  assert.deepEqual(r.inPr.map((x) => [x.id, x.prs]), [['R-B', [4]]]);
  assert.deepEqual(ids(r.needsGo), ['R-C']);
  assert.deepEqual(r.merge.map((p) => p.number), [1]);
  assert.deepEqual(r.yes.map((p) => p.number), [6]);
  assert.match(r.yes[0].askFirst, /removes old\.mjs/);
  const why = Object.fromEntries(r.notYet.map((p) => [p.number, p.why]));
  assert.match(why[2], /still running/);
  assert.match(why[3], /draft/);
  assert.match(why[4], /has not been reviewed/);
  assert.match(why[5], /someone-else.*not trusted/);
  assert.match(why[7], /targets feat-x, not main/);
  assert.match(why[8], /CI skip marker/);
  assert.match(why[9], /title carries the CI skip marker/);
  // Read-only: nothing merged, commented, labelled or posted.
  assert.equal(github.mergeCalls().length, 0);
  for (const c of github.calls) {
    assert.ok(!['merge', 'edit', 'comment', 'create', 'close'].includes(c.args[1]), c.args.join(' '));
    assert.ok(!c.args.includes('-X') && !c.args.includes('--method'), c.args.join(' '));
  }
  const text = render(r).join('\n');
  assert.match(text, /READY TO START\n {2}1\. R-A {2}work R-A \(value 5, size S\)/);
  assert.match(text, /in progress: R-B \(pull request #4\)/);
  assert.match(text, /READY TO MERGE\n {2}1\. #1 passed and routine/);
  assert.match(text, /NEEDS YOUR GO\n {2}1\. R-C/);
  assert.match(text, /merge #6 deletes a file: needs your yes first/);
});

// A row made on the owner's go is `building` at once, and nothing in a helper's worktree names its row until the pull
// request. A started stamp is the record of the start: the front door's holds 30 minutes, the helper's own holds
// while its worktree exists.
const SAMPLE = 'sample-org/sample-repo';
const startedWorld = (opts = {}) => {
  const w = runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'], 'R-N': null }, opts);
  const file = join(tempCheckout(), '.bob', 'next', 'started.json');
  const at = w.io.now();
  const after = (ms) => ({ ...w.io, now: () => new Date(at.getTime() + ms) });
  return { ...w, file, at, after, wt: (n) => join(w.root, '.claude', 'worktrees', n) };
};
const MIN = 60_000;

test('started: a row merely added is ready and idle; stamped by the front door it is not offered, and the row beside it still starts', async () => {
  const { root, io, file, at } = startedWorld();
  // Added on a go, nobody started: ready to start, on the start list, and not recorded as in progress.
  const added = await ready({ root, io, startedFile: file });
  assert.deepEqual([ids(added.start), added.plan.start, added.justStarted], [['R-A', 'R-B', 'R-N'], ['R-A', 'R-B'], []]);
  assert.deepEqual(JSON.parse(topRecordLine(added, at)).inProgress, []);
  // The scorecard counts it idle (maximizer.mjs idleReady): two rows listed to start, neither started, two idle row-days.
  const line = { ...JSON.parse(topRecordLine(added, at)), at: at.getTime() };
  const nextDay = new Date(at.getTime() + 24 * 60 * MIN);
  const idle = idleReady([line], [], { repo: SAMPLE, from: new Date(at.getTime() - 60 * MIN), to: nextDay });
  assert.deepEqual([idle.days[0].idle, idle.idleRowDays], [['R-A', 'R-B'], 2]);

  // The front door starts a helper on R-A and stamps it (no worktree yet).
  stampStarted({ file, repo: SAMPLE, row: 'R-A', at: new Date(at.getTime() - 4 * MIN) });
  const held = await ready({ root, io, startedFile: file });
  assert.deepEqual(ids(held.start), ['R-B', 'R-N']);
  assert.deepEqual(held.justStarted.map((x) => [x.id, x.worktree]), [['R-A', null]]);
  assert.equal(held.running.count, 1, 'it counts as running work');
  // It holds only its own files: R-B, which shares none, still starts (a stamp never empties the start list).
  assert.deepEqual([held.plan.start, held.plan.unknown], [['R-B'], []]);
  assert.match(render(held).join('\n'), /^ {2}in progress: R-A \(helper started 4 min ago and has not said where it works yet; offered again 26 min from now if it still has not\)$/m);
  // Recorded as started, so that row is not idle; R-B, listed and not started, still is: one idle row-day, not two.
  const heldLine = { ...JSON.parse(topRecordLine(held, at)), at: at.getTime() };
  assert.deepEqual([heldLine.inProgress, heldLine.start], [['R-A'], ['R-B']]);
  const idle2 = idleReady([heldLine], [], { repo: SAMPLE, from: new Date(at.getTime() - 60 * MIN), to: nextDay });
  assert.deepEqual([idle2.days[0].idle, idle2.idleRowDays], [['R-B'], 1]);
  // The repository's letter case does not matter, and another repository's stamp is not this one's.
  assert.equal(startedRows(file, SAMPLE.toUpperCase(), { now: at }).size, 1);
  assert.equal(startedRows(file, 'someone/else', { now: at }).size, 0);
  // No stamps file given (every other caller and test): nothing is held.
  assert.deepEqual(ids((await ready({ root, io })).start), ['R-A', 'R-B', 'R-N']);
});

test('started: a front-door stamp alone holds 30 minutes: a helper that never says where it works is dead on arrival, and the row is offered again', async () => {
  const { root, file, at, after } = startedWorld();
  stampStarted({ file, repo: SAMPLE, row: 'R-A', at });
  assert.deepEqual(ids((await ready({ root, io: after(29 * MIN), startedFile: file })).start), ['R-B', 'R-N']);
  const late = await ready({ root, io: after(31 * MIN), startedFile: file });
  assert.deepEqual([ids(late.start), late.justStarted], [['R-A', 'R-B', 'R-N'], []]);
  assert.equal(START_GRACE_MS, 30 * MIN);
});

test('started: a helper that stamped its own worktree holds its row for as long as that folder exists, with no clock; gone, the row is offered again', async () => {
  // The helper's worktree has no branch name or commit line naming its row: only the stamp links them.
  const { root, file, at, after, wt } = startedWorld({ worktrees: ['agent-1'] });
  stampStarted({ file, repo: SAMPLE, row: 'R-A', at });                          // the front door
  stampStarted({ file, repo: SAMPLE, row: 'R-A', at: new Date(at.getTime() + MIN), worktree: wt('agent-1') }); // the helper
  // A later front-door stamp never replaces the helper's own while it holds.
  assert.equal(stampStarted({ file, repo: SAMPLE, row: 'R-A', at: new Date(at.getTime() + 2 * MIN) }).worktree, wt('agent-1'));

  // Two hours later, still clean, no pull request: not offered (with the 30-minute clock alone it came back).
  const clean = await ready({ root, io: after(120 * MIN), startedFile: file });
  assert.deepEqual([ids(clean.start), clean.justStarted.map((x) => x.worktree)], [['R-B', 'R-N'], [wt('agent-1')]]);
  assert.match(render(clean).join('\n'), /in progress: R-A \(its helper is in worktree .*agent-1, started 119 min ago, nothing changed yet; offered again once that folder is gone\)/);
  assert.deepEqual(clean.plan.start, ['R-B']);
  rmSync(wt('agent-1'), { recursive: true });
  const died = await ready({ root, io: after(120 * MIN), startedFile: file });
  assert.deepEqual([ids(died.start), died.justStarted], [['R-A', 'R-B', 'R-N'], []], 'the helper died and its worktree is gone: offered again');
});

test('started: two hours in, with changes and no pull request, the helper\'s worktree is read as its row\'s by the stamp, and the row is not offered', async () => {
  const w = startedWorld({ worktrees: ['agent-2'], states: { 'agent-2': { status: ' M src/a.mjs\n', ahead: 1 } }, diffs: { 'agent-2': ['src/extra.mjs'] } });
  // Without the helper's stamp the worktree names no row, so R-A is offered while its helper builds it (the fault).
  const unlinked = await ready({ root: w.root, io: w.after(120 * MIN), startedFile: w.file });
  assert.ok(ids(unlinked.start).includes('R-A'));
  stampStarted({ file: w.file, repo: SAMPLE, row: 'R-A', at: w.at, worktree: w.wt('agent-2') });
  const r = await ready({ root: w.root, io: w.after(120 * MIN), startedFile: w.file });
  assert.deepEqual(ids(r.start), ['R-B', 'R-N']);
  assert.deepEqual(r.inWorktree.map((x) => [x.id, x.branch]), [['R-A', 'agent-2']]);
  assert.deepEqual(r.running.worktrees.map((x) => [x.rows, x.changed]), [[['R-A'], ['src/extra.mjs', 'src/a.mjs']]]);
  assert.deepEqual(r.justStarted, [], 'seen by its worktree, so it is not listed twice');
  assert.equal(r.running.count, 1);
  assert.deepEqual(JSON.parse(topRecordLine(r, w.at)).inProgress, ['R-A']);
  // A stamped row with no files list counts as running work whose files are unknown, as any does.
  stampStarted({ file: w.file, repo: SAMPLE, row: 'R-N', at: w.at });
  const unknown = await ready({ root: w.root, io: w.io, startedFile: w.file });
  assert.match(unknown.plan.unknown.join(' '), /started helper \(R-N\): its row lists no files and it has changed nothing yet/);
});

test('started stamps: a stamp that no longer holds is dropped on the next write, a bad file is no stamps, and started.mjs writes one', async () => {
  const home = tempCheckout();
  const file = join(home, '.bob', 'next', 'started.json');
  const t0 = new Date(2026, 11, 16, 12);
  assert.deepEqual(readStarted(file), {});
  stampStarted({ file, repo: 'O/R', row: 'R-OLD', at: new Date(t0.getTime() - START_GRACE_MS - 1) });
  stampStarted({ file, repo: 'o/r', row: 'R-GONE', at: t0, worktree: join(home, 'no-such-folder') });
  stampStarted({ file, repo: 'o/r', row: 'R-NEW', at: t0 });
  assert.deepEqual(Object.keys(readStarted(file)['o/r']), ['R-NEW'], 'the expired one and the one whose worktree is gone are dropped');
  assert.equal(startedHold({ at: 'not a time' }, { now: t0 }), null);
  assert.equal(startedHold({ at: new Date(t0.getTime() + 5 * 60_000).toISOString() }, { now: t0 }), null, 'a stamp from the future holds nothing');
  assert.equal(readStarted(file, () => 'not json').constructor, Object);
  // started.mjs, the hand command: the repository comes from the checkout's origin remote.
  const io = fakeIo({ remote: 'git@github.com:o/r.git' });
  const out = [];
  assert.equal(await startedMain(['/x/app', 'R-M1-2', '--worktree', home], { io, file, print: (l) => out.push(l), now: () => t0 }), 0);
  assert.match(out[0], /^R-M1-2 of o\/r is marked as being built in .*: ready\.mjs will not offer it again while that folder exists\.$/);
  assert.equal(startedRows(file, 'o/r', { now: new Date(t0.getTime() + 10 * START_GRACE_MS) }).get('R-M1-2').worktree, home);
  assert.equal(await startedMain(['/x/app', 'R-M1-3'], { io, file, print: (l) => out.push(l), now: () => t0 }), 0);
  assert.match(out[1], /for 30 minutes, the time its helper has to say where it works \(started\.mjs --worktree\)\.$/);
  assert.equal(await startedMain(['/x/app', 'R-M1-2'], { io: fakeIo({ remote: null }), file, print: (l) => out.push(l) }), 1);
  assert.match(parseStarted(['/x/app']).error, /^usage:/);
  assert.match(parseStarted(['/x/app', 'nope']).error, /is not a row id/);
  assert.match(parseStarted(['/x/app', 'R-A-1', '--worktree']).error, /--worktree needs a folder/);
  assert.ok(existsSync(file));
});

test('ready: --allow-no-checks is passed to merge-pr\'s decision as merge-pr takes it', async () => {
  const prs = [{ number: 1, head: sha('1'), title: 'a repository with no checks', checks: [STAMP], pass: true }];
  const without = await ready({ ...world({ prs }) });
  assert.match(without.notYet[0].why, /no checks have run/);
  const w = world({ prs });
  const allowed = await ready({ root: w.root, io: w.io, allowNoChecks: true });
  assert.deepEqual(allowed.merge.map((p) => p.number), [1]);
  // A repository with workflow files is not one with no checks at all: refused, as merge-pr refuses it.
  const wf = world({ prs, settings: { baseWorkflows: ['ci.yml'] } });
  const refused = await ready({ root: wf.root, io: wf.io, allowNoChecks: true });
  assert.match(refused.notYet[0].why, /--allow-no-checks is only for a repository with no checks at all/);
  const out = [];
  assert.equal(await main([w.root, '--allow-no-checks', '--json'], { io: w.io, print: (l) => out.push(l) , stuckFile: NO_STUCK }), 0);
  assert.deepEqual(JSON.parse(out.join('\n')).merge.map((p) => p.number), [1]);
});

test('ready: a pass on a Tier 1 pull request from the reviewer, not an audit, is not ready', async () => {
  const w = world({ prs: [{ number: 9, head: sha('9'), title: 'tier one', labels: ['tier-1'], pass: true }] });
  const r = await ready({ root: w.root, io: w.io });
  assert.deepEqual(r.merge, []);
  assert.match(r.notYet[0].why, /Tier 1/);
});

test('ready: GitHub down still gives the rows, and says GitHub is not reachable', async () => {
  const { root } = world();
  const r = await ready({ root, io: fakeIo({ ghDown: true }) });
  assert.equal(r.github.reachable, false);
  assert.match(r.github.why, /error connecting/);
  assert.deepEqual(ids(r.start), ['R-A', 'R-B']);
  assert.equal(r.prsKnown, false);
  const text = render(r).join('\n');
  assert.match(text, /READY TO MERGE\n {2}GitHub not reachable \(/);
  assert.match(text, /may already be in progress/);
});

test('ready: no GitHub remote, a bad row file, and no Blueprint are said plainly', async () => {
  const { root } = world();
  writeFileSync(join(root, 'docs/blueprint/rows/R-BAD.yaml'), 'id: "R-BAD"\n  bad: [\n');
  const r = await ready({ root, io: fakeIo({ remote: null }) });
  assert.match(r.github.why, /no GitHub origin remote/);
  assert.equal(r.rowProblems.length, 1);
  const none = await ready({ root: tempCheckout(), io: fakeIo({ ghDown: true }) });
  assert.equal(none.blueprint, false);
  assert.match(render(none).join('\n'), /No Blueprint here/);
});

test('main: --json prints the report; a missing path or unknown flag is refused', async () => {
  const { root, io } = world();
  const out = [];
  assert.equal(await main([root, '--json'], { io, print: (l) => out.push(l) , stuckFile: NO_STUCK }), 0);
  assert.deepEqual(JSON.parse(out.join('\n')).merge.map((p) => p.number), [1]);
  const err = [];
  assert.equal(await main([], { io, print: (l) => err.push(l) , stuckFile: NO_STUCK }), 1);
  assert.equal(await main([root, '--go'], { io, print: (l) => err.push(l) , stuckFile: NO_STUCK }), 1);
  assert.equal(await main(['/nonexistent/sample'], { io, print: (l) => err.push(l) , stuckFile: NO_STUCK }), 1);
  assert.match(err.join('\n'), /usage:/);
});

test('main: with a record file it adds one dated top-card line; a line it cannot write is said, and the run still succeeds', async () => {
  const { root, io } = world();
  const wrote = [];
  assert.equal(await main([root], { io, print: () => {}, stuckFile: NO_STUCK, recordFile: '/x/ready-top.jsonl', append: (f, l) => wrote.push([f, JSON.parse(l)]) }), 0);
  assert.equal(wrote.length, 1);
  assert.equal(wrote[0][0], '/x/ready-top.jsonl');
  assert.equal(wrote[0][1].repo, REPO);
  assert.ok('top' in wrote[0][1] && Array.isArray(wrote[0][1].start) && Array.isArray(wrote[0][1].inProgress));
  assert.ok(!('ready' in wrote[0][1]), 'the whole ready list was read only by the retired top-card figure');
  const warned = [];
  assert.equal(await main([root], { io, print: () => {}, warn: (l) => warned.push(l), stuckFile: NO_STUCK, recordFile: '/x/r.jsonl', append: () => { throw new Error('disk full'); } }), 0);
  assert.match(warned.join('\n'), /the day's record line could not be written to \/x\/r\.jsonl \(disk full\)/);
  // No record file (every other caller): nothing is written.
  assert.equal(await main([root], { io, print: () => {}, stuckFile: NO_STUCK, append: () => { throw new Error('must not write'); } }), 0);
});

test('R-RT-1: at session start the ready list shows the review timer\'s stuck work, when the timer has written it', async () => {
  const { root, io } = world();
  const dir = tempCheckout({});
  const file = join(dir, 'stuck.json');
  // No file: no section.
  assert.ok(!render(await ready({ root, io, stuckFile: file })).join('\n').includes('STUCK (from the review timer)'));
  const now = io.now();
  const since = new Date(now.getTime() - 90 * 60_000).toISOString();
  writeFileSync(file, JSON.stringify({ updated: now.toISOString(), items: [
    { repo: REPO, pr: 12, title: 'Adds export', head: sha('c'), kind: 'unreviewed', since, stuck: true, reason: KINDS.unreviewed.reason },
    { repo: REPO, pr: 13, title: 'Just opened', head: sha('d'), kind: 'unreviewed', since: now.toISOString(), stuck: false, reason: KINDS.unreviewed.reason },
  ] }));
  const text = render(await ready({ root, io, stuckFile: file })).join('\n');
  assert.match(text, /\nSTUCK \(from the review timer\)\n {2}1 pull request\(s\) stuck:\n {2}- acme\/app#12 "Adds export": open more than 1 hour with no bob\/review result \(for 90 minutes\)\./);
  assert.ok(!text.includes('#13'), 'not stuck yet');
  // Through main, which reads the file it is given (by default ~/.bob/review/stuck.json).
  const out = [];
  assert.equal(await main([root], { io, print: (l) => out.push(l), stuckFile: file }), 0);
  assert.ok(out.includes('STUCK (from the review timer)'), out.join('\n'));
  writeFileSync(file, 'not json');
  assert.match(render(await ready({ root, io, stuckFile: file })).join('\n'), /STUCK \(from the review timer\)\n {2}The stuck list could not be read/);
});

// ---------- how to run the ready rows (Rule 35, "Shape the work", D-061) ----------
// The rule throughout: what is not known is never assumed safe; it is said, and nothing is offered beside it.

const work = (prs = [], worktrees = []) => ({ count: prs.length + worktrees.length, prs, worktrees, why: null });

test('runPlan: no fixed count: every ready row sharing no file with running work or the others starts, however many are running', () => {
  const rows = [
    ...[1, 2, 3, 4, 5, 6].map((n) => R(`R-${n}`, { files: n === 2 ? ['src/f2.mjs', 'docs'] : [`src/f${n}.mjs`] })),
    R('R-X', { files: ['docs/page.md'] }), R('R-Y', { files: ['src/c.mjs'] }), R('R-RUN', { files: ['src/c.mjs'] }),
  ];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const start = ['R-1', 'R-2', 'R-X', 'R-3', 'R-Y', 'R-4', 'R-5', 'R-6'].map((id) => ({ id }));
  // Four pull requests already open: more than the old cap of 3, and it holds nothing back.
  const running = work([9, 10, 11, 12].map((number) => ({ number, rows: ['R-RUN'], changed: null })));
  const p = runPlan({ start, byId, work: running });
  // R-X sits in R-2's folder ("docs", no trailing slash needed); R-Y shares a file with the row already in a pull request.
  assert.deepEqual(p.sideBySide, ['R-1', 'R-2', 'R-3', 'R-4', 'R-5', 'R-6']);
  assert.deepEqual(p.start, ['R-1', 'R-2', 'R-3', 'R-4', 'R-5', 'R-6'], 'all six start: no slice to free slots');
  assert.deepEqual(p.clash, [{ id: 'R-X', file: 'docs/page.md', with: 'R-2' }, { id: 'R-Y', file: 'src/c.mjs', with: 'R-RUN' }]);
  assert.equal(p.busyMachine, null);
  assert.ok(!('cap' in p) && !('free' in p) && !('hold' in p));
  const text = planLines(p, running).join('\n');
  assert.match(text, /how to run: Can run side by side now: R-1, R-2, R-3, R-4, R-5, R-6 \(no shared files\); running: 4 \(#9, #10, #11, #12\); start: R-1, R-2, R-3, R-4, R-5, R-6/);
  assert.match(text, /not side by side: R-X shares docs\/page\.md with R-2/);
  assert.doesNotMatch(text, /cap|slot|until one merges/);
  assert.equal(sharesFile('docs', 'docs-old/x'), false);
  assert.equal(sharesFile('docs/', 'docs/x'), true);
});

test('runPlan: a row with no files: starts only alone, and never holds back the rows behind it that list theirs', () => {
  const byId = new Map([R('R-1'), R('R-2', { files: ['a.mjs'] }), R('R-3'), R('R-4', { files: ['b.mjs'] }), R('R-RUN', { files: ['z.mjs'] })].map((r) => [r.id, r]));
  const start = [{ id: 'R-1' }, { id: 'R-2' }, { id: 'R-3' }, { id: 'R-4' }];
  // The top row lists no files: the rows behind it that do still start, with nothing running or with something running.
  for (const running of [work(), work([{ number: 4, rows: ['R-RUN'], changed: null }])]) {
    const p = runPlan({ start, byId, work: running });
    assert.deepEqual([p.start, p.alone], [['R-2', 'R-4'], ['R-1', 'R-3']]);
    const text = planLines(p, running).join('\n');
    assert.match(text, /how to run: Can run side by side now: R-2, R-4 \(no shared files\); running: \d.*; start: R-2, R-4/);
    // The top row waits only for its files list: its own line, the row named first, an instruction to act on now.
    assert.equal(p.topAlone, 'R-1');
    assert.match(text, /\n {2}R-1 is the top row and is waiting only because it has no files list: write its files: list now \(Rule 34\), then it starts side by side\n {2}runs alone: R-3: add a files list to run it side by side/);
  }
  // A no-files row that is not on top gets no such line: only the "runs alone" one.
  const lower = runPlan({ start: [{ id: 'R-2' }, { id: 'R-1' }], byId, work: work() });
  assert.equal(lower.topAlone, null);
  const lowerText = planLines(lower, work()).join('\n');
  assert.doesNotMatch(lowerText, /is the top row/);
  assert.match(lowerText, /runs alone: R-1: add a files list to run it side by side/);
  // Only rows with no files, nothing running: the top one starts, alone.
  const only = [{ id: 'R-1' }, { id: 'R-3' }];
  const idle = runPlan({ start: only, byId, work: work() });
  assert.deepEqual(idle.start, ['R-1']);
  const quiet = planLines(idle, work()).join('\n');
  assert.match(quiet, /how to run: R-1: files not listed — runs alone; running: 0; start: R-1/);
  assert.match(quiet, /runs alone: R-3: add a files list to run it side by side/);
  assert.doesNotMatch(quiet, /is the top row/, 'it starts, so it is not waiting');
  // Something running, even with its files listed: it waits, and its line says what to do now.
  const busy = work([{ number: 4, rows: ['R-RUN'], changed: null }]);
  const p = runPlan({ start: only, byId, work: busy });
  assert.deepEqual(p.start, []);
  const waits = planLines(p, busy).join('\n');
  assert.match(waits, /how to run: R-1: files not listed — runs alone; running: 1 \(#4\); start: nothing until running work finishes \(R-1 runs alone\)/);
  assert.match(waits, /\n {2}R-1 is the top row and is waiting only because it has no files list: write its files: list now \(Rule 34\), then it starts side by side\n {2}runs alone: R-3: add a files list to run it side by side/);
  // Beside running work whose files are not known, the files list is not the only thing it waits on: no such line.
  const blocked = work([{ number: 5, rows: [], changed: [] }]);
  const notOnly = planLines(runPlan({ start: only, byId, work: blocked }), blocked).join('\n');
  assert.doesNotMatch(notOnly, /is the top row/);
  assert.match(notOnly, /runs alone: R-1, R-3: add a files list to run it side by side/);
});

test('runPlan: running work is unknown, and blocks side-by-side starts, only with no row files and no changed file that can be read', () => {
  const byId = new Map([R('R-1', { files: ['a'] }), R('R-2', { files: ['b'] }), R('R-OLD'), R('R-LISTED', { files: ['q'] })].map((r) => [r.id, r]));
  const start = [{ id: 'R-1' }, { id: 'R-2' }];
  for (const [running, named] of [
    // A pull request whose row lists no files, with its changed files unread.
    [work([{ number: 5, rows: ['R-OLD'], changed: null }]), '#5 \\(R-OLD\\): its row lists no files and its changed files could not be read'],
    // One that names no row and has changed nothing yet; a helper worktree in the same state.
    [work([{ number: 6, rows: [], changed: [] }]), '#6: it names no row and it has changed nothing yet'],
    [work([], [{ branch: 'wt-x', path: '/w/x', rows: ['R-OLD'], changed: [] }]), 'worktree wt-x \\(R-OLD\\): its row lists no files and it has changed nothing yet'],
    // A worktree git could not read at all is unknown whatever its row lists.
    [work([], [{ branch: 'wt-b', path: '/w/b', rows: ['R-LISTED'], reason: 'git could not read it', changed: null, unreadable: true }]), 'worktree wt-b \\(R-LISTED\\): git could not read it'],
    [{ ...work(), why: 'worktrees not read: boom' }, 'helper worktrees \\(they could not be read\\)'],
  ]) {
    const p = runPlan({ start, byId, work: running });
    assert.deepEqual(p.start, [], named);
    assert.match(planLines(p, running).join('\n'), new RegExp(`how to run: can't show these share nothing: ${named}; running: .*; start: nothing beside it until it changes a file, lists its files, or finishes`));
  }
  // A row a worktree is already building is never offered, even if the rest were safe.
  const p = runPlan({ start, byId, work: work([], [{ branch: 'wt-1', path: '/w/1', rows: ['R-1'], changed: ['a'] }]) });
  assert.ok(!p.sideBySide.includes('R-1') && !p.start.includes('R-1'));
  assert.deepEqual(p.start, ['R-2']);
});

test('runPlan: running work\'s file set is its row files plus what it has changed so far; a set from changes is said to be able to grow', () => {
  const byId = new Map([R('R-1', { files: ['a'] }), R('R-2', { files: ['src/x.mjs'] }), R('R-3', { files: ['lib'] }), R('R-4', { files: ['extra.mjs'] }), R('R-OLD'), R('R-RUN', { files: ['r'] })].map((r) => [r.id, r]));
  const start = [{ id: 'R-1' }, { id: 'R-2' }, { id: 'R-3' }, { id: 'R-4' }];
  const running = work(
    // #7 names no row: known by its changed files. #8's row lists files, and it has also changed one more.
    [{ number: 7, rows: [], changed: ['src/x.mjs'] }, { number: 8, rows: ['R-RUN'], changed: ['r', 'extra.mjs'] }],
    // A helper worktree with no pull request, whose row lists no files: known by what it has changed so far.
    [{ branch: 'wt-y', path: '/w/y', rows: ['R-OLD'], reason: null, changed: ['lib/y.mjs'] }],
  );
  const p = runPlan({ start, byId, work: running });
  assert.deepEqual(p.unknown, []);
  assert.deepEqual(p.start, ['R-1'], 'the old rule blocked every start beside such a worktree');
  assert.deepEqual(p.clash, [{ id: 'R-2', file: 'src/x.mjs', with: '#7' }, { id: 'R-3', file: 'lib', with: 'worktree wt-y' }, { id: 'R-4', file: 'extra.mjs', with: '#8' }]);
  // Only the sets that rest on changes so far can grow; #8's row lists its files.
  assert.deepEqual(p.grows, ['#7', 'worktree wt-y']);
  const text = planLines(p, running).join('\n');
  assert.match(text, /how to run: Can run side by side now: R-1 \(no shared files\); running: 3 \(#7, #8, worktree wt-y\); start: R-1/);
  assert.match(text, /\(file set taken from changes so far: #7, worktree wt-y; it can grow, and a collision then shows as a merge conflict\)/);
  // A row with files listed and its changes unread is known by its row, as before; nothing is said to grow.
  const listed = runPlan({ start, byId, work: work([{ number: 8, rows: ['R-RUN'], changed: null }]) });
  assert.deepEqual([listed.unknown, listed.grows, listed.start], [[], [], ['R-1', 'R-2', 'R-3', 'R-4']]);
});

test('a busy machine (load above 1 per core) warns with the numbers and still starts every row: load never empties or shortens the start list', async () => {
  const os = (load, cores) => ({ loadavg: () => [load, 1, 1], cpus: () => Array.from({ length: cores }, () => ({})) });
  assert.deepEqual(machineLoad(os(9.456, 8)), { load: 9.46, cores: 8, over: true });
  assert.deepEqual(machineLoad(os(8, 8)), { load: 8, cores: 8, over: false }, 'exactly 1 per core is not over');
  assert.equal(machineLoad(os(2, 8)).over, false);
  // Where load can't be read (Windows gives 0s), or the read throws, nothing is said.
  assert.equal(machineLoad(os(0, 8)), null);
  assert.equal(machineLoad({ loadavg: () => { throw new Error('no'); }, cpus: () => [] }), null);
  assert.equal(machineLoad({ loadavg: () => [3], cpus: () => [] }), null);
  const byId = new Map([R('R-1', { files: ['a'] }), R('R-2', { files: ['b'] })].map((r) => [r.id, r]));
  const start = [{ id: 'R-1' }, { id: 'R-2' }];
  // Busy: warns and still starts. One helper's test run alone puts a Mac here, so a hold would be a cap of about one.
  const warned = runPlan({ start, byId, work: work(), load: machineLoad(os(9.5, 8)) });
  assert.deepEqual(warned.start, ['R-1', 'R-2']);
  assert.deepEqual(warned.busyMachine, { load: 9.5, cores: 8 });
  const lines = planLines(warned, work());
  assert.equal(lines[0], '  how to run: Can run side by side now: R-1, R-2 (no shared files); running: 0; start: R-1, R-2');
  assert.equal(lines[1], '  busy machine: load 9.5 on 8 cores; heavy test runs started now will be slow, so stagger them');
  assert.doesNotMatch(lines.join('\n'), /hold new starts|overloaded/);
  // At or under the core count, or not readable: nothing is printed, and the start list is the same.
  for (const load of [null, machineLoad(os(0, 8)), machineLoad(os(7.9, 8)), machineLoad(os(8, 8))]) {
    const p = runPlan({ start, byId, work: work(), load });
    assert.deepEqual([p.start, p.busyMachine], [['R-1', 'R-2'], null]);
    assert.doesNotMatch(planLines(p, work()).join('\n'), /busy machine/);
  }
  // Through ready() and main(): the machine is read only when an os is given (the command line gives node's).
  const { root, io } = runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'] });
  assert.deepEqual((await ready({ root, io })).plan.start, ['R-A', 'R-B']);
  const busy = await ready({ root, io, load: machineLoad(os(20, 8)) });
  assert.deepEqual(busy.plan.start, ['R-A', 'R-B']);
  assert.deepEqual(JSON.parse(topRecordLine(busy, io.now())).start, ['R-A', 'R-B'], 'a busy look records the same rows to start');
  const out = [];
  assert.equal(await main([root], { io, print: (l) => out.push(l), stuckFile: NO_STUCK, os: os(20, 8) }), 0);
  assert.match(out.join('\n'), /start: R-A, R-B\n {2}busy machine: load 20 on 8 cores; heavy test runs started now will be slow, so stagger them/);
  const calm = [];
  assert.equal(await main([root], { io, print: (l) => calm.push(l), stuckFile: NO_STUCK }), 0);
  assert.match(calm.join('\n'), /start: R-A, R-B/);
  assert.doesNotMatch(calm.join('\n'), /busy machine/);
});

test('finish first: open pull requests to review or merge are a line above the start line, never a block on it', async () => {
  const byId = new Map([R('R-1', { files: ['a'] })].map((r) => [r.id, r]));
  const p = runPlan({ start: [{ id: 'R-1' }], byId, work: work([{ number: 1, rows: [], changed: ['z'] }, { number: 4, rows: [], changed: ['y'] }]) });
  const lines = planLines(p, null, { merge: [1], review: [4] });
  assert.equal(lines[0], '  finish first: merge #1; review #4 (do these first; the starts below still stand)');
  assert.doesNotMatch(lines[0], /before starting more/, 'it must not read as a hold');
  assert.match(lines[1], /^ {2}how to run: .*start: R-1$/);
  assert.deepEqual(p.start, ['R-1']);
  assert.ok(!planLines(p, null, { merge: [], review: [] }).join('\n').includes('finish first'));
  // From the report: #1 is ready to merge, #4 has green checks and no review yet.
  const { root, io } = world();
  const r = await ready({ root, io });
  // #1 is ready to merge; #4 was never reviewed and #5's pass is from someone not trusted, so both wait for a review.
  // Checks still running (#2), a draft (#3), the owner's yes (#6) and the rest are not a review away: not on the line.
  assert.deepEqual(r.finishFirst, { merge: [1], ticks: [], review: [4, 5] });
  const text = render(r).join('\n');
  assert.match(text, /READY TO START\n {2}1\. R-A .*\n {2}finish first: merge #1; review #4, #5 \(do these first; the starts below still stand\)\n {2}how to run: /);
  // With GitHub not read there is nothing to name, and no line.
  assert.ok(!render(await ready({ root, io: fakeIo({ ghDown: true }) })).join('\n').includes('finish first'));
});

test('runPlan: with the open pull requests not read nothing is offered', () => {
  const byId = new Map([R('R-1', { files: ['a'] }), R('R-2', { files: ['b'] })].map((r) => [r.id, r]));
  const unknown = runPlan({ start: [{ id: 'R-1' }, { id: 'R-2' }], byId, work: null });
  assert.deepEqual(unknown.start, []);
  assert.match(planLines(unknown).join('\n'), /running: not known \(open pull requests not read\); start: nothing until the open pull requests can be read/);
});

test('rowFromBranch: a row id in a branch name, only when that row exists', () => {
  const ids = new Set(['R-BP-7', 'R-A-1']);
  assert.equal(rowFromBranch('bob/r-bp-7-pillar-nuances', ids), 'R-BP-7');
  assert.equal(rowFromBranch('card-R-A-1', ids), 'R-A-1');
  assert.equal(rowFromBranch('bob/r-bp-9-x', ids), null);
  assert.equal(rowFromBranch(null, ids), null);
});

test('finish first: an open roadmap tick with green checks is "merge #N (tick)", never "review"; a tick-named branch that is not one waits for a review', async () => {
  const { root, io } = world({ prs: [
    { number: 1, head: sha('1'), title: 'passed and routine', pass: true },
    // The tick merge-pr makes: the repository's own bob/tick-… branch, changing only the row file. No review on it.
    { number: 10, head: sha('a'), title: 'Tick R-A', branch: 'bob/tick-R-A-1', headOwner: 'acme', body: 'No row: roadmap tick for #1', files: [{ status: 'modified', filename: 'docs/blueprint/rows/R-A.yaml' }] },
    // A branch with the tick's name from somewhere else: merge-pr refuses it as a tick, so it is judged as any other.
    { number: 11, head: sha('b'), title: 'Not a tick', branch: 'bob/tick-R-B-2' },
  ] });
  const r = await ready({ root, io });
  assert.deepEqual(r.merge.map((x) => [x.number, x.tick === true]).sort((a, b) => a[0] - b[0]), [[1, false], [10, true]]);
  assert.deepEqual(r.notYet.map((x) => [x.number, x.needsReview === true, x.tick === true]), [[11, true, false]]);
  assert.deepEqual(r.finishFirst, { merge: [1, 10], ticks: [10], review: [11] });
  const text = render(r).join('\n');
  assert.match(text, /finish first: merge #1, #10 \(tick\); review #11 \(do these first; the starts below still stand\)/);
  assert.match(text, /#10 Tick R-A \(roadmap tick: merge-pr\.mjs --tick, no review needed\)/);
  assert.doesNotMatch(text, /review [^(]*#10/);
});

test('runPlan: a running row whose files: list holds a pattern keeps its plain paths, and the pattern holds the folder it can reach', () => {
  assert.deepEqual(runningClaimOf(R('R-X', { files: ['src/a.mjs', 'lib/*.mjs', 'docs/guide/ch*.md', '*.json'] })), { paths: ['src/a.mjs'], folders: ['lib', 'docs/guide', ''] });
  assert.deepEqual(runningClaimOf(R('R-X', { files: ['src/a.mjs'] })), { paths: ['src/a.mjs'], folders: [] });
  const rows = [
    R('R-RUN', { files: ['src/a.mjs', 'lib/*.mjs'] }),
    R('R-A', { files: ['src/a.mjs'] }), // shares the running row's plain path
    R('R-L', { files: ['lib/x.mjs'] }), // inside the folder its pattern reaches
    R('R-D', { files: ['lib/deep/y.txt'] }), // also under lib: held, though *.mjs would not match it (more, never less)
    R('R-F', { files: ['docs/free.md'] }), // shares nothing
  ];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const start = ['R-A', 'R-L', 'R-D', 'R-F'].map((id) => ({ id }));
  // The running pull request has changed one file so far: before, that alone made it "known" and its list was dropped,
  // so R-A and R-L started beside it.
  const p = runPlan({ start, byId, work: work([{ number: 7, rows: ['R-RUN'], changed: ['test/t.mjs'] }]) });
  assert.deepEqual(p.unknown, []);
  assert.deepEqual(p.grows, [], 'its row lists files, so its set does not rest on its changes alone');
  assert.deepEqual(p.start, ['R-F']);
  assert.deepEqual(p.clash.map((c) => [c.id, c.file, c.with]), [['R-A', 'src/a.mjs', 'R-RUN'], ['R-L', 'lib/x.mjs', 'R-RUN'], ['R-D', 'lib/deep/y.txt', 'R-RUN']]);
  // With its changes unread it is still known by its list, patterns included.
  assert.deepEqual(runPlan({ start, byId, work: work([{ number: 7, rows: ['R-RUN'], changed: null }]) }).start, ['R-F']);
  // A pattern that fixes no folder can reach any file: nothing starts beside it, and each row says why.
  const any = new Map([...byId, ['R-RUN', R('R-RUN', { files: ['*.md'] })]]);
  const q = runPlan({ start, byId: any, work: work([{ number: 7, rows: ['R-RUN'], changed: [] }]) });
  assert.deepEqual(q.start, []);
  assert.deepEqual(q.clash.map((c) => c.id), ['R-A', 'R-L', 'R-D', 'R-F']);
  // A ready row with a pattern is unchanged: it still counts as listing no files and runs alone.
  assert.deepEqual(knownFilesOf(R('R-P', { files: ['src/*.mjs'] })), []);
});

// prFiles: { number: [path] }, a pull request's changed files on GitHub; diffs: { worktree: [path | { from, to }] }, a
// worktree's commits against origin/main ({ from, to }: a committed rename). One with no entry can't be read, as when GitHub or git fails.
// How git prints a path without -z: as is, or in quotes with each non-ASCII byte as a backslash and three octal digits.
const gitQuoted = (p) => (/^[\x20-\x7e]*$/.test(p) && !/["\\]/.test(p) ? p : `"${[...Buffer.from(p, 'utf8')].map((b) => (b > 0x7e || b < 0x20 ? `\\${b.toString(8).padStart(3, '0')}` : b === 0x22 || b === 0x5c ? `\\${String.fromCharCode(b)}` : String.fromCharCode(b))).join('')}"`);

function runningWorld(rowFiles, { worktrees: names = [], states = {}, logs = {}, prs = [], landed = [], landedDown = false, heads = {}, ancestors = {}, prFiles = {}, diffs = {} } = {}) {
  const files = {};
  for (const [id, f] of Object.entries(rowFiles)) files[`docs/blueprint/rows/${id}.yaml`] = row(id, { value: '5', size: 'S' }).replace('receipts: []', `${f ? `files: [${f.join(', ')}]\n` : ''}receipts: []`);
  const root = tempCheckout(files);
  const wt = (name) => join(root, '.claude', 'worktrees', name);
  for (const n of names) mkdirSync(wt(n), { recursive: true });
  const list = [`worktree ${root}\nHEAD ${'1'.repeat(40)}\nbranch refs/heads/main\n`, ...names.map((n) => `worktree ${wt(n)}\nHEAD ${'2'.repeat(40)}\nbranch refs/heads/${n}\n`)].join('\n');
  const io = fakeIo({ worktrees: list, wtState: Object.fromEntries(Object.entries(states).map(([n, s]) => [wt(n), s])) });
  const plainGit = io.git;
  io.git = async (args) => {
    const n = names.find((x) => args[1] === wt(x));
    if (n && args[2] === 'log') return logs[n] === undefined ? { code: 1, stdout: '', stderr: 'no log' } : { code: 0, stdout: logs[n], stderr: '' };
    if (n && args[2] === 'rev-parse') return heads[n] ? { code: 0, stdout: `${heads[n]}\n`, stderr: '' } : { code: 128, stdout: '', stderr: 'fatal' };
    // As git does: a committed rename ({ from, to }) prints only its new name unless --no-renames is given, then both;
    // without -z a path is one per line, and one with non-ASCII letters is quoted and escaped; with -z, NUL-ended, as is.
    if (n && args[2] === 'diff' && args.at(-1) === 'origin/main...HEAD') {
      if (!diffs[n]) return { code: 128, stdout: '', stderr: 'fatal: bad revision' };
      const both = args.includes('--no-renames');
      const z = args.includes('-z');
      return { code: 0, stdout: diffs[n].flatMap((f) => (typeof f === 'string' ? [f] : both ? [f.from, f.to] : [f.to])).map((f) => (z ? `${f}\0` : `${gitQuoted(f)}\n`)).join(''), stderr: '' };
    }
    // `status --porcelain -z`, made from the plain fixture text: "XY path" NUL-ended, a rename as "XY new" then "old".
    if (n && args[2] === 'status' && args.includes('-z')) {
      const plain = await plainGit(args.filter((a) => a !== '-z'));
      if (plain.code !== 0) return plain;
      const unq = (p) => p.replace(/^"(.*)"$/, '$1');
      return { ...plain, stdout: plain.stdout.split('\n').filter((l) => l.trim()).map((l) => { const [a, b] = l.slice(3).split(' -> '); return b ? `${l.slice(0, 3)}${unq(b)}\0${unq(a)}\0` : `${l.slice(0, 3)}${unq(a)}\0`; }).join('') };
    }
    if (n && args[2] === 'merge-base') return (ancestors[n] ?? []).includes(args[5]) ? { code: 0, stdout: '', stderr: '' } : { code: 1, stdout: '', stderr: '' };
    return plainGit(args);
  };
  const plainGh = io.gh;
  io.gh = async (args) => {
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('all')) return landedDown ? { code: 1, stdout: '', stderr: 'gh: network down' } : { code: 0, stdout: JSON.stringify(landed.filter((p) => p.headRefName === args[args.indexOf('--head') + 1])), stderr: '' };
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('number,body,author')) return { code: 0, stdout: JSON.stringify(prs.map((p) => ({ number: p.number, body: p.body, author: { login: 'sample-owner' } }))), stderr: '' };
    if (args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(prs.map((p) => ({ number: p.number, headRefOid: 'a'.repeat(40), headRefName: p.branch, baseRefName: 'main', isDraft: true, title: 't', statusCheckRollup: [] }))), stderr: '' };
    const filesOfPr = args[0] === 'api' ? /\/pulls\/(\d+)\/files/.exec(args.join(' ')) : null;
    if (filesOfPr) return prFiles[filesOfPr[1]] ? { code: 0, stdout: prFiles[filesOfPr[1]].map((f) => `${JSON.stringify({ status: 'modified', filename: f })}\n`).join(''), stderr: '' } : { code: 1, stdout: '', stderr: 'gh: not found' };
    if (args[0] === 'api' && String(args[1]).startsWith('repos/')) return { code: 0, stdout: JSON.stringify({ default_branch: 'main' }), stderr: '' };
    return plainGh(args);
  };
  return { root, io };
}

test('ready: running work is the open pull requests but roadmap ticks, plus helper worktrees with work not yet in one, each with the files it has changed so far', async () => {
  const { root, io } = runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/x.mjs'], 'R-D': ['src/d.mjs'], 'R-W-2': null, 'R-C': ['src/c.mjs'] }, {
    worktrees: ['bob/r-w-2-work', 'wt-clean', 'wt-in-pr', 'wt-logged'],
    states: { 'bob/r-w-2-work': { status: ' M src/x.mjs\n?? notes/\nR  old.mjs -> new.mjs\n' }, 'wt-in-pr': { ahead: 1 }, 'wt-logged': { ahead: 2 } },
    logs: { 'wt-logged': 'Builds C\n\nRow: R-C\n' },
    diffs: { 'bob/r-w-2-work': ['lib/w.mjs'] },
    prs: [{ number: 7, branch: 'wt-in-pr', body: 'Row: R-OTHER' }, { number: 8, branch: 'bob/tick-R-X-6', body: 'No row: tick' }],
    prFiles: { 7: ['src/p.mjs'] },
  });
  const r = await ready({ root, io });
  assert.equal(r.github.reachable, true, r.github.why);
  // #7 counts (#8 is a roadmap tick), with its changed files from GitHub; the worktree with uncommitted work is R-W-2's
  // by its branch name, with its commits against main and its uncommitted changes from git; the one with unpushed
  // commits is R-C's by their Row: line (git could not read its changes here); the clean one is not running.
  assert.deepEqual(r.running.prs, [{ number: 7, rows: ['R-OTHER'], changed: ['src/p.mjs'] }]);
  assert.deepEqual(r.running.worktrees.map((w) => [w.branch, w.rows, w.changed]), [
    ['bob/r-w-2-work', ['R-W-2'], ['lib/w.mjs', 'src/x.mjs', 'notes/', 'new.mjs', 'old.mjs']],
    ['wt-logged', ['R-C'], null],
  ]);
  // The day's record line names the rows being built in worktrees, so the scorecard does not count them as idle.
  assert.deepEqual(JSON.parse(topRecordLine(r, io.now())).inProgress, ['R-W-2', 'R-C']);
  assert.equal(r.plan.running, 3);
  // Rows being built in a worktree are in progress, never ready to start.
  assert.deepEqual(r.start.map((x) => x.id), ['R-A', 'R-B', 'R-D']);
  assert.deepEqual(r.inWorktree.map((x) => [x.id, x.branch]), [['R-W-2', 'bob/r-w-2-work'], ['R-C', 'wt-logged']]);
  // Nothing is unknown: #7 and the R-W-2 worktree by what they changed, the R-C worktree by its row's files. So the
  // ready rows that share no file with them start beside them; R-B shares a file the worktree has changed.
  assert.deepEqual(r.plan.unknown, []);
  assert.deepEqual(r.plan.start, ['R-A', 'R-D']);
  assert.deepEqual(r.plan.clash, [{ id: 'R-B', file: 'src/x.mjs', with: 'worktree bob/r-w-2-work' }]);
  const text = render(r).join('\n');
  assert.match(text, /how to run: Can run side by side now: R-A, R-D \(no shared files\); running: 3 \(#7, worktree bob\/r-w-2-work, worktree wt-logged\); start: R-A, R-D\n/);
  assert.match(text, /not side by side: R-B shares src\/x\.mjs with worktree bob\/r-w-2-work/);
  assert.match(text, /\(file set taken from changes so far: #7, worktree bob\/r-w-2-work; it can grow, and a collision then shows as a merge conflict\)/);
  assert.match(text, /in progress: R-W-2 \(worktree bob\/r-w-2-work, no pull request yet\)/);
  assert.ok(!r.start.some((x) => x.id === 'R-W-2'));
  // `git status --porcelain -z`: NUL-ended, never quoted; a rename is the new path, then the old one as its own entry.
  assert.deepEqual(statusPaths(' M a.mjs\0?? with space.txt\0R  y\0x\0 M docs/café.md\0'), ['a.mjs', 'with space.txt', 'y', 'x', 'docs/café.md']);
  assert.deepEqual(statusPaths(''), []);
});

test('ready: a file a helper worktree has moved in a commit counts at its old path and its new one', async () => {
  // The worktree committed a rename of src/old.mjs to src/new.mjs. R-OLD lists the old path, R-NEW the new one.
  const { root, io } = runningWorld({ 'R-OLD': ['src/old.mjs'], 'R-NEW': ['src/new.mjs'], 'R-FREE': ['src/free.mjs'] }, {
    worktrees: ['wt-move'], states: { 'wt-move': { ahead: 1 } }, diffs: { 'wt-move': [{ from: 'src/old.mjs', to: 'src/new.mjs' }] },
  });
  const r = await ready({ root, io });
  assert.deepEqual(r.running.worktrees.map((w) => w.changed), [['src/old.mjs', 'src/new.mjs']]);
  // (The fake git, like the real one, prints only src/new.mjs unless it is asked with --no-renames.)
  // Neither row starts beside the helper that moved the file; the row touching neither path does.
  assert.deepEqual(r.plan.start, ['R-FREE']);
  assert.deepEqual(r.plan.clash.map((c) => [c.id, c.file, c.with]).sort(), [['R-NEW', 'src/new.mjs', 'worktree wt-move'], ['R-OLD', 'src/old.mjs', 'worktree wt-move']]);
});

test('ready: a changed file whose name has non-ASCII letters or a space matches the row that lists it', async () => {
  // One committed (docs/café.md), one uncommitted (notes/naïve plan.md). Without -z git would print them quoted and
  // escaped ("docs/caf\303\251.md"), matching no files: entry, and both rows would start beside the helper.
  assert.equal(gitQuoted('docs/café.md'), '"docs/caf\\303\\251.md"');
  const { root, io } = runningWorld({ 'R-CAFE': ['docs/café.md'], 'R-PLAN': ['notes/naïve plan.md'], 'R-FREE': ['src/free.mjs'] }, {
    worktrees: ['wt-names'], states: { 'wt-names': { ahead: 1, status: ' M "notes/naïve plan.md"\n' } }, diffs: { 'wt-names': ['docs/café.md'] },
  });
  const r = await ready({ root, io });
  assert.deepEqual(r.running.worktrees.map((w) => w.changed), [['docs/café.md', 'notes/naïve plan.md']]);
  assert.deepEqual(r.plan.start, ['R-FREE']);
  assert.deepEqual(r.plan.clash.map((c) => [c.id, c.file]).sort(), [['R-CAFE', 'docs/café.md'], ['R-PLAN', 'notes/naïve plan.md']]);
});

test('ready: running work with its files listed lets ready rows run beside it', async () => {
  const { root, io } = runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'], 'R-RUN': ['src/r.mjs'] }, {
    prs: [{ number: 7, branch: 'feat-7', body: 'Row: R-RUN' }],
  });
  const r = await ready({ root, io });
  assert.match(render(r).join('\n'), /how to run: Can run side by side now: R-A, R-B \(no shared files\); running: 1 \(#7\); start: R-A, R-B\n/);
});

test('ready: six ready rows with no shared file all start, beside four pull requests already open', async () => {
  const rows = { 'R-RUN': ['src/r.mjs'] };
  for (const n of [1, 2, 3, 4, 5, 6]) rows[`R-N${n}`] = [`src/n${n}.mjs`];
  const { root, io } = runningWorld(rows, { prs: [11, 12, 13, 14].map((number) => ({ number, branch: `feat-${number}`, body: 'Row: R-RUN' })) });
  const r = await ready({ root, io });
  assert.equal(r.plan.running, 4);
  assert.deepEqual([...r.plan.start].sort(), ['R-N1', 'R-N2', 'R-N3', 'R-N4', 'R-N5', 'R-N6']);
  assert.doesNotMatch(render(r).join('\n'), /cap|until one merges/);
});

test('ready: a helper worktree that is truly unknown still blocks every side-by-side start, and is named with why', async () => {
  // git cannot read it at all: unknown whatever the row its branch names lists.
  const broken = runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'], 'R-W-3': ['src/w.mjs'] }, {
    worktrees: ['bob/r-w-3-x'], states: { 'bob/r-w-3-x': { broken: true } },
  });
  const r = await ready(broken);
  assert.deepEqual(r.running.worktrees.map((w) => [w.branch, w.rows, w.reason, w.unreadable]), [['bob/r-w-3-x', ['R-W-3'], 'git could not read it', true]]);
  assert.equal(r.plan.running, 1);
  assert.deepEqual(r.plan.start, []);
  assert.deepEqual(r.inWorktree.map((x) => x.id), ['R-W-3']); // the row it is building, from its branch name, is never offered
  assert.match(render(r).join('\n'), /how to run: can't show these share nothing: worktree bob\/r-w-3-x \(R-W-3\): git could not read it; running: 1 \(worktree bob\/r-w-3-x \(git could not read it\)\); start: nothing beside it until it changes a file, lists its files, or finishes/);
  // No row, and its commits against main can't be read: nothing says what it touches.
  const noDiff = await ready(runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'] }, { worktrees: ['wt-new'], states: { 'wt-new': { ahead: 1 } } }));
  assert.deepEqual(noDiff.plan.start, []);
  assert.deepEqual(noDiff.plan.unknown, ['worktree wt-new: it names no row and its commits could not be read']);
  // Its row lists files, its commits against main can't be read, but git status named an uncommitted file outside the
  // row's list: that file is held too (it used to be thrown away with the failed read), and the failed read is named.
  const partial = await ready(runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'], 'R-W-3': ['src/w.mjs'] }, {
    worktrees: ['bob/r-w-3-x'], states: { 'bob/r-w-3-x': { status: ' M src/b.mjs\n?? notes.md\n', ahead: 1 } },
  }));
  assert.deepEqual(partial.running.worktrees.map((w) => [w.changed, w.uncommitted]), [[null, ['src/b.mjs', 'notes.md']]]);
  assert.deepEqual([partial.plan.unknown, partial.plan.partial, partial.plan.start], [[], ['worktree bob/r-w-3-x'], ['R-A']]);
  assert.deepEqual(partial.plan.clash, [{ id: 'R-B', file: 'src/b.mjs', with: 'worktree bob/r-w-3-x' }]);
  const partialText = render(partial).join('\n');
  assert.match(partialText, /not side by side: R-B shares src\/b\.mjs with worktree bob\/r-w-3-x/);
  assert.match(partialText, /\(commits not read: worktree bob\/r-w-3-x: git could not compare it with the default branch, so only its row's files and its uncommitted changes are held; a file it has committed outside them is not seen\)/);
  // With both reads good nothing is said, and the entry carries no uncommitted list.
  const whole = await ready(runningWorld({ 'R-A': ['src/a.mjs'], 'R-W-3': ['src/w.mjs'] }, { worktrees: ['bob/r-w-3-x'], states: { 'bob/r-w-3-x': { status: ' M src/w.mjs\n' } }, diffs: { 'bob/r-w-3-x': [] } }));
  assert.ok(!('uncommitted' in whole.running.worktrees[0]));
  assert.deepEqual(whole.plan.partial, []);
  assert.doesNotMatch(render(whole).join('\n'), /commits not read/);
  // No row, unpushed commits that change no file against main: nothing changed yet.
  const empty = await ready(runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'] }, { worktrees: ['wt-new'], states: { 'wt-new': { ahead: 1 } }, diffs: { 'wt-new': [] } }));
  assert.deepEqual(empty.plan.start, []);
  assert.deepEqual(empty.plan.unknown, ['worktree wt-new: it names no row and it has changed nothing yet']);
  // The same worktree once it has changed a file: known, and the ready rows start beside it.
  const known = await ready(runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'] }, { worktrees: ['wt-new'], states: { 'wt-new': { ahead: 1 } }, diffs: { 'wt-new': ['src/other.mjs'] } }));
  assert.deepEqual(known.plan.start, ['R-A', 'R-B']);
});

test('knownFilesOf: a pattern is not a path, so a ready row listing one counts as listing no files; a running row\'s pattern holds its folder', () => {
  assert.deepEqual(knownFilesOf({ files: ['src/*.mjs', 'docs'] }), []);
  assert.deepEqual(knownFilesOf({ files: ['src/a.mjs', 'docs/'] }), ['src/a.mjs', 'docs/']);
  const byId = new Map([R('R-1', { files: ['src/a.mjs'] }), R('R-RUN', { files: ['src/*.mjs'] })].map((x) => [x.id, x]));
  // Running work whose row lists only a pattern is known by the folder the pattern reaches, its changes read or not:
  // a ready row with a file in that folder is not started beside it (it was, once the running work had changed a file).
  for (const changed of [null, [], ['src/b.mjs'], ['test/t.mjs']]) {
    const p = runPlan({ start: [{ id: 'R-1' }], byId, work: work([{ number: 4, rows: ['R-RUN'], changed }]) });
    assert.deepEqual([p.unknown, p.start, p.grows, p.clash.map((c) => [c.id, c.with])], [[], [], [], [['R-1', 'R-RUN']]], JSON.stringify(changed));
  }
});

test('ready: a leftover worktree counts as landed only when provable: merged, HEAD within its head commit, nothing uncommitted', async () => {
  const S = (c) => c.repeat(40);
  const rows = { 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'], 'R-W-4': ['src/w.mjs'], 'R-W-5': ['src/v.mjs'] };
  const names = ['wt-landed', 'wt-dirty', 'bob/r-w-4-more', 'wt-closed', 'bob/r-w-5-rework', 'wt-nosha'];
  const opts = {
    worktrees: names,
    states: {
      'wt-landed': { ahead: 1 }, // squash-merged: its commits are on no remote branch, but HEAD is the PR's head
      'wt-dirty': { status: '?? stray.txt\n' },
      'bob/r-w-4-more': { ahead: 2 },
      'wt-closed': { ahead: 1 },
      'bob/r-w-5-rework': { ahead: 3 },
      'wt-nosha': { ahead: 1 },
    },
    heads: { 'wt-landed': S('a'), 'wt-dirty': S('b'), 'bob/r-w-4-more': S('d'), 'wt-closed': S('e'), 'bob/r-w-5-rework': S('f') },
    ancestors: {},
    landed: [
      { number: 50, state: 'MERGED', headRefName: 'wt-landed', headRefOid: S('a') },
      { number: 51, state: 'MERGED', headRefName: 'wt-dirty', headRefOid: S('b') },
      { number: 52, state: 'MERGED', headRefName: 'bob/r-w-4-more', headRefOid: S('c') }, // HEAD d is a later commit
      { number: 53, state: 'CLOSED', headRefName: 'wt-closed', headRefOid: S('e') },
      { number: 54, state: 'CLOSED', headRefName: 'bob/r-w-5-rework', headRefOid: S('9') }, // reworked after it closed
      { number: 55, state: 'MERGED', headRefName: 'wt-nosha' }, // no head commit given: can't compare
    ],
  };
  const r = await ready(runningWorld(rows, opts));
  assert.deepEqual(r.running.leftover, [{ branch: 'wt-landed', number: 50 }]);
  assert.deepEqual(r.running.worktrees.map((w) => [w.branch, w.reason]), [
    ['wt-dirty', 'uncommitted changes after #51 merged'],
    ['bob/r-w-4-more', 'commits after #52 merged'],
    ['wt-closed', '#53 closed without merging'],
    ['bob/r-w-5-rework', 'commits after #54 closed without merging'],
    ['wt-nosha', "can't compare with #55: GitHub gave no head commit"],
  ]);
  assert.equal(r.plan.running, 5);
  assert.deepEqual(r.plan.start, []);
  // The rows those worktrees are building are in progress, never offered.
  assert.deepEqual(r.inWorktree.map((x) => x.id), ['R-W-4', 'R-W-5']);
  const text = render(r).join('\n');
  assert.match(text, /leftover copies \(landed, nothing unsaved\): wt-landed \(#50 merged\)/);
  assert.doesNotMatch(text, /safe to remove/);
  // Those whose row lists files are known by it; the three with no row, and changes git could not read here, block.
  assert.match(text, /can't show these share nothing: worktree wt-dirty: it names no row and its commits could not be read; worktree wt-closed: it names no row and its commits could not be read; worktree wt-nosha: it names no row and its commits could not be read; running: 5 \(worktree wt-dirty \(uncommitted changes after #51 merged\), worktree bob\/r-w-4-more \(commits after #52 merged\), worktree wt-closed \(#53 closed without merging\), worktree bob\/r-w-5-rework \(commits after #54 closed without merging\), worktree wt-nosha \(can't compare with #55: GitHub gave no head commit\)\); start: nothing beside it/);
  // With what each has changed read from git, none is unknown: the ready rows that share no file with them start.
  const read = await ready(runningWorld(rows, { ...opts, diffs: { 'wt-dirty': [], 'wt-closed': ['src/b.mjs'], 'wt-nosha': ['docs/n.md'] } }));
  assert.deepEqual(read.plan.unknown, []);
  assert.deepEqual(read.plan.start, ['R-A']);
  assert.deepEqual(read.plan.clash, [{ id: 'R-B', file: 'src/b.mjs', with: 'worktree wt-closed' }]);
  // An ancestor of the merged head is landed too; only the landed copy left: nothing runs, the ready rows start.
  const only = await ready(runningWorld(rows, { ...opts, worktrees: ['wt-landed', 'bob/r-w-4-more'], heads: { 'wt-landed': S('a'), 'bob/r-w-4-more': S('d') }, ancestors: { 'bob/r-w-4-more': [S('c')] } }));
  assert.deepEqual(only.running.leftover.map((x) => x.branch), ['wt-landed', 'bob/r-w-4-more']);
  assert.equal(only.plan.running, 0);
  assert.deepEqual(only.plan.start, ['R-A', 'R-B', 'R-W-4', 'R-W-5'], 'all four: the list no longer stops at 3');
  // The lookup fails: it still counts, named with why.
  const down = await ready(runningWorld(rows, { ...opts, worktrees: ['wt-landed'], landedDown: true }));
  assert.deepEqual(down.running.worktrees.map((w) => w.branch), ['wt-landed']);
  assert.match(down.running.worktrees[0].reason, /can't tell whether its pull request landed \(.*network down/);
  assert.deepEqual(down.plan.start, []);
});
