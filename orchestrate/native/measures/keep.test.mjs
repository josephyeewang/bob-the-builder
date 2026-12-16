// The touch count, the review-findings repeats, the kept scorecard with its trend, and the printed scorecard jobs.
// Every record is a fixture in a temp folder; no real chat record, GitHub or launchd is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { runCmd } from '../../ao/review/io.mjs';
import { countTouches, isoWeek, ownerTurn, projectOf, readClaude, readCodex, run as touches, summary, textCounts, weekly } from './touches.mjs';
import { findingDay, findingRepeats, readFindings } from './findings.mjs';
import { readSaved, savedBase, trendLines } from './saved.mjs';
import { jobArgs, LABELS, plist } from './launchd.mjs';
import { run as scorecard } from './scorecard.mjs';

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
  assert.match(text, /2026-W51 {2}demo-app/);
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
const noGh = { ...realGit, gh: async () => { throw new Error('a light run must not call GitHub'); } };
const touchesOf = (n, day, dir) => async () => {
  const project = realpathSync(dir);
  const turns = Array.from({ length: n }, (_, i) => ({ session: i % 2 ? 'a' : 'b', at: new Date(2026, 11, day, 9, i), project, typed: true, pastes: 0, source: 'claude' }));
  return { weeks: weekly(turns), turns, notes: ['fake records'], partial: false };
};

test('scorecard: --light --save keeps the page and its numbers, skips GitHub, and the next page shows the trend', async () => {
  const dir = repo();
  const home = tempDir('orch-keep-home-');
  const findings = join(home, '.bob', 'review', 'findings.jsonl');
  mkdirSync(join(home, '.bob', 'review'), { recursive: true });
  writeFileSync(findings, `${JSON.stringify({ repo: 'o/r', pr: 1, sha: 'a', date: '2026-12-01', severity: 'material', kind: 'missing-test' })}\n`);
  const first = capture();
  const argv = ['--dir', dir, '--repo', 'o/r', '--month', 'current', '--light', '--save'];
  assert.equal(await scorecard({ argv, io: noGh, now: new Date(2026, 11, 9, 8, 30), home, countTouchesFn: touchesOf(4, 8, dir), ...first }), 0);
  const t1 = first.lines.join('\n');
  assert.match(t1, /# Scorecard: o\/r, December 2026, to date \(2026-12-09\)/);
  assert.match(t1, /## Rework rate\n\nNot counted in this light run/);
  assert.match(t1, /Review findings: \*\*0\*\* kinds of Material finding/);
  assert.doesNotMatch(t1, /Audit ledger:/, 'the findings file replaces the ledger fallback');
  assert.match(t1, /No earlier saved scorecard of this repository yet/);
  assert.ok(existsSync(join(home, '.bob', 'measures', 'scorecard-2026-12-09.md')));
  assert.ok(existsSync(join(home, '.bob', 'measures', 'touches-2026-W50.json')));

  // A week later: more touches and a repeat of the same kind on another pull request.
  writeFileSync(findings, `${readFileSync(findings, 'utf8')}${JSON.stringify({ repo: 'o/r', pr: 2, sha: 'b', date: '2026-12-15', severity: 'material', kind: 'missing-test' })}\n`);
  const second = capture();
  assert.equal(await scorecard({ argv, io: noGh, now: new Date(2026, 11, 16, 8, 30), home, countTouchesFn: touchesOf(10, 15, dir), ...second }), 0);
  const t2 = second.lines.join('\n');
  assert.match(t2, /Review findings: \*\*1\*\* kind of Material finding came back within 30 days .* `missing-test`: #1 on 2026-12-01, then #2 on 2026-12-15\./);
  assert.match(t2, /## Change since the last saved scorecard\n\nAgainst the scorecard saved 2026-12-09 \(December 2026, to date \(2026-12-09\), a light run\)/);
  assert.match(t2, /- Repeats in review findings: 0 → 1 \(up 1\)\./);
  assert.match(t2, /- Owner messages outside the front door: 2 → 5 \(up 3\)\./);
  assert.doesNotMatch(t2, /Rework rate: /, 'a measure neither light run counted has no trend line');
  const kept = JSON.parse(readFileSync(join(home, '.bob', 'measures', 'scorecard-2026-12-16.json'), 'utf8'));
  assert.equal(kept.repo, 'o/r');
  assert.equal(kept.measures.findingRepeats, 1);
  assert.equal(kept.measures.touches.messages, 10);
});

test('scorecard: a second repository on the same day is kept under its own name; the trend reads only its own repository', () => {
  const home = tempDir('orch-keep-home-');
  const dir = join(home, 'm');
  mkdirSync(dir);
  writeFileSync(join(dir, 'scorecard-2026-12-01.json'), JSON.stringify({ repo: 'o/one', label: 'November 2026', made: '2026-12-01T08:00:00Z', measures: { rework: { part: 1, whole: 10 } } }));
  assert.equal(savedBase(dir, 'o/one', '2026-12-01'), 'scorecard-2026-12-01');
  assert.equal(savedBase(dir, 'o/two', '2026-12-01'), 'scorecard-2026-12-01-o-two');
  assert.equal(readSaved(dir, 'o/two', null), null);
  const prev = readSaved(dir, 'o/one', null);
  assert.deepEqual(trendLines(prev, { rework: { part: 3, whole: 10 } }), ['Rework rate: 10% → 30% (up 20 points).']);
  assert.equal(readSaved(dir, 'o/one', 'scorecard-2026-12-01'), null, 'the page being written is not its own baseline');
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
  assert.deepEqual(jobArgs(['--dir', '/work/demo-app', '--repo', 'o/r'], true), ['--dir', '/work/demo-app', '--repo', 'o/r', '--month', 'current', '--light', '--save']);
  assert.ok(jobArgs(['--dir', '.'], false)[1].startsWith('/'));
  assert.throws(() => plist({ argv: [] }), /--dir is needed/);
  assert.throws(() => plist({ argv: ['--dir', '.', '--month', '2026-11'] }), /unknown argument/);
});
