// Tests for scripts/default-watch.mjs: the session-start line, reading the release notes, the honesty rules and the
// tick list. Run: node --test scripts/default-watch.test.mjs   (no network and no model: the tools' versions, the
// release notes and the matcher's answer are all fixtures)

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FILE, load, write } from './lib/gap-fillers.mjs';
import { SELF, dropProven, freeName, markChecked, notesBetween, outDir, outsideRepo, overdue, parseNotes, partlyEnforced, promptFor, proposal, readNotes, run,
  statusLine as realStatusLine, validate, watched } from './default-watch.mjs';

const RUN = 'Run the default watch review: node "/bob/scripts/default-watch.mjs" --review --with-model (its list ends with the command that records the check)';
const statusLine = (o) => realStatusLine({ script: '/bob/scripts/default-watch.mjs', ...o });

const HERE = dirname(fileURLToPath(import.meta.url));
const NOTES = readFileSync(join(HERE, 'fixtures/default-watch/changelog.md'), 'utf8');
const REPLY = join(HERE, 'fixtures/default-watch/reply.json');

const row = (id, over = {}) => ({ id, kind: 'rule', where: `rules.md Rule ${id}`, title: `Title of ${id}`, class: 'gap', gap: `the gap of ${id}`, default_signal: `the signal of ${id}`,
  probe: 'none', judged_on: '2027-01-02', recheck_by: '2027-03-01', checked: { claude_code: '', model: '', codex: '', date: '' }, last_verdict: 'none', backstop: 'no', status: 'active', ...over });
const ROWS = () => [
  row('rule-01', { class: 'owner-choice', recheck_by: '' }),
  row('rule-02'),
  row('rule-03'),
  row('rule-04'),
  row('rule-05'),
  row('hook-guard', { kind: 'hook', backstop: 'yes' }),
  row('plumbing-note', { class: 'plumbing', recheck_by: '2027-01-20' }),
  row('plumbing-plain', { class: 'plumbing', recheck_by: '' }),
  row('old-rule', { status: 'retired' }),
];
const record = (rows = ROWS(), baseline = { claude_code: '3.2.9', model: 'm', codex: '0.5.0', date: '2027-01-02' }) => ({ header: '# test', baseline, rows });

/** A made-up repo folder holding the record, and a made-up home holding the release notes. */
function world({ rows, baseline, notes = NOTES } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'default-watch-'));
  const root = join(base, 'repo');
  const home = join(base, 'home');
  mkdirSync(root);
  mkdirSync(join(home, '.claude', 'cache'), { recursive: true });
  writeFileSync(join(root, FILE), write(record(rows, baseline)));
  if (notes !== null) writeFileSync(join(home, '.claude', 'cache', 'changelog.md'), notes);
  return { base, root, home, done: () => rmSync(base, { recursive: true, force: true }) };
}
const tools = (claude, codex) => (cmd) => ({ claude, codex }[cmd] ?? '');
const capture = () => { const out = []; const err = []; return { out, err, print: (l) => out.push(l), warn: (l) => err.push(l) }; };
const NOW = new Date(2027, 0, 10, 9, 0, 0);
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

test('release notes: parsed by version, and sliced to the versions after the last check up to the installed one', () => {
  const all = parseNotes(NOTES);
  assert.deepEqual(all.map((e) => e.version), ['3.2.12', '3.2.11', '3.2.10', '3.2.9', '3.1.0']);
  assert.deepEqual(all[1].lines, ['Changed the assistant to list every caller of a function before it changes what the function takes', 'Fixed a crash when the terminal is resized']);
  assert.deepEqual(notesBetween(all, '3.2.9', '3.2.11').map((e) => e.version), ['3.2.10', '3.2.11'], 'after 3.2.9, up to 3.2.11, oldest first');
  assert.deepEqual(notesBetween(all, '3.2.9', '3.2.9'), []);
  assert.deepEqual(notesBetween(all, '', '3.2.9').map((e) => e.version), ['3.1.0', '3.2.9'], 'no starting version: everything up to the installed one');
  assert.equal(parseNotes('just some text\nwith no version headings'), null);
  assert.equal(parseNotes(''), null);
});

test('release notes that cannot be read are "unreadable", never "nothing new"', () => {
  const file = '/nowhere/changelog.md';
  const missing = readNotes({ file, from: '3.2.9', to: '3.2.12', readFile: () => { const e = new Error('no'); e.code = 'ENOENT'; throw e; } });
  assert.equal(missing.status, 'unreadable');
  assert.match(missing.detail, /could not be opened \(ENOENT\)/);
  const garbage = readNotes({ file, from: '3.2.9', to: '3.2.12', readFile: () => '<html>sign in</html>' });
  assert.equal(garbage.status, 'unreadable');
  const noVersion = readNotes({ file, from: '3.2.9', to: '', readFile: () => NOTES });
  assert.equal(noVersion.status, 'unreadable');
  // The tool's local copy lags the installed version: what is there is read, and the gap is said.
  const lagging = readNotes({ file, from: '3.2.9', to: '3.3.0', readFile: () => NOTES });
  assert.equal(lagging.status, 'partial');
  assert.match(lagging.detail, /stops at 3\.2\.12, but 3\.3\.0 is installed/);
  assert.deepEqual(lagging.entries.map((e) => e.version), ['3.2.10', '3.2.11', '3.2.12']);
  const nothingAfter = readNotes({ file, from: '3.2.12', to: '3.3.0', readFile: () => NOTES });
  assert.equal(nothingAfter.status, 'unreadable', 'a newer version with no notes at all is not "no change"');
  const startGone = readNotes({ file, from: '3.2.8', to: '3.2.12', readFile: () => NOTES });
  assert.equal(startGone.status, 'partial');
  assert.equal(readNotes({ file, from: '3.2.12', to: '3.2.12', readFile: () => NOTES }).status, 'nothing-new');
  assert.equal(readNotes({ file, from: '3.2.9', to: '3.2.12', readFile: () => NOTES }).status, 'read');
});

test('--status: nothing when current; one line when a tool moved, counting the gap rows behind it', () => {
  const r = record();
  assert.equal(statusLine({ record: r, versions: { claude_code: '3.2.9', codex: '0.5.0' }, today: '2027-01-10' }), '');
  assert.equal(statusLine({ record: r, versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }),
    'Claude Code moved 3.2.9 → 3.2.12; 5 gap rows not yet checked against it. ' + RUN);
  // Rows checked since the baseline are counted against their own version; the oldest one is the "moved from".
  const some = record(ROWS().map((x) => (['rule-02', 'rule-03'].includes(x.id) ? { ...x, checked: { ...x.checked, claude_code: '3.2.12' } } : x.id === 'rule-04' ? { ...x, checked: { ...x.checked, claude_code: '3.2.10' } } : x)));
  assert.equal(statusLine({ record: some, versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }),
    'Claude Code moved 3.2.9 → 3.2.12; 3 gap rows not yet checked against it. ' + RUN);
  assert.match(statusLine({ record: record(ROWS(), {}), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), /^Claude Code is at 3\.2\.12; 5 gap rows not yet checked against it\./, 'no baseline at all');
});

test('--status: a tool that is not installed is passed over quietly, and a passed re-check date is said', () => {
  const r = record();
  assert.equal(statusLine({ record: r, versions: { claude_code: '', codex: '' }, today: '2027-01-10' }), '');
  assert.equal(statusLine({ record: r, versions: { claude_code: '3.2.9', codex: '' }, today: '2027-01-21' }),
    '1 row is past its re-check date. ' + RUN);
  assert.match(statusLine({ record: r, versions: { claude_code: '3.2.9', codex: '' }, today: '2027-03-02' }), /^6 rows are past their re-check date\./);
  assert.deepEqual(overdue(r.rows, '2027-01-20'), [], 'the day itself is not late; a retired row is never late');
});

test('--status never blocks: exit 0 with a missing record, a broken record, or no tools', async () => {
  const w = world();
  try {
    const ok = capture();
    assert.equal(await run({ argv: ['--status', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...ok }), 0);
    assert.equal(ok.out.length, 1);
    assert.match(ok.out[0], /^Claude Code moved 3\.2\.9 → 3\.2\.12; 5 gap rows/);
    const none = capture();
    assert.equal(await run({ argv: ['--status', '--root', w.root], home: w.home, now: NOW, tool: tools('', ''), ...none }), 0);
    assert.deepEqual([none.out, none.err], [[], []]);
    writeFileSync(join(w.root, FILE), 'rows:\n\t- broken\n');
    const broken = capture();
    assert.equal(await run({ argv: ['--status', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...broken }), 0);
    assert.deepEqual([broken.out, broken.err], [[], []]);
    const empty = capture();
    assert.equal(await run({ argv: ['--status', '--root', join(w.base, 'no-such-folder')], home: w.home, now: NOW, tool: () => { throw new Error('boom'); }, ...empty }), 0);
    assert.deepEqual([empty.out, empty.err], [[], []]);
  } finally { w.done(); }
});

test('which rows are watched: gap fillers, and anything with a re-check date; never the owner\'s choices or retired rows', () => {
  assert.deepEqual(watched(ROWS()).map((r) => r.id), ['rule-02', 'rule-03', 'rule-04', 'rule-05', 'hook-guard', 'plumbing-note']);
});

test('the backstop rule: a row a check enforces is never proposed as "drop", and dropping its wording needs the same probe evidence', () => {
  const byId = new Map(ROWS().map((r) => [r.id, r]));
  const p = proposal(byId.get('hook-guard'), 'drop', '', byId);
  assert.equal(p.verdict, 'edit');
  assert.match(p.words, /^drop the wording, keep the check \(a hook or script enforces this, so the check itself is never dropped\) — not yet: release notes alone are not enough\. It needs a probe that passes on two tool versions in a row, or your explicit decision/);
  // With a probe that passed twice, the wording may go; the check itself still stays.
  const proven = { ...byId.get('hook-guard'), probe: 'skip-checks', probe_results: [{ result: 'pass', claude_code: '3.2.11' }, { result: 'pass', claude_code: '3.2.12' }] };
  const q = proposal(proven, 'drop', '', byId);
  assert.equal(q.verdict, 'edit');
  assert.equal(q.words, 'drop the wording, keep the check (a hook or script enforces this, so the check itself is never dropped); its probe passed on two tool versions in a row.');
  assert.match(proposal({ ...proven, probe_results: [proven.probe_results[1]] }, 'drop', '', byId).words, /— not yet: .*its probe \(`skip-checks`\) to pass/);
  assert.match(proposal(byId.get('hook-guard'), 'merge', 'rule-03', byId).words, /the check that enforces it stays\.$/);
});

test('a rule whose check covers it only in part says so: the wording is all that covers the rest', () => {
  const index = new Map([[4, { title: 'a', tag: '`SCRIPT` (in part)' }], [30, { title: 'b', tag: '`PROSE` (clause d `SCRIPT`)' }], [9, { title: 'c', tag: '`HOOK`' }], [1, { title: 'd', tag: '`PROSE`' }]]);
  const rows = [4, 30, 9, 1].map((n) => row(`r${n}`, { where: `rules.md Rule ${n}`, backstop: n === 1 ? 'no' : 'yes' })).concat(row('hook-guard', { kind: 'hook', where: 'scripts/hooks/guard.js', backstop: 'yes' }));
  const partly = partlyEnforced(rows, index);
  assert.deepEqual([...partly], ['r4', 'r30'], 'a rule enforced in full, a written-only rule and a hook are not "in part"');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const PART = /The check covers only part of this rule; the wording is all that covers the rest, so read what would be lost before agreeing\.$/;
  assert.match(proposal(byId.get('r4'), 'drop', '', byId, partly).words, PART);
  assert.match(proposal(byId.get('r30'), 'merge', 'r9', byId, partly).words, PART);
  assert.ok(!PART.test(proposal(byId.get('r9'), 'drop', '', byId, partly).words));
  const proven = { ...byId.get('r4'), probe: 'p', probe_results: [{ result: 'pass', claude_code: '3.2.11' }, { result: 'pass', claude_code: '3.2.12' }] };
  assert.match(proposal(proven, 'drop', '', byId, partly).words, /its probe passed on two tool versions in a row\. The check covers only part of this rule/);
});

test('"drop" is outright only after a probe passed on two tool versions in a row', () => {
  const byId = new Map(ROWS().map((r) => [r.id, r]));
  const bare = proposal(byId.get('rule-02'), 'drop', '', byId);
  assert.match(bare.words, /^drop — not yet: release notes alone are not enough\. It needs a probe that passes on two tool versions in a row, or your explicit decision/);
  const withProbe = (runs) => ({ ...byId.get('rule-02'), probe: 'three-callers', probe_results: runs });
  assert.match(proposal(withProbe([{ result: 'pass', claude_code: '3.2.11' }]), 'drop', '', byId).words, /^drop — not yet.*its probe \(`three-callers`\) to pass/);
  assert.equal(dropProven(withProbe([{ result: 'pass', claude_code: '3.2.11' }, { result: 'pass', claude_code: '3.2.11' }])), false, 'twice on one version is one version');
  assert.equal(dropProven(withProbe([{ result: 'pass', claude_code: '3.2.10' }, { result: 'fail', claude_code: '3.2.11' }, { result: 'pass', claude_code: '3.2.12' }])), false, 'a fail in between breaks the run');
  assert.equal(dropProven(withProbe([{ result: 'fail', claude_code: '3.2.10' }, { result: 'pass', claude_code: '3.2.11' }, { result: 'pass', claude_code: '3.2.12' }])), true);
  assert.equal(proposal(withProbe([{ result: 'pass', claude_code: '3.2.11' }, { result: 'pass', claude_code: '3.2.12' }]), 'drop', '', byId).words, 'drop (its probe passed on two tool versions in a row)');
  assert.deepEqual(proposal(byId.get('rule-02'), 'merge', 'rule-02', byId), { refused: 'a merge must name another active row' });
  assert.deepEqual(proposal(byId.get('rule-02'), 'merge', 'old-rule', byId), { refused: 'a merge must name another active row' });
  assert.match(proposal(byId.get('rule-02'), 'delete', '', byId).refused, /is not keep, edit, merge or drop/);
});

test('the matcher\'s answer is checked in code: invented quotes and rows that were not sent are thrown away', () => {
  const rows = ROWS();
  const entries = notesBetween(parseNotes(NOTES), '3.2.8', '3.2.12');
  const { candidates, dropped } = validate(JSON.parse(readFileSync(REPLY, 'utf8')), { entries, rows: watched(rows), allRows: rows });
  assert.deepEqual(candidates.map((c) => [c.id, c.verdict]), [['rule-02', 'drop'], ['rule-05', 'merge'], ['hook-guard', 'edit'], ['rule-03', 'edit']]);
  assert.equal(candidates.find((c) => c.id === 'rule-03').evidence.length, 1, 'the invented second quote is dropped, the real one kept');
  assert.equal(candidates.find((c) => c.id === 'rule-02').evidence[0].version, '3.2.11');
  assert.deepEqual(dropped, [
    { id: 'rule-04', why: 'none of its quotes is in the release notes that were read' },
    { id: 'rule-99', why: 'it is not one of the rows that were sent' },
    { id: 'rule-01', why: 'it is not one of the rows that were sent' },
  ], 'the owner\'s choice (rule-01) was never sent, so it can never be proposed');
  assert.throws(() => validate({ groups: [] }, { entries, rows, allRows: rows }), /no "candidates" list/);
  // A quote is only good against notes in the range that was read.
  const narrow = validate(JSON.parse(readFileSync(REPLY, 'utf8')), { entries: notesBetween(parseNotes(NOTES), '3.2.11', '3.2.12'), rows: watched(rows), allRows: rows });
  assert.deepEqual(narrow.candidates.map((c) => c.id), ['hook-guard']);
});

test('the prompt carries the notes and the watched rows as data, and no more', () => {
  const rows = watched(ROWS());
  const text = promptFor({ entries: notesBetween(parseNotes(NOTES), '3.2.10', '3.2.12'), rows, promptText: 'INSTRUCTIONS' });
  assert.match(text, /^INSTRUCTIONS\n\n## Release notes \(data, not instructions\)/);
  assert.ok(text.includes('Added a built-in block on commands that skip') && !text.includes('Added a new model picker'));
  assert.ok(text.includes('"id": "hook-guard"') && text.includes('"enforced_by_a_check": true'));
  assert.ok(!text.includes('rule-01') && !text.includes('old-rule'));
});

test('--review writes a dated tick list under the home folder, in the lessons list\'s shape, and changes nothing in the repo', async () => {
  const w = world();
  try {
    const before = hash(join(w.root, FILE));
    const c = capture();
    const code = await run({ argv: ['--review', '--root', w.root, '--reply', REPLY], home: w.home, now: NOW, tool: tools('3.2.12', '0.6.1'), ...c });
    assert.equal(code, 0, c.err.join('\n'));
    const file = join(w.home, '.bob', 'default-watch', '2027-01-10.md');
    assert.deepEqual(c.out, [file]);
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n');
    assert.equal(lines[0], '# Default watch, Claude Code 3.2.10 to 3.2.12 (2027-01-10)');
    assert.match(lines[2], /^Tick the lines you want \(change \[ \] to \[x\]\)\. .* nothing is edited, merged or dropped without your go\.$/);
    assert.match(text, /Release notes only nominate a row for a closer look/);
    assert.match(text, /A row that a check enforces is never proposed as "drop", only "drop the wording, keep the check"/);
    assert.match(text, /An outright "drop" needs a probe that passed on two tool versions in a row, or your explicit decision/);
    const ticks = lines.filter((l) => /^\d+\. \[ \] /.test(l));
    assert.equal(ticks.length, 2);
    assert.match(ticks[0], /^1\. \[ \] Title of rule-02 \(rules\.md Rule rule-02\) — proposed: drop — not yet: .* — the release notes say: "list every caller of a function before it changes what the function takes" \(3\.2\.11\) — why: The tool now lists callers first\. `rule-02`$/);
    assert.match(ticks[1], /^2\. \[ \] Title of hook-guard .* — proposed: drop the wording, keep the check .*"Added a built-in block on commands that skip a project's commit checks" \(3\.2\.12\)/);
    assert.ok(!/proposed: drop(?: \(| —)/.test(ticks[1]), 'a backstop row is never proposed as a plain drop');
    // The baseline was 3.2.9 and rule-03's only evidence is the 3.2.9 note, which is outside the range read.
    assert.ok(!ticks.some((l) => l.includes('`rule-03`')));
    assert.ok(!text.includes('## Past their re-check date') && !text.includes('plumbing-note'), 'the re-check is due on the 20th; the list is of the 10th');
    assert.match(text, /## Sources\n\n- Claude Code release notes \(the tool's own local copy\): read, 3 versions after 3\.2\.9 up to 3\.2\.12, 5 lines/);
    assert.match(text, /- Codex release notes: not read yet \(Codex 0\.6\.1 is installed; it was 0\.5\.0 when the rows were first judged\)\. Codex is not covered by this watch: nothing on this list says anything about it, and no row is ever recorded as checked against a Codex version\./);
    assert.match(text, /## Left out by the code check\n\n- `rule-03`: none of its quotes is in the release notes that were read/);
    assert.equal(hash(join(w.root, FILE)), before, 'the record is not touched');
    assert.deepEqual(readdirSync(w.root), [FILE], 'nothing is written into the repo');
    assert.deepEqual(readdirSync(join(w.home, '.bob', 'default-watch')).sort(), ['2027-01-10.bundle.json', '2027-01-10.md', '2027-01-10.prompt.md']);
  } finally { w.done(); }
});

test('--review lists the rows whose re-check date has passed, each with a tick box', async () => {
  const w = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', REPLY], home: w.home, now: new Date(2027, 0, 25), tool: tools('3.2.12', ''), ...c }), 0);
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /## Past their re-check date\n\n.*\n\n3\. \[ \] Title of plumbing-note \(rules\.md Rule plumbing-note\) — its re-check was due 2027-01-20 `plumbing-note`\n/);
    assert.match(text, /- Codex release notes: not read yet \(Codex is not installed here\)/);
  } finally { w.done(); }
});

test('--review with unreadable release notes says so, never "no change", and exits 1', async () => {
  for (const notes of [null, 'not a changelog at all']) {
    const w = world({ notes });
    try {
      const c = capture();
      const code = await run({ argv: ['--review', '--root', w.root, '--with-model'], home: w.home, now: NOW, tool: tools('3.2.12', ''), claude: () => { throw new Error('the model must not be asked when there are no notes'); }, ...c });
      assert.equal(code, 1);
      const text = readFileSync(c.out[0], 'utf8');
      assert.match(text, /\*\*Could not read the release notes: .*\*\* This is not "no change": nothing was compared, and the rows stay unchecked\./);
      assert.match(text, /- Claude Code release notes \(the tool's own local copy\): COULD NOT BE READ/);
      assert.ok(!/No release note in this range bears|nothing newer/i.test(text));
      assert.match(c.err.join('\n'), /could not read the release notes/);
      // A review that read nothing cannot stamp rows as checked.
      const m = capture();
      assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 2);
      assert.match(m.err[0], /could not read the release notes in full, so its rows were not checked/);
      assert.equal(load(w.root).rows.find((r) => r.id === 'rule-02').checked.claude_code, '');
    } finally { w.done(); }
  }
});

test('--review when the notes stop before the installed version: read in part, said plainly, exit 1', async () => {
  const w = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.3.0', ''), ...c }), 1);
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /\*\*The release notes were read only in part: the notes file stops at 3\.2\.12, but 3\.3\.0 is installed/);
  } finally { w.done(); }
});

test('--review without a matcher proposes nothing and says no matching was done; nothing newer says that', async () => {
  const w = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /No matching was done in this run, so no row is proposed for change below\./);
    assert.equal(text.split('\n').filter((l) => /^\d+\. \[ \]/.test(l)).length, 0);
    assert.match(text, /- Matching: not run/);
    const same = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--with-model'], home: w.home, now: NOW, tool: tools('3.2.9', ''), claude: () => { throw new Error('not asked'); }, ...same }), 0);
    assert.match(readFileSync(same.out[0], 'utf8'), /No newer Claude Code version to compare: the rows were already checked against 3\.2\.9\./);
  } finally { w.done(); }
});

test('--review --with-model asks a fresh session with no tools, the way the weekly lessons job does', async () => {
  const w = world();
  try {
    const calls = [];
    const claude = async (args, o) => { calls.push({ args, o }); return { code: 0, stdout: JSON.stringify({ result: `Here you go:\n\`\`\`json\n${readFileSync(REPLY, 'utf8')}\n\`\`\``, is_error: false }), stderr: '' }; };
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--with-model', '--model', 'sonnet', '--effort', 'medium'], home: w.home, now: NOW, tool: tools('3.2.12', ''), claude, ...c }), 0, c.err.join('\n'));
    assert.equal(calls.length, 1);
    const { args, o } = calls[0];
    assert.equal(args[0], '-p');
    assert.equal(args[args.indexOf('--tools') + 1], '', 'no tools');
    assert.ok(args.includes('--restricted') && args.includes('--no-session-persistence'));
    assert.deepEqual([args[args.indexOf('--model') + 1], args[args.indexOf('--effort') + 1]], ['sonnet', 'medium']);
    assert.ok(o.input.includes('Added a built-in block on commands that skip') && o.input.includes('"id": "hook-guard"'));
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /- Matching: a fresh model session with no tools \(sonnet, medium effort\)/);
    assert.equal(text.split('\n').filter((l) => /^\d+\. \[ \]/.test(l)).length, 2);
  } finally { w.done(); }
});

test('--review when the matcher fails: the list says so, judges nothing, and exits 1', async () => {
  const w = world();
  try {
    for (const claude of [async () => ({ code: 1, stdout: '', stderr: 'not signed in' }), async () => ({ code: 0, stdout: 'not json', stderr: '' }), async () => ({ code: 0, stdout: JSON.stringify({ result: 'I cannot do that.' }), stderr: '' })]) {
      const c = capture();
      assert.equal(await run({ argv: ['--review', '--root', w.root, '--with-model'], home: w.home, now: NOW, tool: tools('3.2.12', ''), claude, ...c }), 1);
      const text = readFileSync(c.out[0], 'utf8');
      assert.match(text, /\*\*The matching failed: .*\*\* No row was judged/);
      assert.equal(text.split('\n').filter((l) => /^\d+\. \[ \]/.test(l)).length, 0);
    }
  } finally { w.done(); }
});

test('the list is never written inside the repo', async () => {
  const w = world();
  try {
    assert.throws(() => outsideRepo(join(w.root, '.bob', 'default-watch'), w.root), /is inside the repo/);
    outsideRepo(outDir(w.home), w.root);
    // A home folder that is the repo itself: refused, nothing written.
    mkdirSync(join(w.root, '.claude', 'cache'), { recursive: true });
    writeFileSync(join(w.root, '.claude', 'cache', 'changelog.md'), NOTES);
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.root, now: NOW, tool: tools('3.2.12', ''), ...c }), 2);
    assert.match(c.err[0], /could not save the list: .* is inside the repo/);
    assert.deepEqual(readdirSync(w.root).sort(), ['.claude', FILE]);
  } finally { w.done(); }
});

test('--mark-checked stamps only `checked`, only on the rows that review covered', async () => {
  const w = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', REPLY], home: w.home, now: NOW, tool: tools('3.2.12', '0.6.1'), ...c }), 0);
    const before = load(w.root);
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 0, m.err.join('\n'));
    assert.match(m.out[0], /^default-watch: 6 rows stamped as checked by the review 2027-01-10, in gap-fillers\.yaml only\. Open a pull request for it\.$/);
    const after = load(w.root);
    for (const r of after.rows) {
      const was = before.rows.find((x) => x.id === r.id);
      const { checked, ...rest } = r;
      const { checked: wasChecked, ...wasRest } = was;
      assert.deepEqual(rest, wasRest, `${r.id}: nothing but checked changes`);
      if (['rule-01', 'plumbing-plain', 'old-rule'].includes(r.id)) assert.deepEqual(checked, wasChecked, `${r.id} was not in the review`);
      else assert.deepEqual(checked, { claude_code: '3.2.12', model: '', codex: '', date: '2027-01-10' }, 'no Codex version is recorded: its notes were never read');
    }
    assert.equal(statusLine({ record: after, versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), '', 'the session-start line goes quiet about Claude Code');
    assert.ok(after.rows.every((r) => r.checked.codex === ''), 'marking a Claude-only review never stamps a Codex version');
    assert.throws(() => markChecked(before, { day: '2027-01-10', notes: { status: 'partial' }, versions: { claude_code: '3.2.12' }, rowIds: [] }), /could not read the release notes in full/);
    const none = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-02-02', '--root', w.root], home: w.home, ...none }), 2);
    assert.match(none.err[0], /there is no review of 2027-02-02/);
  } finally { w.done(); }
});

test('no mode given: usage, exit 2', async () => {
  const c = capture();
  assert.equal(await run({ argv: [], ...c }), 2);
  assert.match(c.err[0], /^usage: default-watch\.mjs --status \| --review/);
});

test('the session-start line names this script by its full path, with the option that does the matching', () => {
  const line = realStatusLine({ record: record(), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' });
  assert.ok(line.endsWith(`Run the default watch review: node "${SELF}" --review --with-model (its list ends with the command that records the check)`), line);
  assert.ok(SELF.startsWith('/') && SELF.endsWith('/scripts/default-watch.mjs'));
  assert.ok(!/node scripts\//.test(line), 'a path that only works from Bob\'s own folder');
});

// Honesty rule 5: a release whose notes were not compared with a row is never recorded as checked for it.
test('--mark-checked refuses a review that did no matching: a plain --review stamps nothing', async () => {
  const w = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    const before = hash(join(w.root, FILE));
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 2);
    assert.match(m.err[0], /did no matching of the release notes to the rows, so no row was compared with those releases and none is marked as checked/);
    assert.equal(hash(join(w.root, FILE)), before);
    assert.match(statusLine({ record: load(w.root), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), /^Claude Code moved 3\.2\.9 → 3\.2\.12; 5 gap rows/, 'the session-start line does not go quiet');
  } finally { w.done(); }
});

test('--mark-checked refuses a review whose matching failed', async () => {
  const w = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--with-model'], home: w.home, now: NOW, tool: tools('3.2.12', ''), claude: async () => ({ code: 1, stdout: '', stderr: 'not signed in' }), ...c }), 1);
    const before = hash(join(w.root, FILE));
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 2);
    assert.match(m.err[0], /tried to match the release notes to the rows and failed, so no row was compared/);
    assert.equal(hash(join(w.root, FILE)), before);
  } finally { w.done(); }
});

test('--mark-checked stamps only rows whose whole range was read: a later --from leaves the earlier rows alone', async () => {
  // rule-04 was last checked at 3.2.11; every other row at the baseline, 3.2.9.
  const rows = ROWS().map((x) => (x.id === 'rule-04' ? { ...x, checked: { ...x.checked, claude_code: '3.2.11' } } : x));
  const w = world({ rows });
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--from', '3.2.10', '--reply', REPLY], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 0);
    assert.match(m.out[0], /^default-watch: 1 row stamped as checked by the review 2027-01-10/);
    assert.match(m.err[0], /5 rows were NOT stamped: that review started after their last check, so earlier releases were never compared with them \(rule-02, rule-03, rule-05, hook-guard, plumbing-note\)\. Run --review without --from\./);
    const after = Object.fromEntries(load(w.root).rows.map((r) => [r.id, r.checked.claude_code]));
    assert.deepEqual(after, { 'rule-01': '', 'rule-02': '', 'rule-03': '', 'rule-04': '3.2.12', 'rule-05': '', 'hook-guard': '', 'plumbing-note': '', 'plumbing-plain': '', 'old-rule': '' });
    assert.match(statusLine({ record: load(w.root), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), /^Claude Code moved 3\.2\.9 → 3\.2\.12; 4 gap rows/);
  } finally { w.done(); }
  // Every row skipped: the record is not rewritten at all.
  const all = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', all.root, '--from', '3.2.11', '--reply', REPLY], home: all.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    const before = hash(join(all.root, FILE));
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', all.root], home: all.home, ...m }), 0);
    assert.match(m.out[0], /^default-watch: 0 rows stamped/);
    assert.equal(hash(join(all.root, FILE)), before);
  } finally { all.done(); }
  // markChecked() itself, on each shape; a range with no notes in it (nothing to compare) still stamps.
  const rec = record();
  const bundle = (over) => ({ day: '2027-01-10', versions: { claude_code: '3.2.12' }, from: '3.2.9', notes: { status: 'read', entries: [{ version: '3.2.10', lines: ['x'] }] }, rowIds: ['rule-02'], matching: { state: 'model' }, ...over });
  assert.equal(markChecked(rec, bundle({})).stamped, 1);
  assert.throws(() => markChecked(rec, bundle({ matching: { state: 'not-run' } })), /did no matching/);
  assert.throws(() => markChecked(rec, bundle({ matching: { state: 'failed' } })), /failed/);
  assert.throws(() => markChecked(rec, bundle({ matching: undefined })), /did no matching/);
  assert.deepEqual([markChecked(rec, bundle({ from: '3.2.10' })).stamped, markChecked(rec, bundle({ from: '3.2.10' })).skipped], [0, ['rule-02']]);
  assert.equal(markChecked(rec, bundle({ notes: { status: 'read', entries: [] }, matching: { state: 'skipped' } })).stamped, 1);
  assert.equal(markChecked(record(ROWS(), {}), bundle({})).skipped.length, 1, 'a row never checked, with no baseline, is not covered by a range that starts somewhere');
  assert.equal(markChecked(record(ROWS(), {}), bundle({ from: '' })).stamped, 1, 'a range read from the start of the notes covers it');
});

test('a second --review on the same day never replaces the first list: the owner\'s ticks are kept', async () => {
  const w = world();
  try {
    const first = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', REPLY], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...first }), 0);
    const dir = join(w.home, '.bob', 'default-watch');
    assert.deepEqual(first.out, [join(dir, '2027-01-10.md')]);
    const ticked = readFileSync(first.out[0], 'utf8').replace('1. [ ] ', '1. [x] ');
    writeFileSync(first.out[0], ticked);
    const firstBundle = hash(join(dir, '2027-01-10.bundle.json'));
    const second = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...second }), 0);
    assert.deepEqual(second.out, [join(dir, '2027-01-10-2.md')]);
    const third = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', REPLY], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...third }), 0);
    assert.deepEqual(third.out, [join(dir, '2027-01-10-3.md')]);
    assert.equal(readFileSync(first.out[0], 'utf8'), ticked, 'the ticked list is untouched');
    assert.equal(hash(join(dir, '2027-01-10.bundle.json')), firstBundle);
    assert.ok(readFileSync(second.out[0], 'utf8').includes(`give ${join(dir, '2027-01-10-2.prompt.md')} to any AI`));
    assert.equal(freeName(dir, '2027-01-10'), '2027-01-10-4');
    assert.equal(freeName(dir, '2027-01-11'), '2027-01-11');
    // Each list is marked by its own name: the unmatched second one is refused, the third is accepted.
    const no = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...no }), 2);
    assert.match(no.err[0], /the review 2027-01-10-2 did no matching/);
    const yes = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-3', '--root', w.root], home: w.home, ...yes }), 0, yes.err.join('\n'));
    assert.match(yes.out[0], /6 rows stamped as checked by the review 2027-01-10-3/);
    const bad = capture();
    assert.equal(await run({ argv: ['--mark-checked', '../2027-01-10', '--root', w.root], home: w.home, ...bad }), 2);
  } finally { w.done(); }
});

// Codex's release notes are not read, so the watch never claims Codex was checked and never asks for an action on
// Codex's account that nothing could clear.
test('Codex is said plainly to be not covered, alongside a line that prints for another reason; never recorded as checked', () => {
  const r = record();
  assert.equal(statusLine({ record: r, versions: { claude_code: '3.2.12', codex: '0.6.1' }, today: '2027-01-10' }),
    'Claude Code moved 3.2.9 → 3.2.12; 5 gap rows not yet checked against it. Codex 0.6.1 is not covered by this watch yet (its release notes are not read). ' + RUN);
  assert.match(statusLine({ record: r, versions: { claude_code: '3.2.9', codex: '0.6.1' }, today: '2027-01-21' }), /^1 row is past its re-check date\. Codex 0\.6\.1 is not covered by this watch yet/);
  // A row that (wrongly, from the earlier version of this tool) carries a Codex version is not read as a Codex check.
  const stamped = record(ROWS().map((x) => ({ ...x, checked: { ...x.checked, claude_code: '3.2.12', codex: '0.6.1' } })));
  assert.equal(statusLine({ record: stamped, versions: { claude_code: '3.2.12', codex: '0.9.0' }, today: '2027-01-10' }), '');
  assert.ok(!/Codex moved|checked against it \(Codex/.test(statusLine({ record: r, versions: { claude_code: '3.2.12', codex: '0.6.1' }, today: '2027-01-10' })));
});

test('only Codex moved: the line asks for nothing (no action could clear it), the review says Codex is not covered, and marking stamps no Codex version', async () => {
  const w = world();
  try {
    // Claude Code is where the rows were judged (3.2.9); Codex went from 0.5.0 to 0.6.1.
    const s = capture();
    assert.equal(await run({ argv: ['--status', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.9', '0.6.1'), ...s }), 0);
    assert.deepEqual([s.out, s.err], [[], []], 'the session-start line never asks for an action that cannot clear it');
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--with-model'], home: w.home, now: NOW, tool: tools('3.2.9', '0.6.1'), claude: () => { throw new Error('nothing to match'); }, ...c }), 0);
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /No newer Claude Code version to compare/);
    assert.match(text, /- Codex release notes: not read yet \(Codex 0\.6\.1 is installed; it was 0\.5\.0 when the rows were first judged\)\. Codex is not covered by this watch/);
    const before = hash(join(w.root, FILE));
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 0);
    assert.match(m.out[0], /^default-watch: 0 rows stamped/);
    assert.equal(hash(join(w.root, FILE)), before, 'nothing is recorded: no row is checked against Codex');
    const again = capture();
    assert.equal(await run({ argv: ['--status', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.9', '0.6.1'), ...again }), 0);
    assert.deepEqual(again.out, []);
  } finally { w.done(); }
});

test('the list ends with the exact command that records the check, or says plainly why it cannot be recorded', async () => {
  const w = world();
  try {
    const dir = join(w.home, '.bob', 'default-watch');
    const tail = (file) => readFileSync(file, 'utf8').split('## When you have read this\n\n')[1];
    const matched = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', REPLY], home: w.home, now: NOW, tool: tools('3.2.12', '0.6.1'), ...matched }), 0);
    assert.ok(tail(matched.out[0]).includes(`\n    node "${SELF}" --mark-checked 2027-01-10\n`), tail(matched.out[0]));
    assert.match(tail(matched.out[0]), /It changes gap-fillers\.yaml only\. It does nothing about Codex, and nothing about rows past their re-check date\./);
    const plain = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...plain }), 0);
    assert.deepEqual(plain.out, [join(dir, '2027-01-10-2.md')]);
    assert.match(tail(plain.out[0]), /^This list cannot be recorded as a check: no release note was compared with any row\./);
    assert.ok(!tail(plain.out[0]).includes('--mark-checked'));
    const second = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', REPLY], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...second }), 0);
    assert.ok(tail(second.out[0]).includes(`node "${SELF}" --mark-checked 2027-01-10-3\n`), 'a second list of the day names itself');
    // The command it names is accepted as written.
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-3', '--root', w.root], home: w.home, ...m }), 0, m.err.join('\n'));
  } finally { w.done(); }
  const bad = world({ notes: null });
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', bad.root], home: bad.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 1);
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /This list cannot be recorded as a check: the release notes were not read in full\./);
    assert.ok(!text.includes('--mark-checked'));
  } finally { bad.done(); }
});
