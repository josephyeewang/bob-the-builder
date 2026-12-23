import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../shared/test-tmp.mjs';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterCheck, rankRows, sortRows, loadRows, ready, render, main, runPlan, planLines, sharesFile, rowFromBranch, knownFilesOf } from './ready.mjs';
import { fakeIo, tempCheckout, row } from './fake.test-helper.mjs';
import { FakeGitHub, REPO, sha, green } from '../../ao/gate/fake-world.test-helper.mjs';
import { nativeGh } from '../review/fake-native.test-helper.mjs';
import { runScript } from '../../ao/blueprint/rows.mjs';
import { KINDS } from '../review/stuck.mjs';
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
    github.addPr(REPO, { checks, ...pr, branch: `feat-${p.number}`, body: body ?? 'No row: a test change on no roadmap row' });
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
  assert.ok('top' in wrote[0][1] && Array.isArray(wrote[0][1].ready));
  const warned = [];
  assert.equal(await main([root], { io, print: () => {}, warn: (l) => warned.push(l), stuckFile: NO_STUCK, recordFile: '/x/r.jsonl', append: () => { throw new Error('disk full'); } }), 0);
  assert.match(warned.join('\n'), /top card could not be recorded in \/x\/r\.jsonl \(disk full\)/);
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

test('runPlan: rows sharing no file run side by side, sized by the free slots under the cap of 3', () => {
  const rows = [
    R('R-1', { files: ['src/a.mjs'] }), R('R-2', { files: ['src/b.mjs', 'docs'] }), R('R-3', { files: ['docs/page.md'] }),
    R('R-4', { files: ['src/c.mjs'] }), R('R-5', { files: ['src/d.mjs'] }), R('R-RUN', { files: ['src/c.mjs'] }),
  ];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const start = ['R-1', 'R-2', 'R-3', 'R-4', 'R-5'].map((id) => ({ id }));
  const running = work([{ number: 9, rows: ['R-RUN'] }]);
  const p = runPlan({ start, byId, work: running });
  // R-3 sits in R-2's folder ("docs", no trailing slash needed); R-4 shares a file with the row already in a pull request.
  assert.deepEqual(p.sideBySide, ['R-1', 'R-2', 'R-5']);
  assert.deepEqual(p.clash, [{ id: 'R-3', file: 'docs/page.md', with: 'R-2' }, { id: 'R-4', file: 'src/c.mjs', with: 'R-RUN' }]);
  assert.equal(p.free, 2);
  assert.deepEqual(p.start, ['R-1', 'R-2']);
  const text = planLines(p, running).join('\n');
  assert.match(text, /how to run: Can run side by side now: R-1, R-2, R-5 \(no shared files\); running: 1 of cap 3 \(#9\); start: R-1, R-2/);
  assert.match(text, /not side by side: R-3 shares docs\/page\.md with R-2/);
  assert.equal(sharesFile('docs', 'docs-old/x'), false);
  assert.equal(sharesFile('docs/', 'docs/x'), true);
});

test('runPlan: a top row with no files: starts only when nothing is running, and alone', () => {
  const byId = new Map([R('R-1'), R('R-2', { files: ['a.mjs'] }), R('R-3'), R('R-RUN', { files: ['z.mjs'] })].map((r) => [r.id, r]));
  const start = [{ id: 'R-1' }, { id: 'R-2' }, { id: 'R-3' }];
  const idle = runPlan({ start, byId, work: work() });
  assert.equal(idle.solo, 'R-1');
  assert.deepEqual(idle.start, ['R-1']);
  // A row below it that lists files waits for it; one that lists none is said to list none.
  assert.deepEqual([idle.afterSolo, idle.unlisted], [['R-2'], ['R-3']]);
  const quiet = planLines(idle, work()).join('\n');
  assert.match(quiet, /how to run: R-1: files not listed — runs alone; running: 0 of cap 3; start: R-1/);
  assert.match(quiet, /R-2: waits for R-1, which lists no files/);
  assert.match(quiet, /R-3: files not listed — waits until running work finishes, or list its files/);
  // Something running, even with its files listed: the unlisted top row waits.
  const busy = work([{ number: 4, rows: ['R-RUN'] }]);
  const p = runPlan({ start, byId, work: busy });
  assert.equal(p.free, 2);
  assert.deepEqual(p.start, []);
  assert.match(planLines(p, busy).join('\n'), /how to run: R-1: files not listed — waits until running work finishes, or list its files; running: 1 of cap 3 \(#4\); start: nothing until running work finishes \(R-1 runs alone\)/);
});

test('runPlan: running work whose files are not known blocks every side-by-side start, and is named', () => {
  const byId = new Map([R('R-1', { files: ['a'] }), R('R-2', { files: ['b'] }), R('R-OLD')].map((r) => [r.id, r]));
  const start = [{ id: 'R-1' }, { id: 'R-2' }];
  // A pull request whose row lists no files, one that names no row, and a helper worktree with no pull request.
  for (const [running, named] of [
    [work([{ number: 5, rows: ['R-OLD'] }]), '#5 \\(R-OLD\\)'],
    [work([{ number: 6, rows: [] }]), '#6'],
    [work([], [{ branch: 'wt-x', path: '/w/x', rows: ['R-OLD'] }]), 'worktree wt-x \\(R-OLD\\)'],
    [{ ...work(), why: 'worktrees not read: boom' }, 'helper worktrees \\(they could not be read\\)'],
  ]) {
    const p = runPlan({ start, byId, work: running });
    assert.deepEqual(p.start, [], named);
    assert.match(planLines(p, running).join('\n'), new RegExp(`how to run: can't show these share nothing: ${named} lists no files; running: .*; start: nothing beside it until that work finishes, or it lists its files`));
  }
  // A row a worktree is already building is never offered, even if the rest were safe.
  const p = runPlan({ start, byId, work: work([], [{ branch: 'wt-1', path: '/w/1', rows: ['R-1'] }]) });
  assert.ok(!p.sideBySide.includes('R-1') && !p.start.includes('R-1'));
});

test('runPlan: at the cap nothing new starts; with the open pull requests not read nothing is offered', () => {
  const byId = new Map([R('R-1', { files: ['a'] }), R('R-2', { files: ['b'] }), R('R-R', { files: ['r'] })].map((r) => [r.id, r]));
  const start = [{ id: 'R-1' }, { id: 'R-2' }];
  const four = work([1, 2, 3, 4].map((n) => ({ number: n, rows: ['R-R'] })));
  const full = runPlan({ start, byId, work: four });
  assert.equal(full.free, 0);
  assert.deepEqual(full.start, []);
  assert.match(planLines(full, four).join('\n'), /running: 4 of cap 3 \(#1, #2, #3, #4\); start: nothing new until one merges \(at the cap of 3\)/);
  const unknown = runPlan({ start, byId, work: null });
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

function runningWorld(rowFiles, { worktrees: names = [], states = {}, logs = {}, prs = [], landed = [], landedDown = false, heads = {}, ancestors = {} } = {}) {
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
    if (n && args[2] === 'merge-base') return (ancestors[n] ?? []).includes(args[5]) ? { code: 0, stdout: '', stderr: '' } : { code: 1, stdout: '', stderr: '' };
    return plainGit(args);
  };
  const plainGh = io.gh;
  io.gh = async (args) => {
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('all')) return landedDown ? { code: 1, stdout: '', stderr: 'gh: network down' } : { code: 0, stdout: JSON.stringify(landed.filter((p) => p.headRefName === args[args.indexOf('--head') + 1])), stderr: '' };
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('number,body,author')) return { code: 0, stdout: JSON.stringify(prs.map((p) => ({ number: p.number, body: p.body, author: { login: 'sample-owner' } }))), stderr: '' };
    if (args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(prs.map((p) => ({ number: p.number, headRefOid: 'a'.repeat(40), headRefName: p.branch, baseRefName: 'main', isDraft: true, title: 't', statusCheckRollup: [] }))), stderr: '' };
    if (args[0] === 'api' && String(args[1]).startsWith('repos/')) return { code: 0, stdout: JSON.stringify({ default_branch: 'main' }), stderr: '' };
    return plainGh(args);
  };
  return { root, io };
}

test('ready: running work is the open pull requests but roadmap ticks, plus helper worktrees with work not yet in one, each named', async () => {
  const { root, io } = runningWorld({ 'R-A': ['src/a.mjs'], 'R-W-2': ['src/b.mjs'], 'R-C': ['src/c.mjs'] }, {
    worktrees: ['bob/r-w-2-work', 'wt-clean', 'wt-in-pr', 'wt-logged'],
    states: { 'bob/r-w-2-work': { status: ' M x.mjs\n' }, 'wt-in-pr': { ahead: 1 }, 'wt-logged': { ahead: 2 } },
    logs: { 'wt-logged': 'Builds C\n\nRow: R-C\n' },
    prs: [{ number: 7, branch: 'wt-in-pr', body: 'Row: R-OTHER' }, { number: 8, branch: 'bob/tick-R-X-6', body: 'No row: tick' }],
  });
  const r = await ready({ root, io });
  assert.equal(r.github.reachable, true, r.github.why);
  // #7 counts (#8 is a roadmap tick); the worktree with uncommitted work is R-W-2's by its branch name, the one with
  // unpushed commits R-C's by their Row: line; the clean one is not running, and #7's worktree is #7.
  assert.deepEqual(r.running.prs, [{ number: 7, rows: ['R-OTHER'] }]);
  assert.deepEqual(r.running.worktrees.map((w) => [w.branch, w.rows]), [['bob/r-w-2-work', ['R-W-2']], ['wt-logged', ['R-C']]]);
  assert.equal(r.plan.running, 3);
  // Rows being built in a worktree are in progress, never ready to start; their files are unknown, so nothing starts.
  assert.deepEqual(r.start.map((x) => x.id), ['R-A']);
  assert.deepEqual(r.inWorktree.map((x) => [x.id, x.branch]), [['R-W-2', 'bob/r-w-2-work'], ['R-C', 'wt-logged']]);
  assert.deepEqual(r.plan.start, []);
  const text = render(r).join('\n');
  assert.match(text, /how to run: can't show these share nothing: #7 \(R-OTHER\), worktree bob\/r-w-2-work \(R-W-2\), worktree wt-logged \(R-C\) lists no files; running: 3 of cap 3 \(#7, worktree bob\/r-w-2-work, worktree wt-logged\); start: nothing new until one merges/);
  assert.match(text, /in progress: R-W-2 \(worktree bob\/r-w-2-work, no pull request yet\)/);
  assert.ok(!r.start.some((x) => x.id === 'R-W-2'));
});

test('ready: running work with its files listed lets ready rows run beside it', async () => {
  const { root, io } = runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'], 'R-RUN': ['src/r.mjs'] }, {
    prs: [{ number: 7, branch: 'feat-7', body: 'Row: R-RUN' }],
  });
  const r = await ready({ root, io });
  assert.match(render(r).join('\n'), /how to run: Can run side by side now: R-A, R-B \(no shared files\); running: 1 of cap 3 \(#7\); start: R-A, R-B\n/);
});

test('ready: a helper worktree git cannot read counts as running, is named, and blocks every side-by-side start', async () => {
  const { root, io } = runningWorld({ 'R-A': ['src/a.mjs'], 'R-B': ['src/b.mjs'], 'R-W-3': ['src/w.mjs'] }, {
    worktrees: ['bob/r-w-3-x'], states: { 'bob/r-w-3-x': { broken: true } },
  });
  const r = await ready({ root, io });
  assert.deepEqual(r.running.worktrees.map((w) => [w.branch, w.rows, w.reason]), [['bob/r-w-3-x', ['R-W-3'], 'git could not read it']]);
  assert.equal(r.plan.running, 1);
  assert.deepEqual(r.plan.start, []);
  assert.deepEqual(r.inWorktree.map((x) => x.id), ['R-W-3']); // the row it is building, from its branch name, is never offered
  assert.match(render(r).join('\n'), /how to run: can't show these share nothing: bob\/r-w-3-x \(R-W-3\): git could not read it lists no files; running: 1 of cap 3 \(worktree bob\/r-w-3-x\); start: nothing beside it/);
});

test('knownFilesOf: a pattern is not a path, so a row listing one counts as listing no files', () => {
  assert.deepEqual(knownFilesOf({ files: ['src/*.mjs', 'docs'] }), []);
  assert.deepEqual(knownFilesOf({ files: ['src/a.mjs', 'docs/'] }), ['src/a.mjs', 'docs/']);
  const byId = new Map([R('R-1', { files: ['src/a.mjs'] }), R('R-RUN', { files: ['src/*.mjs'] })].map((x) => [x.id, x]));
  const running = work([{ number: 4, rows: ['R-RUN'] }]);
  assert.deepEqual(runPlan({ start: [{ id: 'R-1' }], byId, work: running }).unknown, ['#4 (R-RUN)']);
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
  assert.match(text, /can't show these share nothing: wt-dirty: uncommitted changes after #51 merged, bob\/r-w-4-more \(R-W-4\): commits after #52 merged, wt-closed: #53 closed without merging, bob\/r-w-5-rework \(R-W-5\): commits after #54 closed without merging, wt-nosha: can't compare with #55: GitHub gave no head commit lists no files/);
  // An ancestor of the merged head is landed too; only the landed copy left: nothing runs, the ready rows start.
  const only = await ready(runningWorld(rows, { ...opts, worktrees: ['wt-landed', 'bob/r-w-4-more'], heads: { 'wt-landed': S('a'), 'bob/r-w-4-more': S('d') }, ancestors: { 'bob/r-w-4-more': [S('c')] } }));
  assert.deepEqual(only.running.leftover.map((x) => x.branch), ['wt-landed', 'bob/r-w-4-more']);
  assert.equal(only.plan.running, 0);
  assert.deepEqual(only.plan.start, ['R-A', 'R-B', 'R-W-4']);
  // The lookup fails: it still counts, named with why.
  const down = await ready(runningWorld(rows, { ...opts, worktrees: ['wt-landed'], landedDown: true }));
  assert.deepEqual(down.running.worktrees.map((w) => w.branch), ['wt-landed']);
  assert.match(down.running.worktrees[0].reason, /can't tell whether its pull request landed \(.*network down/);
  assert.deepEqual(down.plan.start, []);
});
