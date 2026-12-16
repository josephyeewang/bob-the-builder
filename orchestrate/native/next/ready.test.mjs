import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../shared/test-tmp.mjs';
import { afterOf, afterCheck, rankRows, sortRows, ready, render, main } from './ready.mjs';
import { fakeIo, tempCheckout, row, SHA, pass, RUNNING } from './fake.test-helper.mjs';

const TODAY = '2026-12-16';
const ids = (list) => list.map((r) => r.id);
const R = (id, f = {}) => ({ id, what: id, status: 'building', ...f });

test('afterOf reads a list, a comma or space string, or nothing', () => {
  assert.deepEqual(afterOf({ after: ['R-A', ' R-B '] }), ['R-A', 'R-B']);
  assert.deepEqual(afterOf({ after: 'R-A, R-B R-C' }), ['R-A', 'R-B', 'R-C']);
  assert.deepEqual(afterOf({ after: null }), []);
  assert.deepEqual(afterOf({}), []);
  assert.deepEqual(afterOf({ after: { odd: 1 } }), []);
});

test('rankRows: late first, then value for size as the Blueprint page ranks, unsized last', () => {
  const rows = [
    R('R-UNSIZED'),
    R('R-L5', { value: '5', size: 'L' }), // 1.25
    R('R-S3', { value: '3', size: 'S' }), // 3
    R('R-M4-late', { value: '4', size: 'M', date: '2026-12-01' }), // 2, late
    R('R-M4-dated', { value: '4', size: 'M', date: '2027-01-05' }), // 2, dated
    R('R-M4-undated', { value: '4', size: 'M' }), // 2, undated
    R('R-done-old', { value: '5', size: 'S', date: '2026-01-01', status: 'done' }), // a done row is never late
  ];
  assert.deepEqual(ids(rankRows(rows, TODAY)), ['R-M4-late', 'R-done-old', 'R-S3', 'R-M4-dated', 'R-M4-undated', 'R-L5', 'R-UNSIZED']);
});

test('sortRows: building rows start, wait on after: rows, or are in a pull request; planned rows need a go', () => {
  const rows = [
    R('R-FREE', { value: '4', size: 'S' }),
    R('R-WAITS', { after: ['R-OPEN', 'R-GONE'] }),
    R('R-AFTER-DONE', { after: 'R-DONE' }),
    R('R-IN-PR'),
    R('R-OPEN', { status: 'planned', value: '2', size: 'S' }),
    R('R-PLAN-LATE', { status: 'planned', date: '2026-12-10' }),
    R('R-DONE', { status: 'done' }),
    R('R-PARKED', { status: 'parked' }),
  ];
  const s = sortRows(rows, { named: new Map([['R-IN-PR', [12]]]), today: TODAY });
  assert.deepEqual(ids(s.start), ['R-FREE', 'R-AFTER-DONE']);
  // A missing row it waits on can't be waited out: the owner decides (M9 depsCheck's rule).
  assert.deepEqual(s.waiting, []);
  assert.deepEqual(s.stuck.map((w) => [w.id, w.waitsOn]), [['R-WAITS', ['R-GONE (no such row)', 'R-OPEN (planned)']]]);
  assert.deepEqual(s.inPr.map((w) => [w.id, w.prs]), [['R-IN-PR', [12]]]);
  assert.deepEqual(ids(s.needsGo), ['R-PLAN-LATE', 'R-OPEN']);
  assert.equal(s.needsGo[0].late, true);
});

test('afterCheck: an open row is a wait, a dropped one or a loop goes to the owner, done rows pass', () => {
  const rows = [
    R('R-1', { after: ['R-2'] }), R('R-2', { status: 'planned' }),
    R('R-3', { after: 'R-4' }), R('R-4', { status: 'dropped' }),
    R('R-5', { after: 'R-6' }), R('R-6', { after: 'R-5' }),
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

function world(over = {}) {
  const root = tempCheckout({
    'docs/blueprint/blueprint.yaml': 'product: "Sample"\n',
    'docs/blueprint/rows/R-A.yaml': row('R-A', { value: '5', size: 'S' }),
    'docs/blueprint/rows/R-B.yaml': row('R-B', { value: '3', size: 'S' }),
    'docs/blueprint/rows/R-C.yaml': row('R-C', { status: 'planned' }),
    ...(over.files ?? {}),
  });
  const io = fakeIo({
    prs: [
      { number: 1, head: SHA('1'), title: 'passed and routine' },
      { number: 2, head: SHA('2'), title: 'checks still running', checks: RUNNING },
      { number: 3, head: SHA('3'), title: 'a draft', draft: true },
      { number: 4, head: SHA('4'), title: 'not reviewed' },
      { number: 5, head: SHA('5'), title: 'passed by someone else' },
      { number: 6, head: SHA('6'), title: 'deletes a file', },
      { number: 7, head: SHA('7'), title: 'into another branch', base: 'feat-x' },
    ],
    bodies: { 4: 'Builds it.\n\nRow: R-B\n' },
    statuses: { [SHA('1')]: [pass()], [SHA('5')]: [pass('someone-else')], [SHA('6')]: [pass()] },
    files: { 6: [{ status: 'removed', filename: 'old.mjs' }] },
    ...over.io,
  });
  return { root, io };
}

test('ready: rows and pull requests sorted into the three lists, and nothing written to GitHub', async () => {
  const { root, io } = world();
  const r = await ready({ root, io });
  assert.equal(r.repo, 'sample-org/sample-repo');
  assert.equal(r.github.reachable, true);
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
  // Read-only: no gh call posts, merges, edits or comments.
  for (const c of io.calls.filter((x) => x[0] === 'gh')) {
    assert.ok(!['merge', 'edit', 'comment', 'create', 'close'].includes(c[2]), c.join(' '));
    assert.ok(!c.includes('-X') && !c.includes('--method') && !c.some((a) => /^-[fF]$/.test(a)), c.join(' '));
  }
  const text = render(r).join('\n');
  assert.match(text, /READY TO START\n {2}1\. R-A {2}work R-A \(value 5, size S\)/);
  assert.match(text, /in progress: R-B \(pull request #4\)/);
  assert.match(text, /READY TO MERGE\n {2}1\. #1 passed and routine/);
  assert.match(text, /NEEDS YOUR GO\n {2}1\. R-C/);
  assert.match(text, /merge #6 deletes a file: needs your yes first/);
});

test('ready: GitHub down still gives the rows, and says GitHub is not reachable', async () => {
  const { root, io } = world({ io: { ghDown: true } });
  const r = await ready({ root, io });
  assert.equal(r.github.reachable, false);
  assert.match(r.github.why, /error connecting/);
  assert.deepEqual(ids(r.start), ['R-A', 'R-B']);
  assert.equal(r.prsKnown, false);
  const text = render(r).join('\n');
  assert.match(text, /READY TO MERGE\n {2}GitHub not reachable \(/);
  assert.match(text, /may already be in progress/);
});

test('ready: no GitHub remote, a bad row file, and no Blueprint are said plainly', async () => {
  const { root, io } = world({ io: { remote: null }, files: { 'docs/blueprint/rows/R-BAD.yaml': 'id: "R-BAD"\n  bad: [\n' } });
  const r = await ready({ root, io });
  assert.match(r.github.why, /no GitHub origin remote/);
  assert.equal(r.rowProblems.length, 1);
  const none = await ready({ root: tempCheckout(), io: fakeIo({ ghDown: true }) });
  assert.equal(none.blueprint, false);
  assert.match(render(none).join('\n'), /No Blueprint here/);
});

test('main: --json prints the report; a missing path or unknown flag is refused', async () => {
  const { root, io } = world();
  const out = [];
  assert.equal(await main([root, '--json'], { io, print: (l) => out.push(l) }), 0);
  assert.deepEqual(JSON.parse(out.join('\n')).merge.map((p) => p.number), [1]);
  const err = [];
  assert.equal(await main([], { io, print: (l) => err.push(l) }), 1);
  assert.equal(await main([root, '--go'], { io, print: (l) => err.push(l) }), 1);
  assert.equal(await main(['/nonexistent/sample'], { io, print: (l) => err.push(l) }), 1);
  assert.match(err.join('\n'), /usage:/);
});

test('ready: a pass on a Tier 1 pull request from the reviewer, not an audit, is not ready', async () => {
  const { root, io } = world({ io: { prs: [{ number: 9, head: SHA('9'), labels: ['tier-1'] }], statuses: { [SHA('9')]: [pass()] } } });
  const r = await ready({ root, io });
  assert.deepEqual(r.merge, []);
  assert.match(r.notYet[0].why, /Tier 1/);
});
