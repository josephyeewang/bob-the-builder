// Tests for the gap record: scripts/lib/gap-fillers.mjs (read and write), scripts/gap-seed.mjs (adds rows, never
// overwrites a person's fields) and scripts/gap-record-check.mjs (what fails, what only warns).
// Run: node --test scripts/gap-record.test.mjs   (no network, no model; a made-up Bob folder in a temp folder)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FILE, compareVersions, decisionTriggers, isMain, load, read, recheckDateIn, versionIn, write } from './lib/gap-fillers.mjs';
import { check, probeResultProblems, run as runCheck } from './gap-record-check.mjs';
import { run as runSeed, seed, wanted } from './gap-seed.mjs';

const BOB = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A small made-up Bob folder with two rules, two principles, one hook, two lens bands, two decisions, three notes. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'gap-record-'));
  const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  put('build-protocol-core.md', `# Core

| # | Rule | Enforced | Group |
|---|---|---|---|
| 1 | Stop at every gate. | \`PROSE\` | 1 |
| 2 | **Scope lock.** Only build the ask (v2.1). | \`SCRIPT\` (in part) | 4 |

## ENGINEERING PRINCIPLES (D-019)

1. **Single source of truth.** One definition per concept.
2. **Trace end to end.** Follow the data.

## NEXT SECTION

1. **Not a principle.** This list is in another section.
`);
  put('rules.md', '# Rules\n\n<!-- Rule 1 -->\n\n1. Stop at every gate.\n\n<!-- Rule 2 -->\n\n2. `SCRIPT` — Scope lock. See scripts/scope.mjs.\n');
  put('scripts/hooks/guard.js', '// a guard\n');
  put('scripts/hooks/guard.test.mjs', '// its test: not a hook\n');
  put('scripts/hooks/lib/helper.js', '// a helper: not a hook\n');
  put('audit-lenses/README.md', '| Band | # | Lens | Question |\n|---|---|---|---|\n| **1. Engineering** | L01 | Hygiene | Q |\n| | L02 | Spec | Q |\n| **2. User Experience** | L07 | Ease | Q |\n');
  put('decision-log.md', `# Decisions

### D-001: A guard hook in every project

- **Revisit trigger:** (a) Claude Code ships its own block; re-check by 5 Mar 2027.

### D-002: A choice about wording

- **Revisit trigger:** the owner changes their mind.

### D-003: The merge copies

**What would change it:** Codex learns to refuse a red merge.
`);
  put('docs/blueprint/decided.yaml', `not_doing:
  - what: "Zero-touch"
    why: "the go is a feature"
    revisit_if: "none"
  - what: "Claude's experimental agent teams"
    why: "experimental"
    revisit_if: "they leave experimental status; re-check by 20 Jan 2027"
  - what: "Word caps"
    why: "readability comes from shape"
    revisit_if: "the page grows"
`);
  return root;
}
const quiet = { print: () => {}, warn: () => {} };
const lines = () => { const out = []; return { out, print: (l) => out.push(l), warn: (l) => out.push(l) }; };

/** Fills every seeded row the way a person would, so the check passes. */
function judge(root, change = (r) => r) {
  const rec = load(root);
  rec.rows = rec.rows.map((r) => change({ ...r, class: 'gap', gap: 'The AI does not do it.', default_signal: 'The AI does it unasked.', judged_on: '2027-01-02', recheck_by: r.recheck_by || '2027-03-01' }));
  writeFileSync(join(root, FILE), write(rec));
}

test('versions: read out of a tool\'s --version line and compared by number, not by text', () => {
  assert.equal(versionIn('2.1.358 (Claude Code)'), '2.1.358');
  assert.equal(versionIn('codex-cli 0.179.0'), '0.179.0');
  assert.equal(versionIn('command not found'), '');
  assert.ok(compareVersions('2.1.99', '2.1.358') < 0);
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0);
  assert.equal(compareVersions('2.1.358', '2.1.358 (Claude Code)'), 0);
  assert.ok(compareVersions('', '0.0.1') < 0);
});

test('a "re-check by" date in a source line is read as a date', () => {
  assert.equal(recheckDateIn('they leave experimental status; re-check by 20 Jan 2027'), '2027-01-20');
  assert.equal(recheckDateIn('recheck by 5 March 2027'), '2027-03-05');
  assert.equal(recheckDateIn('the owner asks'), '');
});

test('the record reads back exactly what was written, awkward text included', () => {
  const rows = [{ id: 'rule-01', kind: 'rule', where: 'rules.md Rule 1', title: 'A "quoted" title: with a colon, a # sign → and an arrow', class: 'gap',
    gap: 'It\'s not done\\unasked.', default_signal: 'yes', probe: 'none', judged_on: '2027-01-02', recheck_by: '', checked: { claude_code: '2.1.358', model: '', codex: '', date: '' },
    probe_results: [{ probe: 'p', result: 'pass', claude_code: '2.1.358', model: 'm', date: '2027-01-02' }], last_verdict: 'none', backstop: 'no', status: 'retired', retired: { decision: 'D-070', commit: 'abc1234' } }];
  const text = write({ header: '# a header\n# second line', baseline: { claude_code: '2.1.358', model: 'm', codex: '', date: '2027-01-02' }, rows });
  const back = read(text);
  assert.deepEqual(back.rows, rows);
  assert.equal(back.header, '# a header\n# second line');
  assert.equal(back.baseline.claude_code, '2.1.358');
  assert.equal(write(back), text, 'writing what was read changes nothing');
});

test('the seed makes one row per rule, principle, hook, lens band, AI-tool revisit line and dated not-doing note', () => {
  const root = fixture();
  try {
    const ids = wanted(root).map((r) => r.id);
    assert.deepEqual(ids, ['rule-01', 'rule-02', 'principle-01', 'principle-02', 'hook-guard', 'lens-band-1', 'lens-band-2', 'revisit-d-001', 'revisit-d-003',
      'not-doing-claude-s-experimental-agent-teams']);
    const by = Object.fromEntries(wanted(root).map((r) => [r.id, r]));
    assert.equal(by['rule-02'].title, 'Scope lock. Only build the ask', 'emphasis marks and the version tag are dropped from the title');
    assert.equal(by['rule-02'].backstop, 'yes', 'a rule the index tags SCRIPT is a backstop');
    assert.equal(by['rule-01'].backstop, 'no');
    assert.equal(by['hook-guard'].backstop, 'yes', 'a hook is always a backstop');
    assert.equal(by['hook-guard'].where, 'scripts/hooks/guard.js');
    assert.equal(by['revisit-d-001'].recheck_by, '2027-03-05', 'a re-check date written in the source is carried over');
    assert.equal(by['not-doing-claude-s-experimental-agent-teams'].recheck_by, '2027-01-20');
    assert.ok(!ids.includes('revisit-d-002'), 'a revisit line that names no AI tool makes no row');
    for (const r of wanted(root)) assert.equal(r.class, '', 'the seed never guesses the class');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the seed is re-runnable: a second run adds nothing and leaves the file byte for byte', () => {
  const root = fixture();
  try {
    assert.equal(runSeed({ argv: ['--root', root], ...quiet }), 0);
    const first = readFileSync(join(root, FILE), 'utf8');
    const said = lines();
    assert.equal(runSeed({ argv: ['--root', root], ...said }), 0);
    assert.equal(readFileSync(join(root, FILE), 'utf8'), first);
    assert.match(said.out[0], /^gap-seed: 0 rows added; 0 existing rows given a missing field; 10 rows/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the seed never overwrites what a person filled in, and adds only what is missing', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    const rec = load(root);
    rec.rows = rec.rows.map((r) => (r.id === 'rule-01'
      ? { ...r, class: 'owner-choice', gap: 'The owner wants to approve.', default_signal: 'Never expires.', title: 'My own title', backstop: 'yes', kind: 'coordination', probe: 'a-probe', last_verdict: 'keep', note: 'a person\'s note' }
      : r));
    // A person renamed one row's id; it still points at the same place, so it must not be added again.
    rec.rows = rec.rows.map((r) => (r.id === 'lens-band-2' ? { ...r, id: 'ux-lenses' } : r));
    // One row lost a standard field (an older file): the seed gives it back, empty.
    rec.rows = rec.rows.map((r) => { if (r.id !== 'principle-02') return r; const { default_signal, ...rest } = r; return rest; });
    writeFileSync(join(root, FILE), write(rec));
    // Bob gains a rule and a hook.
    const core = readFileSync(join(root, 'build-protocol-core.md'), 'utf8').replace('| 2 | **Scope', '| 3 | A new rule. | `PROSE` | 1 |\n| 2 | **Scope');
    writeFileSync(join(root, 'build-protocol-core.md'), core);
    writeFileSync(join(root, 'scripts/hooks/second.mjs'), '// another guard\n');
    const said = lines();
    assert.equal(runSeed({ argv: ['--root', root], ...said }), 0);
    assert.match(said.out[0], /^gap-seed: 2 rows added \(rule-03, hook-second\); 1 existing row given a missing field; 12 rows/);
    const after = Object.fromEntries(load(root).rows.map((r) => [r.id, r]));
    assert.deepEqual({ ...after['rule-01'] }, { ...rec.rows.find((r) => r.id === 'rule-01') }, 'every field a person set is untouched');
    assert.ok(after['ux-lenses'] && !after['lens-band-2'], 'the renamed row is kept and not re-added');
    assert.equal(after['principle-02'].default_signal, '');
    assert.equal(after['rule-03'].class, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('seed(): pure, and a dry run writes nothing', () => {
  const root = fixture();
  try {
    assert.equal(runSeed({ argv: ['--root', root, '--dry-run'], ...quiet }), 0);
    assert.equal(load(root).missing, true);
    const { added } = seed({ header: '', baseline: {}, rows: [] }, wanted(root));
    assert.equal(added.length, 10);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the seed refuses a folder with no rule index instead of writing an empty record', () => {
  const root = mkdtempSync(join(tmpdir(), 'gap-record-empty-'));
  try {
    assert.equal(runSeed({ argv: ['--root', root], ...quiet }), 2);
    assert.equal(load(root).missing, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the check fails a freshly seeded record: a person has not judged the rows yet', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    const { problems } = check({ root, today: '2027-01-02' });
    assert.ok(problems.some((p) => /row rule-01: class is empty/.test(p)));
    assert.ok(problems.some((p) => /row rule-01: gap is empty/.test(p)));
    assert.equal(runCheck({ argv: ['--root', root], ...quiet }), 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the check passes a judged record, and says how many gap rows have a probe or a dated judgement', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    mkdirSync(join(root, 'scripts/probes'), { recursive: true });
    writeFileSync(join(root, 'scripts/probes/a-probe.mjs'), '// a probe\n');
    judge(root, (r) => (r.id === 'rule-01' ? { ...r, probe: 'a-probe', recheck_by: '', judged_on: '' } : r.id === 'principle-01' ? { ...r, class: 'plumbing', judged_on: '', recheck_by: '' } : r));
    const said = lines();
    assert.equal(runCheck({ argv: ['--root', root, '--today', '2027-01-02'], ...said }), 0, said.out.join('\n'));
    assert.match(said.out.at(-1), /OK — 10 rows; 9 gap rows \(1 with a probe, 8 with a dated judgement\); 0 past their re-check date/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the check fails when a rule, a principle, a hook or a lens band has no row', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    judge(root);
    const rec = load(root);
    rec.rows = rec.rows.filter((r) => !['rule-02', 'principle-01', 'hook-guard', 'lens-band-2'].includes(r.id));
    writeFileSync(join(root, FILE), write(rec));
    const { problems } = check({ root, today: '2027-01-02' });
    assert.deepEqual(problems, ['Rule 2 has no row', 'Engineering Principle 1 has no row', 'the hook scripts/hooks/guard.js has no row', 'lens band 2 has no row']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the check fails a row that points at something that no longer exists', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    judge(root);
    unlinkSync(join(root, 'scripts/hooks/guard.js'));
    writeFileSync(join(root, 'rules.md'), '# Rules\n\n<!-- Rule 1 -->\n\n1. Stop at every gate.\n');
    writeFileSync(join(root, 'decision-log.md'), '# Decisions\n\n### D-003: The merge copies\n');
    writeFileSync(join(root, 'docs/blueprint/decided.yaml'), 'not_doing:\n  - what: "Zero-touch"\n    why: "x"\n    revisit_if: "none"\n');
    const rec = load(root);
    rec.rows.push({ ...rec.rows[0], id: 'extra', where: 'scripts/gone.mjs the main function' }, { ...rec.rows[0], id: 'band', where: 'audit-lenses/README.md Band 9' }, { ...rec.rows[0], id: 'pr', where: 'build-protocol-core.md Engineering Principle 7' });
    writeFileSync(join(root, FILE), write(rec));
    const gone = check({ root, today: '2027-01-02' }).problems.filter((p) => /no longer exists/.test(p));
    assert.deepEqual(gone.map((p) => p.replace(/^row (\S+): .*\((.*)\)$/, '$1 | $2')), [
      'rule-02 | rules.md has no Rule 2',
      'hook-guard | scripts/hooks/guard.js does not exist',
      'revisit-d-001 | decision-log.md has no D-001',
      'not-doing-claude-s-experimental-agent-teams | decided.yaml has no not-doing note "Claude\'s experimental agent teams"',
      'extra | scripts/gone.mjs does not exist',
      'band | the lens library has no Band 9',
      'pr | the core has no Engineering Principle 7',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the check fails a gap row with neither a probe nor a dated judgement; a non-gap row needs neither', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    judge(root, (r) => ({
      'rule-01': { ...r, judged_on: '', recheck_by: '' },
      'rule-02': { ...r, recheck_by: '2027-06-01' },
      'principle-01': { ...r, probe: 'no-such-probe' },
      'principle-02': { ...r, class: 'owner-choice', judged_on: '', recheck_by: '' },
      'lens-band-1': { ...r, judged_on: '2027-02-01', recheck_by: '2027-01-15' },
      'lens-band-2': { ...r, recheck_by: 'soon' },
    }[r.id] ?? r));
    const { problems } = check({ root, today: '2027-01-02' });
    assert.deepEqual(problems, [
      'row rule-01: a gap row needs a probe, or a dated judgement (judged_on and recheck_by)',
      'row rule-02: recheck_by is 150 days after judged_on; the most is 90',
      'row principle-01: names the probe "no-such-probe", which is not in scripts/probes/',
      'row lens-band-1: recheck_by is before judged_on',
      'row lens-band-2: recheck_by "soon" is not a date (YYYY-MM-DD)',
      'row lens-band-2: a gap row needs a probe, or a dated judgement (judged_on and recheck_by)',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a passed re-check date only warns: printed clearly, exit 0', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    judge(root);
    const said = lines();
    assert.equal(runCheck({ argv: ['--root', root, '--today', '2027-02-01'], ...said }), 0);
    assert.deepEqual(said.out.filter((l) => l.startsWith('WARNING')), ['WARNING row not-doing-claude-s-experimental-agent-teams: its re-check was due 2027-01-20 (Not doing: Claude\'s experimental agent teams)']);
    assert.match(said.out.at(-1), /OK — .* 1 past their re-check date/);
    const before = lines();
    assert.equal(runCheck({ argv: ['--root', root, '--today', '2027-01-20'], ...before }), 0);
    assert.equal(before.out.filter((l) => l.startsWith('WARNING')).length, 0, 'the day itself is not late');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the backstop rule: an enforced rule or a hook must say backstop: yes, and a backstop row can never be "drop"', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    judge(root, (r) => ({ 'rule-02': { ...r, backstop: 'no' }, 'hook-guard': { ...r, last_verdict: 'drop' }, 'rule-01': { ...r, last_verdict: 'drop' } }[r.id] ?? r));
    const { problems } = check({ root, today: '2027-01-02' });
    assert.deepEqual(problems, [
      'row rule-02: a hook or script enforces it, so it must say backstop: yes',
      'row hook-guard: a backstop row can never be "drop"; the most that goes is the wording, and the check stays',
    ], 'a row with no backstop may be "drop"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shape: duplicate ids and values outside the allowed words fail; a retired row names its decision and commit, and may point at something gone', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    judge(root, (r) => ({
      'rule-01': { ...r, kind: 'wish', last_verdict: 'maybe', status: 'paused', backstop: 'maybe' },
      'lens-band-1': { ...r, status: 'retired' },
      'lens-band-2': { ...r, status: 'retired', where: 'audit-lenses/README.md Band 2', retired: { decision: 'D-070', commit: 'abc1234' } },
      'principle-02': { ...r, id: 'principle-01' },
    }[r.id] ?? r));
    const { problems } = check({ root, today: '2027-01-02' });
    assert.deepEqual(problems, [
      'row rule-01: kind "wish" is not one of rule, principle, step, hook, script, lens-band, coordination',
      'row rule-01: last_verdict "maybe" is not one of keep, edit, merge, drop, none',
      'row rule-01: status "paused" is not active or retired',
      'row rule-01: backstop must be yes or no',
      'row principle-01: the id is used twice',
      'row lens-band-1: a retired row names its decision and its commit (retired: decision, commit)',
    ], 'the renamed row still points at Principle 2, so nothing is reported as having no row');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('what is typed in by hand is well formed: a probe run names the probe of its row, a verdict, a version and a date; a stamp never names Codex', () => {
  const root = fixture();
  try {
    runSeed({ argv: ['--root', root], ...quiet });
    mkdirSync(join(root, 'scripts/probes'), { recursive: true });
    writeFileSync(join(root, 'scripts/probes/callers.mjs'), '// a probe\n');
    const run = (over = {}) => ({ probe: 'callers', result: 'pass', claude_code: '3.2.11', model: 'm', date: '2027-01-02', ...over });
    judge(root, (r) => ({
      'rule-01': { ...r, probe: 'callers', probe_results: [run(), run({ claude_code: '3.2.12', result: 'could not tell' })] },
      'rule-02': { ...r, backstop: 'yes', probe: 'callers', probe_results: [run({ claude_code: '' }), run({ claude_code: 'latest' }), run({ claude_code: '3.2' }), run({ result: 'passed' }), run({ date: 'today' }), run({ probe: 'other' }), run({ model: '' })] },
      'principle-01': { ...r, checked: { claude_code: '3.2', model: '', codex: '', date: '2027-01-02' } },
      'principle-02': { ...r, checked: { claude_code: '3.2.11', model: '', codex: '', date: '' } },
      'lens-band-1': { ...r, checked: { claude_code: '3.2.11', model: '', codex: '0.6.1', date: '2027-01-02' } },
      'lens-band-2': { ...r, checked: { claude_code: '3.2.11', model: '', codex: '', date: '2027-01-02' } },
    }[r.id] ?? r));
    const { problems } = check({ root, today: '2027-01-02' });
    assert.deepEqual(problems, [
      'row rule-02: probe_results 1: claude_code "" is not a version (x.y.z)',
      'row rule-02: probe_results 2: claude_code "latest" is not a version (x.y.z)',
      'row rule-02: probe_results 3: claude_code "3.2" is not a version (x.y.z)',
      'row rule-02: probe_results 4: result "passed" is not one of pass, fail, could not tell',
      'row rule-02: probe_results 5: date "today" is not a date (YYYY-MM-DD)',
      'row rule-02: probe_results 6: names the probe "other", but the row\'s probe is "callers"',
      'row rule-02: probe_results 7: model is empty',
      'row principle-01: checked.claude_code "3.2" is not a version (x.y.z)',
      'row principle-02: checked names a version but no date',
      'row lens-band-1: checked.codex is set, but Codex\'s release notes are not read yet, so no row can have been checked against a Codex version',
    ], 'well-formed runs (rule-01) and a well-formed stamp (lens-band-2) pass');
    assert.deepEqual(probeResultProblems({ probe: 'callers', probe_results: 'pass' }), ['probe_results is not a list']);
    assert.deepEqual(probeResultProblems({ probe: 'callers', probe_results: ['pass'] }), ['probe_results 1 is not a run (probe, result, claude_code, model, date)']);
    assert.deepEqual(probeResultProblems({ probe: 'none' }), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a record that is missing or cannot be read is not a pass', () => {
  const root = fixture();
  try {
    assert.equal(runCheck({ argv: ['--root', root], ...quiet }), 1, 'no record at all');
    writeFileSync(join(root, FILE), 'rows:\n\t- id: broken\n');
    assert.equal(runCheck({ argv: ['--root', root], ...quiet }), 2, 'a record outside the reader\'s subset');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Bob\'s own record: the seed has nothing to add, and the check passes', () => {
  const before = readFileSync(join(BOB, FILE), 'utf8');
  const { added, filled } = seed(load(BOB), wanted(BOB));
  assert.deepEqual([added, filled], [[], []], 'run node scripts/gap-seed.mjs and judge the new rows');
  const said = lines();
  assert.equal(runCheck({ argv: ['--root', BOB], ...said }), 0, said.out.join('\n'));
  assert.equal(readFileSync(join(BOB, FILE), 'utf8'), before);
  assert.equal(write(read(before)), before, 'the record is in the form the writer produces');
});

test('started through a linked path, each script still runs (it does not exit 0 having done nothing)', () => {
  const root = fixture();
  const links = mkdtempSync(join(tmpdir(), 'gap-links-'));
  try {
    // A linked folder on the way to the script, and a link to the script itself.
    symlinkSync(join(BOB, 'scripts'), join(links, 'tools'));
    const viaFolder = (rel, args) => spawnSync(process.execPath, [join(links, 'tools', rel), ...args], { encoding: 'utf8', timeout: 60_000 });
    const check = viaFolder('gap-record-check.mjs', ['--root', root]);
    assert.equal(check.status, 1, 'no record in the folder: a failure, not a silent 0');
    assert.match(check.stderr, /gap-fillers\.yaml does not exist/);
    const seeded = viaFolder('gap-seed.mjs', ['--root', root, '--dry-run']);
    assert.equal(seeded.status, 0);
    assert.match(seeded.stdout, /^gap-seed: 10 rows added/);
    const watch = viaFolder('default-watch.mjs', []);
    assert.equal(watch.status, 2);
    assert.match(watch.stderr, /^usage: default-watch\.mjs/);
    const probe = viaFolder('probes/three-callers.mjs', ['--control']);
    assert.equal(probe.status, 0);
    assert.match(probe.stdout, /^three-callers control: held/);
    symlinkSync(join(BOB, 'scripts', 'gap-record-check.mjs'), join(links, 'check-link.mjs'));
    const viaFile = spawnSync(process.execPath, [join(links, 'check-link.mjs'), '--root', root], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(viaFile.status, 1);
    // The helper itself: a linked path to the same file counts; another file, a missing one and no path do not.
    const url = new URL('./gap-record-check.mjs', import.meta.url).href;
    assert.equal(isMain(url, join(links, 'tools', 'gap-record-check.mjs')), true);
    assert.equal(isMain(url, join(links, 'check-link.mjs')), true);
    assert.equal(isMain(url, join(BOB, 'scripts', 'gap-seed.mjs')), false);
    assert.equal(isMain(url, join(links, 'no-such-file.mjs')), false);
    assert.equal(isMain(url, undefined), false);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(links, { recursive: true, force: true }); }
});

test('a decision\'s revisit triggers are read from the bullets under the label too, not only from the label\'s own line', () => {
  const root = mkdtempSync(join(tmpdir(), 'gap-triggers-'));
  try {
    writeFileSync(join(root, 'decision-log.md'), `# Decisions

### D-010: Triggers listed one per bullet

- **Consequences:**
  - Claude Code is mentioned here, which is not a trigger.
- **Revisit trigger:**
  - The first release tag.
  - Or: Codex ships its own merge guard.

### D-011: Bullets that name no AI tool

- **Revisit trigger:**
  - The first project that uses it through a full phase.
  - Or: a false alarm on a healthy project.
- **Notes:** Claude Code is named after the triggers end.

### D-012: Label line and bullets together

**What would change it:** any of these.
  - Claude's own review tool covers it.

### D-013: One line, as before

- **Revisit trigger:** Claude Code ships its own block.
`);
    assert.deepEqual(decisionTriggers(root), [
      { id: 'D-010', title: 'Triggers listed one per bullet', trigger: 'The first release tag. Or: Codex ships its own merge guard.' },
      { id: 'D-012', title: 'Label line and bullets together', trigger: 'any of these. Claude\'s own review tool covers it.' },
      { id: 'D-013', title: 'One line, as before', trigger: 'Claude Code ships its own block.' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
