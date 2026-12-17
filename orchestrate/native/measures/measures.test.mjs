// The measures scripts: rule-pruning proposals and the monthly scorecard. Fixtures in a temp folder (a real git
// repository with dated commits) and a fake gh; the real GitHub is never called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { runCmd } from '../../ao/review/io.mjs';
import { duration, median, percent, repoFromRemote, searchAll } from './common.mjs';
import { citedNumbers, countChecks, duplicates, judge, parseRules, run as prune, superseded } from './prune-rules.mjs';
import { ledgerRepeats, lessonRepeats, lessonsIntoChecks, mergeWait, monthWindow, rework, run as scorecard, tickedClasses } from './scorecard.mjs';

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 7, 12, 0, 0); // 7 Dec 2026, local noon

// ---------- fixtures ----------

const RULES = `# Rules

- **A note, not a rule.** Bullets are notes in a file that numbers its rules.

## Group one

1. **Follow steps in order.** Do not skip, merge, or reorder the steps of the build protocol at any point.

2. \`SCRIPT\` — **Stop at every human gate.** Present your work and wait for explicit approval before you go on.

3. **Track the current step.** Always know which step you are on; read the manifest when resuming a session.
   - **A sub-point** stays part of rule 3.

\`\`\`
4. **Inside a code block.** Never a rule.
\`\`\`

## Group two

5. **Old habit.** Ask the owner twice before merging anything at all. Superseded by Rule 7.

6. **Stop at each human checkpoint.** Present your work and wait for explicit approval before you go on.

7. **Merge after review.** The main tab merges once a fresh review passes; this replaces Rule 5's habit, and it
   applies to every project.

8. **Rarely used rule here.** Keep the scratch folder tidy so nothing old lingers between long sessions of work.
`;

function git(dir, args, date) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  if (date) { env.GIT_AUTHOR_DATE = date; env.GIT_COMMITTER_DATE = date; }
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env, encoding: 'utf8' });
}

/** A repository whose rules file was written 300 days before NOW, with later commits citing some rules. */
function repoWithRules({ young = false } = {}) {
  const dir = tempDir('orch-measures-');
  git(dir, ['init', '-q', '-b', 'main']);
  writeFileSync(join(dir, 'rules.md'), RULES);
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, 'scripts', 'check.mjs'), '');
  writeFileSync(join(dir, 'scripts', 'check.test.mjs'), '');
  writeFileSync(join(dir, 'x.test.js'), '');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'rules'], new Date(NOW.getTime() - (young ? 10 : 300) * DAY).toISOString());
  writeFileSync(join(dir, 'a.txt'), '1');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'work per Rules 1 and 3', '-m', 'Track the current step was followed.'], new Date(NOW.getTime() - 20 * DAY).toISOString());
  return dir;
}

const realGit = { git: (args) => runCmd('git', args, { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }) };
const ghAnswer = (list) => async () => ({ code: 0, stdout: JSON.stringify(list), stderr: '' });
const ghFails = async () => ({ code: 1, stdout: '', stderr: 'network down' });
const capture = () => { const lines = []; return { lines, print: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`) }; };

// ---------- prune: reading rules ----------

test('rules: numbered bold items are rules (a tag before the bold is allowed); bullets, sub-points and code are not', () => {
  const rules = parseRules(RULES, 'rules.md');
  assert.deepEqual(rules.map((r) => r.number), [1, 2, 3, 5, 6, 7, 8]);
  assert.equal(rules[1].title, 'Stop at every human gate');
  assert.equal(rules[1].id, 'Rule 2');
  assert.match(rules[2].text, /A sub-point/);
  assert.ok(rules.every((r) => r.unique));
});

test('rules: a file with bold bullets only counts the bullets; numbers used twice get the heading in their id', () => {
  const bullets = parseRules('## Workflow\n- **Pre-commit.** Run the checks.\n- plain bullet\n- **Deploy flow.** Ship it.\n', 'AGENTS.md');
  assert.deepEqual(bullets.map((r) => r.id), ['Pre-commit', 'Deploy flow']);
  const twice = parseRules('## A\n1. **One.** x\n## B\n1. **Again.** y\n', 'CLAUDE.md');
  assert.deepEqual(twice.map((r) => r.id), ['A 1', 'B 1']);
  assert.ok(twice.every((r) => !r.unique));
});

test('prune: a planted duplicate rule is found, and a different rule is not', () => {
  const rules = parseRules(RULES, 'rules.md');
  const d = duplicates(rules);
  assert.equal(d.length, 1);
  assert.equal(d[0].rule.number, 6);
  assert.equal(d[0].of.number, 2);
  assert.ok(d[0].share >= 0.75);
});

test('prune: superseded is read both ways ("superseded by Rule 7", "replaces Rule 5"), once per rule', () => {
  const s = superseded(parseRules(RULES, 'rules.md'));
  assert.deepEqual(s.map((x) => x.rule.number), [5]);
  assert.match(s[0].quote, /Superseded by Rule 7/);
  const other = superseded(parseRules('1. **A.** text\n\n2. **B.** This supersedes Rule 1 in full.\n', 'r.md'));
  assert.deepEqual(other.map((x) => [x.rule.number, x.by]), [[1, 'Rule 2']]);
});

test('prune: citations read "Rule N", lists of rules and lettered parts', () => {
  assert.deepEqual([...citedNumbers('per Rules 30 and 31, Rule 25(a) and rule 7b; Rules 1, 2 & 4')].sort((a, b) => a - b), [1, 2, 4, 7, 25, 30, 31]);
  assert.equal(citedNumbers('Rulebook 9 and Rule').size, 0);
});

test('prune: checks are test files anywhere and scripts under scripts/, each counted once', () => {
  assert.deepEqual(countChecks(['scripts/a.mjs', 'scripts/a.test.mjs', 'x/test_b.py', 'src/c.spec.ts', 'src/d.mjs', 'scripts/README.md']), { tests: 3, scripts: 1 });
});

test('prune: judge marks old uncited rules, spares cited and young ones, and skips "not cited" when pull requests failed', () => {
  const old = NOW.getTime() - 300 * DAY;
  const times = new Map(parseRules(RULES, 'rules.md').map((r) => [r.line, r.number === 8 ? NOW.getTime() - 5 * DAY : old]));
  const base = { files: [{ file: 'rules.md', text: RULES, times }], messages: ['per Rule 1'], now: NOW };
  const r = judge({ ...base, prs: { texts: ['Rule 2 and Rule 7 used', 'Track the current step held'] } });
  const why = Object.fromEntries(r.proposals.map((p) => [p.rule.number, p.reason]));
  assert.deepEqual(Object.keys(why).map(Number).sort(), [5, 6]);
  assert.match(why[5], /superseded; not cited for 180 days/);
  assert.match(why[6], /duplicated; not cited/);
  assert.deepEqual(r.young.map((x) => x.number), [8]);
  assert.deepEqual(r.youngUncited.map((x) => x.number), [8]);
  const failed = judge({ ...base, prs: null });
  assert.equal(failed.citedJudged, false);
  assert.deepEqual(failed.proposals.map((p) => p.rule.number), [5, 6]);
  assert.ok(failed.proposals.every((p) => !/not cited/.test(p.reason)));
});

test('prune: end to end on a real repository; never edits the rule file; a failed gh read is reported, not hidden', async () => {
  const dir = repoWithRules();
  const before = readFileSync(join(dir, 'rules.md'), 'utf8');
  const out = capture();
  const code = await prune({ argv: ['--dir', dir, '--repo', 'o/r'], io: { ...realGit, gh: ghAnswer([{ number: 1, title: 'Rule 2', body: 'also Rule 7' }]) }, now: NOW, ...out });
  assert.equal(code, 0);
  const text = out.lines.join('\n');
  assert.match(text, /Rules: 7 \(rules\.md 7\) · checks: 1 scripts, 2 test files/);
  assert.match(text, /rules\.md Rule 5 "Old habit" \(line \d+\) — superseded; not cited for 180 days/);
  assert.match(text, /rules\.md Rule 6 .* — duplicated; not cited for 180 days — \d+% of its words are shared with rules\.md Rule 2/);
  assert.match(text, /rules\.md Rule 8 .* — not cited for 180 days — last changed \d{4}-\d{2}-\d{2}; no commit message or pull request since/);
  assert.doesNotMatch(text, /Rule (1|2|3|7) .* — /);
  assert.equal(readFileSync(join(dir, 'rules.md'), 'utf8'), before);
  assert.equal(git(dir, ['status', '--porcelain']), '');

  const failed = capture();
  assert.equal(await prune({ argv: ['--dir', dir, '--repo', 'o/r'], io: { ...realGit, gh: ghFails }, now: NOW, ...failed }), 1);
  assert.match(failed.lines.join('\n'), /pull requests in o\/r: FAILED/);
  assert.match(failed.lines.join('\n'), /"Not cited" was not judged/);
});

test('prune: rules changed recently are too new to judge; the ones named nowhere yet are shown, not proposed', async () => {
  const dir = repoWithRules({ young: true });
  const out = capture();
  assert.equal(await prune({ argv: ['--dir', dir, '--repo', 'o/r'], io: { ...realGit, gh: ghAnswer([]) }, now: NOW, ...out }), 0);
  const text = out.lines.join('\n');
  assert.match(text, /7 rules were changed in the last 180 days, too new for the "not cited" test\. Not named anywhere yet \(shown, not proposed\): Rule 2, Rule 5, Rule 6, Rule 7, Rule 8\./);
  assert.doesNotMatch(text, /not cited for 180 days/);
});

test('prune: bad options and a folder that is not a repository cannot run (exit 2)', async () => {
  const out = capture();
  assert.equal(await prune({ argv: ['--days', 'x'], io: realGit, now: NOW, ...out }), 2);
  assert.equal(await prune({ argv: ['--dir', tempDir('orch-measures-nogit-')], io: realGit, now: NOW, ...out }), 2);
  assert.equal(await prune({ argv: ['--bogus', '1'], io: realGit, now: NOW, ...out }), 2);
});

// ---------- scorecard: rework ----------

const at = (day, hour = 12) => new Date(2026, 10, day, hour).toISOString(); // November 2026, local
const pr = (number, mergedDay, files, extra = {}) => ({ number, title: `change ${number}`, body: '', createdAt: at(mergedDay, 8), mergedAt: at(mergedDay), files, ...extra });
const NOV = monthWindow('2026-11', NOW);

test('rework: a fix that touches a file merged 3 days earlier is in the headline; the same change without fix words is only in the words-or-file reading', () => {
  const prs = [pr(1, 10, ['a.mjs']), pr(2, 13, ['a.mjs']), pr(3, 14, ['a.mjs'], { title: 'fix a' })];
  const r = rework(prs, NOV);
  assert.deepEqual(r.rework, [{ number: 2, reasons: { title: false, body: false, overlap: { with: 1, file: 'a.mjs' } } },
    { number: 3, reasons: { title: true, body: false, overlap: { with: 2, file: 'a.mjs' } } }]);
  assert.deepEqual(r.byReason, { title: 1, bodyOnly: 0, overlapOnly: 1 });
  assert.deepEqual(r.readings, { title: 1, words: 1, file: 2, wordsAndFile: 1 }); // the headline is wordsAndFile: #3 only
});

test('rework: an overlap older than 14 days, a merge after it, and a different file do not count', () => {
  const prs = [pr(1, 1, ['a.mjs']), pr(2, 16, ['a.mjs']), pr(3, 20, ['b.mjs']), pr(4, 25, ['c.mjs']), pr(5, 26, ['c2.mjs'])];
  // #2 is 15 days after #1; #3, #4, #5 share nothing with an earlier merge.
  assert.deepEqual(rework(prs, NOV).rework, []);
});

test('rework: words count in the title and in the description, in any form, but not inside other words', () => {
  const prs = [pr(1, 3, ['a'], { title: 'Fixes the login' }), pr(2, 4, ['b'], { body: 'This reverted #1.' }), pr(3, 5, ['c'], { title: 'undo the move' }),
    pr(4, 6, ['d'], { title: 'prefix and fixture tidy' }), pr(5, 7, ['e'], { body: 'a hotfix' })];
  const r = rework(prs, NOV);
  assert.deepEqual(r.rework.map((x) => x.number), [1, 2, 3, 5]);
  assert.deepEqual(r.readings, { title: 2, words: 4, file: 0, wordsAndFile: 0 });
});

test('rework: a merge just before the month is looked back to, but only the month\'s merges are counted', () => {
  const prs = [pr(1, 1, ['a']), { ...pr(0, 1, ['a']), mergedAt: new Date(2026, 9, 25).toISOString() }];
  const r = rework(prs, NOV);
  assert.equal(r.merges, 1);
  assert.deepEqual(r.rework.map((x) => [x.number, x.reasons.overlap.with]), [[1, 0]]);
});

test('rework: a file a quarter or more of the month\'s merges change (at least 4) is bookkeeping and left out of the file test', () => {
  const prs = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => pr(n, n, [`f${n}.mjs`, 'CHANGELOG.md']));
  const r = rework(prs, NOV);
  assert.deepEqual(r.bookkeeping, ['CHANGELOG.md']);
  assert.equal(r.rework.length, 0);
  const few = rework(prs.slice(0, 3), NOV); // 3 merges: under the minimum of 4, so the changelog still counts
  assert.deepEqual(few.bookkeeping, []);
  assert.equal(few.rework.length, 2);
});

test('rework, a second way: a per-file timeline count agrees with rework() on a random month', () => {
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const prs = [];
  for (let n = 1; n <= 150; n += 1) {
    const ms = new Date(2026, 9, 15).getTime() + rand() * 47 * DAY;
    const files = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => `f${Math.floor(rand() * 400)}.mjs`))];
    const title = rand() < 0.1 ? 'fix it' : 'change';
    const body = rand() < 0.1 ? 'undo the last one' : '';
    prs.push({ number: n, title, body, createdAt: new Date(ms - 3_600_000).toISOString(), mergedAt: new Date(ms).toISOString(), files });
  }
  const r = rework(prs, NOV);
  // Second way: every file's merge times; a month's merge is rework when a word matches or any of its non-bookkeeping
  // files has a merge time in the 14 days strictly before its own.
  const lo = new Date(2026, 10, 1).getTime();
  const hi = new Date(2026, 11, 1).getTime();
  const month = prs.filter((p) => Date.parse(p.mergedAt) >= lo && Date.parse(p.mergedAt) < hi);
  const tally = {};
  for (const p of month) for (const f of p.files) tally[f] = (tally[f] ?? 0) + 1;
  const book = new Set(Object.keys(tally).filter((f) => tally[f] >= 4 && tally[f] >= month.length / 4));
  const times = {};
  for (const p of prs) for (const f of p.files) (times[f] ??= []).push(Date.parse(p.mergedAt));
  let count = 0;
  let both = 0;
  for (const p of month) {
    const t = Date.parse(p.mergedAt);
    const words = /fix|undo/.test(p.title + p.body);
    const shared = p.files.some((f) => !book.has(f) && times[f].some((u) => u < t && u >= t - 14 * DAY));
    if (words || shared) count += 1;
    if (words && shared) both += 1;
  }
  assert.equal(r.merges, month.length);
  assert.ok(count > 10 && count < month.length, `the fixture should be mixed, got ${count} of ${month.length}`);
  assert.equal(r.rework.length, count);
  assert.equal(r.readings.wordsAndFile, both);
});

// ---------- scorecard: the other measures ----------

test('merge wait: median and longest, only over the month\'s merges', () => {
  const prs = [pr(1, 3, []), pr(2, 4, []), pr(3, 5, []), { ...pr(4, 6, []), createdAt: at(1, 12) }, { ...pr(9, 1, []), mergedAt: new Date(2026, 9, 30).toISOString() }];
  const w = mergeWait(prs, NOV);
  assert.equal(w.count, 4);
  assert.equal(w.median, 4 * 3_600_000); // waits 4 h, 4 h, 4 h, 5 days
  assert.deepEqual(w.longest, { number: 4, ms: 5 * DAY });
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(duration(90 * 60_000), '90 minutes');
  assert.equal(duration(5 * DAY), '5.0 days');
  assert.equal(percent(1, 300), 'under 1%');
  assert.equal(percent(372, 376), '99%');
});

test('repeats (ledger): a Material class of work again within 30 days counts; 31 days, mixed, Tier 2 and clean audits do not', () => {
  const e = (ran, cls, material, tier = 1) => ({ ran, class_of_work: cls, material_found: material, tier, audit: `${cls} ${ran}` });
  const entries = [e('2026-10-20', 'calculations', 1), e('2026-11-19', 'calculations', 2), // 30 days later: a repeat
    e('2026-10-01', 'ui', 1), e('2026-11-01', 'ui', 1), // 31 days: not
    e('2026-11-05', 'mixed', 1), e('2026-11-06', 'mixed', 1),
    e('2026-11-07', 'ops-ci', 1, 2), e('2026-11-08', 'ops-ci', 1, 2),
    e('2026-11-09', 'data-pipeline', 0), e('2026-11-10', 'data-pipeline', 1),
    e('2026-11-12', 'platform', 1), e('2026-11-12', 'platform', 1)]; // same day: the later entry repeats
  const r = ledgerRepeats(entries, NOV);
  assert.deepEqual(r.repeats.map((x) => [x.entry.class_of_work, x.entry.ran, x.after.ran]), [['calculations', '2026-11-19', '2026-10-20'], ['platform', '2026-11-12', '2026-11-12']]);
  assert.equal(r.inMonth, 10);
  assert.equal(r.withMaterial, 7);
  assert.equal(r.leftOut, 2); // the two "mixed" entries with Material findings in the month
});

const bundle = (groups, items) => ({ items, result: { groups } });
test('repeats (lessons): a class whose separate occasions are 30 days apart or less, the later in the month', () => {
  const items = [{ id: 'M1', date: '2026-10-25', occasion: 'a' }, { id: 'M2', date: '2026-11-20', occasion: 'b' }, { id: 'M3', date: '2026-11-21', occasion: 'b' },
    { id: 'G1', date: '2026-09-01', occasion: 'c' }, { id: 'G2', date: '2026-11-02', occasion: 'd' }];
  const b1 = bundle([{ class: 'k1', evidence: ['M1', 'M2', 'M3'] }, { class: 'k2', evidence: ['G1', 'G2'] }], items);
  const b2 = bundle([{ class: 'k2', evidence: ['X1'] }], [{ id: 'X1', date: '2026-11-15', occasion: 'e' }]); // a later list joins k2
  const r = lessonRepeats([b1, b2], NOV);
  assert.equal(r.classes, 2);
  assert.deepEqual(r.repeats, [{ class: 'k1', first: '2026-10-25', second: '2026-11-20' }, { class: 'k2', first: '2026-11-02', second: '2026-11-15' }]);
});

test('lessons made into checks: a confirmed existing check or a Class: fix at rung 2+; rung 1 is not; ticks are read', () => {
  const lists = [{ bundle: bundle([{ class: 'a', evidence: [] }, { class: 'b', evidence: [], existing: { path: 'scripts/x.mjs', confirmed: true } }, { class: 'c', evidence: [] }, { class: 'd', evidence: [] }], []),
    md: '1. [x] problem — proposed `a`\n2. [ ] other `b`\n3. [X] third `c`\n' }];
  const fixes = [{ sha: 'a'.repeat(40), classes: ['a'], rung: 2 }, { sha: 'c'.repeat(40), classes: ['c'], rung: 1 }];
  const r = lessonsIntoChecks(lists, fixes);
  assert.deepEqual(r.classes.map((c) => [c.class, Boolean(c.check), c.ticked]), [['a', true, true], ['b', true, false], ['c', false, true], ['d', false, false]]);
  assert.deepEqual([...tickedClasses('1. [x] a `k`\n- [x] not numbered `z`')], ['k']);
});

test('month window: the last full month by default; the current month reads "to date"; a bad or future month is refused', () => {
  const last = monthWindow(undefined, NOW);
  assert.equal(last.label, 'November 2026');
  assert.equal(last.from.getTime(), new Date(2026, 10, 1).getTime());
  assert.equal(last.to.getTime(), new Date(2026, 11, 1).getTime());
  const cur = monthWindow('2026-12', NOW);
  assert.equal(cur.label, 'December 2026, to date (2026-12-07)');
  assert.equal(cur.to, NOW);
  assert.equal(monthWindow(undefined, new Date(2026, 0, 5)).label, 'December 2025');
  assert.throws(() => monthWindow('2026-13', NOW), /--month needs/);
  assert.throws(() => monthWindow('2027-01', NOW), /not started/);
  assert.equal(repoFromRemote('git@github.com:o/r.git\n'), 'o/r');
  assert.equal(repoFromRemote('https://github.com/o/r'), 'o/r');
  assert.equal(repoFromRemote('https://gitlab.com/o/r'), null);
});

test('scorecard: end to end; measures it cannot count say "not counted: needs", and a failed source is reported (exit 1)', async () => {
  const dir = repoWithRules();
  writeFileSync(join(dir, 'audit-ledger.json'), JSON.stringify({ entries: [{ ran: '2026-11-03', tier: 1, class_of_work: 'calculations', material_found: 1, audit: 'one' }, { ran: '2026-11-20', tier: 1, class_of_work: 'calculations', material_found: 1, audit: 'two' }] }));
  const home = tempDir('orch-measures-home-');
  const prs = [{ number: 1, title: 'a', body: '', createdAt: at(2, 10), mergedAt: at(2, 12), files: [{ path: 'a.mjs' }] }, { number: 2, title: 'b', body: '', createdAt: at(4, 9), mergedAt: at(4, 12), files: [{ path: 'a.mjs' }] },
    // #2 only shares a file; #3 says "fix" and shares a file, so only #3 is in the headline.
    { number: 3, title: 'fix b', body: '', createdAt: new Date(2026, 10, 5, 9, 30).toISOString(), mergedAt: at(5, 12), files: [{ path: 'a.mjs' }] }];
  const calls = [];
  const io = { ...realGit, gh: async (args) => { calls.push(args); return { code: 0, stdout: JSON.stringify(prs), stderr: '' }; } };
  const out = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io, now: NOW, home, ...out }), 0);
  const text = out.lines.join('\n');
  assert.match(text, /# Scorecard: o\/r, November 2026/);
  assert.match(text, /## Rework rate\n\n\*\*33%\*\* \(1 of 3 merges\)\./);
  assert.match(text, /Other readings, for the trend: the title alone 33% \(1\) · the title or description, with no file test, 33% \(1\) · either the words or a shared file 67% \(2;/);
  assert.match(text, /Latest examples: #3 \(says it in the title; shares a\.mjs with #2\)\./);
  // The page says what the number measures: here the file test removed none of the 1 that says it.
  assert.match(text, /The file test removed 0 of the 1 pull requests that say it; 67% of all merges share a file with a recent merge\. So in practice the words decide it/);
  assert.match(text, /merged 2026-10-17 to 2026-12-02 \(the month, the 14-day look-back and a day either side for time zones\): 3/);
  assert.match(text, /Median \*\*2\.5 hours\*\*, longest \*\*3\.0 hours\*\* \(#2\), over 3 merges/);
  assert.match(text, /Audit ledger: \*\*1\*\* repeat /);
  assert.match(text, /Lessons lists: not counted: needs a weekly lessons list/);
  assert.match(text, /Lessons made into checks\n\nNot counted: needs a weekly lessons list/);
  assert.doesNotMatch(text, /Touches per week: not counted/);
  assert.match(text, /## Touches: how often the owner stepped in\n\nDays counted: \d+ of 30 \(0 from saved weekly counts, \d+ from chat records\)\.\n[\s\S]*\*\*0\*\* messages typed by the owner/);
  assert.match(text, /Source used: the audit ledger, because the review findings file .*findings\.jsonl\) is not there yet; every finished review writes it, and it is used when present\./);
  assert.match(text, /- Pushes acted on: not counted: needs /);
  assert.ok(calls[0].includes('merged:2026-10-17..2026-12-02'), calls[0].join(' '));

  // With a lessons list made by the month's end.
  mkdirSync(join(home, '.bob', 'lessons'), { recursive: true });
  writeFileSync(join(home, '.bob', 'lessons', '2026-11-28.bundle.json'), JSON.stringify(bundle([{ class: 'k', evidence: ['M1', 'M2'] }], [{ id: 'M1', date: '2026-11-01', occasion: 'a' }, { id: 'M2', date: '2026-11-08', occasion: 'b' }])));
  writeFileSync(join(home, '.bob', 'lessons', '2026-11-28.md'), '1. [x] thing `k`\n');
  const out2 = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io, now: NOW, home, ...out2 }), 0);
  const t2 = out2.lines.join('\n');
  assert.match(t2, /Lessons lists: \*\*1\*\* class came back within 30 days/);
  assert.match(t2, /\*\*0%\*\* \(0 of 1 repeated-problem classes .*Ticked by the owner: 1\./);

  const bad = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io: { ...realGit, gh: ghFails }, now: NOW, home, ...bad }), 1);
  assert.match(bad.lines.join('\n'), /Rework rate\n\nNot counted: the merged pull requests could not be read/);
  assert.match(bad.lines.join('\n'), /merged pull requests in o\/r: FAILED/);
  assert.equal(await scorecard({ argv: ['--month', 'May'], io: realGit, now: NOW, home, ...capture() }), 2);
});

test('search: a range that hits the 1,000-result cap is split and read whole; one day over the cap is marked cut off', async () => {
  // 1,200 pull requests, 100 a day over 12 days (Nov 1-12); the fake search returns at most 1,000, as GitHub does.
  const all = Array.from({ length: 1200 }, (_, i) => ({ number: i + 1, day: `2026-11-${String(1 + Math.floor(i / 100)).padStart(2, '0')}` }));
  const ranges = [];
  const search = async (range) => { ranges.push(range); const [a, b] = range.split('..'); return all.filter((p) => p.day >= a && p.day <= b).slice(0, 1000); };
  const r = await searchAll(search, '2026-11-01', '2026-11-12');
  assert.equal(r.partial, false);
  assert.equal(r.list.length, 1200);
  assert.equal(new Set(r.list.map((p) => p.number)).size, 1200);
  assert.deepEqual(ranges.slice(0, 3), ['2026-11-01..2026-11-12', '2026-11-01..2026-11-06', '2026-11-07..2026-11-12']);
  const full = await searchAll(async () => Array.from({ length: 1000 }, (_, i) => ({ number: i })), '2026-11-05', '2026-11-05');
  assert.equal(full.partial, true);
  await assert.rejects(searchAll(async () => ({}), '2026-11-01', '2026-11-02'), /not a list/);
});

test('scorecard: a failed git log with only a lessons list made after the month keeps the lessons repeats (no crash)', async () => {
  const dir = repoWithRules();
  const home = tempDir('orch-measures-home-');
  mkdirSync(join(home, '.bob', 'lessons'), { recursive: true });
  writeFileSync(join(home, '.bob', 'lessons', '2026-12-04.bundle.json'), JSON.stringify(bundle([{ class: 'k', evidence: ['M1', 'M2'] }], [{ id: 'M1', date: '2026-11-01', occasion: 'a' }, { id: 'M2', date: '2026-11-08', occasion: 'b' }])));
  const io = { git: (args) => (args.includes('--no-merges') ? Promise.resolve({ code: 128, stdout: '', stderr: 'broken' }) : realGit.git(args)), gh: ghAnswer([]) };
  const out = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io, now: NOW, home, ...out }), 1);
  const text = out.lines.join('\n');
  assert.match(text, /Lessons lists: \*\*1\*\* class came back within 30 days/);
  assert.match(text, /Lessons made into checks\n\nNot counted: needs a weekly lessons list made by the month's end \(the lists there were all made after it\)/);
  assert.match(text, /fix commits in .*: FAILED \(git log 128\)/);
  assert.doesNotMatch(text, /lessons lists: FAILED/);
});

test('scorecard: a month with no fix words says so plainly; mixed ledger entries are named as left out', async () => {
  const dir = repoWithRules();
  writeFileSync(join(dir, 'audit-ledger.json'), JSON.stringify({ entries: [
    { ran: '2026-11-03', tier: 1, class_of_work: 'mixed', material_found: 2, audit: 'one' },
    { ran: '2026-11-04', tier: 1, class_of_work: 'calculations', material_found: 1, audit: 'two' }] }));
  const prs = [{ number: 1, title: 'add a', body: 'new thing', createdAt: at(2, 10), mergedAt: at(2, 12), files: [{ path: 'a.mjs' }] },
    { number: 2, title: 'add b', body: '', createdAt: at(3, 10), mergedAt: at(3, 12), files: [{ path: 'a.mjs' }] }];
  const out = capture();
  assert.equal(await scorecard({ argv: ['--dir', dir, '--repo', 'o/r'], io: { ...realGit, gh: ghAnswer(prs) }, now: NOW, home: tempDir('orch-measures-home-'), ...out }), 0);
  const text = out.lines.join('\n');
  assert.match(text, /\*\*0%\*\* \(0 of 2 merges\)/);
  assert.match(text, /No merge this month mentions a fix, revert or undo, so nothing counts\./);
  assert.doesNotMatch(text, /The file test removed|words decide it/);
  assert.match(text, /Audit ledger: \*\*0\*\* repeats/);
  assert.match(text, /Left out: 1 Tier-1 entry with Material findings in the month whose class of work is "mixed" or not given\./);
});
