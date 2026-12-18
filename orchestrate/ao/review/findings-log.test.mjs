// R-RG-3: the findings file's one definition. The writer's lines are the reader's lines; a kind the reviewer did not
// name is "unsorted" and never a repeat; the reviewer's format asks for a kind from one fixed list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FINDING_LINE_FIELDS, KIND, STILL, UNSORTED_KIND, appendFindings, findingId, findingLines, findingsFile, kindOf, lineProblem } from './findings-log.mjs';
import { FINDING_KINDS, findingProblem, verdictFormat } from '../../modules/M5-review-audit/verdict-file.mjs';
import { findingRepeats, findingsFile as readerFile, readFindings } from '../../native/measures/findings.mjs';

const SHA = 'a'.repeat(40);

test('FINDING_KINDS: a small fixed list of kebab-case kinds, "other" among them, "unsorted" not', () => {
  assert.ok(FINDING_KINDS.length >= 5 && FINDING_KINDS.length <= 20);
  for (const k of FINDING_KINDS) assert.match(k, KIND);
  assert.equal(new Set(FINDING_KINDS).size, FINDING_KINDS.length);
  assert.ok(FINDING_KINDS.includes('other'));
  assert.ok(!FINDING_KINDS.includes(UNSORTED_KIND));
  assert.ok(Object.isFrozen(FINDING_KINDS));
});

test('the reviewer is asked for a kind; any kind, or none, never makes a finding unreadable', () => {
  const text = verdictFormat({ role: 'reviewer', card: 'pr-1', head: SHA });
  assert.match(text, /"kind":"wrong-result"/);
  for (const k of FINDING_KINDS) assert.ok(text.includes(k), k);
  for (const kind of ['security', 'Security', 'performance', 'logic', 'made up', 7, undefined]) assert.equal(findingProblem({ level: 'material', says: 'x', kind }), null, String(kind));
});

test('kindOf: a listed kind in any case or spacing, a plain near-miss mapped, anything else "unsorted"', () => {
  const k = (kind) => kindOf({ kind });
  assert.deepEqual(['Security', ' WRONG_RESULT ', 'dead or duplicate code', 'performance', 'logic', 'tests', 'a11y', 'made-up', 7].map(k),
    ['security', 'wrong-result', 'dead-or-duplicate-code', 'speed', 'wrong-result', 'missing-test', 'accessibility', UNSORTED_KIND, UNSORTED_KIND]);
});

test('findingId: a finding restated as still not resolved on a later head keeps its id, so it counts once in the month', () => {
  const first = { level: 'material', kind: 'security', says: 'the key is logged' };
  const again = { level: 'material', kind: 'security', says: `the key is logged${STILL}the new head still logs it` };
  assert.equal(findingId(again), findingId(first));
  assert.notEqual(findingId({ says: 'another problem' }), findingId(first));
  const line = (sha, day, f) => findingLines({ repo: 'acme/app', pr: 3, sha, date: day, reviewer: 'claude', notes: [f] })[0];
  const text = [line('a'.repeat(40), '2026-12-02', first), line('b'.repeat(40), '2026-12-05', again)].map((l) => JSON.stringify(l)).join('\n');
  const { findings } = readFindings('/f', () => text);
  assert.equal(findingRepeats(findings, { repo: 'acme/app', from: new Date(2026, 11, 1), to: new Date(2027, 0, 1).getTime() }).inMonth, 1);
});

test('findingLines: one line per finding, fields in order, the kind as named or "unsorted"', () => {
  const lines = findingLines({ repo: 'acme/app', pr: 4, sha: SHA, date: '2026-12-17T10:00:00.000Z', reviewer: 'claude', notes: [
    { level: 'material', kind: 'missing-test', says: 'x' }, { level: 'cosmetic', says: 'y' }, { level: 'minor', kind: 'made-up', says: 'z' },
  ] });
  assert.deepEqual(lines.map((l) => Object.keys(l)), [FINDING_LINE_FIELDS, FINDING_LINE_FIELDS, FINDING_LINE_FIELDS].map((f) => [...f]));
  assert.deepEqual(lines.map((l) => [l.severity, l.kind]), [['material', 'missing-test'], ['cosmetic', UNSORTED_KIND], ['minor', UNSORTED_KIND]]);
  for (const l of lines) assert.equal(lineProblem(l), null);
  assert.equal(kindOf(null), UNSORTED_KIND);
  assert.equal(readerFile('/h'), findingsFile('/h'), 'the reader and the writer name one file');
  assert.equal(findingsFile('/h'), '/h/.bob/review/findings.jsonl');
});

test('appendFindings: appends to what is there, writes nothing for no findings, and turns any error into a warning', () => {
  const files = new Map();
  const append = (f, text) => files.set(f, (files.get(f) ?? '') + text);
  const mkdir = () => {};
  const r = (notes, pr) => ({ repo: 'acme/app', pr, sha: SHA, date: '2026-12-17T10:00:00.000Z', reviewer: 'codex', notes });
  assert.equal(appendFindings('/f', r([{ level: 'material', kind: 'security', says: 'x' }], 1), { append, mkdir }), null);
  assert.equal(appendFindings('/f', r([], 2), { append: () => { throw new Error('must not write'); }, mkdir }), null);
  assert.equal(appendFindings('/f', r([{ level: 'material', kind: 'security', says: 'x' }], 3), { append, mkdir }), null);
  assert.equal(files.get('/f').split('\n').filter(Boolean).length, 2);
  const read = readFindings('/f', () => files.get('/f'));
  assert.equal(read.bad, 0);
  assert.deepEqual(read.findings.map((f) => [f.pr, f.kind]), [[1, 'security'], [3, 'security']]);
  const boom = () => { const e = new Error('no room'); e.code = 'ENOSPC'; throw e; };
  assert.match(appendFindings('/f', r([{ level: 'minor', says: 'x' }], 4), { append: boom, mkdir }), /could not be added to \/f \(ENOSPC\); the review itself stands/);
});

test('the reader: a line the shared definition refuses is bad; "unsorted" counts in the month but is never a repeat', () => {
  const line = (o) => JSON.stringify({ repo: 'acme/app', sha: SHA, severity: 'material', reviewer: 'claude', ...o });
  const text = [
    line({ pr: 1, date: '2026-12-01', kind: UNSORTED_KIND }),
    line({ pr: 2, date: '2026-12-05', kind: UNSORTED_KIND }),
    line({ pr: 3, date: '2026-12-02', kind: 'security' }),
    line({ pr: 4, date: '2026-12-09', kind: 'security' }),
    line({ pr: 5, date: '2026-12-09', kind: 'security', reviewer: 'someone' }),
    line({ pr: 6, date: '2026-12-09', kind: 'Security' }),
  ].join('\n');
  const { findings, bad } = readFindings('/f', () => text);
  assert.equal(bad, 2);
  const r = findingRepeats(findings, { repo: 'acme/app', from: new Date(2026, 11, 1), to: new Date(2027, 0, 1).getTime() });
  assert.equal(r.inMonth, 4);
  assert.deepEqual(r.repeats.map((x) => x.kind), ['security']);
});
