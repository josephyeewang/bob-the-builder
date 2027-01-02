// O9 "Keeps going": the four measures maximizer.mjs counts, on fixtures, and their lines on the scorecard page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { runCmd } from '../../ao/review/io.mjs';
import * as maximizer from './maximizer.mjs';
import { rowFields } from '../lessons/propose.mjs';
import { APPROVAL_MARK, OVER_MS, duplicateBuilds, excuseOf, goDay, goToLive, idleReady, mergeWaitFromReady, openSpans, readTopRecords, readyAt, tickingMerge } from './maximizer.mjs';
import { renderKeepsGoing, run as scorecard } from './scorecard.mjs';
import { topRecordLine } from '../next/ready.mjs';

const H = 3_600_000;
const NOW = new Date(2026, 11, 20, 12, 0, 0); // 20 Dec 2026, local noon
const win = { from: new Date(2026, 11, 1), to: NOW };
const at = (day, hour, min = 0) => new Date(2026, 11, day, hour, min).toISOString();
const run = (name, completedAt, conclusion = 'SUCCESS') => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion, completedAt });
const review = (startedAt, state = 'SUCCESS') => ({ __typename: 'StatusContext', context: 'bob/review', state, startedAt });
const pr = (number, { mergedAt, checks, body = '', comments = [], headRefName = `feat-${number}`, createdAt = at(1, 8), state = 'MERGED' }) => ({ number, mergedAt, statusCheckRollup: checks, body, comments, headRefName, createdAt, state });

// ---------- merge wait from ready ----------

test('ready: the last of the checks and the bob/review pass on the final head; a roadmap tick needs checks alone', () => {
  assert.equal(readyAt(pr(1, { checks: [run('a', at(2, 10)), run('b', at(2, 11)), review(at(2, 10, 30))] })).at, Date.parse(at(2, 11)));
  assert.equal(readyAt(pr(2, { checks: [run('a', at(2, 10)), review(at(2, 12))] })).at, Date.parse(at(2, 12)));
  assert.match(readyAt(pr(3, { checks: [run('a', at(2, 10))] })).why, /no bob\/review pass/);
  assert.match(readyAt(pr(4, { checks: [run('a', at(2, 10), 'FAILURE'), review(at(2, 11))] })).why, /a did not end green/);
  assert.match(readyAt(pr(5, { checks: [] })).why, /no checks are recorded/);
  assert.match(readyAt(pr(6, { checks: [run('a', at(2, 10)), review(at(2, 11), 'FAILURE')] })).why, /no bob\/review pass/);
  const tick = readyAt(pr(7, { headRefName: 'bob/tick-7', checks: [run('a', at(2, 10))] }));
  assert.deepEqual(tick, { at: Date.parse(at(2, 10)), tick: true });
});

test('merge wait: over 30 minutes counts unless excused by the owner\'s yes, a held row or an unfinished after: row', () => {
  const rows = new Map([
    ['R-A-1', { id: 'R-A-1', status: 'done', waiting_on_owner: 'a login' }],
    ['R-A-2', { id: 'R-A-2', status: 'done', after: ['R-A-3'] }],
    ['R-A-3', { id: 'R-A-3', status: 'done' }],
    ['R-A-4', { id: 'R-A-4', status: 'done', after: ['R-A-3'] }],
  ]);
  const doneAt = new Map([['R-A-3', Date.parse(at(5, 15))]]);
  const ok = [run('ci', at(5, 9)), review(at(5, 10))]; // ready 5 Dec 10:00
  const prs = [
    pr(10, { mergedAt: at(5, 10, 20), checks: ok }), // 20 minutes
    pr(11, { mergedAt: at(5, 16), checks: ok }), // 6 hours, no reason: counts
    pr(12, { mergedAt: at(5, 17), checks: ok, comments: [{ body: `${APPROVAL_MARK} on \`abc\` …` }] }), // owner's yes
    pr(13, { mergedAt: at(5, 18), checks: ok, body: 'Row: R-A-1' }), // held on the owner
    pr(14, { mergedAt: at(5, 16), checks: ok, body: 'Row: R-A-2' }), // R-A-3 done at 15:00, after ready: excused
    pr(15, { mergedAt: at(5, 10, 5), checks: [run('ci', at(5, 9))] }), // never reviewed: left out
    pr(16, { mergedAt: at(5, 10, 30), checks: ok }), // exactly 30 minutes: not over
    pr(21, { mergedAt: at(5, 10, 31), checks: ok }), // 31 minutes, no reason: counts (it did not under the old 4 hours)
    pr(17, { mergedAt: new Date(2026, 10, 30, 23).toISOString(), checks: ok }), // before the window
    pr(18, { mergedAt: at(5, 9, 30), checks: ok }), // merged before the review status came: ready after the merge
  ];
  const r = mergeWaitFromReady(prs, { ...win, rows, doneAt });
  assert.equal(r.measured, 8);
  assert.deepEqual(r.over, [{ number: 11, ms: 6 * H }, { number: 21, ms: 31 * 60_000 }]);
  assert.deepEqual(r.excused.map((x) => [x.number, x.why]), [
    [12, "waited on the owner's yes (an ask-first change)"],
    [13, 'held: R-A-1 waits on the owner (a login)'],
    [14, 'R-A-2 waits on R-A-3, not done when this was ready'],
  ]);
  assert.deepEqual(r.left, [{ number: 15, why: 'no bob/review pass on its final head' }]);
  assert.deepEqual(r.readyAfterMerge, [18]);
  assert.equal(r.longest.number, 13);
  assert.equal(r.median, (31 * 60_000 + 6 * H) / 2); // waits 0, 20m, 30m, 31m, 6h, 6h, 7h, 8h → the middle two
  // An after: row done before this was ready is no excuse.
  assert.equal(excuseOf(pr(19, { body: 'Row: R-A-4' }), Date.parse(at(5, 16)), { rows, doneAt }), null);
  assert.equal(OVER_MS, 30 * 60_000); // the owner's number (1 Jan 2027), down from 4 hours
  assert.deepEqual(r.missingAfter, []);
});

test('merge wait: an after: id that names no row is no excuse, and is named', () => {
  const rows = new Map([['R-B-1', { id: 'R-B-1', status: 'done', after: ['R-GONE'] }]]);
  const ok = [run('ci', at(5, 9)), review(at(5, 10))];
  const r = mergeWaitFromReady([pr(20, { mergedAt: at(5, 16), checks: ok, body: 'Row: R-B-1' })], { ...win, rows, doneAt: new Map() });
  assert.deepEqual(r.over, [{ number: 20, ms: 6 * H }]);
  assert.deepEqual(r.excused, []);
  assert.deepEqual(r.missingAfter, [{ number: 20, row: 'R-B-1', after: 'R-GONE' }]);
  const page = renderKeepsGoing({ keep: { wait: r, dups: null, live: null, top: null, days: 1 } }).join('\n');
  assert.match(page, /Not an excuse, an after: id that names no row \(counted above as a wait with no reason\): #20 \(R-B-1 after R-GONE\)\./);
});

// ---------- duplicate builds ----------

test('duplicate builds: a row named by two pull requests opened in the window (closed unmerged ones too, named), merged in it or open; older ones do not count', () => {
  const nov = (d) => new Date(2026, 10, d).toISOString();
  const prs = [
    pr(1, { mergedAt: at(3, 10), checks: [], body: 'Row: R-X-1' }),
    pr(2, { mergedAt: null, state: 'OPEN', createdAt: nov(25), checks: [], body: 'Row: R-X-1\nRow: R-X-2' }), // open, opened before the window
    pr(3, { mergedAt: null, state: 'CLOSED', checks: [], body: 'Row: R-X-2' }), // opened in the window, closed unmerged: counts
    pr(4, { mergedAt: nov(20), createdAt: nov(18), checks: [], body: 'Row: R-X-2' }), // merged before the window
    pr(5, { mergedAt: at(4, 10), checks: [], body: 'Row: R-X-3\nRow: R-X-4' }),
    pr(6, { mergedAt: null, state: 'CLOSED', createdAt: nov(10), checks: [], body: 'Row: R-X-3' }), // closed, opened before the window
    pr(7, { mergedAt: nov(29), createdAt: at(1, 9), checks: [], body: 'Row: R-X-4' }), // impossible dates, but opened in the window: counts
    pr(1, { mergedAt: at(3, 10), checks: [], body: 'Row: R-X-1' }), // the same pull request listed twice
  ];
  const r = duplicateBuilds(prs, win);
  assert.equal(r.considered, 5);
  assert.deepEqual(r.duplicates, [
    { row: 'R-X-1', prs: [1, 2], closed: [] },
    { row: 'R-X-2', prs: [2, 3], closed: [3] },
    { row: 'R-X-4', prs: [5, 7], closed: [] },
  ]);
});

// ---------- go to live ----------

test('go to live: the trigger\'s go date to the merge its last receipt names, in whole days; no date or no receipt is named', () => {
  assert.equal(goDay('the owner said go on 16 Dec 2026: do all 3 waves now'), '2026-12-16');
  assert.equal(goDay('the owner said go on 2026-12-18'), '2026-12-18');
  assert.equal(goDay('asked Dec 3, 2026, then again on 9 Dec 2026'), '2026-12-03');
  assert.equal(goDay('a product shows numbers people act on'), null);
  // A row nobody has approved yet names no go, whatever date its trigger holds: lessons/propose.mjs's real trigger
  // names the lesson's day, which is not a go.
  assert.equal(goDay(rowFields({ lesson: '2026-12-07#1', class: 'missing-test', group: { proposal: 'a check', problem: 'p' } }, { isPublic: true }).trigger), null);
  assert.equal(goDay('needs your go: proposed from lesson 2026-12-07#1'), null);
  assert.equal(goDay('Needs your go'), null);
  assert.equal(goDay('the owner said go on 2026-12-18, after it needs your go'), '2026-12-18', 'only a trigger that starts with it');
  assert.equal(goDay('on 31 Feb 2026'), null);
  assert.equal(tickingMerge({ receipts: ['merged o/r#4 at aaa', 'merged o/r#9 at bbb', 'merged other/x#12 at c'] }, 'o/r'), 9);
  const rows = [
    { id: 'R-1', status: 'done', trigger: 'the owner said go on 2 Dec 2026', receipts: ['merged o/r#21 at a'] },
    { id: 'R-2', status: 'done', trigger: 'the owner said go on 2 Dec 2026', receipts: ['merged o/r#22 at a'] },
    { id: 'R-3', status: 'done', trigger: 'asked by the owner', receipts: ['merged o/r#22 at a'] },
    { id: 'R-4', status: 'done', trigger: '', receipts: [] },
    { id: 'R-5', status: 'building', trigger: 'go on 2 Dec 2026', receipts: [] },
    { id: 'R-6', status: 'done', trigger: 'go on 1 Nov 2026', receipts: ['merged o/r#23 at a'] }, // merged before the window
  ];
  const merged = new Map([[21, { number: 21, mergedAt: at(2, 18) }], [22, { number: 22, mergedAt: at(5, 9) }], [23, { number: 23, mergedAt: new Date(2026, 10, 3).toISOString() }]]);
  const r = goToLive(rows, merged, { repo: 'o/r', ...win });
  assert.deepEqual(r.done.map((d) => [d.id, d.days]), [['R-1', 0], ['R-2', 3]]);
  assert.deepEqual(r.left, [{ id: 'R-3', why: 'its trigger names no go date' }]);
  assert.deepEqual(r.noReceipt, ['R-4']);
  assert.equal(r.median, 1.5);
  assert.deepEqual([r.longest.id, r.longest.days], ['R-2', 3]);
});

// ---------- the record ready.mjs writes ----------

test('record: ready.mjs\'s line names the repository, the top row, what to start and the rows in progress in worktrees; no repository, no line', () => {
  const report = { repo: 'o/r', start: [{ id: 'R-1' }, { id: 'R-2' }], plan: { start: ['R-2'] }, inWorktree: [{ id: 'R-W', branch: 'b' }], running: { worktrees: [{ rows: ['R-W', 'R-V'] }, { rows: [] }] }, prsKnown: true };
  const line = JSON.parse(topRecordLine(report, new Date(Date.UTC(2026, 11, 3, 8))));
  assert.deepEqual(line, { at: '2026-12-03T08:00:00.000Z', repo: 'o/r', top: 'R-1', start: ['R-2'], inProgress: ['R-W', 'R-V'], prsKnown: true });
  assert.deepEqual(JSON.parse(topRecordLine({ repo: 'o/r', start: [] }, new Date(0))), { at: '1970-01-01T00:00:00.000Z', repo: 'o/r', top: null, start: [], inProgress: [], prsKnown: false });
  assert.equal(topRecordLine({ repo: null, start: [] }, new Date()), null);
  const { records, bad } = readTopRecords([JSON.stringify(line), 'not json', '{"at":"x","repo":"o/r"}', ''].join('\n'));
  assert.equal(bad, 2);
  assert.deepEqual([records[0].top, records[0].start, records[0].inProgress, records[0].prsKnown], ['R-1', ['R-2'], ['R-W', 'R-V'], true]);
  // A line written before a field existed: no start list, no in-progress list (null, not empty), not read.
  const old = readTopRecords(`${JSON.stringify({ at: at(2, 8), repo: 'o/r', top: 'R-1', ready: ['R-1'] })}\n`, NOW).records[0];
  assert.deepEqual([old.start, old.inProgress, old.prsKnown], [null, null, false]);
});

test('ready work left idle: a row being built in a worktree is started, not idle; one never started is idle, and the top-ranked one is marked', () => {
  const look = (day, hour, top, start, inProgress) => ({ at: Date.parse(at(day, hour)), repo: 'o/r', top, start, ...(inProgress ? { inProgress } : { inProgress: null }), prsKnown: true });
  const run = (records, prs) => idleReady(records, prs, { repo: 'o/r', from: win.from, to: NOW });
  const idleOf = (r) => r.days.map((d) => [d.day, d.idle]);

  // Started in a worktree in the evening, its pull request the next morning: idle on neither day.
  const evening = [
    look(3, 18, 'R-E', ['R-E', 'R-N'], []), // the list says start R-E and R-N
    look(3, 21, 'R-N', ['R-N'], ['R-E']), // a helper is building R-E: it has left the start list
    look(3, 23, 'R-E', ['R-E', 'R-N'], []), // its worktree could not be read at this look, so R-E is back on the list
    look(4, 8, 'R-N', ['R-N'], ['R-E']),
  ];
  const r1 = run(evening, [span(40, at(4, 9), { body: 'Row: R-E' })]);
  assert.deepEqual(idleOf(r1), [['2026-12-03', ['R-N']], ['2026-12-04', ['R-N']]], 'R-E is idle on neither day; R-N, never started, is idle on both');
  // The same looks written before the field existed: read as before, so R-E counts on the 3rd.
  const before = evening.map((x) => ({ ...x, inProgress: null }));
  assert.deepEqual(idleOf(run(before, [span(40, at(4, 9), { body: 'Row: R-E' })])), [['2026-12-03', ['R-E', 'R-N']], ['2026-12-04', ['R-N']]]);

  // A pull request opened that day counts whenever it opened, before the day's last look or after it.
  const r2 = run([look(5, 8, 'R-A', ['R-A', 'R-B']), look(5, 15, 'R-A', ['R-A', 'R-B'])], [span(41, at(5, 9), { body: 'Row: R-A', closed: at(5, 10) }), span(42, at(5, 16), { body: 'Row: R-B' })]);
  assert.deepEqual(idleOf(r2), [['2026-12-05', []]]);

  // The audit's example: 8:00 the list says start R-T and R-B and both are started in worktrees; at 9:45 the list no
  // longer names them (they are in progress); R-T's pull request opens at 10:30 and R-B's the next day.
  const audit = [look(6, 8, 'R-T', ['R-T', 'R-B'], []), look(6, 9, 'R-C', [], ['R-T', 'R-B']), look(7, 8, 'R-C', [], ['R-B'])];
  audit[1].at = Date.parse(at(6, 9, 45));
  const r3 = run(audit, [span(43, at(6, 10, 30), { body: 'Row: R-T' }), span(44, at(7, 9), { body: 'Row: R-B' })]);
  assert.deepEqual(idleOf(r3), [['2026-12-06', []], ['2026-12-07', []]]);
  assert.deepEqual([r3.judged, r3.idleRowDays, r3.daysWithIdle], [2, 0, 0]);
  const clean = renderKeepsGoing({ keep: { wait: null, dups: null, live: null, idle: r3, days: 20, topFile: '/f' } }).join('\n');
  assert.match(clean, /\*\*Ready work left idle:\*\* \*\*0\*\* row-days a row ready\.mjs said to start was not started by the day's end, on 0 days of 2 judged/);
  assert.doesNotMatch(clean, /\nDays: |Top card|off the list|Not taken|never lowers/, 'no fault anywhere on the page');

  // Idle rows are named in rank order (the start list's order), the list's top-ranked row marked.
  const r4 = run([look(8, 8, 'R-1', ['R-1', 'R-2', 'R-3'], []), look(9, 8, 'R-9', ['R-4', 'R-5'], [])], [span(45, at(8, 9), { body: 'Row: R-2' })]);
  assert.deepEqual(r4.days.map((d) => [d.day, d.top, d.idle]), [['2026-12-08', 'R-1', ['R-1', 'R-3']], ['2026-12-09', 'R-9', ['R-4', 'R-5']]]);
  const page = renderKeepsGoing({ keep: { wait: null, dups: null, live: null, idle: r4, days: 20, topFile: '/f' } }).join('\n');
  assert.match(page, /Days: 2026-12-08 R-1 \(top-ranked\), R-3 \(of start: R-1, R-2, R-3\); 2026-12-09 R-4, R-5 \(of start: R-4, R-5\)\./);
  assert.match(page, /a look that day recorded it as in progress in a helper's worktree/);
  assert.match(page, /Idle rows are named in rank order with the list's top-ranked row marked/);
});

// ---------- the page ----------

test('page: a wait counted as over the line never prints as the line itself', () => {
  const M = 60_000;
  const page = (over, excused = []) => renderKeepsGoing({ keep: { wait: { measured: 4, median: 0, longest: over[0], over, excused, left: [], readyAfterMerge: [] }, dups: null, live: null, top: null, days: 20 } }).join('\n');
  // 30 minutes 20 seconds is over the line; rounded to the minute it read "30 minutes", which contradicted the count.
  const text = page([{ number: 1, ms: 30 * M + 20_000 }, { number: 2, ms: 30 * M + 1 }, { number: 3, ms: 30 * M + 40_000 }, { number: 4, ms: 6 * H }], [{ number: 5, ms: 30 * M + 5_000, why: 'x' }]);
  assert.match(text, /waited more than 30 minutes after they were ready with no named reason \(#1 30 minutes 20 seconds, #2 30 minutes 1 seconds, #3 31 minutes, #4 6\.0 hours\)\. Median 0 minutes, longest 30 minutes 20 seconds \(#1\)/);
  assert.match(text, /Excused, over 30 minutes for a named reason: #5 30 minutes 5 seconds \(x\)/);
  assert.doesNotMatch(text, /#\d+ 30 minutes[,)( ](?!\d)/, 'no wait listed as over the line reads as exactly the line');
});

test('page: each O9 line says how it is counted; an unread source says not counted; no record says "not recorded yet"', () => {
  const text = renderKeepsGoing({ keep: {
    wait: { measured: 3, median: 0.5 * H, longest: { number: 2, ms: 6 * H }, over: [{ number: 2, ms: 6 * H }], excused: [], left: [{ number: 9, why: 'no bob/review pass on its final head' }], readyAfterMerge: [] },
    dups: { considered: 4, duplicates: [] },
    live: { done: [{ id: 'R-1', number: 1, goDay: '2026-12-02', mergedAt: 0, days: 0 }], left: [], noReceipt: [], median: 0, longest: { id: 'R-1', days: 0 } },
    idle: { days: [], recorded: 0, judged: 0, idleRowDays: 0, daysWithIdle: 0, unplaced: [] },
    days: 20, topFile: '/h/.bob/next/ready-top.jsonl',
  } }).join('\n');
  assert.match(text, /\*\*Merge wait from ready:\*\* \*\*1\*\* of 3 merges waited more than 30 minutes after they were ready with no named reason \(#2 6\.0 hours\)\. Median 30 minutes/);
  assert.match(text, /Left out, not ready by this test: 1 merge \(1 no bob\/review pass on its final head\): #9\./);
  assert.match(text, /\*\*Duplicate builds:\*\* \*\*0\*\* rows named by more than one pull request, of 4/);
  assert.match(text, /\*\*Go to live:\*\* median \*\*the same day\*\* .* over 1 row done in the month\.\n/);
  assert.doesNotMatch(text, /From the row being written/);
  assert.match(text, /\*\*Ready work left idle:\*\* not recorded yet: no day in the month has a line in \/h\/\.bob\/next\/ready-top\.jsonl \(ready\.mjs writes one each time it prints its list, from 17 Dec 2026\)\./);
  assert.equal((text.match(/How it is counted:/g) ?? []).length, 4); // four lines: "over the cap" and "top card taken" are gone
  assert.doesNotMatch(text, /Top card taken|never lowers/);
  const none = renderKeepsGoing({ keep: { wait: null, dups: null, live: null, top: null, waitWhy: 'x failed', prsWhy: 'y failed', liveWhy: 'z failed', topWhy: 'w failed', days: 1 } }).join('\n');
  assert.match(none, /Merge wait from ready:\*\* not counted: x failed\./);
  assert.match(none, /Duplicate builds:\*\* not counted: y failed\./);
  assert.match(none, /Go to live:\*\* not counted: z failed\./);
  assert.match(none, /Ready work left idle:\*\* not counted: w failed\./);
  assert.match(renderKeepsGoing({ keep: null, light: true }).join('\n'), /Not counted in this light weekly run/);
});

const realGit = { git: (args) => runCmd('git', args, { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }) };
function git(dir, args, date) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env, encoding: 'utf8' });
}

test('scorecard end to end: the O9 section from fake GitHub answers, rows on disk and the top-card record', async () => {
  const dir = tempDir('orch-o9-repo-');
  git(dir, ['init', '-q', '-b', 'main'], at(1, 9));
  mkdirSync(join(dir, 'docs', 'blueprint', 'rows'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'blueprint', 'blueprint.yaml'), 'as_of: 2026-12-01\n');
  writeFileSync(join(dir, 'docs', 'blueprint', 'rows', 'R-A-1.yaml'), 'id: "R-A-1"\ntrigger: "the owner said go on 2 Dec 2026"\nstatus: "done"\nreceipts:\n  - "merged o/r#2 at abc"\n');
  git(dir, ['add', '-A'], at(2, 9));
  git(dir, ['commit', '-q', '-m', 'row'], at(2, 9));
  const home = tempDir('orch-o9-home-');
  mkdirSync(join(home, '.bob', 'next'), { recursive: true });
  writeFileSync(join(home, '.bob', 'next', 'ready-top.jsonl'), `${JSON.stringify({ at: at(2, 8), repo: 'o/r', top: 'R-A-1', ready: ['R-A-1'], prsKnown: true })}\n`);
  const merged = [
    { number: 2, title: 'a', body: 'Row: R-A-1', createdAt: at(2, 10), mergedAt: at(2, 18), files: [{ path: 'a' }], headRefName: 'feat', statusCheckRollup: [run('ci', at(2, 11)), review(at(2, 12))], comments: [] },
    { number: 3, title: 'b', body: 'Row: R-A-1', createdAt: at(3, 10), mergedAt: at(3, 11), files: [{ path: 'b' }], headRefName: 'feat-b', statusCheckRollup: [run('ci', at(3, 10, 30)), review(at(3, 10, 40))], comments: [] },
  ];
  const gh = async (args) => {
    const s = args.join(' ');
    // #4: a second copy of R-A-1 opened in the month and closed without merging; it still counts as building it twice.
    const closed = { number: 4, body: 'Row: R-A-1', createdAt: at(2, 11), mergedAt: null, state: 'CLOSED', headRefName: 'feat-c' };
    const list = s.includes('--state merged') ? merged : s.includes('--state all') ? [...merged.map((p) => ({ ...p, state: 'MERGED' })), closed] : [];
    return { code: 0, stdout: JSON.stringify(list), stderr: '' };
  };
  const lines = [];
  const code = await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--month', '2026-12'], io: { ...realGit, gh }, now: NOW, home, print: (l) => lines.push(l), warn: () => {} });
  assert.ok(code === 0 || code === 1, `exit ${code}`);
  const text = lines.join('\n');
  assert.match(text, /\*\*Merge wait from ready:\*\* \*\*1\*\* of 2 merges waited more than 30 minutes after they were ready with no named reason \(#2 6\.0 hours\)/);
  assert.match(text, /A wait over 30 minutes \(the owner's number, set on 1 Jan 2027; before that the line was 4 hours/);
  assert.match(text, /\*\*Duplicate builds:\*\* \*\*1\*\* row named by more than one pull request, of 3 pull requests opened or merged in the month, or open \(R-A-1: #2, #3, #4, of which #4 closed unmerged\)/);
  assert.match(text, /\*\*Go to live:\*\* median \*\*the same day\*\* from the owner's go to the merge that ticked the row, longest the same day \(R-A-1\), over 1 row done in the month\./);
  assert.doesNotMatch(text, /From the row being written/);
  assert.doesNotMatch(text, /Top card taken/);
  assert.doesNotMatch(text, /Time from go to live: not counted/);
  // The day's only look (8:00 on the 2nd) was recorded before ready.mjs wrote what to start: not judged.
  assert.match(text, /\*\*Ready work left idle:\*\* \*\*0\*\* row-days a row ready.mjs said to start was not started by the day's end, on 0 days of 0 judged/);
  // #4 closed with no close time in the fake, so it can't be placed and is named.
  assert.match(text, /Not seen as a start, no readable opening or closing time: #4\./);
  // More work open at once is never a fault: no such line, and no fixed count anywhere on the page.
  assert.doesNotMatch(text, /Over the cap|over the cap|Free slots|pull requests open at once/);
});

// ---------- ready work left idle (no fixed count of helpers: the owner, 1 Jan 2027) ----------

const span = (number, created, { merged = null, closed = null, state = merged ? 'MERGED' : closed ? 'CLOSED' : 'OPEN', body = '', headRefName = `feat-${number}` } = {}) => ({ number, createdAt: created, mergedAt: merged, closedAt: closed, state, body, headRefName });

test('open spans: opened to merged or closed, still open to now; roadmap ticks and unplaceable ones are left out', () => {
  const s = openSpans([
    span(1, at(2, 9), { merged: at(2, 12) }), span(2, at(2, 9), { closed: at(2, 10) }), span(3, at(2, 9)),
    span(4, at(2, 9), { merged: at(2, 10), headRefName: 'bob/tick-R-X-1' }), { number: 5, createdAt: at(2, 9), state: 'CLOSED', headRefName: 'x' },
    span(1, at(2, 9), { merged: at(2, 12) }),
  ], { to: NOW });
  assert.deepEqual(s.spans.map((x) => [x.number, x.end]), [[1, Date.parse(at(2, 12))], [2, Date.parse(at(2, 10))], [3, null]]);
  assert.deepEqual(s.unplaced, [5]);
});

test('ready work left idle: judged against the start list ready.mjs recorded; rows it said to wait on never count; unknown is not judged', () => {
  const rec = (day, hour, ready, start, prsKnown = true) => ({ at: Date.parse(at(day, hour)), repo: 'o/r', top: ready[0] ?? null, ready, start, prsKnown });
  const records = [
    rec(2, 8, ['R-1'], ['R-1']), // replaced by the day's last look
    // ready.mjs said to start nothing (running work whose files are not known): start is empty, 0 idle.
    rec(2, 15, ['R-OR-09', 'R-BP-4'], []),
    // 0 running, 3 unlisted rows: ready.mjs said start the top one alone; it was started, so 0 idle.
    rec(3, 9, ['R-U1', 'R-U2', 'R-U3'], ['R-U1']),
    // A row whose tick merged before the look (a checkout that had not pulled it): done, so not idle.
    rec(4, 15, ['R-DONE', 'R-W'], ['R-DONE', 'R-W']),
    // An old record, written before ready.mjs recorded what to start: not judged, never guessed.
    rec(5, 9, ['R-OLD'], null),
    rec(6, 9, ['R-7'], ['R-7'], false),
    { ...rec(7, 9, ['R-8'], ['R-8']), repo: 'other/repo' },
    rec(20, 9, ['R-TODAY'], ['R-TODAY']), // NOW is noon on the 20th: the day is not over
  ];
  const prs = [
    span(11, at(3, 10), { body: 'Row: R-U1', merged: at(3, 18) }),
    span(12, at(4, 18), { body: 'Row: R-ELSE', merged: at(4, 20) }), // another row started: R-W is still idle
    span(13, at(5, 10), { body: 'Row: R-W', merged: at(5, 12) }), // R-W started the next day: idle on the 4th
  ];
  const doneAt = new Map([['R-DONE', Date.parse(at(4, 14))]]);
  const r = idleReady(records, prs, { repo: 'o/r', from: win.from, to: NOW, doneAt });
  assert.deepEqual(r.days.map((d) => [d.day, d.idle, d.unjudged]), [
    ['2026-12-02', [], false],
    ['2026-12-03', [], false],
    ['2026-12-04', ['R-W'], false],
    ['2026-12-05', [], 'no-start'],
    ['2026-12-06', [], 'no-github'],
    ['2026-12-20', [], 'not-over'],
  ]);
  assert.deepEqual([r.recorded, r.judged, r.idleRowDays, r.daysWithIdle], [6, 3, 1, 1]);
  // ready.mjs's record line carries the start list it printed.
  const line = JSON.parse(topRecordLine({ repo: 'o/r', start: [{ id: 'R-1' }, { id: 'R-2' }], plan: { start: ['R-1'] }, prsKnown: true }, NOW));
  assert.deepEqual([line.top, line.start], ['R-1', ['R-1']]);
  assert.deepEqual(readTopRecords(`${JSON.stringify({ at: at(2, 8), repo: 'o/r', top: null, ready: [] })}\n`, NOW).records[0].start, null);
});

test('ready work left idle: a line is read as older by its shape (no in-progress field), never by its date, and the page says which days', () => {
  // Both lines are dated after 1 Jan 2027. The first came from the older ready.mjs (no inProgress field, as it wrote
  // them until the new code merged); the second from the new one. Read through readTopRecords, as the scorecard does.
  const jan = (day, hour) => new Date(2027, 0, day, hour).toISOString();
  const text = [
    { at: jan(5, 9), repo: 'o/r', top: 'R-1', ready: ['R-1', 'R-2'], start: ['R-1'], prsKnown: true },
    { at: jan(6, 9), repo: 'o/r', top: 'R-1', start: ['R-1', 'R-2'], inProgress: ['R-2'], prsKnown: true },
  ].map((x) => JSON.stringify(x)).join('\n');
  const now = new Date(2027, 0, 10, 12);
  const { records, bad } = readTopRecords(text, now);
  assert.equal(bad, 0);
  assert.deepEqual(records.map((x) => x.inProgress), [null, ['R-2']]);
  const r = idleReady(records, [], { repo: 'o/r', from: new Date(2027, 0, 1), to: now });
  assert.deepEqual(r.days.map((d) => [d.day, d.older, d.idle]), [['2027-01-05', true, ['R-1']], ['2027-01-06', false, ['R-1']]]);
  const page = renderKeepsGoing({ keep: { wait: null, dups: null, live: null, idle: r, days: 31, topFile: '/f' } }).join('\n');
  assert.match(page, /\nJudged from a look written by the older ready\.mjs \(its line has no in-progress field: its start list stopped at 3 per project and it recorded no rows in progress\): 2027-01-05\.\n/);
  assert.match(page, /a line with no in-progress field was written by the older ready\.mjs, whose list stopped at 3 per project, so a day judged from one could count at most 3/);
  assert.match(page, /a line with no in-progress field does not record this, whatever its date/);
  assert.doesNotMatch(page, /before 1 Jan 2027|lines written before/);
  // A day whose every look has the field says nothing of older lines; one older look among newer ones still names the day.
  const newer = idleReady(records.slice(1), [], { repo: 'o/r', from: new Date(2027, 0, 1), to: now });
  assert.doesNotMatch(renderKeepsGoing({ keep: { wait: null, dups: null, live: null, idle: newer, days: 31, topFile: '/f' } }).join('\n'), /Judged from a look written by the older/);
  const mixed = idleReady([{ ...records[0], at: Date.parse(jan(6, 8)) }, records[1]], [], { repo: 'o/r', from: new Date(2027, 0, 1), to: now });
  assert.deepEqual(mixed.days.map((d) => [d.day, d.older]), [['2027-01-06', true]]);
});

test('ready work left idle: no ceiling of 3: every listed row that nothing started counts, whatever else was open or opened', () => {
  const rec = (day, hour, start) => ({ at: Date.parse(at(day, hour)), repo: 'o/r', top: start[0], ready: start, start, prsKnown: true });
  const six = ['R-a', 'R-b', 'R-c', 'R-d', 'R-e', 'R-f'];
  const r = idleReady([
    rec(9, 9, six), // 1 already open, an off-list row and R-b started later: the other five are idle (the old count stopped at 1)
    rec(10, 9, ['R-1', 'R-2', 'R-3']), // three other pull requests opened: all three listed rows are still idle (the old count said 0)
    rec(11, 9, six), // every one started: none idle, however many ran at once
  ], [
    span(40, at(9, 8), { body: 'Row: R-RUN', merged: at(9, 20) }),
    span(41, at(9, 11), { body: 'Row: R-z', merged: at(9, 19) }), span(45, at(9, 12), { body: 'Row: R-b', merged: at(9, 19) }),
    span(42, at(10, 10), { body: 'Row: R-x', merged: at(10, 18) }), span(43, at(10, 11), { body: 'Row: R-y', merged: at(10, 18) }),
    span(44, at(10, 12), { body: 'No row: a fix', merged: at(10, 18) }),
    ...six.map((id, i) => span(50 + i, at(11, 10, i), { body: `Row: ${id}` })),
    { number: 60, createdAt: at(11, 9), state: 'CLOSED', headRefName: 'x', body: 'Row: R-q' }, // no close time: can't be placed
  ], { repo: 'o/r', from: win.from, to: NOW });
  assert.deepEqual(r.days.map((d) => [d.day, d.idle]), [
    ['2026-12-09', ['R-a', 'R-c', 'R-d', 'R-e', 'R-f']],
    ['2026-12-10', ['R-1', 'R-2', 'R-3']],
    ['2026-12-11', []],
  ]);
  assert.deepEqual([r.judged, r.idleRowDays, r.daysWithIdle, r.unplaced], [3, 8, 2, [60]]);
  assert.ok(!('free' in r.days[0]) && !('running' in r.days[0]), 'no slots are counted');
});

test('open spans: a pull request opened after the window is outside it, not an unreadable gap', () => {
  const s = openSpans([span(1, new Date(2027, 0, 20).toISOString())], { to: NOW });
  assert.deepEqual([s.spans, s.unplaced], [[], []]);
});

test('the scorecard never counts more work open at once as a fault: no "over the cap" measure, and idle work is said without a fixed count', () => {
  assert.equal(maximizer.overCap, undefined);
  assert.equal(maximizer.idleSlots, undefined);
  const idle = { days: [{ day: '2026-12-03', start: ['R-1', 'R-2', 'R-3', 'R-4', 'R-5'], idle: ['R-1', 'R-3', 'R-4', 'R-5'], unjudged: false }, { day: '2026-12-04', start: [], idle: [], unjudged: 'no-start' }], recorded: 2, judged: 1, idleRowDays: 4, daysWithIdle: 1, unplaced: [] };
  const text = renderKeepsGoing({ keep: { wait: null, dups: null, live: null, top: null, idle, days: 20, topFile: '/h/r.jsonl' } }).join('\n');
  assert.match(text, /\*\*Ready work left idle:\*\* \*\*4\*\* row-days a row ready.mjs said to start was not started by the day's end, on 1 day of 1 judged \(2 recorded of 20 in the month\)\.\nDays: 2026-12-03 R-1, R-3, R-4, R-5 \(of start: R-1, R-2, R-3, R-4, R-5\)\.\nNot judged, its last look was recorded before ready.mjs wrote what to start: 2026-12-04\./);
  assert.match(text, /with no fixed count of helpers/);
  assert.match(text, /There is no ceiling, so six rows listed and none started is six/);
  assert.doesNotMatch(text, /Over the cap|Free slots|cap of|slots still free|pull requests open at once/);
  const none = renderKeepsGoing({ keep: { wait: null, dups: null, live: null, top: null, idle: null, prsWhy: 'y failed', days: 1 } }).join('\n');
  assert.match(none, /Ready work left idle:\*\* not counted: y failed\./);
  assert.doesNotMatch(none, /Over the cap/);
});
