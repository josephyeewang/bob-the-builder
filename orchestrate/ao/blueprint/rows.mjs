// rows.mjs — read, write and check one Blueprint roadmap row, and rebuild the Blueprint page after a row changes.
//
// A row is one file, docs/blueprint/rows/<row id>.yaml, in the shape templates/blueprint-roadmap/rows/R-M1-1.yaml
// shows and scripts/blueprint/schema-check.mjs SCHEMA.row owns. Rows are read with Bob's own YAML reader
// (scripts/blueprint/yaml-lite.mjs) and checked by the schema check's rules before they are written. After a change,
// refreshBlueprint runs the Blueprint scripts as they are run anywhere else: render-blueprint.mjs (which runs
// schema-check.mjs first, so the schema check itself has the last word), then fact-twice-check.mjs.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../../scripts/blueprint/yaml-lite.mjs';

// The row's fields in the template's order, and its status words. scripts/blueprint/schema-check.mjs (SCHEMA.row,
// STATUS) owns both; tick-row.test.mjs fails the day they differ. They are not imported from there because the
// updater's installed copy of orchestrate/ carries only yaml-lite.mjs from scripts/ (M4 install-check OUTSIDE_FILES).
export const ROW_FIELDS = Object.freeze(['id', 'what', 'module', 'milestone', 'capability', 'owner', 'date', 'trigger', 'done_when', 'status', 'receipts']);
const ROW_REQUIRED = Object.freeze(['id', 'what', 'module', 'owner', 'done_when', 'status']);
export const ROW_STATUS = Object.freeze(['planned', 'building', 'done', 'not done', 'dropped']);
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
  if (!ROW_STATUS.includes(row.status)) out.push(`${name}: status "${row.status}" is not one of ${ROW_STATUS.join(', ')}`);
  if (empty(row.date) && empty(row.trigger)) out.push(`${name}: needs a date or a named trigger`);
  if (!ROW_ID.test(String(row.id ?? ''))) out.push(`"${String(row.id).slice(0, 80)}" is not a row id (R- then letters, digits, dots, dashes or underscores)`);
  return out;
}

const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`;
const scalar = (v) => (v == null || v === '' ? '' : ` ${q(v)}`);

/** The row as YAML, fields in the template's order. Every value is quoted, so text can't break the file. */
export function rowYaml(row) {
  const lines = ['# One roadmap row = one file (templates/blueprint-roadmap/rows/). Written by orchestrate/ao (the /idea front door and tick-row).'];
  for (const k of ROW_FIELDS) {
    const v = row[k];
    if (k === 'receipts') {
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
  const facts = run('fact-twice-check.mjs', [root]);
  if (facts.status !== 0) {
    if (factTwiceBefore && factTwiceBefore.status !== 0) problems.push(`note: the "fact written once" check was already failing before this change:\n${tail(facts)}`);
    else problems.push(`the "fact written once" check fails after this change:\n${tail(facts)}`);
  }
  const blocking = problems.filter((p) => !p.startsWith('note:'));
  return { ok: blocking.length === 0, problems, notes: problems.filter((p) => p.startsWith('note:')) };
}
