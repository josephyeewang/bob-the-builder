#!/usr/bin/env node
// What can go next, so work keeps moving without the owner saying "next" (R-SK-1). Run by the front door at session
// start and after each merge. It reports and never acts: it starts nothing and merges nothing. The front door acts on
// it under Rule 34 (a helper per ready row, merge-pr.mjs per ready pull request, a question for each "needs your go").
//
//   node orchestrate/native/next/ready.mjs <repo-path> [--json] [--allow-no-checks]
//
// Three lists:
//   READY TO START   Blueprint rows with status `building` that no open pull request names on a `Row: R-…` line, that
//                    name nothing the owner must give (`waiting_on_owner`), and whose `after:` rows (rules.mjs afterOf)
//                    are all done. The dependency rule is the parked engine's (modules/M9-record/ready.mjs depsCheck):
//                    a row waiting on a planned or building row just waits; one waiting on a missing, dropped, not-done
//                    or parked row, or on a loop, goes to the owner.
//   READY TO MERGE   Open pull requests that merge-pr.mjs's own decision (mayMerge, on the same readings its merge makes:
//                    the head's review, base drift, CI skip markers, expected Actions runs, findings comments and the
//                    ask-first reasons) would merge now. --allow-no-checks is passed to it as merge-pr.mjs takes it.
//                    merge-pr.mjs decides again, twice, before it merges.
//   NEEDS YOUR GO    Rows with status `planned`, building rows held on the owner, and pull requests mayMerge holds only
//                    for the owner's yes.
// Under READY TO START, one "how to run" line tells the front door how to run that work (Rule 35, "Shape the work",
// D-061): which ready rows can run side by side now (each row's `files:` list, rules.mjs filesOf; two rows run side by
// side only when no file is in both, nor in a row already in a pull request), how many helpers are running against
// the cap of 3 per project (next/common.mjs CAPS: every open pull request but a roadmap tick, plus each worktree under
// .claude/worktrees with work not yet in a pull request), and which rows to start in the free slots. A row with no
// `files:` can't be shown to share nothing, so it is said: "files not listed — run one at a time or list files".
// Rule 34's other tests (no shared or single-owner file, each reviewable alone) stay the front door's call.
// And, when the review timer has written ~/.bob/review/stuck.json (review/stuck.mjs), a fourth:
//   STUCK            pull requests in any watched repository waiting on checks or review too long, or reviewed and green
//                    but not merged, as stuck.mjs words them (R-RT-1). No file, no section.
// Rows are ranked as the Blueprint page ranks them (scripts/blueprint/rules.mjs byValueForSize: late rows first, then
// value for size, then unsized; ties to the earlier date). A row is late when its date is before today and it is open.
//
// Each run from the command line adds one dated line to ~/.bob/next/ready-top.jsonl (common.mjs topRecordFile): the
// repository, the row that topped READY TO START (or none) and the whole list, so the scorecard can tell whether the
// top card was the next one started (O9). That line is the only thing it writes; a line it can't write is said on
// stderr and the report still stands. merge-pr.mjs's after-merge run (review/ready-next.mjs) sets BOB_READY_NO_RECORD=1
// and writes none: its checkout has not pulled the tick yet, so the row just merged can top that list.
//
// The rows part reads only files, so it works offline. GitHub is read through gh as you; when it can't be read the
// report says "GitHub not reachable" and the rows part still stands (a row an open pull request may name is then not
// known, which the report says). Exit 0 with a report; 1 for a wrong argument.

import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseYaml } from '../../../scripts/blueprint/yaml-lite.mjs';
import { CLOSED, afterOf, filesOf, isDay, isPlaceholder, sizeOf, valueOf, byValueForSize } from '../../../scripts/blueprint/rules.mjs';
import { riskyWorktrees } from './restart.mjs';
import { readPr, checksGreen } from '../../ao/gate/github.mjs';
import { realIo } from '../../ao/review/io.mjs';
import { ownerLogin, defaultBranch } from '../review/pr.mjs';
import { decideMerge, rowsNamed } from '../review/merge-pr.mjs';
import { readStuck, describe as describeStuck } from '../review/stuck.mjs';
import { stuckFile as stuckFileOf } from '../review/config.mjs';
import { parseArgs, githubRepo, openPrsWithBodies, localDay, reason, realFs, GH_GIT, NO_REMOTE, NO_RECORD_ENV, topRecordFile, CAPS, isBuildingPr } from './common.mjs';

const USAGE = 'usage: node orchestrate/native/next/ready.mjs <repo-path> [--json] [--allow-no-checks]';
const str = (v) => (v === null || v === undefined ? '' : String(v));
const DONE = 'done';
const filled = (v) => { const t = str(v).trim(); return t && !isPlaceholder(t) ? t : ''; };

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

export const isLate = (r, today) => isDay(r.date) && str(r.date) < today && !CLOSED.includes(str(r.status));

/** The page's ranking (rules.mjs byValueForSize), with late measured against today. */
export const rankRows = (rows, today) => rows.map((r) => ({ r, late: isLate(r, today) ? 1 : 0 }))
  .sort((a, b) => byValueForSize({ ...a.r, late: a.late }, { ...b.r, late: b.late })).map((x) => x.r);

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
 * settle (an `after:` row that can't finish, or what `waiting_on_owner` names), so they are listed under NEEDS YOUR GO.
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
    const ask = filled(r.waiting_on_owner);
    if (!c.ok && !c.waiting) stuck.push({ ...rowLine(r, today), waitsOn: [...c.why, ...(ask ? [`you: ${ask}`] : [])] });
    else if (ask) stuck.push({ ...rowLine(r, today), waitsOn: [`you: ${ask}`, ...(c.ok ? [] : c.why)] });
    else if (!c.ok) waiting.push({ ...rowLine(r, today), waitsOn: c.why });
    else start.push(rowLine(r, today));
  }
  const needsGo = rankRows(rows.filter((x) => str(x.status) === 'planned'), today).map((r) => rowLine(r, today));
  return { start, waiting, stuck, inPr, needsGo };
}

/** Do two `files:` entries touch the same file? Equal paths, or one is a folder (ending in /) holding the other. */
export const sharesFile = (a, b) => a === b || (a.endsWith('/') && b.startsWith(a)) || (b.endsWith('/') && a.startsWith(b));

/**
 * How to run the ready rows (Rule 35, "Shape the work"). start: READY TO START in rank order; inPr: rows already in a
 * pull request; byId: Map id → row (for its files:); running: helpers editing now, or null when not known.
 * → { cap, running, free, sideBySide: [id], solo: id | null, unlisted: [id], clash: [{ id, file, with }], start: [id] }
 * sideBySide: the ready rows, best first, that share no file with each other or with a row in a pull request. solo:
 * the top row when it lists no files (it runs alone). start: what fits the free slots (all of sideBySide, or the solo
 * row, when running is not known).
 */
export function runPlan({ start, inPr = [], byId, running, cap = CAPS.editingPerProject }) {
  const taken = [];
  for (const x of inPr) for (const f of filesOf(byId.get(x.id))) taken.push({ f, id: x.id });
  const out = { cap, running, free: running === null ? null : Math.max(0, cap - running), sideBySide: [], solo: null, unlisted: [], clash: [], start: [] };
  start.forEach((x, i) => {
    const files = filesOf(byId.get(x.id));
    if (!files.length) { if (i === 0) out.solo = x.id; else out.unlisted.push(x.id); return; }
    if (out.solo) { out.unlisted.push(x.id); return; } // the solo row's files are not known, so nothing runs beside it
    const hit = files.map((f) => ({ f, t: taken.find((t) => sharesFile(f, t.f)) })).find((h) => h.t);
    if (hit) { out.clash.push({ id: x.id, file: hit.f, with: hit.t.id }); return; }
    out.sideBySide.push(x.id);
    for (const f of files) taken.push({ f, id: x.id });
  });
  const can = out.solo ? [out.solo] : out.sideBySide;
  out.start = out.free === null ? can : can.slice(0, out.free);
  return out;
}

/**
 * Helpers editing now, against the cap: every open pull request but a roadmap tick (common.mjs isBuildingPr), plus each
 * worktree under <root>/.claude/worktrees with uncommitted or unpushed work whose branch no open pull request has
 * (restart.mjs riskyWorktrees). A helper that has changed nothing yet, or pushed without opening its pull request, is
 * not seen. → { count, prs: [number], worktrees: [branch or path], why: null | text }
 */
export async function runningWork(io, root, prs, fs = realFs) {
  const out = { count: 0, prs: prs.filter(isBuildingPr).map((p) => p.number), worktrees: [], why: null };
  const branches = new Set(prs.map((p) => str(p.branch)).filter(Boolean));
  try {
    const w = await riskyWorktrees(io, root, fs);
    if (w.why) out.why = `worktrees not read: ${w.why}`;
    for (const x of w.atRisk) if (!x.why && !(x.branch && branches.has(x.branch))) out.worktrees.push(x.branch ?? x.path);
  } catch (e) { out.why = `worktrees not read: ${reason(e)}`; }
  out.count = out.prs.length + out.worktrees.length;
  return out;
}

/**
 * merge-pr.mjs's own decision (decideMerge, the one mergeOne makes) on a fresh reading of the pull request, so this list
 * can't call ready what the merge would refuse. → mayMerge's { merge, why?, askFirst? }; throws when unread.
 */
export async function mergeDecision(io, repo, n, { login, into, allowNoChecks = false, body }) {
  // body: the description the listing already read (merge-pr's row rule reads it); decideMerge reads it when absent.
  return decideMerge(io, repo, await readPr(io, repo, n), { into, login, allowNoChecks, body });
}

/**
 * Each open pull request, judged by merge-pr.mjs's decision. → { merge: [], yes: [], notYet: [] }; each { number,
 * title, why?, askFirst? }. A draft, another base or checks not green are said from the listing, with no further
 * reads (the decision refuses them too). Never throws: a pull request that can't be read is "not yet", with the reason.
 */
export async function judgePrs(io, repo, prs, { login, base, allowNoChecks = false }) {
  const merge = [];
  const yes = [];
  const notYet = [];
  for (const p of prs) {
    const item = { number: p.number, title: p.title };
    const no = (why) => notYet.push({ ...item, why });
    if (p.draft) { no('it is a draft'); continue; }
    if (p.base !== base) { no(`it targets ${p.base}, not ${base}`); continue; }
    const g = checksGreen(p.checks, { allowNoChecks });
    if (!g.green) { no(`checks not green: ${g.why}`); continue; }
    try {
      const d = await mergeDecision(io, repo, p.number, { login, into: base, allowNoChecks, body: p.body });
      if (d.merge && !d.askFirst) merge.push(item);
      else if (d.askFirst) yes.push({ ...item, askFirst: d.askFirst });
      else no(d.why);
    } catch (e) { no(`could not be read (${reason(e)})`); }
  }
  return { merge, yes, notYet };
}

/**
 * The whole report. io: { gh, git, now }. stuckFile: the review timer's stuck list to read (main passes
 * ~/.bob/review/stuck.json; none given, none read). → report object (render() words it).
 */
export async function ready({ root, io, fs = realFs, allowNoChecks = false, stuckFile = null }) {
  const today = localDay(io.now());
  const { rows, problems, blueprint } = loadRows(root, fs);
  const report = { repo: null, today, blueprint, rowProblems: problems, github: { reachable: false, why: null, cut: false }, start: [], waiting: [], stuck: [], inPr: [], needsGo: [], merge: [], yes: [], notYet: [] };

  let prs = null;
  try {
    report.repo = await githubRepo(io, root);
    if (!report.repo) report.github.why = NO_REMOTE;
    else {
      const listed = await openPrsWithBodies(io, report.repo);
      prs = listed.prs;
      report.github.cut = listed.cut;
      const login = await ownerLogin(io);
      const base = await defaultBranch(io, report.repo);
      Object.assign(report, await judgePrs(io, report.repo, prs, { login, base, allowNoChecks }));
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
  const work = prs ? await runningWork(io, root, prs, fs) : null;
  report.running = work;
  report.plan = runPlan({ start: report.start, inPr: report.inPr, byId: new Map(rows.map((r) => [str(r.id), r])), running: work ? work.count : null });
  report.stuckWork = null;
  if (stuckFile && fs.exists(stuckFile)) {
    try { report.stuckWork = { lines: describeStuck(readStuck(stuckFile, (f) => fs.read(f)), io.now()) }; } catch (e) { report.stuckWork = { lines: [`The stuck list could not be read (${reason(e)}).`] }; }
  }
  return report;
}

const rowText = (r) => `${r.id}  ${r.what}${r.value && r.size ? ` (value ${r.value}, size ${r.size})` : ' (not sized)'}${r.date ? ` · ${r.late ? 'LATE, was due' : 'due'} ${r.date}` : ''}`;

/** The "how to run" lines (Rule 35, "Shape the work") for a runPlan, with the running work it was sized on. */
export function planLines(p, running = null) {
  const NOT_LISTED = 'files not listed — run one at a time or list files';
  const run = p.running === null ? 'running: not known (open pull requests not read)' : `running: ${p.running} of cap ${p.cap}`;
  const go = p.start.length ? `start: ${p.start.join(', ')}` : p.free === 0 ? `start: nothing new until one merges (at the cap of ${p.cap})` : 'start: nothing';
  const L = [];
  if (p.solo) L.push(`  how to run: ${p.solo}: ${NOT_LISTED}; ${run}; ${go}`);
  else if (p.sideBySide.length) L.push(`  how to run: Can run side by side now: ${p.sideBySide.join(', ')} (no shared files); ${run}; ${go}`);
  else L.push(`  how to run: nothing ready can start beside the work in progress without sharing a file; ${run}`);
  if (p.unlisted.length) L.push(`  ${p.unlisted.join(', ')}: ${NOT_LISTED}`);
  for (const c of p.clash) L.push(`  not side by side: ${c.id} shares ${c.file} with ${c.with}`);
  if (running?.why) L.push(`  (${running.why}, so a helper not yet in a pull request may be missing from the count)`);
  return L;
}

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
  if (r.plan && r.start.length) L.push(...planLines(r.plan, r.running));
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
  if (r.stuckWork) {
    L.push('', 'STUCK (from the review timer)');
    for (const l of r.stuckWork.lines) L.push(`  ${l}`);
  }
  return L;
}

/** The top-card record's line for one report (O9's "top card taken"), or null when the repository is not known. */
export function topRecordLine(report, now) {
  if (!report.repo) return null;
  return JSON.stringify({ at: now.toISOString(), repo: report.repo, top: report.start[0]?.id ?? null, ready: report.start.map((x) => x.id), prsKnown: report.prsKnown === true });
}

/** Adds one line to the record file, making its folder when needed. */
export const appendLine = (file, line) => { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${line}\n`); };

/**
 * recordFile: where the top-card line goes (the command line passes topRecordFile(home); tests and other callers pass
 * none, so nothing is written).
 */
export async function main(argv = process.argv.slice(2), { io, fs = realFs, print = (l) => console.log(l), warn = (l) => console.error(l), stuckFile = stuckFileOf(homedir()), recordFile = null, append = appendLine } = {}) {
  const o = parseArgs(argv, USAGE, { switches: ['--allow-no-checks'] });
  if (o.error) { print(o.error); return 1; }
  if (!fs.isDir(o.root)) { print(`ready: ${o.root} is not a folder\n${USAGE}`); return 1; }
  if (!io) io = realIo(GH_GIT);
  const report = await ready({ root: o.root, io, fs, allowNoChecks: o.switches['--allow-no-checks'] === true, stuckFile });
  if (o.json) print(JSON.stringify(report, null, 2));
  else render(report).forEach((l) => print(l));
  const line = recordFile ? topRecordLine(report, io.now()) : null;
  if (line) try { append(recordFile, line); } catch (e) { warn(`ready: the top card could not be recorded in ${recordFile} (${reason(e)})`); }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2), { recordFile: process.env[NO_RECORD_ENV] === '1' ? null : topRecordFile(homedir()) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`ready: ${e.message}`); process.exitCode = 1; });
}
