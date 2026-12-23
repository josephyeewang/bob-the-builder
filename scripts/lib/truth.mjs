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
//     "blueprint": "docs/blueprint",   // always: THE Blueprint is the project's facts folder (decided.yaml,
//                                      // blueprint.yaml, rows/), the one place every Bob tool reads status from
//     "page":      "<the rendered page people read (docs/blueprint/BLUEPRINT.md by default; a project's own page
//                   builder, even a private one, private:<label>, is fine as long as it is built FROM those facts)>",
//     "spec":      "<THE product spec, or null when the Blueprint is the spec>",
//     "original":  "<optional: an original the project had before (an overview page, a PRD, a private design) — or a
//                   list of them. Its prose is a chapter the page links; its facts were filled into the folder>",
//     "status":    "blueprint",          // status lives on the Blueprint, never in a build manifest or a handoff note
//     "notes":     "<optional: anything a reader must know, in words>"
//   }
// WHY A FOLDER. The goal, objectives, milestones, rows and status live in the facts; progress, ticks and every check
// read them. A page alone cannot hold a row to tick, so an original page is ADOPTED (recorded here, its facts filled
// from it with the owner), never made THE Blueprint in place of the facts, and never copied into a second narrative.
// A path is read from the project root. A file outside the repo (a private notes folder) is written as
// "private:<label>": <label> is its path inside the shared notes folder, which each machine names in the BOB_NOTES_DIR
// setting. No absolute or home-folder path is ever written, because truth.json is committed and may be public. The
// checks that run on GitHub report a private path as "private, not checked here", since they cannot see it.
//
// Copied into projects as scripts/lib/truth.mjs, beside scripts/blueprint/truth-check.mjs, which reads it from there.
// No dependencies.

import fs from 'node:fs';
import path from 'node:path';

export const TRUTH_FILE = path.join('.bob', 'truth.json');
export const TRUTH_POINTER_LINE = 'The one Blueprint, spec and status: see .bob/truth.json.';
const FIELDS = ['blueprint', 'page', 'spec', 'original', 'status', 'notes'];
// The fact file that makes a folder a Blueprint facts folder.
export const FACTS_MARK = 'decided.yaml';
// The only value "blueprint" may take (D-059). The ready list, the merge tick, add-row, the page builder and the checks
// all read docs/blueprint, so a facts folder anywhere else (another folder, a private one) would be a second status
// home. A private design or page is recorded as "original" or "page" instead.
export const REPO_FACTS = 'docs/blueprint';
export const isBlueprintValue = (v) => v.replace(/^\.\//, '').replace(/\/+$/, '') === REPO_FACTS;
export const originalsOf = (t) => (t && t.original ? (Array.isArray(t.original) ? t.original : [t.original]) : []);

export const PRIVATE = 'private:';
// The shared notes folder, from the BOB_NOTES_DIR setting only (no default: Bob is public and names no one's folders).
export const notesDir = () => process.env.BOB_NOTES_DIR || null;

// → { abs, inRepo, rel, private } for a truth.json path. A private path's abs is null when BOB_NOTES_DIR is not set.
export function resolveTruthPath(root, p) {
  const r = path.resolve(root);
  if (p.startsWith(PRIVATE)) {
    const dir = notesDir();
    return { abs: dir ? path.join(dir, p.slice(PRIVATE.length)) : null, inRepo: false, rel: null, private: true };
  }
  const abs = path.resolve(r, p);
  return { abs, inRepo: abs === r || abs.startsWith(r + path.sep), rel: path.relative(r, abs).split(path.sep).join('/'), private: false };
}

// The form a path is written in: repo-relative inside the repo, "private:<label>" inside the notes folder. Anything
// else outside the repo has no safe form and is refused (it would put a private folder name into a committed file).
export function truthForm(root, p) {
  if (p.startsWith(PRIVATE)) return p;
  const r = path.resolve(root);
  const abs = path.resolve(r, p.startsWith('~/') ? path.join(process.env.HOME || '', p.slice(2)) : p);
  if (abs === r || abs.startsWith(r + path.sep)) return path.relative(r, abs).split(path.sep).join('/') || '.';
  const dir = notesDir();
  if (dir && abs.startsWith(path.resolve(dir) + path.sep)) return PRIVATE + path.relative(path.resolve(dir), abs).split(path.sep).join('/');
  throw new Error(`${p} is outside the repo and outside the shared notes folder (BOB_NOTES_DIR); a file outside the repo is written as private:<its path in that folder>, never as an absolute path`);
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
  if (typeof t.blueprint === 'string' && t.blueprint.trim() && !isBlueprintValue(t.blueprint)) {
    errs.push(`"blueprint" is ${t.blueprint}; THE Blueprint is always docs/blueprint, the facts folder every Bob tool reads status from. Record a page, PRD or design (private ones too, as private:<label>) as "original", or a page built from the facts as "page"`);
  }
  for (const k of ['blueprint', 'page', 'spec']) {
    if (typeof t[k] === 'string' && /^(\/|~|[A-Za-z]:[\\/])/.test(t[k])) errs.push(`"${k}" is an absolute or home-folder path; write a file outside the repo as private:<its path in the shared notes folder>`);
  }
  if (t.status !== 'blueprint') errs.push('"status" must be "blueprint": status lives on the Blueprint, never in a build manifest or a handoff note');
  if (t.notes !== undefined && typeof t.notes !== 'string') errs.push('"notes" must be text');
  if (t.original !== undefined) {
    const list = Array.isArray(t.original) ? t.original : [t.original];
    if (!list.length || list.some((x) => typeof x !== 'string' || !x.trim())) errs.push('"original" must name a path, or a list of paths');
    else if (list.some((x) => /^(\/|~|[A-Za-z]:[\\/])/.test(x))) errs.push('"original" holds an absolute or home-folder path; write a file outside the repo as private:<its path in the shared notes folder>');
  }
  return errs;
}

/**
 * The links a pointer to the Blueprint may use besides blueprint/BLUEPRINT.md, read from .bob/truth.json: the truth file
 * itself and the page it names, when that is in the repo (D-059, D-060). status-twice-check.mjs and fact-twice-check.mjs
 * both pass these to rules.mjs pointerProblem, so the two checks accept the same pointers. → [] without a valid file.
 */
export function pointerLinks(root, read = readTruth(root)) {
  if (!read.truth) return [];
  const links = ['.bob/truth.json'];
  const page = resolveTruthPath(root, read.truth.page);
  if (page.inRepo) links.push(page.rel);
  return links;
}

/**
 * The spec .bob/truth.json names, as a file in the repo that may hold Blueprint blocks: its absolute path when it is a
 * .md file that exists, else null (no pointer, spec null, a private or missing file). The page builder refills blocks in
 * it and fact-twice-check.mjs judges it, through this one resolver, so the two read the same file (D-060).
 */
export function truthSpecFile(root, read = readTruth(root)) {
  if (!read.truth || typeof read.truth.spec !== 'string') return null;
  const p = resolveTruthPath(root, read.truth.spec);
  if (!p.inRepo) return null;
  const abs = path.join(path.resolve(root), p.rel);
  return fs.existsSync(abs) && fs.statSync(abs).isFile() && abs.endsWith('.md') ? abs : null;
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
  if (abs && fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return `${blueprint.replace(/\/+$/, '')}/BLUEPRINT.md`;
  return blueprint;
}

// Writes .bob/truth.json. Never overwrites an existing one (returns false then).
export function writeTruth(root, { blueprint, page, spec = null, notes, original }) {
  const file = path.join(path.resolve(root), TRUTH_FILE);
  if (fs.existsSync(file)) return false;
  const bp = truthForm(root, blueprint);
  const t = { blueprint: bp, page: page ? truthForm(root, page) : defaultPage(root, bp), spec: spec ? truthForm(root, spec) : null, status: 'blueprint' };
  const origs = (Array.isArray(original) ? original : original ? [original] : []).map((o) => truthForm(root, o));
  if (origs.length) t.original = origs.length === 1 ? origs[0] : origs;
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
  for (const o of originalsOf(t)) out.push({ field: 'original', given: o, ...resolveTruthPath(root, o) });
  return out;
}
