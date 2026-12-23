// truth.mjs — the one pointer to a project's one Blueprint, spec and status: .bob/truth.json (D-059).
//
// WHY. "The blueprint" must always mean the same file. Before this pointer, a session asked for the blueprint looked
// in docs/blueprint/ and, finding nothing, made a new one, while the project's real Blueprint sat somewhere else (an
// overview page, a private folder); and a product spec kept in another file drifted away from it. One small file now
// names THE Blueprint, THE page and THE spec, and every reader (session start, helpers, setup, UPGRADE and the checks)
// goes through this module.
//
// THE FILE (JSON):
//   {
//     "blueprint": "<THE Blueprint: its facts folder (docs/blueprint) or its page; may be a path outside the repo>",
//     "page":      "<the rendered page people read (docs/blueprint/BLUEPRINT.md, or the same file as blueprint)>",
//     "spec":      "<THE product spec, or null when the Blueprint is the spec>",
//     "status":    "blueprint",          // status lives on the Blueprint, never in a build manifest or a handoff note
//     "notes":     "<optional: anything a reader must know, in words>"
//   }
// A path is read from the project root; "~/" means the home folder. A path outside the repo (a private folder) is
// allowed and is reported as "private, not checked here" by the checks that run on GitHub, where it cannot be seen.
//
// Copied into projects as scripts/lib/truth.mjs, beside scripts/blueprint/truth-check.mjs, which reads it from there.
// No dependencies.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TRUTH_FILE = path.join('.bob', 'truth.json');
export const TRUTH_POINTER_LINE = 'The one Blueprint, spec and status: see .bob/truth.json.';
const FIELDS = ['blueprint', 'page', 'spec', 'status', 'notes'];

// → the absolute path a truth.json path names, and whether it sits inside the repo.
export function resolveTruthPath(root, p) {
  const r = path.resolve(root);
  const abs = p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : path.resolve(r, p);
  return { abs, inRepo: abs === r || abs.startsWith(r + path.sep), rel: path.relative(r, abs).split(path.sep).join('/') };
}

// → list of problems with a parsed truth.json value (empty = its shape is right).
export function validateTruth(t) {
  const errs = [];
  if (!t || typeof t !== 'object' || Array.isArray(t)) return ['it is not a JSON object'];
  for (const k of Object.keys(t)) if (!FIELDS.includes(k)) errs.push(`unknown field "${k}" (fields: ${FIELDS.join(', ')})`);
  for (const k of ['blueprint', 'page']) {
    if (typeof t[k] !== 'string' || !t[k].trim()) errs.push(`"${k}" must name a path`);
  }
  if (!(t.spec === null || (typeof t.spec === 'string' && t.spec.trim()))) errs.push('"spec" must name a path, or be null when the Blueprint is the spec');
  if (t.status !== 'blueprint') errs.push('"status" must be "blueprint": status lives on the Blueprint, never in a build manifest or a handoff note');
  if (t.notes !== undefined && typeof t.notes !== 'string') errs.push('"notes" must be text');
  return errs;
}

// → { exists, truth, errors, file }. truth is null when the file is missing or unreadable.
export function readTruth(root) {
  const file = path.join(path.resolve(root), TRUTH_FILE);
  if (!fs.existsSync(file)) return { exists: false, truth: null, errors: [], file };
  let t;
  try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { exists: true, truth: null, errors: [`it is not valid JSON (${e.message})`], file }; }
  const errors = validateTruth(t);
  return { exists: true, truth: errors.length ? null : t, errors, file };
}

// The page for a Blueprint path: a folder's BLUEPRINT.md, or the file itself.
export function defaultPage(root, blueprint) {
  const { abs } = resolveTruthPath(root, blueprint);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return `${blueprint.replace(/\/+$/, '')}/BLUEPRINT.md`;
  return blueprint;
}

// Writes .bob/truth.json. Never overwrites an existing one (returns false then).
export function writeTruth(root, { blueprint, page, spec = null, notes }) {
  const file = path.join(path.resolve(root), TRUTH_FILE);
  if (fs.existsSync(file)) return false;
  const t = { blueprint, page: page || defaultPage(root, blueprint), spec: spec || null, status: 'blueprint' };
  if (notes) t.notes = notes;
  const errs = validateTruth(t);
  if (errs.length) throw new Error(`truth.json: ${errs.join('; ')}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(t, null, 2) + '\n');
  return true;
}

// The repo-relative paths truth.json names as THE files (and the folder, for a facts folder), for the checks.
export function truthPaths(root, t) {
  const out = [];
  for (const k of ['blueprint', 'page', 'spec']) {
    if (!t[k]) continue;
    const r = resolveTruthPath(root, t[k]);
    out.push({ field: k, given: t[k], ...r });
  }
  return out;
}
