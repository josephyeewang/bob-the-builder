// The touch count, the review-findings repeats, the kept scorecard with its trend, and the printed scorecard jobs.
// Every record is a fixture in a temp folder; no real chat record, GitHub or launchd is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { runCmd } from '../../ao/review/io.mjs';
import { countTouches, githubComments, isoWeek, ownerTurn, projectOf, readClaude, readCodex, readWeek, run as touches, saveWeeks, summary, textCounts, weekly } from './touches.mjs';
import { findingDay, findingRepeats, readFindings } from './findings.mjs';
import { readSaved, savedBase, trendLines } from './saved.mjs';
import { jobArgs, LABELS, plist } from './launchd.mjs';
import { run as scorecard, weekWindow } from './scorecard.mjs';

const SECRET = 'zebra-umbrella-41';
const NOW = new Date(2026, 11, 16, 12, 0, 0); // Wednesday 16 Dec 2026, local noon
const at = (d, h = 10, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const capture = () => { const lines = []; return { lines, print: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`) }; };
const human = (over = {}) => ({ type: 'user', isSidechain: false, origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', sessionId: 's1', timestamp: at(14), cwd: '/work/demo-app', message: { role: 'user', content: `please ${SECRET}` }, ...over });

// ---------- which records are the owner's ----------

test('touches: only the owner\'s own turns count; tool results, system text, summaries and other sessions do not', () => {
  const yes = [
    ['a typed message', human()],
    ['an older record with no origin fields', human({ origin: undefined, promptSource: undefined, turnOrigin: undefined })],
    ['a queued message', human({ promptSource: 'queued' })],
    ['a slash command', human({ message: { content: '<command-name>/bob</command-name>' } })],
    ['a "!" shell line', human({ message: { content: '<bash-input>ls</bash-input>' } })],
    ['text parts with an image', human({ message: { content: [{ type: 'text', text: 'look' }, { type: 'image' }] } })],
  ];
  const no = [
    ['a tool result', human({ toolUseResult: { stdout: 'x' }, message: { content: [{ type: 'tool_result', content: 'x' }] } })],
    ['a tool result part alone', human({ message: { content: [{ type: 'tool_result', content: 'x' }] } })],
    ['a meta line', human({ isMeta: true })],
    ['a compaction summary', human({ isCompactSummary: true })],
    ['a sidechain', human({ isSidechain: true })],
    ['a message from another session', human({ origin: { kind: 'peer', from: 'uds:/x' }, promptSource: 'system', turnOrigin: 'peer' })],
    ['a task notice', human({ origin: { kind: 'task-notification' }, turnOrigin: 'task_notification', promptSource: 'system' })],
    ['a system line by source alone', human({ promptSource: 'system' })],
    ['a system reminder with no origin', human({ origin: undefined, promptSource: undefined, turnOrigin: undefined, message: { content: '<system-reminder>x</system-reminder>' } })],
    ['cross-session text with no origin', human({ origin: undefined, promptSource: undefined, turnOrigin: undefined, message: { content: '<cross-session-message from="x">hi</cross-session-message>' } })],
    ['command output', human({ message: { content: '<local-command-stdout>ok</local-command-stdout>' } })],
    ['an interruption marker', human({ message: { content: '[Request interrupted by user]' } })],
    ['an assistant line', { ...human(), type: 'assistant' }],
    ['no time', human({ timestamp: 'never' })],
  ];
  for (const [name, o] of yes) assert.ok(ownerTurn(o), name);
  for (const [name, o] of no) assert.equal(ownerTurn(o), null, name);
  // Pastes are counted on their own; a turn of pastes only is not a typed message.
  assert.deepEqual(textCounts('<pasted_content>a</pasted_content>\n<pasted_content n="2">b</pasted_content>'), { typed: false, pastes: 2 });
  // As Claude Code writes them: the closing tag carries the id too.
  assert.deepEqual(textCounts('<pasted_content id="35d8">a\nb</pasted_content id="35d8">\n\nwhat do you think'), { typed: true, pastes: 1 });
  assert.deepEqual(textCounts('<pasted_content id="1">a</pasted_content id="1">'), { typed: false, pastes: 1 });
  assert.deepEqual(textCounts('see this <pasted_content>a</pasted_content>'), { typed: true, pastes: 1 });
  const p = ownerTurn(human({ message: { content: '<pasted_content>big</pasted_content>' } }));
  assert.equal(p.typed, false);
  assert.equal(p.pastes, 1);
  assert.equal(projectOf('/work/demo-app/.claude/worktrees/agent-1/sub'), '/work/demo-app');
});

test('touches: ISO weeks, checked against known dates', () => {
  assert.equal(isoWeek(new Date(2026, 0, 1)), '2026-W01'); // a Thursday
  assert.equal(isoWeek(new Date(2025, 11, 29)), '2026-W01'); // the Monday of that week, still 2025
  assert.equal(isoWeek(new Date(2021, 0, 3)), '2020-W53');
  assert.equal(isoWeek(new Date(2024, 11, 30)), '2025-W01');
  assert.equal(isoWeek(new Date(2026, 11, 16)), '2026-W51');
  assert.equal(isoWeek(new Date(2026, 11, 13)), '2026-W50'); // a Sunday ends its week
});

test('touches: messages, tabs per day, and the front-door heuristic (the busiest tab of a project-day)', () => {
  const t = (session, d, h, project = '/work/demo-app', typed = true, pastes = 0) => ({ session, at: new Date(2026, 11, d, h), project, typed, pastes });
  const turns = [
    t('a', 14, 9), t('a', 14, 10), t('a', 14, 11), t('b', 14, 12), t('c', 14, 13), // Monday: a is the front door; 2 outside
    t('b', 15, 9), t('c', 15, 10), // Tuesday: a tie; b came first, so c's 1 is outside
    t('a', 16, 9, '/work/demo-app', false, 2), // paste only: no message, 2 pastes
    t('z', 14, 9, '/work/other-app'),
  ];
  const w = weekly(turns)['2026-W51'];
  const s = summary(w['/work/demo-app']);
  assert.equal(s.messages, 7);
  assert.equal(s.outside, 3);
  assert.equal(s.pastes, 2);
  assert.equal(s.pasteOnly, 1);
  assert.equal(s.activeDays, 2);
  assert.equal(s.tabsPerDayMean, 2.5);
  assert.equal(s.tabsPerDayMost, 3);
  assert.equal(summary(w['/work/other-app']).outside, 0);
});

/** A fake home with Claude Code and Codex records for the fake project /work/demo-app. */
function fakeHome() {
  const home = tempDir('orch-touches-');
  const proj = join(home, '.claude', 'projects', '-work-demo-app');
  mkdirSync(proj, { recursive: true });
  const lines = (list) => `${list.map((o) => JSON.stringify(o)).join('\n')}\n`;
  writeFileSync(join(proj, 's1.jsonl'), lines([
    human({ timestamp: at(14, 9) }), human({ timestamp: at(14, 10) }),
    human({ toolUseResult: 'x', message: { content: [{ type: 'tool_result', content: SECRET }] } }),
    { type: 'assistant', message: { content: SECRET }, timestamp: at(14, 9) },
    human({ timestamp: at(14, 11), cwd: '/work/demo-app/.claude/worktrees/w1', message: { content: `<pasted_content>${SECRET}</pasted_content>` } }),
  ]));
  writeFileSync(join(proj, 's2.jsonl'), lines([human({ sessionId: 's2', timestamp: at(14, 12) })]));
  mkdirSync(join(proj, 's1', 'subagents'), { recursive: true });
  writeFileSync(join(proj, 's1', 'subagents', 'x.jsonl'), lines([human({ sessionId: 'sub', timestamp: at(14, 9) })])); // not the top level
  const old = join(proj, 'old.jsonl');
  writeFileSync(old, lines([human({ sessionId: 'old', timestamp: at(1, 9) })]));
  utimesSync(old, new Date(2026, 10, 1), new Date(2026, 10, 1)); // unchanged since long before: not opened
  mkdirSync(join(home, '.codex', 'sessions', '2026', '12', '15'), { recursive: true });
  writeFileSync(join(home, '.codex', 'sessions', '2026', '12', '15', 'rollout-1.jsonl'), lines([{ type: 'session_meta', payload: { id: 'cx1', cwd: '/work/demo-app' } }]));
  writeFileSync(join(home, '.codex', 'history.jsonl'), lines([
    { session_id: 'cx1', ts: Math.floor(new Date(2026, 11, 15, 9).getTime() / 1000), text: SECRET },
    { session_id: 'cx-unknown', ts: Math.floor(new Date(2026, 11, 15, 9).getTime() / 1000), text: SECRET },
  ]));
  return home;
}

test('touches: reads only the top-level records changed in the window, maps worktrees and Codex sessions to their project', async () => {
  const home = fakeHome();
  const since = new Date(2026, 11, 14);
  const c = await readClaude({ home, since });
  assert.equal(c.files, 2); // s1 and s2; old.jsonl was not opened; subagents are not read
  assert.equal(c.turns.length, 4);
  assert.ok(c.turns.every((t) => t.project === '/work/demo-app'));
  const x = await readCodex({ home, since });
  assert.deepEqual(x.turns.map((t) => t.project).sort(), ['(Codex, folder unknown)', '/work/demo-app']);
  const r = await countTouches({ home, since });
  const s = summary(r.weeks['2026-W51']['/work/demo-app']);
  assert.equal(s.messages, 3 + 1); // s1 two, s2 one (Monday); Codex cx1 one (Tuesday)
  assert.equal(s.pastes, 1);
  assert.equal(s.outside, 1); // Monday: s1 is the front door, s2's one is outside
  assert.equal(JSON.stringify(r).includes(SECRET), false, 'no message text is kept');
});

test('touches: the command prints and saves counts only, never message text', async () => {
  const home = fakeHome();
  const out = capture();
  assert.equal(await touches({ argv: ['--weeks', '2', '--save'], home, now: NOW, ...out }), 0);
  const text = out.lines.join('\n');
  assert.match(text, /2026-W51\* demo-app/, 'the week not over yet is marked');
  assert.match(text, /heuristic/);
  assert.equal(text.includes(SECRET), false);
  const saved = readdirSync(join(home, '.bob', 'measures'));
  assert.ok(saved.includes('touches-2026-W51.json'), saved.join(','));
  const body = readFileSync(join(home, '.bob', 'measures', 'touches-2026-W51.json'), 'utf8');
  assert.equal(body.includes(SECRET), false);
  assert.equal(JSON.parse(body).projects['/work/demo-app'].messages, 4);
  assert.equal(await touches({ argv: ['--weeks', 'x'], home, now: NOW, ...capture() }), 2);
});

// ---------- review findings ----------

test('findings: a kind of Material finding on a second pull request within 30 days repeats; minor, other repos and the same pull request do not', () => {
  const f = (pr, date, kind, severity = 'material', repo = 'o/r') => JSON.stringify({ repo, pr, sha: 'a'.repeat(40), date, severity, kind });
  const text = [f(1, '2026-11-02', 'missing-test'), f(1, '2026-11-03', 'missing-test'), // one pull request = one occasion
    f(2, '2026-11-20', 'missing-test'), // a repeat, 18 days later
    f(3, '2026-10-01', 'wrong-total'), f(4, '2026-11-05', 'wrong-total'), // 35 days apart: not a repeat
    f(5, '2026-11-06', 'style', 'minor'), f(6, '2026-11-07', 'style', 'minor'), // minor: not counted
    f(7, '2026-11-08', 'missing-test', 'material', 'o/other'), // another repository
    'not json', JSON.stringify({ repo: 'o/r', pr: 9, date: '2026-11-09', severity: 'material', kind: 'Not Kebab' })].join('\n');
  const r = readFindings('/x', () => text);
  assert.equal(r.bad, 2);
  const win = { from: new Date(2026, 10, 1), to: new Date(2026, 11, 1) };
  const rep = findingRepeats(r.findings, { repo: 'o/r', ...win });
  assert.deepEqual(rep.repeats, [{ kind: 'missing-test', first: { pr: 1, day: '2026-11-02' }, second: { pr: 2, day: '2026-11-20' } }]);
  assert.equal(rep.inMonth, 4);
  assert.equal(rep.kinds, 2);
  assert.deepEqual(readFindings('/x', () => { const e = new Error('gone'); e.code = 'ENOENT'; throw e; }), { missing: true });
  assert.equal(findingDay('2026-11-02'), '2026-11-02');
  assert.equal(findingDay(new Date(2026, 10, 2, 23).toISOString()), '2026-11-02');
  assert.equal(findingDay('yesterday'), null);
});

// ---------- the kept scorecard and its trend ----------

function repo() {
  const dir = tempDir('orch-keep-');
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  return dir;
}
const realGit = { git: (args) => runCmd('git', args, { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }) };
/** A fake gh: the owner's login, the repository's comments (author and time), and merged pull requests. Records calls. */
function fakeGh({ comments = [], prs = [] } = {}) {
  const calls = [];
  return {
    calls,
    io: {
      ...realGit,
      gh: async (args) => {
        calls.push(args);
        if (args[0] === 'api' && args[1] === 'user') return { code: 0, stdout: 'owner-login\n', stderr: '' };
        if (args[0] === 'api' && args[1] === '--paginate') return { code: 0, stdout: comments.map(([who, at, body = 'thanks, go ahead']) => JSON.stringify({ who, at, body })).join('\n'), stderr: '' };
        if (args[0] === 'pr') return { code: 0, stdout: JSON.stringify(prs), stderr: '' };
        return { code: 1, stdout: '', stderr: 'unexpected' };
      },
    },
  };
}
/** Fake chat records: n owner messages on `at`'s day, alternating two tabs, one minute apart. */
const touchesOf = (n, at, dir) => async () => {
  const project = realpathSync(dir);
  const turns = Array.from({ length: n }, (_, i) => ({ session: i % 2 ? 'a' : 'b', at: new Date(at.getFullYear(), at.getMonth(), at.getDate(), 9, i), project, typed: true, pastes: 0, source: 'claude' }));
  return { weeks: weekly(turns), turns, notes: ['fake records'], partial: false };
};
const kept = (home) => join(home, '.bob', 'measures');

test('scorecard: the weekly light run covers the week just ended (Monday to Sunday), reads no merged pull requests, and trends week against week', async () => {
  const dir = repo();
  const home = tempDir('orch-keep-home-');
  const findings = join(home, '.bob', 'review', 'findings.jsonl');
  mkdirSync(join(home, '.bob', 'review'), { recursive: true });
  // The file's first line for o/r is 30 days before the week's first day, so the file covers the week and the 30 days
  // a repeat looks back.
  writeFileSync(findings, `${JSON.stringify({ repo: 'o/r', pr: 9, sha: 'c', date: '2026-10-31', severity: 'minor', kind: 'unclear-copy' })}\n${JSON.stringify({ repo: 'o/r', pr: 1, sha: 'a', date: '2026-12-01', severity: 'material', kind: 'missing-test' })}\n`);
  const argv = ['--dir', dir, '--repo', 'o/r', '--light', '--save'];
  // Monday 7 Dec: the week just ended is W49 (30 Nov to 6 Dec).
  // Under the owner's name: one comment he typed, and three Bob's tools posted (a review, an approval record, an alert).
  const gh1 = fakeGh({ comments: [
    ['owner-login', '2026-12-03T09:00:00Z', '**Bob review: 1 Material finding(s) on `abc1234`.** This pull request does not merge until…'],
    ['owner-login', '2026-12-03T10:00:00Z', '**Owner approval recorded for an ask-first change** on `abc123456789`…'],
    ['owner-login', '2026-12-04T10:00:00Z', '@owner-login the gate is stuck\n\n<sub>key: gate-stuck · 2026-12-04T10:00:00.000Z · sent at most once a day per key</sub>\n'],
    ['owner-login', '2026-12-02T10:00:00Z'], ['someone-else', '2026-12-02T11:00:00Z'], ['owner-login', '2026-12-07T09:00:00Z']] });
  const first = capture();
  assert.equal(await scorecard({ argv, io: gh1.io, now: new Date(2026, 11, 7, 8, 30), home, countTouchesFn: touchesOf(4, new Date(2026, 11, 1), dir), ...first }), 0);
  const t1 = first.lines.join('\n');
  assert.match(t1, /# Scorecard: o\/r, week 2026-W49 \(2026-11-30 to 2026-12-06\) \(light weekly run\)/);
  assert.match(t1, /## Rework rate\n\nNot counted in this light weekly run/);
  assert.equal(gh1.calls.some((a) => a[0] === 'pr'), false, 'no merged pull request reads');
  assert.match(t1, /Source used: the review findings file .*findings\.jsonl\./);
  assert.match(t1, /Review findings: \*\*0\*\* kinds of Material finding came back within 30 days in the week/);
  assert.doesNotMatch(t1, /Audit ledger:/, 'the findings file, when it holds this repository, replaces the ledger');
  assert.match(t1, /- Your own comments on GitHub: not counted: needs a way to tell the comments the owner typed from those AI tabs write .* \(this week: 4 comments under your name on o\/r's pull requests and issues, 3 of them from Bob's tools, 1 with no marker\)\./);
  assert.match(t1, /\| 2026-W49 \| 4 \| 0 \| 2, 2 \| 2 \|\n/);
  assert.match(t1, /No earlier saved light weekly scorecard/);
  assert.ok(existsSync(join(kept(home), 'scorecard-2026-W49-light.md')));
  assert.ok(existsSync(join(kept(home), 'touches-2026-W49.json')));

  // A week later: W50 (7 to 13 Dec), against W49.
  writeFileSync(findings, `${readFileSync(findings, 'utf8')}${JSON.stringify({ repo: 'o/r', pr: 2, sha: 'b', date: '2026-12-08', severity: 'material', kind: 'missing-test' })}\n`);
  const second = capture();
  assert.equal(await scorecard({ argv, io: fakeGh().io, now: new Date(2026, 11, 14, 8, 30), home, countTouchesFn: touchesOf(10, new Date(2026, 11, 8), dir), ...second }), 0);
  const t2 = second.lines.join('\n');
  assert.match(t2, /week 2026-W50 \(2026-12-07 to 2026-12-13\)/);
  assert.match(t2, /`missing-test`: #1 on 2026-12-01, then #2 on 2026-12-08\./);
  assert.match(t2, /## Change since the last light weekly scorecard\n\nSaved pages are named by the week they cover \(scorecard-2026-W50-light\)[^\n]*\n\nAgainst week 2026-W49 \(2026-11-30 to 2026-12-06\) \(saved 2026-12-07\)\./);
  assert.match(t2, /- Repeats in review findings: 0 → 1 \(up 1\)\./);
  assert.doesNotMatch(t2, /Repeats in the audit ledger/, 'only the source the page used');
  assert.match(t2, /- Owner messages: 4 → 10 \(up 6\)\./);
  assert.match(t2, /- Owner messages outside the front door: 2 → 5 \(up 3\)\./);
  assert.doesNotMatch(t2, /comments on GitHub: \d+ →/, 'not a touch count, so no trend');
  assert.doesNotMatch(t2, /Rework rate: |Merge wait \(median\)/, 'rework and merge wait trend only month against month');
  const k = JSON.parse(readFileSync(join(kept(home), 'scorecard-2026-W50-light.json'), 'utf8'));
  assert.equal(k.measures.findingRepeats, 1);
  assert.equal(k.measures.touches.messages, 10);
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--light', '--month', '2026-11'], io: fakeGh().io, now: new Date(2026, 11, 14), home, ...capture() }), 2);
});

// The day an earlier page was saved is printed as the Mac's local day. CI runs in UTC, where the local day and the UTC
// day are the same, so the test above can't catch the UTC day coming back there. This runs it again in a child process
// set to a zone east of UTC, where a page saved at 08:30 on Monday has a UTC time on Sunday.
test('scorecard: the day an earlier page was saved is the local day, also east of UTC (run in a child process set to Asia/Tokyo)', { skip: process.env.BOB_KEEP_TZ_CHILD === '1' }, () => {
  // The child is its own test run (not a part of this one), with a reporter whose totals can be read.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', '^scorecard: (the weekly light run covers the week just ended|on a Monday the 1st)', fileURLToPath(import.meta.url)], { encoding: 'utf8', env: { ...env, TZ: 'Asia/Tokyo', BOB_KEEP_TZ_CHILD: '1' } });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 0, out.slice(-3000));
  assert.match(out, /^# pass 2$/m, 'both tests ran there');
  assert.match(out, /^# fail 0$/m);
});

test('scorecard: a window the findings file does not cover with its 30-day look-back is counted from the audit ledger, and says so', async () => {
  const dir = repo();
  const home = tempDir('orch-keep-home-');
  const findings = join(home, '.bob', 'review', 'findings.jsonl');
  mkdirSync(join(home, '.bob', 'review'), { recursive: true });
  // The review started writing the file on 11 Dec.
  writeFileSync(findings, [
    { repo: 'o/r', pr: 1, sha: 'a', date: '2026-12-11', severity: 'material', kind: 'missing-test', id: 'aaaaaaaaaaa1' },
    { repo: 'o/r', pr: 2, sha: 'b', date: '2026-12-20', severity: 'material', kind: 'missing-test', id: 'aaaaaaaaaaa2' },
  ].map((o) => `${JSON.stringify(o)}\n`).join(''));
  const run = async (argv, now) => { const c = capture(); await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', ...argv], io: fakeGh().io, now, home, countTouchesFn: touchesOf(1, new Date(2026, 11, 21), dir), ...c }); return c.lines.join('\n'); };
  const note = (needed) => new RegExp(`Source used: the audit ledger, because the review's findings record for o/r starts on 2026-12-11 \\(.*findings\\.jsonl\\), and a repeat in this (week|month) looks back 30 days, to ${needed}; earlier days come from the audit ledger, so the whole \\1 is counted from it\\.`);
  // The week of 21 Dec starts 10 days after the file's first line: a repeat on 21 Dec looks back to 21 Nov, which the
  // file never saw, so the ledger is used.
  const week = await run(['--light', '--week', '2026-W52'], new Date(2027, 0, 4, 8));
  assert.match(week, note('2026-11-21'));
  assert.doesNotMatch(week, /Review findings: \*\*/);
  // December, the same.
  assert.match(await run(['--month', '2026-12'], new Date(2027, 0, 4, 8)), note('2026-11-01'));
  // The week of 11 Jan 2027 looks back to 12 Dec, inside the file: the file is used.
  assert.match(await run(['--light', '--week', '2027-W02'], new Date(2027, 0, 18, 8)), /Source used: the review findings file /);
});

test('scorecard: on a Monday the 1st the monthly and the weekly pages are kept apart, and each trends only against its own kind', async () => {
  const dir = repo();
  const home = tempDir('orch-keep-home-');
  const monday1st = new Date(2027, 1, 1, 8, 0); // Monday 1 Feb 2027
  assert.equal(monday1st.getDay(), 1);
  const merged = (n, day, fix, file = 'a.mjs') => ({ number: n, title: fix ? 'fix thing' : 'add thing', body: '', createdAt: new Date(2027, 0, day, 9).toISOString(), mergedAt: new Date(2027, 0, day, 12).toISOString(), files: [{ path: file }] });
  const full = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--save'], io: fakeGh({ prs: [merged(1, 4), merged(2, 6, true)] }).io, now: monday1st, home, countTouchesFn: touchesOf(3, new Date(2027, 0, 20), dir), ...full }), 0);
  const light = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--light', '--save'], io: fakeGh().io, now: new Date(2027, 1, 1, 8, 30), home, countTouchesFn: touchesOf(3, new Date(2027, 0, 26), dir), ...light }), 0);
  const names = readdirSync(kept(home)).filter((n) => n.startsWith('scorecard-')).sort();
  assert.deepEqual(names, ['scorecard-2027-01-full.json', 'scorecard-2027-01-full.md', 'scorecard-2027-W04-light.json', 'scorecard-2027-W04-light.md']);
  assert.match(readFileSync(join(kept(home), 'scorecard-2027-01-full.md'), 'utf8'), /# Scorecard: o\/r, January 2027\n/);
  assert.match(readFileSync(join(kept(home), 'scorecard-2027-01-full.md'), 'utf8'), /## Rework rate\n\n\*\*50%\*\*/);
  assert.match(light.lines.join('\n'), /No earlier saved light weekly scorecard/, 'the full page of the same day is not the light page\'s baseline');

  // The next month's full page compares with January's full page, not with the light pages saved since.
  const feb = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--light', '--save'], io: fakeGh().io, now: new Date(2027, 1, 8, 8, 30), home, countTouchesFn: touchesOf(2, new Date(2027, 1, 2), dir), ...feb }), 0);
  const merged2 = (n, day, fix, file) => ({ ...merged(n, day, fix, file), createdAt: new Date(2027, 1, day, 9).toISOString(), mergedAt: new Date(2027, 1, day, 12).toISOString() });
  const march = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--save'], io: fakeGh({ prs: [merged2(3, 3, false, 'a.mjs'), merged2(4, 5, false, 'b.mjs'), merged2(5, 9, true, 'a.mjs'), merged2(6, 10, false, 'c.mjs')] }).io, now: new Date(2027, 2, 1, 8, 0), home, countTouchesFn: touchesOf(2, new Date(2027, 1, 2), dir), ...march }), 0);
  const tm = march.lines.join('\n');
  assert.match(tm, /## Change since the last full monthly scorecard\n\nSaved pages[^\n]*\n\nAgainst January 2027 \(saved 2027-02-01\)\./);
  assert.match(tm, /- Rework rate: 50% → 25% \(down 25 points\)\./);
  assert.match(tm, /- Merge wait \(median\): 3\.0 hours → 3\.0 hours\./);
});

test('saved pages: the baseline is the newest whole window of the same kind and repository, started before this one', () => {
  const home = tempDir('orch-keep-home-');
  const dir = join(home, 'm');
  mkdirSync(dir);
  const put = (name, o) => writeFileSync(join(dir, `${name}.json`), JSON.stringify({ made: '2026-12-01T08:00:00Z', measures: {}, ...o }));
  put('scorecard-2026-10-full', { repo: 'o/one', light: false, from: new Date(2026, 9, 1).toISOString(), label: 'October 2026', measures: { rework: { part: 1, whole: 10 } } });
  put('scorecard-2026-11-full', { repo: 'o/one', light: false, from: new Date(2026, 10, 1).toISOString(), label: 'November 2026', measures: { rework: { part: 2, whole: 10 } } });
  put('scorecard-2026-12-full', { repo: 'o/one', light: false, from: new Date(2026, 11, 1).toISOString(), toDate: true, label: 'December 2026, to date' });
  put('scorecard-2026-W50-light', { repo: 'o/one', light: true, from: new Date(2026, 11, 7).toISOString(), label: 'week 2026-W50' });
  put('scorecard-2026-11-full-o-two', { repo: 'o/two', light: false, from: new Date(2026, 10, 1).toISOString(), label: 'November 2026' });
  const dec = new Date(2026, 11, 1);
  assert.equal(readSaved(dir, 'o/one', { light: false, from: dec }).label, 'November 2026', 'not the to-date page, not the light page');
  assert.equal(readSaved(dir, 'o/one', { light: false, from: new Date(2026, 10, 1) }).label, 'October 2026', 'only a window that started before');
  assert.equal(readSaved(dir, 'o/one', { light: true, from: new Date(2026, 11, 14) }).label, 'week 2026-W50');
  assert.equal(readSaved(dir, 'o/one', { light: true, from: new Date(2026, 11, 7) }), null);
  assert.equal(readSaved(dir, 'o/two', { light: false, from: dec }).label, 'November 2026');
  assert.equal(readSaved(dir, 'o/one', { light: false, from: dec, exceptBase: 'scorecard-2026-11-full' }).label, 'October 2026');
  const nov = { from: new Date(2026, 10, 1) };
  assert.equal(savedBase(dir, 'o/one', nov, false), 'scorecard-2026-11-full');
  assert.equal(savedBase(dir, 'o/three', nov, false), 'scorecard-2026-11-full-o-three');
  assert.equal(savedBase(dir, 'o/three', { from: new Date(2026, 11, 7) }, true), 'scorecard-2026-W50-light-o-three', 'o/one already keeps that week');
  assert.equal(savedBase(dir, 'o/three', { from: new Date(2026, 11, 14) }, true), 'scorecard-2026-W51-light');
  assert.deepEqual(trendLines(readSaved(dir, 'o/one', { light: false, from: dec }), { rework: { part: 3, whole: 10 } }), ['Rework rate: 20% → 30% (up 10 points).']);
});

test('scorecard: more than 10 messages outside the front door in a week says "consider fewer, larger cards"; a failed comment read is named', async () => {
  const dir = repo();
  const home = tempDir('orch-keep-home-');
  // 24 messages over two tabs, 12 each on one day: the second tab's 12 are outside the front door.
  const out = capture();
  const ghDown = { ...realGit, gh: async () => ({ code: 1, stdout: '', stderr: 'offline' }) };
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--light'], io: ghDown, now: new Date(2026, 11, 14, 8), home, countTouchesFn: touchesOf(24, new Date(2026, 11, 9), dir), ...out }), 0, 'a raw figure that could not be read does not fail the job');
  const t = out.lines.join('\n');
  assert.match(t, /\*\*Consider fewer, larger cards:\*\* 2026-W50 had 12 messages outside the front door \(more than 10 in a week\)/);
  assert.match(t, /- Your own comments on GitHub: not counted: .*\(the comments could not be read: your GitHub login could not be read/);
  assert.match(t, /Source used: the audit ledger, because the review findings file .* is not there yet; every finished review writes it, and it is used when present\./);
  const few = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--light'], io: fakeGh().io, now: new Date(2026, 11, 14, 8), home, countTouchesFn: touchesOf(20, new Date(2026, 11, 9), dir), ...few });
  assert.doesNotMatch(few.lines.join('\n'), /larger cards/, '10 outside is not more than 10');
});

test('week window: the last whole ISO week by default, a named week, and refusals', () => {
  const w = weekWindow(undefined, new Date(2026, 11, 16, 12));
  assert.equal(w.label, 'week 2026-W50 (2026-12-07 to 2026-12-13)');
  assert.equal(w.from.getTime(), new Date(2026, 11, 7).getTime());
  assert.equal(w.to.getTime(), new Date(2026, 11, 14).getTime());
  assert.equal(weekWindow('2026-W01', new Date(2026, 11, 16)).from.getTime(), new Date(2025, 11, 29).getTime());
  assert.match(weekWindow('2026-W51', new Date(2026, 11, 16, 12)).label, /to date \(2026-12-16\)/);
  assert.throws(() => weekWindow('2026-51', new Date()), /--week needs/);
  assert.throws(() => weekWindow('2027-W05', new Date(2026, 11, 16)), /not started/);
});

// ---------- saved days, coverage and copies ----------

test('touches: a record copied into a resumed or forked session is counted once, under the tab it first appeared in, whatever the file order', async () => {
  for (const [original, resumed] of [['zzz-original', 'aaa-resumed'], ['aaa-original', 'zzz-resumed']]) {
    const home = tempDir('orch-keep-home-');
    const dir = join(home, '.claude', 'projects', 'demo');
    mkdirSync(dir, { recursive: true });
    // The original tab: two turns. Written (made) first.
    const a = [human({ uuid: 'u1', sessionId: original, timestamp: at(14, 9) }), human({ uuid: 'u2', sessionId: original, timestamp: at(14, 10) })];
    writeFileSync(join(dir, `${original}.jsonl`), a.map((o) => JSON.stringify(o)).join('\n'));
    utimesSync(join(dir, `${original}.jsonl`), new Date(2026, 11, 14, 10, 1), new Date(2026, 11, 14, 10, 1));
    await new Promise((r) => setTimeout(r, 30));
    // The same day it is resumed: the new file starts with copies of the earlier records under its own session, then
    // one new turn. Its name sorts first in one round and last in the other.
    const b = [...a.map((o) => ({ ...o, sessionId: resumed })), human({ uuid: 'u3', sessionId: resumed, timestamp: at(14, 11) })];
    writeFileSync(join(dir, `${resumed}.jsonl`), b.map((o) => JSON.stringify(o)).join('\n'));
    utimesSync(join(dir, `${resumed}.jsonl`), new Date(2026, 11, 14, 11, 1), new Date(2026, 11, 14, 11, 1));
    const r = await readClaude({ home, since: new Date(2026, 11, 14) });
    assert.equal(r.turns.length, 3, original);
    assert.equal(r.copies, 2);
    assert.deepEqual(r.turns.map((t) => [t.id, t.session]).sort(), [['u1', original], ['u2', original], ['u3', resumed]], 'the original tab keeps its turns');
    const c = weekly(r.turns)['2026-W51']['/work/demo-app'];
    assert.equal(c.messages, 3);
    assert.equal(summary(c).tabsPerDayMost, 2, 'two real tabs, not three');
    assert.equal(c.outside, 1, 'the original tab is the front door (2 messages); the resumed one has 1 outside it');
  }
});

const turnsOn = (project, counts) => Object.entries(counts).flatMap(([day, n]) => Array.from({ length: n }, (_, i) => ({ session: i % 3 ? 'a' : 'b', at: new Date(2026, 11, Number(day), 9, i), project, typed: true, pastes: i === 0 ? 1 : 0, source: 'claude' })));

test('touches: weekly saves hold per-day counts; a week not over is partial and unfinished; a later save never drops a covered day', () => {
  const home = tempDir('orch-keep-home-');
  const all = turnsOn('/work/demo-app', { 1: 3, 2: 2, 3: 4, 8: 1 });
  // Saved on Wednesday 9 Dec: W49 is whole; W50 has two days over (7, 8) and is not over.
  saveWeeks(home, weekly(all.filter((t) => t.at < new Date(2026, 11, 9))), { now: new Date(2026, 11, 9, 9), since: new Date(2026, 10, 30) });
  const w49 = readWeek(home, '2026-W49');
  assert.equal(w49.covered.length, 7);
  assert.deepEqual([w49.partial, w49.unfinished], [false, false]);
  assert.deepEqual(w49.projects['/work/demo-app'].days['2026-12-01'], { tabs: 2, messages: 3, outside: 1, pastes: 1, pasteOnly: 0, relays: 0, pasteAsks: 0, commands: 0, runAsks: 0 });
  assert.equal(w49.projects['/work/demo-app'].messages, 9);
  const w50 = readWeek(home, '2026-W50');
  assert.deepEqual(w50.covered, ['2026-12-07', '2026-12-08']);
  assert.deepEqual([w50.partial, w50.unfinished], [true, true]);
  // A month later the chat records no longer hold 1 and 2 December; a new save keeps what the first one covered.
  saveWeeks(home, weekly(all.filter((t) => t.at >= new Date(2026, 11, 3))), { now: new Date(2027, 0, 1, 8), since: new Date(2026, 10, 30) });
  const again = readWeek(home, '2026-W49');
  assert.equal(again.covered.length, 7);
  assert.equal(again.projects['/work/demo-app'].days['2026-12-01'].messages, 3);
  assert.equal(again.projects['/work/demo-app'].messages, 9);
});

test('scorecard: a month whose first days\' chat records are gone is counted from the weekly saves; without them it says so and is marked incomplete', async () => {
  const dir = repo();
  const project = realpathSync(dir);
  const all = turnsOn(project, { 1: 3, 2: 2, 3: 4, 20: 5 });
  const live = async () => { const turns = all.filter((t) => t.at >= new Date(2026, 11, 3)); return { weeks: weekly(turns), turns, notes: ['fake records'], partial: false }; };
  const jan1 = new Date(2027, 0, 1, 8, 0); // the monthly job: 1 and 2 December are past what Claude Code keeps

  // With the weekly saves (the Monday job saved W49 on 7 December).
  const home = tempDir('orch-keep-home-');
  saveWeeks(home, weekly(all.filter((t) => t.at < new Date(2026, 11, 7))), { now: new Date(2026, 11, 7, 8, 30), since: new Date(2026, 10, 30) });
  const out = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io: fakeGh().io, now: jan1, home, countTouchesFn: live, ...out });
  const t = out.lines.join('\n');
  assert.match(t, /Days counted: 31 of 31 \(6 from saved weekly counts, 25 from chat records\)\./);
  assert.doesNotMatch(t, /Incomplete/);
  assert.match(t, /\*\*14\*\* messages typed by the owner/);
  assert.match(t, /\| 2026-W49 \(part\) \| 9 \|/);
  assert.match(t, /\| 2026-W51 \| 5 \|/);

  // Without them: 1 and 2 December are named and left out, and the numbers are marked incomplete.
  const bare = tempDir('orch-keep-home-');
  const out2 = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--save'], io: fakeGh().io, now: jan1, home: bare, countTouchesFn: live, ...out2 });
  const t2 = out2.lines.join('\n');
  assert.match(t2, /Days counted: 29 of 31 \(0 from saved weekly counts, 29 from chat records\)\./);
  assert.match(t2, /\*\*Incomplete:\*\* 2 days \(2026-12-01 to 2026-12-02\) have no saved weekly count and are older than the 30 days Claude Code keeps chat records/);
  assert.match(t2, /\*\*9\*\* messages typed by the owner/);
  assert.match(t2, /\| 2026-W49 \(part\) \(2 days missing\) \| 4 \|/);
  const kept = JSON.parse(readFileSync(join(bare, '.bob', 'measures', 'scorecard-2026-12-full.json'), 'utf8'));
  assert.deepEqual([kept.measures.touches.complete, kept.measures.touches.daysMissing], [false, 2]);

  // The next month's page compares with it and says its touch lines are incomplete.
  const feb = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io: fakeGh().io, now: new Date(2027, 1, 1, 8), home: bare, countTouchesFn: async () => ({ weeks: {}, turns: [], notes: [], partial: false }), ...feb });
  assert.match(feb.lines.join('\n'), /The touch and One Door lines are incomplete: the earlier page left out 2 days/);
});

test('scorecard: days saved before the One Door counts existed are named, mark the page incomplete, and make the One Door trend not comparable', async () => {
  const dir = repo();
  const project = realpathSync(dir);
  const all = turnsOn(project, { 1: 3, 2: 2, 20: 5 });
  const live = async () => { const turns = all.filter((t) => t.at >= new Date(2026, 11, 3)); return { weeks: weekly(turns), turns, notes: ['fake records'], partial: false }; };
  const home = tempDir('orch-keep-home-');
  saveWeeks(home, weekly(all.filter((t) => t.at < new Date(2026, 11, 7))), { now: new Date(2026, 11, 7, 8, 30), since: new Date(2026, 10, 30) });
  // An older save: the same file without the One Door counts.
  const f = join(home, '.bob', 'measures', 'touches-2026-W49.json');
  const old = JSON.parse(readFileSync(f, 'utf8'));
  for (const p of Object.values(old.projects)) for (const d of Object.values(p.days)) for (const k of ['relays', 'pasteAsks', 'commands', 'runAsks']) delete d[k];
  writeFileSync(f, JSON.stringify(old));
  const dec = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--save'], io: fakeGh().io, now: new Date(2027, 0, 1, 8), home, countTouchesFn: live, ...dec });
  const t = dec.lines.join('\n');
  assert.match(t, /\*\*Not counted on 2 days:\*\* 2026-12-01, 2026-12-02 \(2 saved before these counts existed\)/);
  const kept = JSON.parse(readFileSync(join(home, '.bob', 'measures', 'scorecard-2026-12-full.json'), 'utf8'));
  assert.equal(kept.measures.oneDoor.daysNotCounted, 2);
  const jan = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io: fakeGh().io, now: new Date(2027, 1, 1, 8), home, countTouchesFn: async () => ({ weeks: {}, turns: [], notes: [], partial: false }), ...jan });
  const j = jan.lines.join('\n');
  assert.match(j, /The touch and One Door lines are incomplete: .*the earlier page has 2 days without One Door counts/);
  assert.match(j, /One Door counts \(pastes between tabs, "what do I paste\?", commands typed, asks to run\): not comparable: \d+ days not counted \(the earlier page 2, /);
  assert.doesNotMatch(j, /Pastes between tabs: \d+ →/);
});

test('trend: the repeat count is compared only when both pages used the same source', () => {
  const prev = { measures: { ledgerRepeats: 1, findingRepeats: null } };
  assert.deepEqual(trendLines(prev, { ledgerRepeats: null, findingRepeats: 2 }), []);
  assert.deepEqual(trendLines(prev, { ledgerRepeats: 3, findingRepeats: null }), ['Repeats in the audit ledger: 1 → 3 (up 2).']);
});

test('github comments: only what the owner typed counts; every kind of comment Bob\'s tools post under his name is left out', async () => {
  const { findingsComment } = await import('../../ao/review/review.mjs');
  const { approvalComment } = await import('../review/merge-pr.mjs');
  const mine = 'looks good, merge when green';
  const bob = [
    findingsComment({ head: 'a'.repeat(40), role: 'reviewer', material: 1, notes: [{ level: 'material', says: 'x' }] }),
    findingsComment({ head: 'b'.repeat(40), role: 'auditor', material: 2, notes: [] }),
    approvalComment({ words: 'yes', head: 'c'.repeat(40), date: '2026-12-03', reason: 'touches money' }),
    '@owner-login stuck\n\n<sub>key: k · 2026-12-03T00:00:00.000Z · sent at most once a day per key</sub>\n',
    'Still failing since 2026-12-01.',
    'Cleared: the check passes again.',
    'a later tool\n<!-- bob:tick -->',
  ];
  const lines = [[mine, '2026-12-02T09:00:00Z'], ...bob.map((b) => [b, '2026-12-03T09:00:00Z']), ['Bob review: mentioned mid-sentence is still mine', '2026-12-09T09:00:00Z']];
  const io = { gh: async (args) => (args[1] === 'user' ? { code: 0, stdout: 'owner-login\n' } : { code: 0, stdout: lines.map(([body, at]) => JSON.stringify({ who: 'owner-login', at, body })).join('\n') }) };
  const r = await githubComments({ io, repo: 'o/r', from: new Date(2026, 11, 1), to: new Date(2026, 11, 14) });
  assert.deepEqual([r.total, r.byBob], [2, bob.length]);
  assert.deepEqual(r.byWeek, { '2026-W49': 1, '2026-W50': 1 });
});

test('scorecard: pages are kept by the window they cover: a same-day backfill of two months keeps both, each the other\'s baseline', async () => {
  const dir = repo();
  const home = tempDir('orch-keep-home-');
  const day = new Date(2026, 11, 16, 9); // both saved today
  const pr = (n, m, d, fix, file) => ({ number: n, title: fix ? 'fix it' : 'add it', body: '', createdAt: new Date(2026, m, d, 9).toISOString(), mergedAt: new Date(2026, m, d, 11).toISOString(), files: [{ path: file }] });
  const none = async () => ({ weeks: {}, turns: [], notes: [], partial: false });
  const oct = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--month', '2026-10', '--save'], io: fakeGh({ prs: [pr(1, 9, 5, false, 'a.mjs'), pr(2, 9, 8, true, 'a.mjs')] }).io, now: day, home, countTouchesFn: none, ...oct });
  const nov = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--month', '2026-11', '--save'], io: fakeGh({ prs: [pr(3, 10, 5, false, 'b.mjs'), pr(4, 10, 6, false, 'c.mjs'), pr(5, 10, 9, true, 'b.mjs'), pr(6, 10, 12, false, 'd.mjs')] }).io, now: day, home, countTouchesFn: none, ...nov });
  const names = readdirSync(kept(home)).filter((n) => n.startsWith('scorecard-')).sort();
  assert.deepEqual(names, ['scorecard-2026-10-full.json', 'scorecard-2026-10-full.md', 'scorecard-2026-11-full.json', 'scorecard-2026-11-full.md']);
  assert.match(nov.lines.join('\n'), /Against October 2026 \(saved 2026-12-16\)\.[\s\S]*- Rework rate: 50% → 25% \(down 25 points\)\./);
  assert.match(nov.lines.join('\n'), /Saved pages are named by the month they cover \(scorecard-2026-11-full\); saving this month again replaces its earlier page\./);
  // November saved again: it replaces November, keeps October, and October is still its baseline.
  const again = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--month', '2026-11', '--save'], io: fakeGh({ prs: [pr(3, 10, 5, false, 'b.mjs')] }).io, now: day, home, countTouchesFn: none, ...again });
  assert.equal(readdirSync(kept(home)).filter((n) => n.startsWith('scorecard-')).length, 4);
  assert.match(again.lines.join('\n'), /Against October 2026/);
  // And October, made again, takes nothing later as its baseline.
  const oct2 = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--month', '2026-10'], io: fakeGh().io, now: day, home, countTouchesFn: none, ...oct2 });
  assert.match(oct2.lines.join('\n'), /No earlier saved full monthly scorecard/);
});

test('touches: a tab started in a subfolder, or in a linked worktree elsewhere, belongs to the repository root', () => {
  const top = realpathSync(tempDir('orch-keep-proj-'));
  const main = join(top, 'demo-app');
  mkdirSync(join(main, 'src', 'deep'), { recursive: true });
  execFileSync('git', ['-C', main, 'init', '-q', '-b', 'main'], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(projectOf(join(main, 'src', 'deep')), main);
  assert.equal(projectOf(main), main);
  // A linked worktree outside the checkout: its .git file points back at the main checkout.
  const linked = join(top, 'demo-app-linked', 'sub');
  mkdirSync(linked, { recursive: true });
  mkdirSync(join(main, '.git', 'worktrees', 'linked'), { recursive: true });
  writeFileSync(join(top, 'demo-app-linked', '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'linked')}\n`);
  assert.equal(projectOf(linked), main);
  // A folder holding no repository, or gone, stays itself.
  const loose = join(top, 'notes');
  mkdirSync(loose);
  assert.equal(projectOf(loose), loose);
  assert.equal(projectOf('/no/such/folder'), '/no/such/folder');
});

// ---------- the printed jobs ----------

test('scorecard job: monthly on the 1st at 8:00, weekly light run on Monday 8:30, both --save; --dir is needed and made absolute', () => {
  const m = plist({ argv: ['--dir', '.'], home: '/Users/someone', node: '/usr/local/bin/node', path: '/usr/bin' });
  assert.match(m, /<string>local\.bob\.scorecard<\/string>/);
  assert.match(m, /<key>Day<\/key><integer>1<\/integer><key>Hour<\/key><integer>8<\/integer><key>Minute<\/key><integer>0<\/integer>/);
  assert.match(m, /<string>--save<\/string>/);
  assert.doesNotMatch(m, /--light/);
  assert.match(m, /\/Users\/someone\/\.bob\/measures\/scorecard\.log/);
  const w = plist({ argv: ['--dir', '/work/demo-app', '--weekly'], home: '/Users/someone', node: '/usr/local/bin/node', path: '/usr/bin' });
  assert.match(w, new RegExp(`<string>${LABELS.weekly.replace(/\./g, '\\.')}</string>`));
  assert.match(w, /<key>Weekday<\/key><integer>1<\/integer><key>Hour<\/key><integer>8<\/integer><key>Minute<\/key><integer>30<\/integer>/);
  assert.deepEqual(jobArgs(['--dir', '/work/demo-app', '--repo', 'o/r'], true), ['--dir', '/work/demo-app', '--repo', 'o/r', '--light', '--save']);
  assert.ok(jobArgs(['--dir', '.'], false)[1].startsWith('/'));
  assert.throws(() => plist({ argv: [] }), /--dir is needed/);
  assert.throws(() => plist({ argv: ['--dir', '.', '--month', '2026-11'] }), /unknown argument/);
});

test('a saved scorecard page keeps the line its waits were counted against (readyWaitOverMs), read back from the file', async () => {
  const dir = repo();
  const home = tempDir('orch-keep-home-');
  const at = (day, hour, min = 0) => new Date(2027, 0, day, hour, min).toISOString();
  // Ready at 10:00 on 5 Jan (checks green, bob/review pass); #1 merged 45 minutes later, #2 after 10 minutes.
  const ready = [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: at(5, 9) }, { __typename: 'StatusContext', context: 'bob/review', state: 'SUCCESS', startedAt: at(5, 10) }];
  const merged = (n, mergedAt) => ({ number: n, title: 'add thing', body: '', createdAt: at(5, 8), mergedAt, files: [{ path: 'a.mjs' }], headRefName: `feat-${n}`, statusCheckRollup: ready, comments: [] });
  const c = capture();
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--save'], io: fakeGh({ prs: [merged(1, at(5, 10, 45)), merged(2, at(5, 10, 10))] }).io, now: new Date(2027, 1, 1, 8, 0), home, countTouchesFn: touchesOf(3, new Date(2027, 0, 20), dir), ...c });
  const saved = JSON.parse(readFileSync(join(kept(home), 'scorecard-2027-01-full.json'), 'utf8'));
  assert.equal(saved.measures.readyWaitOver, 1, c.lines.join('\n'));
  assert.equal(saved.measures.readyWaitOverMs, 30 * 60_000);
  // Read back as the next page's baseline: the same line, so the counts are compared and named by it.
  const prev = readSaved(kept(home), 'o/r', { light: false, from: new Date(2027, 1, 1) });
  assert.deepEqual(trendLines(prev, { readyWaitOver: 0, readyWaitOverMs: 30 * 60_000 }).filter((l) => /waited/.test(l)), ['Merges that waited over 30 minutes after ready, no named reason: 1 → 0 (down 1).']);
});

test('trend: merges that waited after ready are named by the line they were counted against, and never compared across different lines', () => {
  const HALF = 30 * 60_000;
  // Both pages counted against 30 minutes: compared, and the label says 30 minutes (it said 4 hours).
  assert.deepEqual(trendLines({ measures: { readyWaitOver: 5, readyWaitOverMs: HALF } }, { readyWaitOver: 2, readyWaitOverMs: HALF }), ['Merges that waited over 30 minutes after ready, no named reason: 5 → 2 (down 3).']);
  // A page saved before 1 Jan 2027 keeps no line: it counted at 4 hours, so it is not compared with a 30-minute count.
  assert.deepEqual(trendLines({ measures: { readyWaitOver: 1 } }, { readyWaitOver: 7, readyWaitOverMs: HALF }), ['Merges that waited after ready, no named reason: not comparable (the earlier page counted waits over 4.0 hours: 1; this one counts waits over 30 minutes: 7).']);
  // Not counted on one page: no line.
  assert.deepEqual(trendLines({ measures: { readyWaitOver: null } }, { readyWaitOver: 7, readyWaitOverMs: HALF }), []);
  assert.deepEqual(trendLines({ measures: { readyWaitOver: 1, readyWaitOverMs: HALF } }, { readyWaitOver: null, readyWaitOverMs: null }), []);
});
