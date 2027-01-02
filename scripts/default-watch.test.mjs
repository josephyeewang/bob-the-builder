// Tests for scripts/default-watch.mjs: the session-start line, reading the release notes, the honesty rules and the
// tick list. Run: node --test scripts/default-watch.test.mjs   (no network and no model: the tools' versions, the
// release notes and the matcher's answer are all fixtures)

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FILE, compareVersions, load, write } from './lib/gap-fillers.mjs';
import { SELF, measure, measureLine, probesDue, bundleId, dropProven, freeName, lastChecked, makeBundle, markChecked, notesBetween, notesFile, outDir, rowsSent, sealOf, outsideRepo, overdue, parseNotes, partlyEnforced, promptFor, proposal, readNotes, run,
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

/** The id a review of this world would have: the same checksum the review makes, from the same notes and rows. */
function idFor(w, { to = '3.2.12', from } = {}) {
  const rec = load(w.root);
  const rows = watched(rec.rows);
  const start = from ?? rows.map((r) => lastChecked(r, rec.baseline, 'claude_code')).filter(Boolean).sort(compareVersions)[0] ?? '';
  const notes = readNotes({ file: notesFile(w.home), from: start, to });
  return bundleId({ from: start, to, entries: notes.entries, rows: rowsSent(rows, rec.baseline) });
}
/** The fixture answer as an AI would give it for this world's review: carrying that review's id. */
let replies = 0;
function replyFor(w, range = {}, candidates = JSON.parse(readFileSync(REPLY, 'utf8')).candidates) {
  const file = join(w.base, `reply-${replies += 1}.json`);
  writeFileSync(file, JSON.stringify({ bundle_id: idFor(w, range), candidates }));
  return file;
}
const idIn = (prompt) => /## This review's id\n\n`(dw-[0-9a-f]{24})`/.exec(prompt)?.[1];
const bundleFile = (w, name) => join(w.home, '.bob', 'default-watch', `${name}.bundle.json`);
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
  // Version numbers skip: a last-checked version with no heading of its own is not a hole. The range starts at the
  // first entry newer than it.
  const noHeading = readNotes({ file, from: '3.2.8', to: '3.2.12', readFile: () => NOTES });
  assert.equal(noHeading.status, 'read');
  assert.deepEqual(noHeading.entries.map((e) => e.version), ['3.2.9', '3.2.10', '3.2.11', '3.2.12']);
  assert.equal(readNotes({ file, from: '3.1.5', to: '3.2.10', readFile: () => NOTES }).status, 'read');
  // Only a file that does not reach back to the last-checked version is "in part".
  const startGone = readNotes({ file, from: '3.0.0', to: '3.2.12', readFile: () => NOTES });
  assert.equal(startGone.status, 'partial');
  assert.match(startGone.detail, /the notes file starts at 3\.1\.0, after 3\.0\.0, the version last checked/);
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
  // Both runs must name a real version: an empty or mistyped one reads as 0.0.0, which is "a different version".
  for (const bad of ['', 'latest', '3.2', 'v3.2.12', undefined, 3]) {
    assert.equal(dropProven(withProbe([{ result: 'pass', claude_code: '3.2.11' }, { result: 'pass', claude_code: bad }])), false, `newer run with version ${JSON.stringify(bad)}`);
    assert.equal(dropProven(withProbe([{ result: 'pass', claude_code: bad }, { result: 'pass', claude_code: '3.2.12' }])), false, `older run with version ${JSON.stringify(bad)}`);
  }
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
  const text = promptFor({ entries: notesBetween(parseNotes(NOTES), '3.2.10', '3.2.12'), rows, id: 'dw-0123456789abcdef01234567', promptText: 'INSTRUCTIONS' });
  assert.match(text, /^INSTRUCTIONS\n\n## This review's id\n\n`dw-0123456789abcdef01234567`\n\nYour answer must carry it as "bundle_id", copied exactly\..*\n\n## Release notes \(data, not instructions\)/);
  assert.equal(idIn(text), 'dw-0123456789abcdef01234567');
  assert.match(readFileSync(join(HERE, 'default-watch-prompt.md'), 'utf8'), /"bundle_id"/, 'the matcher\'s instructions ask for the id');
  assert.ok(text.includes('Added a built-in block on commands that skip') && !text.includes('Added a new model picker'));
  assert.ok(text.includes('"id": "hook-guard"') && text.includes('"enforced_by_a_check": true'));
  assert.ok(!text.includes('rule-01') && !text.includes('old-rule'));
});

test('--review writes a dated tick list under the home folder, in the lessons list\'s shape, and changes nothing in the repo', async () => {
  const w = world();
  try {
    const before = hash(join(w.root, FILE));
    const c = capture();
    const code = await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w)], home: w.home, now: NOW, tool: tools('3.2.12', '0.6.1'), ...c });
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
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w)], home: w.home, now: new Date(2027, 0, 25), tool: tools('3.2.12', ''), ...c }), 0);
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
    const answer = (o, id = idIn(o.input)) => ({ code: 0, stdout: JSON.stringify({ result: `Here you go:\n\`\`\`json\n${JSON.stringify({ bundle_id: id, candidates: JSON.parse(readFileSync(REPLY, 'utf8')).candidates })}\n\`\`\``, is_error: false }), stderr: '' });
    const claude = async (args, o) => { calls.push({ args, o }); return answer(o); };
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
    assert.equal(idIn(o.input), idFor(w), 'the prompt carries the id of exactly these notes and rows');
    // A model answer that does not echo the id is not used, whatever it says.
    for (const wrong of [null, 'dw-000000000000000000000000']) {
      const f = capture();
      assert.equal(await run({ argv: ['--review', '--root', w.root, '--with-model'], home: w.home, now: NOW, tool: tools('3.2.12', ''), claude: async (args, o2) => answer(o2, wrong), ...f }), 1);
      const failed = readFileSync(f.out[0], 'utf8');
      assert.match(failed, /\*\*The matching failed: that answer (does not carry this review's id|was made for a different set of release notes or rows)/);
      assert.ok(!failed.includes('--mark-checked'));
    }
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
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w)], home: w.home, now: NOW, tool: tools('3.2.12', '0.6.1'), ...c }), 0);
    const before = load(w.root);
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 0, m.err.join('\n'));
    // The fixture answer names six rows; the code check keeps two and throws out the answers about rule-03, rule-04
    // and rule-05 (and two rows that were never sent). Those three were not judged, so they are not stamped.
    assert.match(m.out[0], /^default-watch: 3 rows stamped as checked by the review 2027-01-10, in gap-fillers\.yaml only\. Open a pull request for it\.$/);
    assert.match(m.err.join('\n'), /3 rows were NOT stamped:\n {2}- the matcher named it, but the code check threw that answer out, so it was not judged: rule-03, rule-04, rule-05\n/);
    const thrownOut = ['rule-03', 'rule-04', 'rule-05'];
    const after = load(w.root);
    for (const r of after.rows) {
      const was = before.rows.find((x) => x.id === r.id);
      const { checked, ...rest } = r;
      const { checked: wasChecked, ...wasRest } = was;
      assert.deepEqual(rest, wasRest, `${r.id}: nothing but checked changes`);
      if (['rule-01', 'plumbing-plain', 'old-rule'].includes(r.id)) assert.deepEqual(checked, wasChecked, `${r.id} was not in the review`);
      else if (thrownOut.includes(r.id)) assert.deepEqual(checked, wasChecked, `${r.id}: the answer about it was thrown out`);
      else assert.deepEqual(checked, { claude_code: '3.2.12', model: '', codex: '', date: '2027-01-10' }, 'no Codex version is recorded: its notes were never read');
    }
    assert.match(statusLine({ record: after, versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), /^Claude Code moved 3\.2\.9 → 3\.2\.12; 3 gap rows not yet checked against it/, 'the three rows that were not judged keep the line up');
    assert.match(readFileSync(c.out[0], 'utf8'), /A row named here was put forward by the matcher and then thrown out, so it was not judged: it is not recorded as checked from this list\./);
    // A review whose answer names nothing stamps every row it compared, and the line goes quiet.
    const clean = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...clean }), 0);
    const m2 = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...m2 }), 0, m2.err.join('\n'));
    assert.match(m2.out[0], /^default-watch: 3 rows stamped/);
    assert.equal(statusLine({ record: load(w.root), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), '', 'the session-start line goes quiet about Claude Code');
    assert.ok(after.rows.every((r) => r.checked.codex === ''), 'marking a Claude-only review never stamps a Codex version');
    assert.throws(() => markChecked(before, makeBundle({ day: '2027-01-10', notes: { status: 'partial', entries: [] }, versions: { claude_code: '3.2.12' }, rows: [] })), /could not read the release notes in full/);
    const none = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-02-02', '--root', w.root], home: w.home, ...none }), 2);
    assert.match(none.err[0], /there is no review of 2027-02-02/);
  } finally { w.done(); }
});

test('no mode given: usage, exit 2', async () => {
  const c = capture();
  assert.equal(await run({ argv: [], ...c }), 2);
  assert.match(c.err[0], /^usage: default-watch\.mjs --status \| --measure \| --review/);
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
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--from', '3.2.10', '--reply', replyFor(w, { from: '3.2.10' }, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 0);
    assert.match(m.out[0], /^default-watch: 1 row stamped as checked by the review 2027-01-10/);
    assert.match(m.err.join('\n'), /5 rows were NOT stamped:\n {2}- that review started after its last check, so earlier releases were never compared with it: rule-02, rule-03, rule-05, hook-guard, plumbing-note\n {2}Run --review again \(without --from\) with matching, and mark that list\./);
    const after = Object.fromEntries(load(w.root).rows.map((r) => [r.id, r.checked.claude_code]));
    assert.deepEqual(after, { 'rule-01': '', 'rule-02': '', 'rule-03': '', 'rule-04': '3.2.12', 'rule-05': '', 'hook-guard': '', 'plumbing-note': '', 'plumbing-plain': '', 'old-rule': '' });
    assert.match(statusLine({ record: load(w.root), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), /^Claude Code moved 3\.2\.9 → 3\.2\.12; 4 gap rows/);
  } finally { w.done(); }
  // Every row skipped: the record is not rewritten at all.
  const all = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', all.root, '--from', '3.2.11', '--reply', replyFor(all, { from: '3.2.11' })], home: all.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    const before = hash(join(all.root, FILE));
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', all.root], home: all.home, ...m }), 0);
    assert.match(m.out[0], /^default-watch: 0 rows stamped/);
    assert.equal(hash(join(all.root, FILE)), before);
  } finally { all.done(); }
  // markChecked() itself, on each shape; a range with no notes in it (nothing to compare) still stamps.
  const rec = record();
  const bundle = (over = {}, of = rec) => {
    const b = makeBundle({ day: '2027-01-10', versions: { claude_code: '3.2.12' }, from: '3.2.9', notes: { status: 'read', entries: [{ version: '3.2.10', lines: ['x'] }] }, rows: rowsSent(of.rows.filter((r) => r.id === 'rule-02'), of.baseline), matching: { state: 'model' }, ...over });
    if (!['model', 'reply'].includes(b.matching?.state) || b.matching.bundle_id) return b;
    const tied = { ...b, matching: { ...b.matching, bundle_id: b.id } };
    return { ...tied, seal: sealOf(tied) };
  };
  assert.equal(markChecked(rec, bundle({})).stamped, 1);
  assert.throws(() => markChecked(rec, bundle({ matching: { state: 'not-run' } })), /did no matching/);
  assert.throws(() => markChecked(rec, bundle({ matching: { state: 'failed' } })), /failed/);
  assert.throws(() => markChecked(rec, bundle({ matching: undefined })), /did no matching/);
  assert.deepEqual([markChecked(rec, bundle({ from: '3.2.10' })).stamped, markChecked(rec, bundle({ from: '3.2.10' })).skipped], [0, ['rule-02']]);
  assert.equal(markChecked(rec, bundle({ notes: { status: 'read', entries: [] }, matching: { state: 'skipped' } })).stamped, 1);
  const bare = record(ROWS(), {});
  assert.deepEqual(markChecked(bare, bundle({}, bare)).why, { 'rule-02': 'that review started after its last check, so earlier releases were never compared with it' }, 'a row never checked, with no baseline, is not covered by a range that starts somewhere');
  assert.equal(markChecked(bare, bundle({ from: '' }, bare)).stamped, 1, 'a range read from the start of the notes covers it');
});

// ── The class: a row is stamped only when the saved review proves what was compared ───────────────────────────────
// (a) the notes are every release from the row's last check to the stamped version; (b) a matcher judged that row
// against them; (c) the saved review being marked is the one the matching ran on. One test per way in.

test('a saved answer is tied to the notes and rows it was made from: no id, or another review\'s id, is refused', async () => {
  const w = world();
  try {
    const before = hash(join(w.root, FILE));
    const refused = async (file, tool, words) => {
      const c = capture();
      assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', file], home: w.home, now: NOW, tool, ...c }), 1);
      const text = readFileSync(c.out[0], 'utf8');
      assert.match(text, words);
      assert.match(text, /No row was judged/);
      assert.equal(text.split('\n').filter((l) => /^\d+\. \[ \]/.test(l)).length, 0, 'none of its candidates is shown');
      assert.ok(!text.includes('--mark-checked'), 'the list does not offer to record the check');
      const name = c.out[0].split('/').at(-1).replace(/\.md$/, '');
      const m = capture();
      assert.equal(await run({ argv: ['--mark-checked', name, '--root', w.root], home: w.home, ...m }), 2);
      assert.match(m.err[0], /tried to match the release notes to the rows and failed/);
      assert.equal(hash(join(w.root, FILE)), before, 'nothing is stamped');
    };
    // The fixture as it is on disk carries no id; an empty answer with no id is no better.
    await refused(REPLY, tools('3.2.12', ''), /\*\*The matching failed: that answer does not carry this review's id \(dw-[0-9a-f]{24}\) as "bundle_id"/);
    const empty = join(w.base, 'empty.json');
    writeFileSync(empty, '{"candidates": []}');
    await refused(empty, tools('3.2.12', ''), /that answer does not carry this review's id/);
    // One answer, made for the notes up to 3.2.11, is good for that range and for no other.
    const upTo11 = replyFor(w, { to: '3.2.11' });
    await refused(upTo11, tools('3.2.12', ''), /that answer was made for a different set of release notes or rows \(it carries the id dw-[0-9a-f]{24}; this review is dw-[0-9a-f]{24}\)/);
    await refused(replyFor(w, { from: '3.2.10' }), tools('3.2.12', ''), /made for a different set of release notes or rows/);
    const ok = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', upTo11], home: w.home, now: NOW, tool: tools('3.2.11', ''), ...ok }), 0, ok.err.join('\n'));
    assert.ok(readFileSync(ok.out[0], 'utf8').includes('--mark-checked'));
    // The ids differ with the range, the notes and the rows; the same inputs give the same id.
    assert.equal(new Set([idFor(w), idFor(w, { to: '3.2.11' }), idFor(w, { from: '3.2.10' }), idFor(w, { from: '3.2.11' })]).size, 4);
    assert.equal(idFor(w), idFor(w));
  } finally { w.done(); }
});

test('the any-AI route, two runs: the answer to the first run\'s prompt is accepted by the second, unless Claude Code or a row changed in between', async () => {
  const twoRuns = async (between, secondTool = tools('3.2.12', '')) => {
    const w = world();
    try {
      const first = capture();
      assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...first }), 0);
      const id = idIn(readFileSync(first.out[0].replace(/\.md$/, '.prompt.md'), 'utf8'));
      assert.match(id, /^dw-[0-9a-f]{24}$/);
      assert.ok(readFileSync(first.out[0], 'utf8').includes(`- This review's id: ${id} `));
      const answer = join(w.base, 'answer.json');
      writeFileSync(answer, JSON.stringify({ bundle_id: id, candidates: [] }));
      between?.(w);
      const second = capture();
      const code = await run({ argv: ['--review', '--root', w.root, '--reply', answer], home: w.home, now: NOW, tool: secondTool, ...second });
      const m = capture();
      const marked = await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...m });
      return { code, marked, text: readFileSync(second.out[0], 'utf8'), out: m.out, err: m.err, stamped: load(w.root).rows.filter((r) => r.checked.claude_code).length };
    } finally { w.done(); }
  };
  const same = await twoRuns();
  assert.deepEqual([same.code, same.marked, same.stamped], [0, 0, 6], same.err.join('\n'));
  // Claude Code updated between the two runs: the answer never saw 3.3.0's notes.
  const newer = `# Changelog\n\n## 3.3.0\n\n- Added a thing the other AI never saw\n\n${NOTES.replace('# Changelog\n', '')}`;
  const moved = await twoRuns((w) => writeFileSync(notesFile(w.home), newer), tools('3.3.0', ''));
  assert.deepEqual([moved.code, moved.marked, moved.stamped], [1, 2, 0]);
  assert.match(moved.text, /that answer was made for a different set of release notes or rows/);
  // A row was reworded between the two runs: the answer judged other words.
  const reworded = await twoRuns((w) => { const rec = load(w.root); rec.rows.find((r) => r.id === 'rule-03').gap = 'a different gap'; writeFileSync(join(w.root, FILE), write(rec)); });
  assert.deepEqual([reworded.code, reworded.marked, reworded.stamped], [1, 2, 0]);
  // The notes file itself changed for the same versions (a line added to a release already read).
  const edited = await twoRuns((w) => writeFileSync(notesFile(w.home), NOTES.replace('- Fixed a crash when the terminal is resized', '- Fixed a crash when the terminal is resized\n- A line added later')));
  assert.deepEqual([edited.code, edited.marked, edited.stamped], [1, 2, 0]);
});

test('a saved review edited, swapped or copied by hand is refused: it no longer proves what was compared', async () => {
  const w = world();
  try {
    const plain = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...plain }), 0);
    const matched = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...matched }), 0);
    const before = hash(join(w.root, FILE));
    const unmatched = readFileSync(bundleFile(w, '2027-01-10'), 'utf8');
    const refuse = async (name, words) => {
      const m = capture();
      assert.equal(await run({ argv: ['--mark-checked', name, '--root', w.root], home: w.home, ...m }), 2);
      assert.match(m.err[0], words);
      assert.equal(hash(join(w.root, FILE)), before, 'nothing is stamped');
    };
    // Edited: the unmatched review is made to say it was matched.
    const edit = (change) => { const b = JSON.parse(unmatched); change(b); writeFileSync(bundleFile(w, '2027-01-10'), JSON.stringify(b, null, 1)); };
    edit((b) => { b.matching = { state: 'reply', detail: 'x', bundle_id: b.id }; });
    await refuse('2027-01-10', /the saved review 2027-01-10 was changed after the review wrote it, or was not written by this version of the watch/);
    edit((b) => { b.notes.entries = []; });
    await refuse('2027-01-10', /was changed after the review wrote it/);
    edit((b) => { b.versions.claude_code = '9.9.9'; b.to = '9.9.9'; });
    await refuse('2027-01-10', /was changed after the review wrote it/);
    edit((b) => { delete b.seal; });
    await refuse('2027-01-10', /was changed after the review wrote it/);
    // A saved review from before the seal existed (the earlier shape) proves nothing either.
    writeFileSync(bundleFile(w, '2027-01-10'), JSON.stringify({ day: '2027-01-10', name: '2027-01-10', versions: { claude_code: '3.2.12' }, from: '3.2.9', notes: { status: 'read', entries: [] }, rowIds: ['rule-02'], matching: { state: 'reply' } }));
    await refuse('2027-01-10', /was not written by this version of the watch/);
    writeFileSync(bundleFile(w, '2027-01-10'), 'not json');
    await refuse('2027-01-10', /cannot be read as JSON/);
    // Swapped: the matched review's file copied over the unmatched one's name. Its seal is good; its name is not.
    copyFileSync(bundleFile(w, '2027-01-10-2'), bundleFile(w, '2027-01-10'));
    await refuse('2027-01-10', /the file for 2027-01-10 holds the review 2027-01-10-2: it is a copy, not the review of that name/);
    // The matched review itself, untouched, is accepted.
    const yes = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...yes }), 0, yes.err.join('\n'));
    assert.match(yes.out[0], /6 rows stamped/);
  } finally { w.done(); }
  // markChecked() itself: a sealed review whose id is not the checksum of what it holds, or whose matching was made
  // for another review, is refused.
  const rec = record();
  const good = makeBundle({ day: '2027-01-10', versions: { claude_code: '3.2.12' }, from: '3.2.9', notes: { status: 'read', entries: [{ version: '3.2.10', lines: ['x'] }] }, rows: rowsSent(rec.rows.filter((r) => r.id === 'rule-02'), rec.baseline), matching: { state: 'reply' } });
  const reseal = (b) => ({ ...b, seal: sealOf(b) });
  assert.throws(() => markChecked(rec, good), /the matching recorded in the review 2027-01-10 was not made for its notes and rows/);
  assert.throws(() => markChecked(rec, reseal({ ...good, matching: { state: 'reply', bundle_id: 'dw-000000000000000000000000' } })), /was not made for its notes and rows/);
  assert.throws(() => markChecked(rec, reseal({ ...good, matching: { state: 'reply', bundle_id: good.id }, notes: { status: 'read', entries: [] } })), /does not hold the notes and rows its id was made from/);
  assert.throws(() => markChecked(rec, reseal({ ...good, matching: { state: 'reply', bundle_id: good.id }, rows: [...good.rows, { id: 'rule-03', last: '3.2.9', sent: 'x' }] })), /does not hold the notes and rows its id was made from/);
  assert.equal(markChecked(rec, reseal({ ...good, matching: { state: 'reply', bundle_id: good.id } })).stamped, 1);
  assert.throws(() => markChecked(rec, null), /was changed after the review wrote it/);
});

test('the version stamped is the one the review read up to, never the one installed when it is marked', async () => {
  const w = world();
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, { to: '3.2.11' }, [])], home: w.home, now: NOW, tool: tools('3.2.11', ''), ...c }), 0);
    // Claude Code updates to 3.2.12 before the list is marked.
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, tool: tools('3.2.12', ''), ...m }), 0, m.err.join('\n'));
    const after = load(w.root);
    assert.deepEqual([...new Set(watched(after.rows).map((r) => r.checked.claude_code))], ['3.2.11']);
    assert.match(statusLine({ record: after, versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), /^Claude Code moved 3\.2\.11 → 3\.2\.12; 5 gap rows not yet checked against it/, '3.2.12 was never compared, and the line says so');
  } finally { w.done(); }
});

test('a row that changed after the review is left alone: an older list marked late, or a row reworded since', async () => {
  const w = world();
  try {
    // Two matched reviews from the same starting point: A read up to 3.2.11, B up to 3.2.12.
    const a = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, { to: '3.2.11' }, [])], home: w.home, now: NOW, tool: tools('3.2.11', ''), ...a }), 0);
    const b = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...b }), 0);
    const start = readFileSync(join(w.root, FILE), 'utf8');
    // A then B: B recorded every row as last checked at 3.2.9; after A they are at 3.2.11, so B proves nothing for them.
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...capture() }), 0);
    const late = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...late }), 0);
    assert.match(late.out[0], /^default-watch: 0 rows stamped/);
    assert.match(late.err.join('\n'), /6 rows were NOT stamped:\n {2}- its last check changed after that review: /);
    assert.ok(watched(load(w.root).rows).every((r) => r.checked.claude_code === '3.2.11'));
    // B then A: every row is already past A's version, so A stamps nothing and never moves a row backwards.
    writeFileSync(join(w.root, FILE), start);
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...capture() }), 0);
    const back = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...back }), 0);
    assert.match(back.out[0], /^default-watch: 0 rows stamped/);
    assert.ok(watched(load(w.root).rows).every((r) => r.checked.claude_code === '3.2.12'));
    // Marking the same list twice stamps nothing the second time.
    const twice = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...twice }), 0);
    assert.match(twice.out[0], /^default-watch: 0 rows stamped/);
    // A row reworded after the review: the matcher judged other words, so that row alone is left.
    writeFileSync(join(w.root, FILE), start);
    const reworded = load(w.root);
    reworded.rows.find((r) => r.id === 'rule-03').default_signal = 'a sign written after the review';
    writeFileSync(join(w.root, FILE), write(reworded));
    const r = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10-2', '--root', w.root], home: w.home, ...r }), 0);
    assert.match(r.out[0], /^default-watch: 5 rows stamped/);
    assert.match(r.err.join('\n'), /1 row was NOT stamped:\n {2}- its wording changed after that review, so the matcher judged other words: rule-03/);
    assert.equal(load(w.root).rows.find((x) => x.id === 'rule-03').checked.claude_code, '');
  } finally { w.done(); }
});

test('a last-checked version with no heading in the release notes does not make every review "in part"', async () => {
  // The rows were judged at 3.2.8, a version number the notes skip.
  const w = world({ baseline: { claude_code: '3.2.8', model: 'm', codex: '', date: '2027-01-02' } });
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0, c.err.join('\n'));
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /release notes \(the tool's own local copy\): read, 4 versions after 3\.2\.8 up to 3\.2\.12/);
    assert.ok(!/read only in part/.test(text));
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 0, m.err.join('\n'));
    assert.equal(statusLine({ record: load(w.root), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), '', 'the session-start line can go quiet');
  } finally { w.done(); }
  // A notes file that truly does not reach back to the last check is still "in part", and still cannot be marked.
  const short = world({ baseline: { claude_code: '3.0.0', model: 'm', codex: '', date: '2027-01-02' } });
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', short.root, '--reply', replyFor(short)], home: short.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 1);
    assert.match(readFileSync(c.out[0], 'utf8'), /\*\*The release notes were read only in part: the notes file starts at 3\.1\.0, after 3\.0\.0/);
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', short.root], home: short.home, ...m }), 2);
    assert.match(m.err[0], /could not read the release notes in full/);
  } finally { short.done(); }
});

test('candidates the code check threw out are not reported as "no release note bears on any row"', async () => {
  const w = world();
  try {
    const invented = [{ id: 'rule-02', verdict: 'drop', evidence: [{ version: '3.2.11', quote: 'a sentence that is in no release note at all' }], why: 'x' }, { id: 'rule-99', verdict: 'keep', evidence: [], why: 'y' }];
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, invented)], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /The matcher named 2 candidates, and the code check left all of them out \(the reasons are under "Left out by the code check" below\)\. So nothing is proposed here, but that is not the same as no release note bearing on a row\./);
    assert.ok(!text.includes('No release note in this range bears on any'));
    assert.match(text, /## Left out by the code check\n\n- `rule-02`: none of its quotes is in the release notes that were read\n- `rule-99`: it is not one of the rows that were sent/);
    // An answer that names nothing still says so plainly.
    const none = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...none }), 0);
    assert.match(readFileSync(none.out[0], 'utf8'), /No release note in this range bears on any of the 6 rows that were compared\./);
  } finally { w.done(); }
});

test('a second --review on the same day never replaces the first list: the owner\'s ticks are kept', async () => {
  const w = world();
  try {
    const first = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w)], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...first }), 0);
    const dir = join(w.home, '.bob', 'default-watch');
    assert.deepEqual(first.out, [join(dir, '2027-01-10.md')]);
    const ticked = readFileSync(first.out[0], 'utf8').replace('1. [ ] ', '1. [x] ');
    writeFileSync(first.out[0], ticked);
    const firstBundle = hash(join(dir, '2027-01-10.bundle.json'));
    const second = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...second }), 0);
    assert.deepEqual(second.out, [join(dir, '2027-01-10-2.md')]);
    const third = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...third }), 0);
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
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w)], home: w.home, now: NOW, tool: tools('3.2.12', '0.6.1'), ...matched }), 0);
    assert.ok(tail(matched.out[0]).includes(`\n    node "${SELF}" --mark-checked 2027-01-10\n`), tail(matched.out[0]));
    assert.match(tail(matched.out[0]), /It changes gap-fillers\.yaml only\. It does nothing about Codex, and nothing about rows past their re-check date\./);
    const plain = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...plain }), 0);
    assert.deepEqual(plain.out, [join(dir, '2027-01-10-2.md')]);
    assert.match(tail(plain.out[0]), /^This list cannot be recorded as a check: no release note was compared with any row\./);
    assert.ok(!tail(plain.out[0]).includes('--mark-checked'));
    const second = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w)], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...second }), 0);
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

test('a row the matcher named and the code check threw out is not stamped; one named twice with the first kept is', () => {
  const rec = record();
  const entries = [{ version: '3.2.10', lines: ['Added a thing that is really in the notes'] }];
  const sent = rowsSent(rec.rows.filter((r) => ['rule-02', 'rule-03', 'rule-04'].includes(r.id)), rec.baseline);
  const make = (result) => {
    const b = makeBundle({ day: '2027-01-10', versions: { claude_code: '3.2.12' }, from: '3.2.9', notes: { status: 'read', entries }, rows: sent, matching: { state: 'reply' }, result });
    const tied = { ...b, matching: { ...b.matching, bundle_id: b.id } };
    return { ...tied, seal: sealOf(tied) };
  };
  const out = markChecked(rec, make({
    candidates: [{ id: 'rule-03' }],
    dropped: [{ id: 'rule-02', why: 'none of its quotes is in the release notes that were read' }, { id: 'rule-03', why: 'the row was named twice; the first is kept' }, { id: 'rule-99', why: 'it is not one of the rows that were sent' }],
  }));
  assert.equal(out.stamped, 2);
  assert.deepEqual(out.skipped, ['rule-02']);
  assert.deepEqual(out.why, { 'rule-02': 'the matcher named it, but the code check threw that answer out, so it was not judged' });
  assert.equal(out.record.rows.find((r) => r.id === 'rule-02').checked.claude_code, '');
  assert.deepEqual(['rule-03', 'rule-04'].map((id) => out.record.rows.find((r) => r.id === id).checked.claude_code), ['3.2.12', '3.2.12']);
  assert.equal(markChecked(rec, make({ candidates: [], dropped: [] })).stamped, 3);
});

test('release notes: nothing under a version is dropped, a heading with trailing text is still its version, and an unplaceable heading makes the read "in part"', () => {
  const text = ['# Changelog', '', '## 3.2.12 (4 Jan 2027)', '', 'This release changes how commits are checked.', '', '### Added', '- Added a built-in block on commands', '  that skip a project\'s commit checks', '- Second bullet', 'A closing paragraph.', '',
    '## [3.2.11] - 2027-01-03', '* Star bullet', '', '## v3.2.10: the big one', '- Ten', '', '## 3.2.9', '- Nine', ''].join('\n');
  const all = parseNotes(text);
  assert.deepEqual(all.map((e) => e.version), ['3.2.12', '3.2.11', '3.2.10', '3.2.9']);
  assert.deepEqual(all[0].lines, ['This release changes how commits are checked.', 'Added a built-in block on commands that skip a project\'s commit checks', 'Second bullet', 'A closing paragraph.'], 'prose is kept, a wrapped bullet is one line, the "### Added" label is not a note');
  assert.deepEqual(all[1].lines, ['Star bullet']);
  assert.deepEqual(all.unrecognised, []);
  assert.equal(readNotes({ file: 'f', from: '3.2.9', to: '3.2.12', readFile: () => text }).status, 'read');
  // A "## " heading that does not start with a version: its bullets are never credited to the version above.
  const odd = text.replace('## [3.2.11] - 2027-01-03', '## Unreleased');
  const parsed = parseNotes(odd);
  assert.deepEqual(parsed.map((e) => e.version), ['3.2.12', '3.2.10', '3.2.9']);
  assert.ok(!parsed[0].lines.includes('Star bullet'));
  assert.deepEqual(parsed.unrecognised, ['## Unreleased']);
  const read = readNotes({ file: 'f', from: '3.2.9', to: '3.2.12', readFile: () => odd });
  assert.equal(read.status, 'partial');
  assert.match(read.detail, /the notes file has 1 heading that is not a version \("## Unreleased"\), so the notes under it could not be placed in the range/);
  assert.deepEqual(parseNotes('## 3.2.12beta\n- x\n## 3.2\n- y\n## 13.2.1.4\n- z\n')?.unrecognised ?? 'none parsed', 'none parsed', 'a heading that only looks like a version is not one');
  assert.equal(parseNotes('## Notes\n- x\n'), null);
});

test('an unplaceable heading in the notes: the review is "in part", exits 1, and cannot be marked', async () => {
  const w = world({ notes: NOTES.replace('## 3.2.11', '## Next (3.2.11)') });
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 1);
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /\*\*The release notes were read only in part: the notes file has 1 heading that is not a version \("## Next \(3\.2\.11\)"\)/);
    assert.ok(!text.includes('list every caller of a function'), 'the lines under that heading are not credited to 3.2.12');
    assert.ok(!text.includes('--mark-checked'));
    const m = capture();
    assert.equal(await run({ argv: ['--mark-checked', '2027-01-10', '--root', w.root], home: w.home, ...m }), 2);
    assert.match(m.err[0], /could not read the release notes in full/);
  } finally { w.done(); }
});

test('a probe is due when its newest run is on an older Claude Code than the installed one: one line at session start, a tick line on the list', async () => {
  const run1 = (v, result = 'pass') => ({ probe: 'callers', result, claude_code: v, model: 'm', date: '2027-01-02' });
  const rows = ROWS().map((x) => ({
    'rule-02': { ...x, probe: 'callers', checked: { ...x.checked, claude_code: '3.2.12' }, probe_results: [run1('3.2.10'), run1('3.2.11')] },
    'rule-03': { ...x, probe: 'callers', checked: { ...x.checked, claude_code: '3.2.12' }, probe_results: [run1('3.2.9', 'fail')] },
    'rule-04': { ...x, probe: 'skipping', checked: { ...x.checked, claude_code: '3.2.12' } },
    'rule-05': { ...x, probe: 'current', checked: { ...x.checked, claude_code: '3.2.12' }, probe_results: [run1('3.2.12')] },
    'hook-guard': { ...x, checked: { ...x.checked, claude_code: '3.2.12' } },
    'plumbing-plain': { ...x, probe: 'not-a-gap-row' },
    'old-rule': { ...x, probe: 'retired-row' },
  }[x.id] ?? x));
  assert.deepEqual(probesDue(rows, '3.2.12'), [
    { probe: 'callers', last: '3.2.9', result: 'fail', rows: ['rule-02', 'rule-03'] },
    { probe: 'skipping', last: '', result: '', rows: ['rule-04'] },
  ], 'the probe already run on 3.2.12 is not due; rows that are not active gap rows are not counted');
  assert.deepEqual(probesDue(rows, ''), [], 'no installed version known: nothing is said');
  assert.deepEqual(probesDue(ROWS(), '3.2.12'), []);
  const rec = record(rows);
  const line = statusLine({ record: rec, versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' });
  assert.equal(line, '2 probes are due on Claude Code 3.2.12 (callers, skipping). ' + RUN);
  assert.ok(!line.includes('\n'), 'one line');
  // Recording a run on the installed version clears it.
  const done = record(rows.map((x) => (['rule-02', 'rule-03', 'rule-04'].includes(x.id) ? { ...x, probe_results: [...(x.probe_results ?? []), run1('3.2.12')] } : x)));
  assert.equal(statusLine({ record: done, versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), '');
  const w = world({ rows });
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--review', '--root', w.root, '--reply', replyFor(w, {}, [])], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0, c.err.join('\n'));
    const text = readFileSync(c.out[0], 'utf8');
    assert.match(text, /## Probes due on Claude Code 3\.2\.12\n\n.*A pass on two tool versions in a row is the only evidence that allows an outright "drop".*\n\n1\. \[ \] Run the probe `callers` — last run on 3\.2\.9 \(fail\) — rows: `rule-02`, `rule-03` — command: node ".*\/scripts\/probes\/callers\.mjs"\n2\. \[ \] Run the probe `skipping` — never run — rows: `rule-04` — command: node ".*\/scripts\/probes\/skipping\.mjs"\n/);
  } finally { w.done(); }
  // Bob's own record today: every probe's newest run is on the baseline version.
  const own = load(join(HERE, '..'));
  assert.deepEqual(probesDue(own.rows, own.baseline.claude_code), []);
  assert.deepEqual(probesDue(own.rows, '99.0.0').map((d) => d.probe), ['skip-checks', 'spec-contradiction', 'three-callers']);
});

test('--measure: the Learning measure is counted from the record, one line', async () => {
  const run1 = (v) => ({ probe: 'callers', result: 'pass', claude_code: v, model: 'm', date: '2027-01-02' });
  const rows = ROWS().map((x) => ({ 'rule-02': { ...x, probe: 'callers', probe_results: [run1('3.2.10')] }, 'rule-03': { ...x, probe: 'callers', probe_results: [run1('3.2.12')] }, 'plumbing-note': { ...x, recheck_by: '2027-01-05' } }[x.id] ?? x));
  assert.deepEqual(measure({ record: record(rows), versions: { claude_code: '3.2.12', codex: '' }, today: '2027-01-10' }), { gaps: 5, probed: 2, late: 1, due: 1, claude_code: '3.2.12' });
  const w = world({ rows });
  try {
    const c = capture();
    assert.equal(await run({ argv: ['--measure', '--root', w.root], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...c }), 0);
    assert.deepEqual(c.out, ['gap rows with a probe: 2 of 5 · rows past their re-check date: 1 · probes due: 1 (on Claude Code 3.2.12)']);
    const none = capture();
    assert.equal(await run({ argv: ['--measure', '--root', w.root], home: w.home, now: NOW, tool: tools('', ''), ...none }), 0);
    assert.deepEqual(none.out, ['gap rows with a probe: 2 of 5 · rows past their re-check date: 1 · probes due: not known (Claude Code is not installed here)']);
    const missing = capture();
    assert.equal(await run({ argv: ['--measure', '--root', w.home], home: w.home, now: NOW, tool: tools('3.2.12', ''), ...missing }), 2);
  } finally { w.done(); }
  assert.equal(measureLine({ gaps: 55, probed: 5, late: 0, due: 0, claude_code: '2.1.358' }), 'gap rows with a probe: 5 of 55 · rows past their re-check date: 0 · probes due: 0 (on Claude Code 2.1.358)');
});
