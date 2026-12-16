#!/usr/bin/env node
// What can go next, so work keeps moving without the owner saying "next" (R-SK-1). Run by the front door at session
// start and after each merge. It reports and never acts: it starts nothing and merges nothing. The front door acts on
// it under Rule 34 (a helper per ready row, merge-pr.mjs per ready pull request, a question for each "needs your go").
//
//   node orchestrate/native/next/ready.mjs <repo-path> [--json]
//
// Three lists:
//   READY TO START   Blueprint rows with status `building` that no open pull request names on a `Row: R-…` line, and
//                    whose optional `after:` rows (the rows it waits on: a list of row ids, or one string of ids split
//                    by commas or spaces; absent means none) are all done. The dependency rule is the parked engine's
//                    (modules/M9-record/ready.mjs depsCheck): a row waiting on a planned or building row just waits; one
//                    waiting on a missing, dropped, not-done or parked row, or on a loop, goes to the owner.
//   READY TO MERGE   Open pull requests, not drafts, whose checks are all green, whose head carries a `bob/review`
//                    pass posted by your own gh login that still covers what would merge (review/pr.mjs passProblem and
//                    baseDrift, as merge-pr.mjs reads them), and that do not need your yes first (merge-pr.mjs
//                    askFirstOf). merge-pr.mjs checks everything again before it merges.
//   NEEDS YOUR GO    Rows with status `planned`, building rows stuck on an `after:` row only the owner can settle, and
//                    passed pull requests that wait for your yes.
// Rows in each list are ranked as the Blueprint page ranks them (value 1-5 for size, S 1, M 2, L 4, from
// scripts/blueprint/rules.mjs; ties to the earlier date, undated last; unsized rows after the sized ones). A late row
// (a date before today, not done) comes before every row that is not late.
//
// The rows part reads only files, so it works offline. GitHub is read through gh as you; when it can't be read the
// report says "GitHub not reachable" and the rows part still stands (a row an open pull request may name is then not
// known, which the report says). Exit 0 with a report; 1 for a wrong argument.

import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseYaml } from '../../../scripts/blueprint/yaml-lite.mjs';
import { ISO, SIZE_WEIGHT, VALUE } from '../../../scripts/blueprint/rules.mjs';
import { checksGreen } from '../../ao/gate/github.mjs';
import { realIo } from '../../ao/review/io.mjs';
import { TIER1_LABELS } from '../review/config.mjs';
import { latestReview, passProblem, baseDrift, ownerLogin, defaultBranch, checksCut } from '../review/pr.mjs';
import { askFirstOf, rowsNamed } from '../review/merge-pr.mjs';
import { parseArgs, githubRepo, openPrsWithBodies, localDay, reason, realFs, GH_GIT } from './common.mjs';

const USAGE = 'usage: node orchestrate/native/next/ready.mjs <repo-path> [--json]';
const str = (v) => (v === null || v === undefined ? '' : String(v));
const DONE = 'done';

/** The rows a row waits on, read leniently: a list of ids, or one string of ids split by commas or spaces. → [id] */
export function afterOf(row) {
  const a = row?.after;
  if (Array.isArray(a)) return a.map(str).map((s) => s.trim()).filter(Boolean);
  if (typeof a === 'string' || typeof a === 'number') return str(a).split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

/** Every row file in docs/blueprint/rows/. → { rows, problems, blueprint } ; blueprint false when there is none. */
export function loadRows(root, fs = realFs) {
  const dir = join(root, 'docs', 'blueprint', 'rows');
  if (!fs.isDir(dir)) return { rows: [], problems: [], blueprint: fs.exists(join(root, 'docs', 'blueprint', 'blueprint.yaml')) };
  const rows = [];
  const problems = [];
  for (const name of fs.list(dir).filter((n) => n.endsWith('.yaml')).sort()) {
    try {
      const row = parseYaml(fs.read(join(dir, name)), `docs/blueprint/rows/${name}`);
      if (row && typeof row === 'object' && str(row.id)) rows.push(row);
      else problems.push(`${name} has no id`);
    } catch (e) { problems.push(`${name} can't be read (${reason(e)})`); }
  }
  return { rows, problems, blueprint: true };
}

// The Blueprint page's own ranking (render-blueprint.mjs, "Next, by value for size"), from the shared rules.
const sizeOf = (r) => { const z = str(r.size).trim(); return z in SIZE_WEIGHT ? z : null; };
const valueOf = (r) => { const v = str(r.value).trim(); return VALUE.test(v) ? Number(v) : null; };
const scoreOf = (r) => (sizeOf(r) && valueOf(r) ? valueOf(r) / SIZE_WEIGHT[sizeOf(r)] : null);
const isDay = (d) => ISO.test(str(d));
const byId = (a, b) => (str(a.id) < str(b.id) ? -1 : str(a.id) > str(b.id) ? 1 : 0);
const byDateUndatedLast = (a, b) => {
  const da = isDay(a.date), db = isDay(b.date);
  if (da !== db) return da ? -1 : 1;
  if (da && str(a.date) !== str(b.date)) return str(a.date) < str(b.date) ? -1 : 1;
  return byId(a, b);
};
export const isLate = (r, today) => isDay(r.date) && str(r.date) < today && str(r.status) !== DONE;

/** Late rows first; then sized rows by value for size (ties to the earlier date, undated last); then unsized rows. */
export function rankRows(rows, today) {
  const cmp = (a, b) => {
    const la = isLate(a, today), lb = isLate(b, today);
    if (la !== lb) return la ? -1 : 1;
    const sa = scoreOf(a), sb = scoreOf(b);
    if ((sa === null) !== (sb === null)) return sa === null ? 1 : -1;
    if (sa !== null && sa !== sb) return sb - sa;
    return byDateUndatedLast(a, b);
  };
  return [...rows].sort(cmp);
}

const rowLine = (r, today) => ({
  id: str(r.id), what: str(r.what), value: valueOf(r), size: sizeOf(r), date: isDay(r.date) ? str(r.date) : null, late: isLate(r, today),
});

// Statuses a row it waits on can still reach `done` from, so the wait ends by itself.
const STILL_OPEN = new Set(['planned', 'building']);

/**
 * May this row start, as far as its `after:` rows go? The dependency rule of the parked engine's ready check
 * (modules/M9-record/ready.mjs depsCheck), read over Blueprint rows instead of record cards: a loop back to this row is
 * refused; every row it waits on must exist and be done; one that is planned or building is an ordinary wait; one that
 * is missing, dropped, not done or parked can't be waited out, so the owner decides. → { ok } | { ok: false, waiting, why }
 */
export function afterCheck(row, byId) {
  const self = str(row.id);
  const stack = [...afterOf(row)];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (id === self) return { ok: false, waiting: false, why: [`its after: rows loop back to ${self}`] };
    if (seen.has(id)) continue;
    seen.add(id);
    if (byId.has(id)) stack.push(...afterOf(byId.get(id)));
  }
  const waits = [];
  const owner = [];
  for (const id of afterOf(row)) {
    const st = byId.has(id) ? str(byId.get(id).status) : null;
    if (st === DONE) continue;
    if (st !== null && STILL_OPEN.has(st)) waits.push(`${id} (${st})`);
    else owner.push(`${id} (${st === null ? 'no such row' : st})`);
  }
  if (owner.length) return { ok: false, waiting: false, why: [...owner, ...waits] };
  if (waits.length) return { ok: false, waiting: true, why: waits };
  return { ok: true };
}

/**
 * Sort the rows into the lists. named: Map rowId → [pr numbers] of the open pull requests naming it, or null when
 * GitHub was not read. → { start, waiting, stuck, inPr, needsGo }; stuck rows wait on something only the owner can
 * settle, so they are listed under NEEDS YOUR GO.
 */
export function sortRows(rows, { named, today }) {
  const byId = new Map(rows.map((r) => [str(r.id), r]));
  const start = [];
  const waiting = [];
  const stuck = [];
  const inPr = [];
  for (const r of rankRows(rows.filter((x) => str(x.status) === 'building'), today)) {
    const prs = named?.get(str(r.id)) ?? [];
    if (prs.length) { inPr.push({ ...rowLine(r, today), prs }); continue; }
    const c = afterCheck(r, byId);
    if (c.ok) start.push(rowLine(r, today));
    else (c.waiting ? waiting : stuck).push({ ...rowLine(r, today), waitsOn: c.why });
  }
  const needsGo = rankRows(rows.filter((x) => str(x.status) === 'planned'), today).map((r) => rowLine(r, today));
  return { start, waiting, stuck, inPr, needsGo };
}

/**
 * Each open pull request, judged as merge-pr.mjs would on a first reading. → { merge: [], yes: [], notYet: [] }; each
 * { number, title, why? , askFirst? }. Never throws: a pull request that can't be read is "not yet", with the reason.
 */
export async function judgePrs(io, repo, prs, { login, base }) {
  const merge = [];
  const yes = [];
  const notYet = [];
  for (const p of prs) {
    const item = { number: p.number, title: p.title };
    const no = (why) => notYet.push({ ...item, why });
    if (p.draft) { no('it is a draft'); continue; }
    if (p.base !== base) { no(`it targets ${p.base}, not ${base}`); continue; }
    const cut = checksCut(p.checks);
    if (cut) { no(cut); continue; }
    const g = checksGreen(p.checks);
    if (!g.green) { no(`checks not green: ${g.why}`); continue; }
    try {
      const review = await latestReview(io, repo, p.head);
      const tier1 = (p.labels ?? []).some((l) => TIER1_LABELS.includes(l));
      const why = passProblem(review, { login, tier1, base: p.base }) ?? await baseDrift(io, repo, { review, base: p.base, head: p.head });
      if (why) { no(`its head ${why}`); continue; }
      const ask = await askFirstOf(io, repo, { number: p.number, labels: p.labels ?? [] }, review);
      if (ask.length) yes.push({ ...item, askFirst: ask.join('; ') });
      else merge.push(item);
    } catch (e) { no(`could not be read (${reason(e)})`); }
  }
  return { merge, yes, notYet };
}

/** The whole report. io: { gh, git, now }. → report object (render() words it). */
export async function ready({ root, io, fs = realFs }) {
  const today = localDay(io.now());
  const { rows, problems, blueprint } = loadRows(root, fs);
  const report = { repo: null, today, blueprint, rowProblems: problems, github: { reachable: false, why: null, cut: false }, start: [], waiting: [], stuck: [], inPr: [], needsGo: [], merge: [], yes: [], notYet: [] };

  let prs = null;
  try {
    report.repo = await githubRepo(io, root);
    if (!report.repo) report.github.why = 'this checkout has no GitHub origin remote';
    else {
      const listed = await openPrsWithBodies(io, report.repo);
      prs = listed.prs;
      report.github.cut = listed.cut;
      const login = await ownerLogin(io);
      const base = await defaultBranch(io, report.repo);
      Object.assign(report, await judgePrs(io, report.repo, prs, { login, base }));
      report.github.reachable = true;
    }
  } catch (e) { report.github.why = reason(e); }

  let named = null;
  if (prs) {
    named = new Map();
    for (const p of prs) for (const id of rowsNamed(p.body)) named.set(id, [...(named.get(id) ?? []), p.number]);
  }
  Object.assign(report, sortRows(rows, { named, today }));
  report.prsKnown = named !== null;
  return report;
}

const rowText = (r) => `${r.id}  ${r.what}${r.value && r.size ? ` (value ${r.value}, size ${r.size})` : ' (not sized)'}${r.date ? ` · ${r.late ? 'LATE, was due' : 'due'} ${r.date}` : ''}`;

/** The report in plain lines. */
export function render(r) {
  const L = [];
  const gh = r.github.reachable ? null : `GitHub not reachable${r.github.why ? ` (${r.github.why})` : ''}.`;
  L.push(`What can go next in ${r.repo ?? 'this checkout'} (${r.today})`, '');
  if (!r.blueprint) L.push('No Blueprint here (docs/blueprint/), so there are no rows to start.', '');
  for (const p of r.rowProblems) L.push(`Row file skipped: ${p}`);
  if (r.rowProblems.length) L.push('');

  L.push('READY TO START');
  if (r.start.length) r.start.forEach((x, i) => L.push(`  ${i + 1}. ${rowText(x)}`));
  else L.push('  nothing');
  if (!r.prsKnown && r.start.length) L.push('  (open pull requests were not read, so one of these may already be in progress)');
  for (const x of r.waiting) L.push(`  waiting: ${x.id} waits on ${x.waitsOn.join(', ')}`);
  for (const x of r.inPr) L.push(`  in progress: ${x.id} (pull request ${x.prs.map((n) => `#${n}`).join(', ')})`);
  L.push('');

  L.push('READY TO MERGE');
  if (gh) L.push(`  ${gh}`);
  else {
    if (r.merge.length) r.merge.forEach((x, i) => L.push(`  ${i + 1}. #${x.number} ${x.title}`));
    else L.push('  nothing');
    if (r.github.cut) L.push('  (100 open pull requests were listed, the most gh lists, so some may be missing)');
    for (const x of r.notYet) L.push(`  not yet: #${x.number} ${x.why}`);
  }
  L.push('');

  L.push('NEEDS YOUR GO');
  if (r.needsGo.length) r.needsGo.forEach((x, i) => L.push(`  ${i + 1}. ${rowText(x)}`));
  for (const x of r.yes) L.push(`  merge #${x.number} ${x.title}: needs your yes first (${x.askFirst})`);
  for (const x of r.stuck) L.push(`  ${x.id} can't start: it waits on ${x.waitsOn.join(', ')}`);
  if (!r.needsGo.length && !r.yes.length && !r.stuck.length) L.push('  nothing');
  return L;
}

export async function main(argv = process.argv.slice(2), { io, fs = realFs, print = (l) => console.log(l) } = {}) {
  const o = parseArgs(argv, USAGE);
  if (o.error) { print(o.error); return 1; }
  if (!fs.isDir(o.root)) { print(`ready: ${o.root} is not a folder\n${USAGE}`); return 1; }
  if (!io) io = realIo(GH_GIT);
  const report = await ready({ root: o.root, io, fs });
  if (o.json) print(JSON.stringify(report, null, 2));
  else render(report).forEach((l) => print(l));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`ready: ${e.message}`); process.exitCode = 1; });
}
