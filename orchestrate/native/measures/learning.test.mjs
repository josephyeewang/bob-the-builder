// O10 Learning (learning.mjs) and its section in the scorecard: lessons caught within a week, rules added against
// checks added, changes to the AI's own instructions without the owner's yes, and stale rules proposed monthly.
// Fixtures only: a temp git repository with dated commits and a fake gh; the real GitHub is never called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { runCmd } from '../../ao/review/io.mjs';
import { approvalComment } from '../review/merge-pr.mjs';
import { trendLines } from './saved.mjs';
import { FINDING_KINDS } from '../../modules/M5-review-audit/verdict-file.mjs';
import { RULE_PATTERNS, RULES as GATE_RULES } from '../review/risk.mjs';
import { CLASS_KINDS, INSTRUCTION_FILES, isInstructionFile, kindOfClass, learningKept, lessonsCaught, listNames, ownerQuotesIn, renderLearning, rulesVsChecks, selfEdits, snapshotAt } from './learning.mjs';
import { run as scorecard } from './scorecard.mjs';

const NOW = new Date(2026, 11, 20, 12, 0, 0); // 20 Dec 2026, local noon
const WIN = { from: new Date(2026, 11, 1), to: NOW, unit: 'month' };
const F = (pr, day, kind, extra = {}) => ({ repo: 'o/r', pr, day, severity: 'material', kind, ...extra });
const list = (day, classes = [], md = '') => ({ day, bundle: { result: { groups: classes.map((c) => ({ class: c })) } }, md });

// ---------- lessons caught within a week ----------

/** A minor finding on 1 Oct: the findings record starts there, so it covers 30 days before every first time below. */
const START = { ...F(99, '2026-10-01', 'other'), severity: 'minor' };

test('caught: the days from a kind\'s second occurrence to the first list naming it; within 7 caught, later late, none missed, a deadline after the window judged next period', () => {
  const findings = [START,
    F(1, '2026-12-01', 'wrong-result'), F(2, '2026-12-03', 'wrong-result'), // second 3 Dec, a class on the 6 Dec list: 3 days
    F(3, '2026-12-02', 'missing-test'), F(4, '2026-12-04', 'missing-test'), // second 4 Dec, kept as `missing-tests` on 13 Dec: 9 days
    F(5, '2026-12-02', 'breaks-other-code'), F(6, '2026-12-05', 'breaks-other-code'), // on no list: missed
    F(7, '2026-12-17', 'numbers'), F(8, '2026-12-18', 'numbers'), // deadline 25 Dec, after the window: next period
    F(9, '2026-12-02', 'docs-drift', { id: 'a' }), F(9, '2026-12-03', 'docs-drift', { id: 'b' }), // one pull request: no repeat
    F(10, '2026-12-02', 'unsorted'), F(11, '2026-12-03', 'unsorted'), // no kind named: never a repeat
    { ...F(12, '2026-12-02', 'unclear-copy'), severity: 'minor' }, { ...F(13, '2026-12-03', 'unclear-copy'), severity: 'minor' },
    { ...F(14, '2026-12-02', 'security'), repo: 'o/other' }, { ...F(15, '2026-12-03', 'security'), repo: 'o/other' },
    F(16, '2026-10-20', 'missing-case'), F(18, '2026-12-02', 'missing-case'), // 43 days apart: not a repeat
    F(19, '2026-10-02', 'shortcut'), F(20, '2026-11-05', 'shortcut'), F(21, '2026-12-04', 'shortcut'), // 4 Dec is 29 days after 5 Nov
  ];
  const lists = [list('2026-11-29', ['wrong-result']), list('2026-12-06', ['wrong-result', 'reproposing-settled-decision']), list('2026-12-13', ['missing-tests'])];
  const r = lessonsCaught(findings, lists, { repo: 'o/r', ...WIN, now: NOW });
  const by = Object.fromEntries(r.kinds.map((k) => [k.kind, k]));
  assert.deepEqual(Object.keys(by).sort(), ['breaks-other-code', 'missing-test', 'numbers', 'shortcut', 'wrong-result']);
  assert.deepEqual([by.shortcut.first, by.shortcut.second, by.shortcut.status], [{ pr: 20, day: '2026-11-05' }, { pr: 21, day: '2026-12-04' }, 'missed'], 'the earlier time within 30 days is the first');
  assert.deepEqual([by['wrong-result'].status, by['wrong-result'].list, by['wrong-result'].days], ['caught', '2026-12-06', 3], 'the 29 Nov list came before the second time, so it does not count');
  assert.deepEqual([by['missing-test'].status, by['missing-test'].days], ['late', 9], 'a class mapped in CLASS_KINDS names the kind');
  assert.equal(by['breaks-other-code'].status, 'missed');
  assert.deepEqual([by.numbers.status, by.numbers.deadline], ['next', '2026-12-25']);
  assert.deepEqual([r.caught, r.judged, r.recordStarts], [1, 4, '2026-10-01']);
  assert.deepEqual(r.unmapped, [{ class: 'reproposing-settled-decision', day: '2026-12-06' }], 'a kept class naming no kind is shown');
});

test('caught: each repeat is judged once, on the page whose window holds its 7-day deadline; a month-end repeat goes to the next month', () => {
  const month = (y, m) => ({ from: new Date(y, m, 1), to: new Date(y, m + 1, 1), unit: 'month' });
  const findings = [START,
    F(1, '2026-12-20', 'wrong-result'), F(2, '2026-12-31', 'wrong-result'), // second on the month's last day: deadline 7 Jan
    F(3, '2026-11-20', 'missing-test'), F(4, '2026-11-28', 'missing-test'), // second 28 Nov: deadline 5 Dec
    F(5, '2026-12-10', 'numbers'), F(6, '2026-12-24', 'numbers'), // deadline 31 Dec, the month's last day: December
  ];
  const lists = [list('2027-01-04', ['wrong-result']), list('2026-12-03', ['missing-test'])];
  const opts = { repo: 'o/r', now: new Date(2027, 1, 15) };
  const nov = lessonsCaught(findings, lists, { ...opts, ...month(2026, 10) });
  const dec = lessonsCaught(findings, lists, { ...opts, ...month(2026, 11) });
  const jan = lessonsCaught(findings, lists, { ...opts, ...month(2027, 0) });
  const st = (r) => Object.fromEntries(r.kinds.map((k) => [k.kind, k.status]));
  assert.deepEqual(st(nov), { 'missing-test': 'next' }, 'November lists its 28 Nov repeat as judged next period');
  assert.deepEqual(st(dec), { 'missing-test': 'caught', numbers: 'missed', 'wrong-result': 'next' });
  assert.deepEqual(st(jan), { 'wrong-result': 'caught' }, 'January judges the 31 Dec repeat; the December repeats are not judged again');
  // Over the three pages each repeat is judged exactly once.
  const judgedOn = [nov, dec, jan].flatMap((r) => r.kinds.filter((k) => k.status !== 'next').map((k) => k.kind)).sort();
  assert.deepEqual(judgedOn, ['missing-test', 'numbers', 'wrong-result']);
  assert.match(renderLearning({ caught: dec, light: true }).join('\n'), /Judged next period \(1\): `wrong-result` \(#1 2026-12-20, again #2 2026-12-31: its 7 days end 2027-01-07, after this page's window\)/);
});

test('caught: a kind is judged only when the findings record covers 30 days before its first time (findingsCover)', () => {
  const findings = [F(1, '2026-12-01', 'wrong-result'), F(2, '2026-12-03', 'wrong-result')];
  const lists = [list('2026-12-05', ['wrong-result'])];
  const late = lessonsCaught(findings, lists, { repo: 'o/r', ...WIN, now: NOW });
  assert.deepEqual([late.kinds[0].status, late.judged, late.recordStarts], ['unjudged', 0, '2026-12-01']);
  const text = renderLearning({ caught: late, light: true }).join('\n');
  assert.match(text, /none judged yet \(1 repeated kind: 1 seen before the findings record covers 30 days\)/);
  assert.match(text, /Not judged: the findings record for this repository starts 2026-12-01, less than 30 days before the first time of `wrong-result` \(2026-12-01\)/);
  // Thirty days back from the first time is covered: judged.
  const covered = lessonsCaught([{ ...F(9, '2026-11-01', 'other'), severity: 'minor' }, ...findings], lists, { repo: 'o/r', ...WIN, now: NOW });
  assert.equal(covered.kinds[0].status, 'caught');
});

test('caught: a list names a kind only by a class it kept; never by its text, its left-out classes or an ordinary word', () => {
  assert.equal(listNames(list('2026-12-01', ['numbers']), 'numbers'), true, 'the kind as a kept class');
  assert.equal(listNames(list('2026-12-01', ['stale-docs']), 'docs-drift'), true, 'a class mapped in CLASS_KINDS');
  assert.equal(listNames(list('2026-12-01', ['wrong-result']), 'numbers'), false);
  assert.equal(listNames(list('2026-12-01', [], 'seen: `missing-test` twice; the numbers were off; other'), 'missing-test'), false, 'text is not searched');
  assert.equal(listNames(list('2026-12-01', [], 'the numbers were off'), 'numbers'), false, 'an ordinary word is not a kind');
  const leftOut = { day: '2026-12-01', bundle: { result: { groups: [], dropped: [{ class: 'missing-test', why: 'one occasion' }] } }, md: '## Left out by the code check\n\n- `missing-test`: one occasion\n' };
  assert.equal(listNames(leftOut, 'missing-test'), false, 'a class the list left out did not make the list');
  assert.equal(kindOfClass('missing-test'), 'missing-test');
  assert.equal(kindOfClass('missing-tests'), 'missing-test');
  assert.equal(kindOfClass('reproposing-settled-decision'), null);
  for (const [cls, kind] of Object.entries(CLASS_KINDS)) assert.ok(FINDING_KINDS.includes(kind), `${cls} maps to a real kind`);
});

// ---------- a check, not a second rule ----------

const CORE = (rows) => `# core\n\n| # | Rule | Tag | Step |\n|---|---|---|---|\n${rows.map(([n, tag]) => `| ${n} | rule ${n} | \`${tag}\` | 1 |`).join('\n')}\n`;
const RULES = (ns) => `# Rules\n\n${ns.map(([n, text]) => `<!-- Rule ${n} -->\n${n}. **Rule number ${n} title.** ${text}\n`).join('\n')}`;
const snap = (files) => ({ tree: new Set(Object.keys(files)), show: (p) => files[p] ?? null });

test('rules vs checks: rules new in the window against scripts a SCRIPT/HOOK/GATE rule names that are new in it', () => {
  const before = snap({ 'rules.md': RULES([[1, 'Run `scripts/a.mjs`.']]), 'build-protocol-core.md': CORE([[1, 'SCRIPT']]), 'scripts/a.mjs': '' });
  const after = snap({
    'rules.md': RULES([[1, 'Run `scripts/a.mjs`.'], [2, 'Checked by `scripts/b.mjs` and `scripts/b.test.mjs`.'], [3, 'Names `scripts/c.mjs` but is prose.']]),
    'build-protocol-core.md': CORE([[1, 'SCRIPT'], [2, 'HOOK'], [3, 'PROSE']]), 'scripts/a.mjs': '', 'scripts/b.mjs': '', 'scripts/b.test.mjs': '', 'scripts/c.mjs': '',
  });
  const r = rulesVsChecks({ before, after });
  assert.deepEqual(r.ruleFiles, ['rules.md']);
  assert.equal(r.added.length, 2);
  assert.match(r.added[0], /Rule 2/);
  assert.deepEqual(r.checks.map((c) => c.script), ['scripts/b.mjs', 'scripts/b.test.mjs'], 'a PROSE rule\'s script and an old script are not new checks');
  // No commit before the window: every rule and named check is new. No rule index: checks are not counted, with why.
  assert.equal(rulesVsChecks({ before: null, after }).checks.length, 3);
  const noIndex = rulesVsChecks({ before: null, after: snap({ 'AGENTS.md': '- **Be brief.** Say less.\n' }) });
  assert.deepEqual([noIndex.added.length, noIndex.checks], [1, null]);
  assert.match(noIndex.why, /no rule index/);
});

function git(dir, args, date) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  if (date) { env.GIT_AUTHOR_DATE = date; env.GIT_COMMITTER_DATE = date; }
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env, encoding: 'utf8' });
}
const realGit = { git: (args) => runCmd('git', args, { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }) };

/** Rule 1 and its script in November; Rule 2, its script, and Rule 3 (prose) in December. */
function repo() {
  const dir = tempDir('orch-learning-');
  git(dir, ['init', '-q', '-b', 'main']);
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, 'rules.md'), RULES([[1, 'Run `scripts/a.mjs`.']]));
  writeFileSync(join(dir, 'build-protocol-core.md'), CORE([[1, 'SCRIPT']]));
  writeFileSync(join(dir, 'scripts', 'a.mjs'), '');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'rule 1'], new Date(2026, 10, 10, 9).toISOString());
  writeFileSync(join(dir, 'rules.md'), RULES([[1, 'Run `scripts/a.mjs`.'], [2, 'Checked by `scripts/b.mjs`.'], [3, 'Remember it.']]));
  writeFileSync(join(dir, 'build-protocol-core.md'), CORE([[1, 'SCRIPT'], [2, 'GATE'], [3, 'PROSE']]));
  writeFileSync(join(dir, 'scripts', 'b.mjs'), '');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'rules 2 and 3'], new Date(2026, 11, 5, 9).toISOString());
  return dir;
}

test('rules vs checks: read from git at the window\'s two ends', async () => {
  const dir = repo();
  const before = await snapshotAt(realGit, dir, WIN.from);
  const after = await snapshotAt(realGit, dir, WIN.to);
  const r = rulesVsChecks({ before, after });
  assert.deepEqual([r.added.length, r.checks.map((c) => c.script)], [2, ['scripts/b.mjs']]);
  assert.equal(await snapshotAt(realGit, dir, new Date(2026, 9, 1)), null, 'no commit before October');
});

// ---------- the AI never edits its own instructions ----------

test('instructions: exactly the merge gate\'s instruction files (risk.mjs RULES), test files never', () => {
  for (const p of ['rules.md', 'AGENTS.md', 'CLAUDE.md', 'app/AGENTS.md', 'skill/SKILL.md', 'skills/verdict/SKILL.md', 'agents/bob-helper.md', 'orchestrate/ao/rules/worker-rules.md',
    'orchestrate/ao/rules/generate.mjs', 'orchestrate/modules/M5-review-audit/worker-prompt.mjs', 'orchestrate/modules/M3-lead/lead-wording.mjs', 'build-protocol-core.md',
    'build-protocol.md', 'modes/audit.md', '.claude/settings.json', 'scripts/hooks/guard.sh', 'orchestrate/front-door.md',
    'orchestrate/native/review/risk.mjs']) {
    assert.equal(isInstructionFile(p), true, p);
    assert.ok(GATE_RULES(p), `${p} is the merge gate's too`);
  }
  for (const p of ['README.md', 'decision-log.md', 'modes/x/y.md', 'orchestrate/modules/M5-review-audit/worker-prompt.test.mjs', 'fixtures/AGENTS.md', 'scripts/hooks/guard.test.mjs']) assert.equal(isInstructionFile(p), false, p);
  assert.equal(INSTRUCTION_FILES, RULE_PATTERNS, 'one list');
});

const DIFF = (lines) => `diff --git a/rules.md b/rules.md\n+12. **New.** text "the owner: \\"x\\""\ndiff --git a/decision-log.md b/decision-log.md\n--- a/decision-log.md\n+++ b/decision-log.md\n${lines.join('\n')}\n`;

test('a decision-log entry quoting the owner is read from the added lines of the decision log only', () => {
  assert.deepEqual(ownerQuotesIn(DIFF(['+### D-060: A thing', '+**Decision:** The owner said on 3 Dec 2026: "keep it".'])), ['D-060']);
  assert.deepEqual(ownerQuotesIn(DIFF(['+### D-061: Another', '+**Decision:** we chose it ourselves.'])), [], 'no quote');
  assert.deepEqual(ownerQuotesIn(DIFF(['+### D-062: Old', '-The owner said: "gone".'])), [], 'a removed line is not a quote');
  assert.deepEqual(ownerQuotesIn(DIFF([' ### D-010: context', '+The owner said: "a line in an old entry".'])), [], 'a quote added to an old entry is not a new entry');
  assert.deepEqual(ownerQuotesIn(DIFF(['+### D-063: Recorded', '+Owner\'s words (2026-12-07, main session): "use what is best".'])), ['D-063'], 'the log\'s own "Owner\'s words" line');
  assert.deepEqual(ownerQuotesIn(DIFF(['+### D-064: Near', '+a change needs "the owner\'s explicit yes." before it merges'])), [], 'a quote near "the owner" is not his words');
  assert.deepEqual(ownerQuotesIn(DIFF(['+### D-065: Near', '+the owner reads the "Needs your go" list'])), [], 'a label is not his words');
});

test('instructions: one list, printed on the page', () => {
  for (const p of ['**/build-protocol-core.md', '**/build-protocol.md', 'modes/*.md', 'agents/*.md', '**/SKILL.md', '**/rules.md']) assert.ok(INSTRUCTION_FILES.includes(p), p);
  assert.ok(renderLearning({ self: { edits: [], unreadDiffs: [], capped: [] } }).join('\n').includes(INSTRUCTION_FILES.join(', ')));
});

test('self edits: each merged change to an instruction file in the window, with the yes it carries or none', async () => {
  const at = (d) => new Date(2026, 11, d, 12).toISOString();
  const approval = approvalComment({ words: 'yes, go', head: 'abc', date: '2026-12-03', reason: 'x' });
  const merged = [
    { number: 1, title: 'rule, approved', mergedAt: at(3), files: ['rules.md'], comments: [{ body: approval }], author: 'bot-like', body: '' },
    { number: 2, title: 'rule, owner typed it', mergedAt: at(4), files: ['AGENTS.md'], comments: [], author: 'owner', body: 'my own words' },
    { number: 3, title: 'rule, AI under his account', mergedAt: at(5), files: ['CLAUDE.md'], comments: [], author: 'owner', body: 'x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)' },
    { number: 4, title: 'rule with a quoted decision', mergedAt: at(6), files: ['rules.md', 'decision-log.md'], comments: [], author: 'owner', body: 'Generated with Claude Code' },
    { number: 5, title: 'worker rules, a decision without his words', mergedAt: at(7), files: ['orchestrate/ao/rules/worker-rules.md', 'decision-log.md'], comments: [], body: '' },
    { number: 6, title: 'diff unreadable', mergedAt: at(8), files: ['skill/SKILL.md', 'decision-log.md'], comments: [], body: '' },
    { number: 7, title: 'not an instruction', mergedAt: at(8), files: ['docs/notes.md', 'a.mjs', 'scripts/hooks/guard.test.mjs'], comments: [], body: '' },
    { number: 8, title: 'last month', mergedAt: new Date(2026, 10, 28).toISOString(), files: ['rules.md'], comments: [], body: '' },
  ];
  const diffs = { 4: DIFF(['+### D-070: x', '+The owner said: "do it".']), 5: DIFF(['+### D-071: y', '+We did it.']) };
  const asked = [];
  const r = await selfEdits(merged, { ...WIN, owner: 'owner', diffOf: async (n) => { asked.push(n); if (!diffs[n]) throw new Error('gone'); return diffs[n]; } });
  assert.deepEqual(r.edits.map((e) => [e.number, Boolean(e.yes)]), [[1, true], [2, true], [3, false], [4, true], [5, false], [6, false]]);
  assert.match(r.edits[0].yes, /--owner-approved/);
  assert.match(r.edits[1].yes, /the owner wrote it/);
  assert.match(r.edits[3].yes, /D-070/);
  assert.deepEqual(asked, [4, 5, 6], 'the diff is read only for a change that touches the decision log');
  assert.deepEqual(r.unreadDiffs, [6]);
  // Who the owner is unknown: no change counts as his.
  const noOwner = await selfEdits(merged, { ...WIN, owner: null, diffOf: async (n) => diffs[n] ?? '' });
  assert.equal(noOwner.edits.find((e) => e.number === 2).yes, null);
  // A pull request listing as many files as GitHub shows may hide an instruction file: it is named.
  const big = { number: 9, title: 'big', mergedAt: at(9), files: ['a', 'b', 'c'], comments: [], body: '' };
  const capped = await selfEdits([big], { ...WIN, owner: 'owner', diffOf: async () => '', filesCap: 3 });
  assert.deepEqual([capped.edits.length, capped.capped], [0, [9]]);
  assert.match(renderLearning({ self: capped }).join('\n'), /GitHub lists only part of the files of #9 \(it shows at most 3\)/);
});

test('render: each line says how it is counted; the light run leaves out the two that read GitHub', () => {
  const light = renderLearning({ caught: { kinds: [], caught: 0, judged: 0 }, rvc: { ruleFiles: ['rules.md'], added: [], checks: [] }, light: true, unit: 'week' }).join('\n');
  assert.match(light, /\*\*Stale rules proposed for removal:\*\* not counted in this light weekly run/);
  assert.match(light, /\*\*The AI never edits its own instructions:\*\* not counted in this light weekly run/);
  assert.match(light, /no repeat of a Material finding kind had its 7-day deadline in the week, and none is waiting for the next/);
  assert.equal((light.match(/How it is counted:/g) ?? []).length, 4);
});

test('trend: the saved Learning numbers trend only where both pages counted them, beside One Door\'s', () => {
  const kept = learningKept({ prune: { result: { proposals: [1, 2] } }, caught: { caught: 1, judged: 2 }, rvc: { added: ['a'], checks: [] }, self: { edits: [{ yes: null }, { yes: 'x' }] } });
  assert.deepEqual(kept, { pruneProposals: 2, caught: { part: 1, whole: 2 }, rulesAdded: 1, checksAdded: 0, selfEditsWithoutYes: 1 });
  const light = learningKept({ prune: null, caught: { caught: 0, judged: 0 }, rvc: { added: [], checks: null }, self: null });
  assert.deepEqual(light, { pruneProposals: null, caught: null, rulesAdded: 0, checksAdded: null, selfEditsWithoutYes: null });
  const lines = trendLines({ measures: { learning: kept, oneDoor: { relays: 1, pasteAsks: 0, commands: 0, runAsks: 0, daysNotCounted: 0 } } }, { learning: { ...kept, pruneProposals: 0, caught: { part: 2, whole: 2 }, selfEditsWithoutYes: 0 }, oneDoor: { relays: 0, pasteAsks: 0, commands: 0, runAsks: 0, daysNotCounted: 0 } });
  assert.ok(lines.some((l) => /^Stale rules proposed for removal: 2 → 0/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /^Repeated finding kinds on a lessons list within 7 days: 50% → 100%/.test(l)));
  assert.ok(lines.some((l) => /^Changes to the AI's own instructions with no yes from the owner: 1 → 0/.test(l)));
  assert.ok(lines.some((l) => /^Pastes between tabs: 1 → 0/.test(l)), 'One Door still trends');
  assert.ok(!trendLines({ measures: { learning: light } }, { learning: kept }).some((l) => /Stale rules|Checks added|within 7 days/.test(l)), 'not counted on one page: no line');
  assert.deepEqual(trendLines({ measures: {} }, { learning: kept }), [], 'an older page with no Learning numbers');
});

// ---------- end to end in the scorecard ----------

test('scorecard: the monthly run shows the Learning section from the repository, the findings, the lists and GitHub', async () => {
  const dir = repo();
  const home = tempDir('orch-learning-home-');
  mkdirSync(join(home, '.bob', 'review'), { recursive: true });
  mkdirSync(join(home, '.bob', 'lessons'), { recursive: true });
  writeFileSync(join(home, '.bob', 'review', 'findings.jsonl'), [
    { repo: 'o/r', pr: 5, sha: 'c', date: '2026-10-01', severity: 'minor', kind: 'other', reviewer: 'claude' }, // the record starts 1 Oct
    { repo: 'o/r', pr: 1, sha: 'a', date: '2026-12-02', severity: 'material', kind: 'wrong-result', reviewer: 'claude' },
    { repo: 'o/r', pr: 2, sha: 'b', date: '2026-12-04', severity: 'material', kind: 'wrong-result', reviewer: 'claude' },
  ].map((x) => JSON.stringify(x)).join('\n'));
  writeFileSync(join(home, '.bob', 'lessons', '2026-12-06.bundle.json'), JSON.stringify({ items: [], result: { groups: [{ class: 'wrong-result', evidence: [] }] } }));
  const prs = [{ number: 9, title: 'Rule 2', body: '🤖 Generated with [Claude Code](https://claude.com/claude-code)', createdAt: new Date(2026, 11, 5, 8).toISOString(), mergedAt: new Date(2026, 11, 5, 10).toISOString(), files: [{ path: 'rules.md' }, { path: 'scripts/b.mjs' }], comments: [], author: { login: 'owner-login' } }];
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'user') return { code: 0, stdout: JSON.stringify({ login: 'owner-login' }), stderr: '' };
    if (args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(args.includes('merged') ? prs : []), stderr: '' };
    return { code: 0, stdout: '[]', stderr: '' };
  };
  const lines = [];
  const code = await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--month', '2026-12'], io: { ...realGit, gh }, now: NOW, home, print: (l) => lines.push(l), warn: () => {}, countTouchesFn: async () => ({ weeks: {}, turns: [], notes: [], partial: false }), countUsageFn: async () => ({ runs: [], notes: [], unreadable: [], partial: false }) });
  const text = lines.join('\n');
  assert.ok(code === 0 || code === 1, `ran (${code})`);
  assert.match(text, /## Learning \(O10\)/);
  assert.match(text, /\*\*Stale rules proposed for removal:\*\* \*\*\d+\*\* of 3 rules proposed \(rules 3, checks 2 scripts and 0 test files\)/);
  assert.match(text, /\*\*Lessons caught within a week:\*\* \*\*100%\*\* \(1 of 1 repeated kind reached a lessons list within 7 days/);
  assert.match(text, /`wrong-result` \(#1 2026-12-02, again #2 2026-12-04: on the 2026-12-06 list, 2 days later\)/);
  assert.match(text, /\*\*2 rules\*\* added to rules\.md, against \*\*1 check\*\* added in the month \(0\.5 checks per rule\)/);
  assert.match(text, /Checks added: scripts\/b\.mjs \(Rule 2\)/);
  assert.match(text, /\*\*The AI never edits its own instructions:\*\* \*\*1\*\* of 1 merged change to the AI's own instructions in the month carried no yes from the owner\.\nWithout a yes: #9 \(rules\.md\)\./);
  assert.ok(!calls.some((a) => a[0] === 'pr' && a[1] === 'diff'), 'no decision log in the change, so no diff is read');
});
