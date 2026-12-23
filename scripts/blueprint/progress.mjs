#!/usr/bin/env node
// progress.mjs — the Pulse Report's "Progress" line, counted from the Blueprint's rows (D-059).
//
// WHY. The progress bars used to live in the build manifest, a second status home that drifted from the Blueprint.
// Status now lives only in the Blueprint's rows, so the progress line is counted from them: for each milestone (in
// blueprint.yaml's order, then rows under no milestone), how many of its rows are done out of those still in scope.
// Dropped and parked rows are out of scope; "not done" rows count against it; template placeholder rows are skipped.
//
// HARDENING. A build is not done when its phases are: Step 5a also plans a "Hardening" milestone with one row per
// Step [N+1] audit. A Blueprint whose rows hold no hardening milestone (or one with no rows in scope) says
// "hardening: not planned yet", and its overall count is never read as complete.
//
// It finds the Blueprint through .bob/truth.json (scripts/lib/truth.mjs), or docs/blueprint/ without one. A Blueprint
// that is a page rather than a facts folder has no rows to count, and it says so: the progress is what that page says.
//
// Usage:  node <bob>/scripts/blueprint/progress.mjs [product-root]
// Exit:   0 = line printed (or "no rows to count") · 2 = setup error

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml, YamlLiteError } from './yaml-lite.mjs';
import { readTruth, resolveTruthPath } from '../lib/truth.mjs';

const OUT_OF_SCOPE = new Set(['dropped', 'parked']);
// The milestone Step 5a plans for Step [N+1]: named "Hardening" (any case).
const HARDENING = /harden/i;
const WIDTH = 7;
const bar = (done, total) => {
  // Rounded down, so the bar is full only when every row is done (19/20 never looks finished).
  const n = total ? Math.floor((done / total) * WIDTH) : 0;
  return '▓'.repeat(n) + '░'.repeat(WIDTH - n);
};
const str = (v) => (v === null || v === undefined ? '' : String(v)).trim();

// → { folder, page } — where the Blueprint's facts are, or folder null when it is a page.
export function locate(root) {
  const t = readTruth(root);
  if (t.truth) {
    const r = resolveTruthPath(root, t.truth.blueprint);
    const isDir = r.abs && fs.existsSync(r.abs) && fs.statSync(r.abs).isDirectory();
    return { folder: isDir ? r.abs : null, page: t.truth.page };
  }
  const d = path.join(root, 'docs', 'blueprint');
  return { folder: fs.existsSync(d) ? d : null, page: 'docs/blueprint/BLUEPRINT.md' };
}

// → [{ id, name, done, total }] per milestone, then { id: null } for rows under no milestone, plus the overall counts.
export function countProgress(folder) {
  const read = (f) => parseYaml(fs.readFileSync(f, 'utf8'), path.relative(folder, f));
  const bpFile = path.join(folder, 'blueprint.yaml');
  const bp = fs.existsSync(bpFile) ? read(bpFile) : {};
  const milestones = (Array.isArray(bp?.milestones) ? bp.milestones : []).filter((m) => m && str(m.id) && !str(m.id).startsWith('<'));
  const rowsDir = path.join(folder, 'rows');
  const rows = fs.existsSync(rowsDir)
    ? fs.readdirSync(rowsDir).filter((n) => n.endsWith('.yaml')).sort().map((n) => read(path.join(rowsDir, n)))
    : [];
  const live = rows.filter((r) => r && !str(r.what).startsWith('<') && !OUT_OF_SCOPE.has(str(r.status)));
  const known = new Set(milestones.map((m) => str(m.id)));
  const groups = milestones.map((m) => ({ id: str(m.id), name: str(m.name).startsWith('<') ? '' : str(m.name), rows: live.filter((r) => str(r.milestone) === str(m.id)) }));
  groups.push({ id: null, name: 'no milestone', rows: live.filter((r) => !known.has(str(r.milestone))) });
  const out = groups.filter((g) => g.rows.length).map((g) => ({ id: g.id, name: g.name, done: g.rows.filter((r) => str(r.status) === 'done').length, total: g.rows.length }));
  const done = out.reduce((n, g) => n + g.done, 0);
  const total = out.reduce((n, g) => n + g.total, 0);
  const hardeningPlanned = out.some((g) => g.id && HARDENING.test(g.name || g.id));
  const hardeningIds = new Set(milestones.filter((m) => HARDENING.test(str(m.name) || str(m.id))).map((m) => str(m.id)));
  return { groups: out, done, total, hardeningPlanned, evolutions: countEvolutions(live, hardeningIds) };
}

// The EVOLVE hardening trigger (modes/evolve.md): Medium and Large evolutions done since the last hardening pass.
// EVOLVE E1 creates (or names) the row each Medium+ evolution delivers, with `size:` set to E1's class (S, M or L), and
// E5 ticks it done; the merge tick writes the done date into the row's `date`. So the count is: rows done with size M
// or L, outside a hardening milestone, dated after the latest done hardening row. It is never a silent zero: a done
// row after the last hardening with no size or no date makes it "unknown", because it may be an unclassified evolution.
// A done hardening row with no date makes it "unknown" too (Bob's rule: marking any row done sets date: to that day).
// → { state: 'na' } (no hardening done yet: the build itself is still running) | { state: 'known', n, since }
//   | { state: 'unknown', rows, hardening? }
export const EVOLUTION_THRESHOLD = 5;
export function countEvolutions(rows, hardeningIds) {
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(str(v));
  const isDone = (r) => str(r.status) === 'done';
  const hardDone = rows.filter((r) => isDone(r) && hardeningIds.has(str(r.milestone)));
  // A hardening row ticked by hand with no done date: when hardening ended can't be told, so neither can the count.
  const undated = hardDone.filter((r) => !isDay(r.date));
  if (undated.length) return { state: 'unknown', hardening: true, rows: undated.map((r) => str(r.id) || '?') };
  const hardened = hardDone.map((r) => str(r.date)).sort();
  // Only rows EVOLVE E1 marked count: size alone means amount of work, which build rows carry too.
  const evo = rows.filter((r) => r.evolution === true || str(r.evolution) === 'true');
  // A Hardening milestone planned but not done, with no evolution marked yet: the build itself is still running, so no
  // count. Once any evolution is marked, it is counted from the first row even before hardening, so the trigger can fire.
  if (!hardened.length && hardeningIds.size && !evo.length) return { state: 'na' };
  if (!evo.length) return { state: 'untracked' };
  const since = hardened.length ? hardened[hardened.length - 1] : null;
  const after = evo.filter((r) => isDone(r) && (!since || !isDay(r.date) || str(r.date) > since));
  const unclear = after.filter((r) => !isDay(r.date) || !['S', 'M', 'L'].includes(str(r.size)));
  if (unclear.length) return { state: 'unknown', rows: unclear.map((r) => str(r.id) || '?') };
  return { state: since ? 'known' : 'from-start', n: after.filter((r) => ['M', 'L'].includes(str(r.size))).length, since };
}
export function evolutionText(e) {
  if (!e || e.state === 'na') return null;
  const due = (n) => (n >= EVOLUTION_THRESHOLD ? ' (targeted hardening due)' : '');
  if (e.state === 'untracked') return 'evolutions since last hardening: not tracked yet — no rows marked evolution: true (EVOLVE E1 marks them)';
  if (e.state === 'unknown' && e.hardening) return `evolutions since last hardening: unknown — hardening row(s) ${e.rows.join(', ')} done with no date`;
  if (e.state === 'unknown') return `evolutions since last hardening: unknown — evolution row(s) with no size or no done date (${e.rows.join(', ')})`;
  if (e.state === 'from-start') return `evolutions since last hardening: ${e.n} of ${EVOLUTION_THRESHOLD} (no hardening on record; counted from the first row)${due(e.n)}`;
  return `evolutions since last hardening: ${e.n} of ${EVOLUTION_THRESHOLD}${due(e.n)}`;
}

export function progressLine(root) {
  const { folder, page } = locate(path.resolve(root));
  if (!folder) return `Progress: no rows to count — the Blueprint is ${page}; read its progress there.`;
  const { groups, done, total, hardeningPlanned, evolutions } = countProgress(folder);
  if (!total) return 'Progress: no rows yet — the Blueprint has no roadmap rows in scope.';
  const parts = groups.map((g) => `${g.id ? `${g.id}${g.name ? ` ${g.name}` : ''}` : 'No milestone'} ${bar(g.done, g.total)} ${g.done}/${g.total}`);
  if (!hardeningPlanned) parts.push('hardening: not planned yet');
  const evo = evolutionText(evolutions);
  if (evo) parts.push(evo);
  return `Progress: ${parts.join(' · ')} · overall ${done}/${total} rows done${hardeningPlanned ? '' : ' (not complete: hardening is not planned yet)'}`;
}

function main() {
  const root = path.resolve(process.argv[2] || '.');
  if (!fs.existsSync(root)) { console.error(`progress: ${root} does not exist`); process.exit(2); }
  try {
    console.log(progressLine(root));
  } catch (e) {
    if (e instanceof YamlLiteError) { console.error(`progress: ${e.message}`); process.exit(2); }
    throw e;
  }
}

if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) main();
