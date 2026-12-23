// rows.mjs — read, write and check one Blueprint roadmap row, and rebuild the Blueprint page after a row changes.
//
// A row is one file, docs/blueprint/rows/<row id>.yaml, in the shape templates/blueprint-roadmap/rows/R-M1-1.yaml
// shows and scripts/blueprint/schema-check.mjs SCHEMA.row owns. Rows are read with Bob's own YAML reader
// (scripts/blueprint/yaml-lite.mjs) and checked by the schema check's rules before they are written. After a change,
// refreshBlueprint runs the Blueprint scripts as they are run anywhere else: render-blueprint.mjs (which runs
// schema-check.mjs first, so the schema check itself has the last word, and writes both saved pages, the phone view
// and the deck), then fact-twice-check.mjs.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../../scripts/blueprint/yaml-lite.mjs';

// The row's fields in the template's order, and its status words. scripts/blueprint/schema-check.mjs (SCHEMA.row,
// STATUS) owns both; tick-row.test.mjs fails the day they differ. They are not imported from there because the
// updater's installed copy of orchestrate/ carries only yaml-lite.mjs and rules.mjs from scripts/ (M4 install-check
// OUTSIDE_FILES), not schema-check.mjs.
export const ROW_FIELDS = Object.freeze(['id', 'what', 'module', 'milestone', 'capability', 'owner', 'date', 'trigger', 'done_when', 'value', 'size', 'evolution', 'serves', 'after', 'files', 'waiting_on_owner', 'status', 'why', 'receipts']);
export const OMIT_WHEN_EMPTY = new Set(['value', 'size', 'evolution', 'serves', 'after', 'files', 'waiting_on_owner', 'why']);
const ROW_REQUIRED = Object.freeze(['id', 'what', 'module', 'owner', 'done_when', 'status']);
export const ROW_STATUS = Object.freeze(['planned', 'building', 'done', 'not done', 'dropped', 'parked']);
export const ROW_ID = /^R-[A-Za-z0-9._-]{1,120}$/;

/**
 * The Blueprint scripts' folder: the nearest scripts/blueprint above this file that holds render-blueprint.mjs, i.e.
 * the Bob checkout this layer runs from. null in a copy without them (the updater's installed copy), so runScript
 * refuses in plain words instead of failing somewhere later.
 */
export function blueprintScripts(from = dirname(fileURLToPath(import.meta.url))) {
  for (let d = from; ; d = dirname(d)) {
    const s = join(d, 'scripts', 'blueprint');
    if (existsSync(join(s, 'render-blueprint.mjs'))) return s;
    if (dirname(d) === d) return null;
  }
}

export const blueprintDir = (root) => join(root, 'docs', 'blueprint');
// The generated pages saved in the repo, both written by render-blueprint.mjs, so refreshBlueprint rebuilds them after
// every row change: the phone view and the deck. A change that writes a row commits these with it
// (after-merge-check.mjs DEFAULT_TICK_PATHS lists them too).
export const BLUEPRINT_PAGES = Object.freeze(['BLUEPRINT.md', 'BLUEPRINT-deck.html']);
export const pagePaths = (root) => BLUEPRINT_PAGES.map((n) => join(blueprintDir(root), n));
export const rowPath = (root, id) => join(blueprintDir(root), 'rows', `${id}.yaml`);
export const hasBlueprint = (root, fs) => fs.exists(join(blueprintDir(root), 'blueprint.yaml'));

/** The module ids blueprint.yaml lists, or null when there is no Blueprint or it can't be read. */
export function blueprintModules(root, fs) {
  if (!hasBlueprint(root, fs)) return null;
  try {
    const bp = parseYaml(fs.read(join(blueprintDir(root), 'blueprint.yaml')), 'docs/blueprint/blueprint.yaml');
    return Array.isArray(bp?.modules) ? bp.modules.map((m) => String(m?.id ?? '')).filter(Boolean) : [];
  } catch { return null; }
}

/** → { ok: true, row, text } | { ok: false, missing?: true, reason } */
export function readRow(root, id, fs) {
  const p = rowPath(root, id);
  if (!fs.exists(p)) return { ok: false, missing: true, reason: `the roadmap row ${id} isn't in ${join('docs', 'blueprint', 'rows')}` };
  try {
    const text = fs.read(p);
    return { ok: true, row: parseYaml(text, `docs/blueprint/rows/${id}.yaml`), text };
  } catch (e) { return { ok: false, reason: `the roadmap row ${id} can't be read (${String(e?.message ?? e).slice(0, 200)})` }; }
}

/** Problems with a row, by the schema check's own rules. [] when it is right. */
export function rowProblems(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return ['a row must be a set of fields'];
  const out = [];
  const name = `row ${String(row.id ?? '?').slice(0, 80)}`;
  const empty = (v) => v == null || String(v).trim() === '';
  for (const k of Object.keys(row)) if (!ROW_FIELDS.includes(k)) out.push(`${name}: "${k}" is not a row field`);
  for (const k of ROW_REQUIRED) if (empty(row[k])) out.push(`${name}: needs "${k}"`);
  if (row.receipts != null && !Array.isArray(row.receipts)) out.push(`${name}: receipts must be a list`);
  if (row.serves != null && String(row.serves).trim() !== '' && !Array.isArray(row.serves)) out.push(`${name}: serves must be a list, like [O1, safety]`);
  if (!ROW_STATUS.includes(row.status)) out.push(`${name}: status "${row.status}" is not one of ${ROW_STATUS.join(', ')}`);
  if (empty(row.date) && empty(row.trigger)) out.push(`${name}: needs a date or a named trigger`);
  if (row.status === 'parked' && empty(row.why)) out.push(`${name}: a parked row needs a "why"`);
  const bad = rowIdProblem(row.id);
  if (bad) out.push(bad);
  return out;
}

export const rowIdProblem = (id) => (ROW_ID.test(String(id ?? '')) ? null : `"${String(id).slice(0, 80)}" is not a row id (R- then letters, digits, dots, dashes or underscores)`);

const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`;
const scalar = (v) => (v == null || v === '' ? '' : ` ${q(v)}`);

/** The row as YAML, fields in the template's order. Every value is quoted, so text can't break the file. */
export function rowYaml(row) {
  const lines = ['# One roadmap row = one file (templates/blueprint-roadmap/rows/). Written by orchestrate (native add-row and merge-pr, or the AO /idea front door and tick-row).'];
  for (const k of ROW_FIELDS) {
    const v = row[k];
    if (OMIT_WHEN_EMPTY.has(k) && (v == null || String(v).trim() === '')) continue; // optional; a row without them stays as it was
    if (k === 'after' || k === 'serves' || k === 'files') {
      // The row ids this row waits on, what it serves and the files its card touches: kept as lists, so a rewrite (a tick) never drops them.
      const ids = Array.isArray(v) ? v : [v];
      lines.push(`${k}: [${ids.map((x) => q(x)).join(', ')}]`);
    } else if (k === 'evolution') {
      // EVOLVE's marker (D-059): written as a bare true or false, so a rewrite (a tick) keeps it a boolean.
      lines.push(`evolution: ${v === true || String(v).trim() === 'true' ? 'true' : 'false'}`);
    } else if (k === 'receipts') {
      const list = Array.isArray(v) ? v : [];
      lines.push(list.length ? `receipts:\n${list.map((x) => `  - ${q(x)}`).join('\n')}` : 'receipts: []');
    } else lines.push(`${k}:${scalar(v)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Writes a checked row. → { ok: true, path } | { ok: false, reason } */
export function writeRow(root, row, fs) {
  const p = rowProblems(row);
  if (p.length) return { ok: false, reason: p.join('; ') };
  const path = rowPath(root, row.id);
  fs.write(path, rowYaml(row));
  return { ok: true, path };
}

/** Runs one Blueprint script with node. Tests pass their own. → { status, stdout, stderr } */
export const runScript = (name, args) => {
  const dir = blueprintScripts();
  if (!dir) return { status: 2, stdout: '', stderr: `Bob's Blueprint scripts (scripts/blueprint/${name}) aren't beside this copy of orchestrate/; run this from a Bob checkout` };
  const r = spawnSync(process.execPath, [join(dir, name), ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? String(r.error.message) : '') };
};
const tail = (r) => `${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-8).join('\n');

/**
 * Rebuilds the Blueprint page and runs its checks. `commit` (a hash) and `now` (ISO time) go to the page builder.
 * → { ok, problems: [plain sentences], factTwiceBefore? }. `factTwiceBefore` is the fact-twice result from before the
 * change, when the caller ran it: a check that was already failing is reported, not blamed on this change.
 */
export function refreshBlueprint({ root, commit = null, now, run = runScript, factTwiceBefore = null }) {
  const problems = [];
  const args = [root, '--now', now];
  if (commit) args.push('--commit', commit);
  const rendered = run('render-blueprint.mjs', args);
  if (rendered.status !== 0) problems.push(`the Blueprint page couldn't be rebuilt (render-blueprint exit ${rendered.status}):\n${tail(rendered)}`);
  const refilled = refilledFiles(root, rendered.stdout);
  const facts = run('fact-twice-check.mjs', [root]);
  if (facts.status !== 0) {
    if (factTwiceBefore && factTwiceBefore.status !== 0) problems.push(`note: the "fact written once" check was already failing before this change:\n${tail(facts)}`);
    else problems.push(`the "fact written once" check fails after this change:\n${tail(facts)}`);
  }
  const blocking = problems.filter((p) => !p.startsWith('note:'));
  return { ok: blocking.length === 0, problems, notes: problems.filter((p) => p.startsWith('note:')), refilled };
}

// The page builder prints each hand-written file whose Blueprint blocks it refilled (D-060) on its own line with this
// prefix (render-blueprint.mjs REFILLED_PREFIX). A change that writes a row commits those files with the row and the
// pages, or the committed blocks go stale and the fact-twice check fails the next run.
const REFILLED = 'render-blueprint: refilled Blueprint blocks in: ';
/** → the absolute paths of the files the render refilled, read from its output. */
export const refilledFiles = (root, stdout) => String(stdout ?? '').split('\n')
  .filter((l) => l.startsWith(REFILLED)).map((l) => join(root, l.slice(REFILLED.length).trim()));

const COMMIT = /^[0-9a-f]{7,40}$/i;
/** The merged pull request a tick names, checked before anything is read → the problem in words, or null. */
export function tickInputProblem({ repo, number, sha, now, repoPattern }) {
  if (!repoPattern.test(String(repo ?? ''))) return `"${String(repo).slice(0, 80)}" is not a repo written owner/name`;
  if (!Number.isInteger(number) || number < 1) return `"${String(number).slice(0, 20)}" is not a pull request number`;
  if (!COMMIT.test(String(sha ?? ''))) return `"${String(sha).slice(0, 60)}" is not a commit hash`;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(String(now ?? ''))) return 'the time of the merge must be an ISO time';
  return null;
}

/** The words for a markRowDone that refused with problems ('bad' or 'broke'). */
export const markProblem = (m, rowId) => (m.state === 'bad'
  ? `row ${rowId} can't be marked done: ${m.problems.join('; ')}`
  : `marking row ${rowId} done broke a Blueprint check, so the row was put back: ${m.problems.join(' ')}`);

/**
 * The tick commands' argument reader. values: { '--flag': 'key' } take the next word; switches: { '--flag': [key, value] };
 * with `positional`, other words are collected in `pos`, else they are an error. → the options | { error }
 */
export function readFlags(argv, { values = {}, switches = {}, positional = false, start = {} } = {}) {
  const o = { ...start, pos: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (Object.hasOwn(switches, a)) o[switches[a][0]] = switches[a][1];
    else if (Object.hasOwn(values, a) && i + 1 < argv.length) o[values[a]] = argv[++i];
    else if (positional && !a.startsWith('--')) o.pos.push(a);
    else return { error: `unknown or incomplete argument "${a}"` };
  }
  return o;
}

export const receiptFor = (repo, number, sha) => `merged ${repo}#${number} at ${String(sha).slice(0, 12)}`;

/**
 * Marks one roadmap row done for one merged pull request, with no card store and no AO: the part tick-row.mjs and the
 * native tick (orchestrate/native/review/tick-row-native.mjs) share. Sets status done, the merge date and a receipt
 * naming the pull request and merge commit, rebuilds the Blueprint page at that commit and runs its checks; a check the
 * change breaks puts the row back. The caller has checked repo, number, sha and now.
 * → { state: 'no-blueprint' }
 *   | { state: 'missing' | 'unreadable', reason }          the row file isn't there, or can't be read
 *   | { state: 'already' }                                 done already for this pull request: nothing changed
 *   | { state: 'bad', problems }                           the row can't be marked done: nothing changed
 *   | { state: 'broke', problems }                         a Blueprint check broke: the row was put back
 *   | { state: 'done', changed, receipt, on, notes }      changed: the row, the pages and any file whose blocks were refilled
 */
export function markRowDone({ repo, number, sha, root, rowId, now, fs, run = runScript }) {
  if (!hasBlueprint(root, fs)) return { state: 'no-blueprint' };
  const cur = readRow(root, rowId, fs);
  if (!cur.ok) return { state: cur.missing ? 'missing' : 'unreadable', reason: cur.reason };
  const on = now.slice(0, 10);
  const receipt = receiptFor(repo, number, sha);
  const receipts = Array.isArray(cur.row.receipts) ? cur.row.receipts.map(String) : [];
  if (cur.row.status === 'done' && receipts.some((r) => r.startsWith(`merged ${repo}#${number} `))) return { state: 'already' };
  const next = { ...cur.row, status: 'done', date: on, receipts: [...receipts, receipt] };
  const bad = rowProblems(next);
  if (bad.length) return { state: 'bad', problems: bad };
  const before = run('fact-twice-check.mjs', [root]);
  const file = rowPath(root, rowId);
  fs.write(file, rowYaml(next));
  const checked = refreshBlueprint({ root, commit: sha.slice(0, 12), now, run, factTwiceBefore: before });
  if (!checked.ok) {
    fs.write(file, cur.text);
    refreshBlueprint({ root, commit: sha.slice(0, 12), now, run, factTwiceBefore: before });
    return { state: 'broke', problems: checked.problems };
  }
  return { state: 'done', changed: [file, ...pagePaths(root), ...checked.refilled], receipt, on, notes: checked.notes };
}
