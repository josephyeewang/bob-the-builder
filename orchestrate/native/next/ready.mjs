#!/usr/bin/env node
// What can go next, so work keeps moving without the owner saying "next" (R-SK-1). Run by the front door at session
// start and after each merge. It reports and never acts: it starts nothing and merges nothing. The front door acts on
// it under Rule 35, "The next card comes from the page, and it keeps going" (orchestrate/front-door.md section 1: a
// helper per ready row, merge-pr.mjs per ready pull request, a question for each "needs your go").
//
//   node orchestrate/native/next/ready.mjs <repo-path> [--json] [--allow-no-checks] [--merged <row ids, comma-separated>]
//     --merged: rows a merge just finished whose tick this checkout has not pulled yet (merge-pr.mjs's after-merge run
//     passes them, review/ready-next.mjs). They count as done: left out of every list, named on a "left out" line, and
//     a row waiting on one is no longer held by it.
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
// side only when no file is in both, nor in running work), what is running (every open pull request but a roadmap
// tick, plus each worktree under .claude/worktrees with work not yet in a pull request), and which rows to start now.
// There is no fixed count of helpers (the owner, 1 Jan 2027): every ready row that can be shown to share no file with
// running work and with the other rows being started is on the start list. Nothing about the machine ever
// empties or shortens it: when the 1-minute load average is above the number of cores, one "busy machine" line warns
// that heavy test runs started now will be slow, and every start is still listed (a hold on load would fire whenever
// one helper runs its tests, a cap in practice). A "finish first" line above it names the open pull requests to review or merge before starting more; it
// never empties the start list. Running work's files are its row's `files:` plus the files it has changed so far (a
// pull request's changed files from GitHub; a worktree's commits against the default branch and its uncommitted
// changes, from git). A set taken from changes so far can grow, and a collision then shows as a merge conflict, which
// the line says. What is not known is never assumed safe: running work with no row files and no changed file that can
// be read (nothing changed yet, or git or GitHub could not read it) blocks every side-by-side start, and is named with
// why; a ready row with no `files:` starts only alone, when nothing is running and nothing else starts ("runs alone:
// add a files list to run it side by side"), and never holds back the rows behind it that list theirs; when it is the
// top row and waits for that reason alone, its line tells the front door to write its files: list now; a row a helper
// worktree is already building (its unpushed commits' Row: line, or its branch name) is moved to "in progress", never
// offered. So is a row a helper was started on (a started stamp, common.mjs, written by started.mjs): the front door
// stamps the row when it starts the helper, which holds it for 30 minutes, and the helper's first act is to stamp it
// again with its own worktree, which holds it for as long as that folder exists, however long the build takes. That
// worktree's changes are then read as the row's. A row with a stamp counts as running work (its files: list plus what
// its worktree has changed; with neither known, unknown). A row added on a go and not yet started has no stamp: it is
// ready to start, which is true. The other tests of orchestrate/front-door.md section 3, case 4 (Rule 34's split test; no shared or
// single-owner file; each reviewable alone) stay the front door's call.
// And, when the review timer has written ~/.bob/review/stuck.json (review/stuck.mjs), a fourth:
//   STUCK            pull requests in any watched repository waiting on checks or review too long, or reviewed and green
//                    but not merged, as stuck.mjs words them (R-RT-1). No file, no section.
// Rows are ranked as the Blueprint page ranks them (scripts/blueprint/rules.mjs byValueForSize: late rows first, then
// value for size, then unsized; ties to the earlier date). A row is late when its date is before today and it is open.
//
// Each run from the command line adds one dated line to ~/.bob/next/ready-top.jsonl (common.mjs topRecordFile): the
// repository, the row that topped READY TO START (or none), what it said to start now and the rows helper worktrees
// were building, so the scorecard can count ready work left idle (O9). That line is the only thing it writes; a line
// it can't write is said on stderr and the report still stands. merge-pr.mjs's after-merge run (review/ready-next.mjs)
// sets BOB_READY_NO_RECORD=1 and writes none: its checkout has not pulled the merge or its tick yet (the rows just
// merged are left out with --merged), so that look is not the front door's own.
//
// The rows part reads only files, so it works offline. GitHub is read through gh as you; when it can't be read the
// report says "GitHub not reachable" and the rows part still stands (a row an open pull request may name is then not
// known, which the report says). Exit 0 with a report; 1 for a wrong argument.

import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import nodeOs, { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseYaml } from '../../../scripts/blueprint/yaml-lite.mjs';
import { CLOSED, afterOf, filesOf, isDay, isPlaceholder, sizeOf, valueOf, byValueForSize } from '../../../scripts/blueprint/rules.mjs';
import { riskyWorktrees } from './restart.mjs';
import { readPr, checksGreen, json, removedAndPaths } from '../../ao/gate/github.mjs';
import { realIo } from '../../ao/review/io.mjs';
import { ownerLogin, defaultBranch } from '../review/pr.mjs';
import { decideMerge, rowsNamed } from '../review/merge-pr.mjs';
import { readStuck, describe as describeStuck } from '../review/stuck.mjs';
import { stuckFile as stuckFileOf } from '../review/config.mjs';
import { parseArgs, githubRepo, openPrsWithBodies, localDay, reason, realFs, GH_GIT, NO_REMOTE, NO_RECORD_ENV, topRecordFile, isBuildingPr, startedFile as startedFileOf, startedRows } from './common.mjs';

const USAGE = 'usage: node orchestrate/native/next/ready.mjs <repo-path> [--json] [--allow-no-checks] [--merged <row ids, comma-separated>]';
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

/**
 * Do two `files:` entries touch the same file? Equal paths, or one holds the other as a folder. A trailing / is not
 * needed: "docs" and "docs/page.md" share, since "docs" may be a folder; "docs" and "docs-old" do not.
 */
export const sharesFile = (a, b) => {
  const x = a.replace(/\/+$/, '');
  const y = b.replace(/\/+$/, '');
  return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
};

/**
 * The machine's load, for a warning only: the 1-minute load average against the number of cores. Over 1 per core,
 * more work is waiting than the machine has cores to run it, so heavy test runs started now will be slow. It never
 * holds a start: one helper's test run alone puts a Mac over it, so a hold would be a cap of about one. os: node's os
 * module (tests pass their own). → { load, cores, over } | null when it can't be read (os.loadavg() gives 0s on
 * Windows): then nothing is said.
 */
export function machineLoad(os = nodeOs) {
  let load;
  let cores;
  try { load = Number(os.loadavg()[0]); cores = os.cpus().length; } catch { return null; }
  if (!(load > 0) || !(cores > 0)) return null;
  return { load: Math.round(load * 100) / 100, cores, over: load / cores > 1 };
}

/**
 * How to run the ready rows (Rule 35, "Shape the work"). There is no fixed count: every ready row that can be shown to
 * share no file with running work and with the other rows being started is started. When something is not known, it is
 * cautious and says so; it never assumes the work is safe to run side by side.
 *   start: READY TO START in rank order; byId: Map id → row (for its files:); work: runningWork's answer, or null when
 *   the open pull requests could not be read; load: machineLoad's answer, or null (not read); it only warns.
 * Running work's files are its rows' files: plus the files it has changed so far (`changed`: a list, or null when they
 * could not be read). With its changes unread it is known only when every row it names lists files; with them read,
 * whenever the two together name any file. Otherwise it is unknown and blocks every side-by-side start: nothing can be
 * shown to share no file with it. So does a worktree git could not read at all (`unreadable`), whatever its row lists.
 * A worktree whose commits could not be compared with the default branch but whose uncommitted changes were read
 * (`uncommitted`) keeps those paths beside its rows' files, and `partial` names it: a file it has committed outside
 * them is not seen.
 * `grows` names the running work whose set rests on its changes so far (a row of its lists no files): it can grow.
 * A ready row with no files: starts only alone: when nothing is running and no row that lists files can start. It
 * never holds back the rows behind it. A row a worktree is already building is never offered (ready() moves it out of
 * READY TO START first; here it is skipped as a guard). A busy machine (`busyMachine`) is a warning and changes
 * nothing that starts. `topAlone` is the top ready row when it lists no files.
 * → { running, unknown: [text], grows: [text], partial: [text], sideBySide: [id], alone: [id], topAlone: id | null,
 *     clash: [{ id, file, with }], busyMachine: null | { load, cores }, start: [id] }
 */
export function runPlan({ start, byId, work, load = null }) {
  const running = work ? work.count : null;
  const out = { running, unknown: [], grows: [], partial: [], sideBySide: [], alone: [], topAlone: null, clash: [], busyMachine: load?.over ? { load: load.load, cores: load.cores } : null, start: [] };
  const taken = [];
  const busy = new Set();
  const note = (label, x) => {
    const rows = x.rows ?? [];
    for (const id of rows) busy.add(id);
    const what = `${label}${rows.length ? ` (${rows.join(', ')})` : ''}`;
    if (x.unreadable) { out.unknown.push(`${what}: ${x.reason ?? 'git could not read it'}`); return; }
    const claims = rows.map((id) => ({ id, ...runningClaimOf(byId.get(id)) }));
    const listed = rows.length > 0 && claims.every((c) => c.paths.length || c.folders.length);
    const changed = Array.isArray(x.changed) ? x.changed : null;
    const none = rows.length ? 'its row lists no files' : 'it names no row';
    // Uncommitted changes read while the commits could not be: kept, never thrown away with the failed read.
    const uncommitted = changed === null && Array.isArray(x.uncommitted) ? x.uncommitted : null;
    if (changed === null && !listed) { out.unknown.push(`${what}: ${none} and its ${uncommitted ? 'commits' : 'changed files'} could not be read`); return; }
    if (uncommitted) out.partial.push(label);
    if (changed !== null && !listed && !changed.length) { out.unknown.push(`${what}: ${none} and it has changed nothing yet`); return; }
    if (!listed) out.grows.push(label);
    // A running row keeps every file it lists: its plain paths, and for each pattern the folder it can reach (all
    // files, when the pattern fixes no folder), so a ready row sharing a listed file is never started beside it.
    for (const c of claims) {
      for (const f of c.paths) taken.push({ f, id: c.id });
      for (const f of c.folders) taken.push(f === '' ? { f: '', id: c.id, all: true } : { f, id: c.id });
    }
    for (const f of changed ?? uncommitted ?? []) taken.push({ f, id: label });
  };
  for (const p of work?.prs ?? []) note(`#${p.number}`, p);
  for (const w of work?.worktrees ?? []) note(`worktree ${w.branch ?? w.path}`, w);
  // A helper started on a row (a started stamp) that shows no change yet: only its row's files: list is known.
  for (const s of work?.started ?? []) note('started helper', { rows: [s.id], changed: [] });
  if (work?.why) out.unknown.push('helper worktrees (they could not be read)');
  let top = true;
  for (const x of start) {
    if (busy.has(x.id)) continue;
    const files = knownFilesOf(byId.get(x.id));
    const isTop = top;
    top = false;
    if (!files.length) { out.alone.push(x.id); if (isTop) out.topAlone = x.id; continue; }
    const hit = files.map((f) => ({ f, t: taken.find((t) => t.all || sharesFile(f, t.f)) })).find((h) => h.t);
    if (hit) { out.clash.push({ id: x.id, file: hit.f, with: hit.t.id }); continue; }
    out.sideBySide.push(x.id);
    for (const f of files) taken.push({ f, id: x.id });
  }
  if (running === null || out.unknown.length) out.start = [];
  else if (out.sideBySide.length) out.start = [...out.sideBySide];
  else out.start = running === 0 && out.alone.length ? [out.alone[0]] : [];
  return out;
}

/**
 * A row's `files:` as plain paths, or none when any entry is a pattern (src/*.mjs): a pattern is not compared as text,
 * so such a row counts as listing no files, never as sharing none.
 */
export const knownFilesOf = (row) => {
  const f = filesOf(row);
  return f.some((x) => /[*?[\]{}]/.test(x)) ? [] : f;
};

/**
 * What a row that is already running lays claim to, from its `files:`: its plain paths, and for each pattern the folder
 * the pattern can reach: the text before its first wildcard, cut back to a whole folder ("src/*.mjs" and "src/a*.mjs" →
 * "src"; "*.md", or any pattern that starts with a wildcard → "", every file). A ready row with a file in such a folder is not started beside it. This
 * holds back more than the pattern strictly matches and never less: the pattern is not run as a match.
 * → { paths: [path], folders: [folder | ''] }
 */
export const runningClaimOf = (row) => {
  const paths = [];
  const folders = [];
  for (const x of filesOf(row)) {
    const i = x.search(/[*?[\]{}]/);
    if (i < 0) { paths.push(x); continue; }
    const head = x.slice(0, i);
    folders.push(head.includes('/') ? head.slice(0, head.lastIndexOf('/')).replace(/\/+$/, '') : '');
  }
  return { paths, folders };
};

/** A row id a branch name carries (bob/r-bp-7-pillar-nuances → R-BP-7), when that row exists; else null. */
export function rowFromBranch(branch, ids) {
  for (const m of str(branch).matchAll(/(?:^|[/_-])(r-[a-z0-9]+-[0-9][a-z0-9.]*)(?=$|[/_-])/gi)) {
    const id = m[1].toUpperCase();
    if (ids.has(id)) return id;
  }
  return null;
}

/** A pull request's changed files so far, from GitHub (a renamed file's old path too). → [path] | null when unread. */
export async function prChanged(io, repo, n) {
  try {
    const f = await removedAndPaths(io, repo, n);
    return [...new Set([...f.paths, ...f.files.map((x) => x.previous_path).filter(Boolean)])];
  } catch { return null; }
}

/**
 * The paths in `git status --porcelain -z` output: entries end in NUL and are "XY path"; a rename or copy is
 * "XY new" followed by its old path as the next entry (both count). With -z git never quotes or escapes a path, so a
 * name with spaces, quotes or non-ASCII letters reads exactly as a row's files: list writes it.
 */
export function statusPaths(text) {
  const parts = str(text).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const e = parts[i];
    if (e.length < 4) continue;
    out.push(e.slice(3));
    if (/[RC]/.test(e.slice(0, 2)) && parts[i + 1]) { out.push(parts[i + 1]); i += 1; }
  }
  return out;
}

/**
 * A worktree's changed files so far, from git: its commits against the default branch (origin/<base>, from where it
 * branched) plus its uncommitted changes, untracked files included.
 * → { changed: [path] | null, uncommitted: [path] | null }: changed is null when git can't read either; uncommitted
 * is what git status named, kept when the commits can't be read (null when status itself failed).
 */
export async function worktreeFiles(io, path, base) {
  // -z on both reads: paths come NUL-separated and never quoted or escaped (without it git prints a non-ASCII name
  // as "caf\303\251.md", which would match no row's files: entry).
  const st = await io.git(['-C', path, 'status', '--porcelain', '-z']);
  if (st.code !== 0) return { changed: null, uncommitted: null };
  const uncommitted = statusPaths(st.stdout);
  // --no-renames: a moved file counts at its old path and its new one (as prChanged and statusPaths count both);
  // with rename detection git would print only the new name, and a row listing the old path would start beside it.
  const diff = await io.git(['-C', path, 'diff', '--name-only', '--no-renames', '-z', `origin/${base || 'HEAD'}...HEAD`]);
  if (diff.code !== 0) return { changed: null, uncommitted };
  return { changed: [...new Set([...str(diff.stdout).split('\0').filter(Boolean), ...uncommitted])], uncommitted };
}

/**
 * Helpers editing now: every open pull request but a roadmap tick (common.mjs isBuildingPr), with the rows its
 * description names, plus each worktree under <root>/.claude/worktrees with uncommitted or unpushed work whose
 * branch no open pull request has (restart.mjs riskyWorktrees), named by its branch, with the row its unpushed
 * commits' `Row:` lines name, or else its branch name carries (ids: the Blueprint's row ids), and the row its helper
 * stamped it with (stamped: Map worktree folder → row id, from the started stamps). Each carries `changed`:
 * the files it has changed so far (prChanged, worktreeFiles; base: the default branch), or null when they could not
 * be read (a worktree then carries `uncommitted`, its uncommitted paths, when git status was read and only its commits
 * were not); a worktree git could not read at all is marked `unreadable`. A helper that has changed nothing yet, or
 * pushed without opening its pull request, is not seen.
 * A worktree is a leftover copy (not running, not counted, listed in `leftover`) only when it is provably landed: its
 * branch's newest pull request MERGED, the worktree's HEAD is that pull request's head commit or an ancestor of it, and
 * it has no uncommitted changes. Anything else that can't be proven counts as running, with the reason: a pull request
 * closed without merging, commits after the pull request's head, uncommitted changes, or a comparison that can't be
 * made (no head commit given, a git error, GitHub not read; repo: 'owner/name').
 * → { count, prs: [{ number, rows, changed }], worktrees: [{ branch, path, rows, reason, changed, uncommitted?, unreadable? }],
 *     leftover: [{ branch, number }], why: null | text }
 */
export async function runningWork(io, root, prs, fs = realFs, ids = new Set(), repo = null, base = null, stamped = new Map()) {
  const out = { count: 0, prs: [], worktrees: [], leftover: [], why: null };
  for (const p of prs.filter(isBuildingPr)) out.prs.push({ number: p.number, rows: rowsNamed(p.body), changed: repo ? await prChanged(io, repo, p.number) : null });
  const branches = new Set(prs.map((p) => str(p.branch)).filter(Boolean));
  try {
    const w = await riskyWorktrees(io, root, fs);
    if (w.why) out.why = `worktrees not read: ${w.why}`;
    for (const x of w.atRisk) {
      if (x.branch && branches.has(x.branch)) continue;
      // A worktree whose folder is gone is not running; one git can't read may be, so it counts, is named, and blocks.
      if (x.why && /folder is gone/.test(x.why)) continue;
      const rowsOf = async () => {
        const log = x.why ? { code: 1 } : await io.git(['-C', x.path, 'log', '--format=%B', 'HEAD', '--not', '--remotes']);
        const fromLog = log.code === 0 ? rowsNamed(str(log.stdout)).filter((id) => ids.has(id)) : [];
        const fromBranch = rowFromBranch(x.branch, ids);
        // stamped: Map worktree folder → row id, from the helpers' own started stamps: the helper said which row it builds.
        const fromStamp = stamped.get(x.path) ?? (fs.real ? stamped.get(safeReal(fs, x.path)) : undefined);
        const named = fromLog.length ? fromLog : fromBranch ? [fromBranch] : [];
        return fromStamp && ids.has(fromStamp) && !named.includes(fromStamp) ? [...named, fromStamp] : named;
      };
      if (x.why) { out.worktrees.push({ branch: x.branch, path: x.path, rows: await rowsOf(), reason: 'git could not read it', changed: null, unreadable: true }); continue; }
      const landed = await landedCheck(io, repo, x);
      if (landed.leftover) { out.leftover.push({ branch: x.branch, number: landed.number }); continue; }
      const files = await worktreeFiles(io, x.path, base);
      out.worktrees.push({ branch: x.branch, path: x.path, rows: await rowsOf(), reason: landed.reason, changed: files.changed, ...(files.changed === null && files.uncommitted ? { uncommitted: files.uncommitted } : {}) });
    }
  } catch (e) { out.why = `worktrees not read: ${reason(e)}`; }
  out.count = out.prs.length + out.worktrees.length;
  return out;
}

const safeReal = (fs, p) => { try { return fs.real(p); } catch { return p; } };

/**
 * Is this worktree's work provably landed? Asks GitHub for its branch's pull requests (per branch, --head, so an old
 * one is found however many came after it) and git whether its HEAD is the newest one's head commit or an ancestor of
 * it. x: riskyWorktrees' { path, branch, uncommitted }. → { leftover: true, number } | { leftover: false, reason }
 * (reason null: no pull request in any state, an ordinary helper at work).
 */
export async function landedCheck(io, repo, x) {
  if (!x.branch) return { leftover: false, reason: null };
  let newest = null;
  try {
    if (!repo) throw new Error('the repository is not known');
    const all = json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'all', '--head', x.branch, '--limit', '50', '--json', 'number,state,headRefName,headRefOid']), `list the pull requests of ${repo} from ${x.branch}`);
    for (const p of Array.isArray(all) ? all : []) if (p.headRefName === x.branch && (!newest || newest.number < p.number)) newest = p;
  } catch (e) { return { leftover: false, reason: `can't tell whether its pull request landed (${reason(e)})` }; }
  if (!newest) return { leftover: false, reason: null };
  const n = `#${newest.number}`;
  const st = str(newest.state).toUpperCase();
  if (st === 'OPEN') return { leftover: false, reason: `${n} is open` };
  const after = st === 'MERGED' ? `${n} merged` : `${n} closed without merging`;
  const sha = str(newest.headRefOid);
  if (!/^[0-9a-f]{40}$/i.test(sha)) return { leftover: false, reason: `can't compare with ${n}: GitHub gave no head commit` };
  const head = await io.git(['-C', x.path, 'rev-parse', 'HEAD']);
  if (head.code !== 0) return { leftover: false, reason: `can't compare with ${n}: git could not read its HEAD` };
  let within = str(head.stdout).trim() === sha;
  if (!within) {
    const anc = await io.git(['-C', x.path, 'merge-base', '--is-ancestor', 'HEAD', sha]);
    if (anc.code === 0) within = true;
    else if (anc.code !== 1) return { leftover: false, reason: `can't compare with ${n}: git does not have its head commit` };
  }
  if (!within) return { leftover: false, reason: `commits after ${after}` };
  if (x.uncommitted) return { leftover: false, reason: `uncommitted changes after ${after}` };
  if (st !== 'MERGED') return { leftover: false, reason: after };
  return { leftover: true, number: newest.number };
}

/**
 * merge-pr.mjs's own decision (decideMerge, the one mergeOne makes) on a fresh reading of the pull request, so this list
 * can't call ready what the merge would refuse. → mayMerge's { merge, why?, askFirst? }; throws when unread.
 */
export async function mergeDecision(io, repo, n, { login, into, allowNoChecks = false, body, tickPr = false }) {
  // body: the description the listing already read (merge-pr's row rule reads it); decideMerge reads it when absent.
  // tickPr: judge it as merge-pr.mjs --tick does: a roadmap tick merges on green checks and needs no review.
  return decideMerge(io, repo, await readPr(io, repo, n), { into, login, allowNoChecks, body, tickPr });
}

/**
 * Each open pull request, judged by merge-pr.mjs's decision. → { merge: [], yes: [], notYet: [] }; each { number,
 * title, why?, askFirst? }. A draft, another base or checks not green are said from the listing, with no further
 * reads (the decision refuses them too). Never throws: a pull request that can't be read is "not yet", with the reason.
 * A "not yet" whose only next step is a review (merge-pr's refusal ends "run review-pr.mjs" or "run review-pr.mjs
 * first") is marked needsReview, for the "finish first" line.
 */
const NEEDS_REVIEW = /: run review-pr\.mjs( first)?$/;
// merge-pr's refusal of a pull request sent as a roadmap tick that is not one: it says to run it as a normal one.
const NOT_A_TICK = /so run this without --tick$/;
export async function judgePrs(io, repo, prs, { login, base, allowNoChecks = false }) {
  const merge = [];
  const yes = [];
  const notYet = [];
  for (const p of prs) {
    // A roadmap tick (branch bob/tick-…) is judged as a tick: merge-pr.mjs merges it with --tick on green checks.
    // One that is not the tick merge-pr makes (a fork's branch, or other files changed) is judged as any other.
    let tick = !isBuildingPr(p);
    let item = { number: p.number, title: p.title, ...(tick ? { tick: true } : {}) };
    const no = (why) => notYet.push({ ...item, why });
    if (p.draft) { no('it is a draft'); continue; }
    if (p.base !== base) { no(`it targets ${p.base}, not ${base}`); continue; }
    const g = checksGreen(p.checks, { allowNoChecks });
    if (!g.green) { no(`checks not green: ${g.why}`); continue; }
    try {
      let d = await mergeDecision(io, repo, p.number, { login, into: base, allowNoChecks, body: p.body, tickPr: tick });
      if (tick && !d.merge && NOT_A_TICK.test(str(d.why))) {
        tick = false;
        item = { number: p.number, title: p.title };
        d = await mergeDecision(io, repo, p.number, { login, into: base, allowNoChecks, body: p.body });
      }
      if (d.merge && !d.askFirst) merge.push(item);
      else if (d.askFirst) yes.push({ ...item, askFirst: d.askFirst });
      // Green and held only for a review (never reviewed, or the pass no longer covers it): merge-pr's next step.
      else if (NEEDS_REVIEW.test(str(d.why))) notYet.push({ ...item, why: d.why, needsReview: true });
      else no(d.why);
    } catch (e) { no(`could not be read (${reason(e)})`); }
  }
  return { merge, yes, notYet };
}

/**
 * The whole report. io: { gh, git, now }. stuckFile: the review timer's stuck list to read (main passes
 * ~/.bob/review/stuck.json; none given, none read). load: machineLoad's answer (the command line reads the machine;
 * none given, no busy-machine warning; it never changes what starts). merged: row ids a merge just finished whose tick
 * this checkout has not pulled (--merged): each still open here counts as done and is named in report.justMerged.
 * → report object (render() words it).
 */
export async function ready({ root, io, fs = realFs, allowNoChecks = false, stuckFile = null, load = null, merged = [], startedFile = null }) {
  const today = localDay(io.now());
  const loaded = loadRows(root, fs);
  const { problems, blueprint } = loaded;
  const { rows, justMerged } = withMerged(loaded.rows, merged);
  const report = { justMerged, repo: null, today, blueprint, rowProblems: problems, github: { reachable: false, why: null, cut: false }, start: [], waiting: [], stuck: [], inPr: [], needsGo: [], merge: [], yes: [], notYet: [] };

  let prs = null;
  let base = null;
  try {
    report.repo = await githubRepo(io, root);
    if (!report.repo) report.github.why = NO_REMOTE;
    else {
      const listed = await openPrsWithBodies(io, report.repo);
      prs = listed.prs;
      report.github.cut = listed.cut;
      const login = await ownerLogin(io);
      base = await defaultBranch(io, report.repo);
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
  const byId = new Map(rows.map((r) => [str(r.id), r]));
  // The started stamps that hold now: Map row id → { at, worktree, until }. A helper's own stamp names its worktree,
  // which links that worktree's changes to the row.
  const stamps = startedRows(startedFile, report.repo, { now: io.now(), exists: (p) => fs.exists(p) });
  const stamped = new Map();
  for (const [id, h] of stamps) if (h.worktree) { stamped.set(h.worktree, id); stamped.set(safeReal(fs, h.worktree), id); }
  const work = prs ? await runningWork(io, root, prs, fs, new Set(byId.keys()), report.repo, base, stamped) : null;
  report.running = work;
  // A row a helper worktree is already building is in progress, never ready to start (it has no pull request yet).
  report.inWorktree = [];
  for (const w of work?.worktrees ?? []) for (const id of w.rows) {
    const at = report.start.findIndex((x) => x.id === id);
    if (at >= 0) report.inWorktree.push({ ...report.start.splice(at, 1)[0], branch: w.branch ?? w.path });
  }
  // A row a helper was started on, whose worktree shows no change yet (or whose helper has not stamped itself yet), is
  // in progress too: a started stamp that still holds. It is running work: its files: list is held, and with none it
  // is unknown, as any running work is.
  report.justStarted = [];
  const nowMs = io.now().getTime();
  for (const [id, h] of stamps) {
    const at = report.start.findIndex((x) => x.id === id);
    // agoMin: minutes since the start was stamped; leftMin: minutes a front-door stamp still holds (null: a helper's).
    if (at >= 0) report.justStarted.push({ ...report.start.splice(at, 1)[0], agoMin: Math.max(0, Math.round((nowMs - h.at) / 60_000)), worktree: h.worktree, leftMin: h.until === null ? null : Math.max(1, Math.round((h.until - nowMs) / 60_000)) });
  }
  if (work && report.justStarted.length) {
    work.started = report.justStarted.map((x) => ({ id: x.id, worktree: x.worktree }));
    work.count += work.started.length;
  }
  report.plan = runPlan({ start: report.start, byId, work, load });
  // Finish first: what is ready to merge, and what waits only for a review. A line, never a block on the start list.
  const byNumber = (a, b) => a - b;
  report.finishFirst = { merge: report.merge.map((x) => x.number).sort(byNumber), ticks: report.merge.filter((x) => x.tick).map((x) => x.number).sort(byNumber), review: report.notYet.filter((x) => x.needsReview).map((x) => x.number).sort(byNumber) };
  report.stuckWork = null;
  if (stuckFile && fs.exists(stuckFile)) {
    try { report.stuckWork = { lines: describeStuck(readStuck(stuckFile, (f) => fs.read(f)), io.now()) }; } catch (e) { report.stuckWork = { lines: [`The stuck list could not be read (${reason(e)}).`] }; }
  }
  return report;
}

/**
 * The rows with the ones a merge just finished counted as done. merged: row ids (--merged). A row named there that is
 * still open in this checkout (its tick not pulled yet) gets status done for this report only; nothing is written.
 * → { rows, justMerged: [id] } (justMerged: the ids that were changed, in the rows' order)
 */
export function withMerged(rows, merged = []) {
  const ids = new Set((merged ?? []).map((x) => str(x).trim()).filter(Boolean));
  const justMerged = [];
  const out = rows.map((r) => {
    if (!ids.has(str(r.id)) || CLOSED.includes(str(r.status))) return r;
    justMerged.push(str(r.id));
    return { ...r, status: DONE };
  });
  return { rows: out, justMerged };
}

/** --merged's value → row ids: comma-separated, blanks dropped. */
export const mergedIds = (v) => str(v).split(',').map((x) => x.trim()).filter(Boolean);

const rowText = (r) => `${r.id}  ${r.what}${r.value && r.size ? ` (value ${r.value}, size ${r.size})` : ' (not sized)'}${r.date ? ` · ${r.late ? 'LATE, was due' : 'due'} ${r.date}` : ''}`;

/**
 * The top ready row, when it is waiting only because it lists no files (it is not started alone, the open pull requests
 * were read, and no running work is unknown), else null. The "how to run" lines tell the front door to write its
 * files: list and meanwhile to start the rows behind it.
 */
export const topWaitsForFiles = (p) => (p?.topAlone && !(p.start.length === 1 && p.start[0] === p.topAlone) && p.running !== null && !p.unknown.length ? p.topAlone : null);

/**
 * The "how to run" lines (Rule 35, "Shape the work") for a runPlan, with the running work it was read on. finish:
 * { merge: [number], review: [number] }, the open pull requests to finish first; said above the start line, and it
 * never changes what starts.
 */
export function planLines(p, running = null, finish = null) {
  const names = [...(running?.prs ?? []).map((x) => `#${x.number}`), ...(running?.worktrees ?? []).map((w) => `worktree ${w.branch ?? w.path}${w.reason ? ` (${w.reason})` : ''}`), ...(running?.started ?? []).map((s) => `${s.id} started`)];
  const run = p.running === null ? 'running: not known (open pull requests not read)' : `running: ${p.running}${names.length ? ` (${names.join(', ')})` : ''}`;
  const soloStart = p.start.length === 1 && p.start[0] === p.alone[0];
  const go = p.running === null ? 'start: nothing until the open pull requests can be read'
    : p.start.length ? `start: ${p.start.join(', ')}`
      : p.unknown.length ? 'start: nothing beside it until it changes a file, lists its files, or finishes'
        : p.alone.length ? `start: nothing until running work finishes (${p.alone[0]} runs alone)` : 'start: nothing';
  const L = [];
  const fin = [finish?.merge?.length ? `merge ${finish.merge.map((n) => `#${n}${finish.ticks?.includes(n) ? ' (tick)' : ''}`).join(', ')}` : '', finish?.review?.length ? `review ${finish.review.map((n) => `#${n}`).join(', ')}` : ''].filter(Boolean);
  if (fin.length) L.push(`  finish first: ${fin.join('; ')} (do these first; the starts below still stand)`);
  if (p.unknown.length) L.push(`  how to run: can't show these share nothing: ${p.unknown.join('; ')}; ${run}; ${go}`);
  else if (p.sideBySide.length) L.push(`  how to run: Can run side by side now: ${p.sideBySide.join(', ')} (no shared files); ${run}; ${go}`);
  else if (p.alone.length && !p.clash.length) L.push(`  how to run: ${p.alone[0]}: files not listed — runs alone; ${run}; ${go}`);
  else L.push(`  how to run: nothing ready can start beside the work in progress without sharing a file; ${run}; ${go}`);
  // A warning, never a hold: every start above stands.
  if (p.busyMachine) L.push(`  busy machine: load ${p.busyMachine.load} on ${p.busyMachine.cores} cores; heavy test runs started now will be slow, so stagger them`);
  // The top row, waiting for its files list and nothing else: an instruction the front door acts on at once.
  const topWaits = topWaitsForFiles(p);
  if (topWaits) L.push(`  ${topWaits} is the top row and is waiting only because it has no files list: write its files: list now (Rule 34), then it starts side by side`);
  const waits = (soloStart ? p.alone.slice(1) : p.alone).filter((id) => id !== topWaits);
  if (waits.length) L.push(`  runs alone: ${waits.join(', ')}: add a files list to run it side by side`);
  for (const c of p.clash) L.push(`  not side by side: ${c.id} shares ${c.file} with ${c.with}`);
  if (p.partial?.length) L.push(`  (commits not read: ${p.partial.join(', ')}: git could not compare it with the default branch, so only its row's files and its uncommitted changes are held; a file it has committed outside them is not seen)`);
  if (p.grows.length) L.push(`  (file set taken from changes so far: ${p.grows.join(', ')}; it can grow, and a collision then shows as a merge conflict)`);
  if (running?.why) L.push(`  (${running.why}, so nothing is offered beside them)`);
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
  if (r.plan && r.start.length) L.push(...planLines(r.plan, r.running, r.finishFirst));
  for (const x of r.waiting) L.push(`  waiting: ${x.id} waits on ${x.waitsOn.join(', ')}`);
  for (const x of r.inPr) L.push(`  in progress: ${x.id} (pull request ${x.prs.map((n) => `#${n}`).join(', ')})`);
  for (const x of r.inWorktree ?? []) L.push(`  in progress: ${x.id} (worktree ${x.branch}, no pull request yet)`);
  if (r.justMerged?.length) L.push(`  left out: ${r.justMerged.join(', ')} (just merged; ${r.justMerged.length === 1 ? 'its tick is' : 'their ticks are'} not in this checkout yet, so ${r.justMerged.length === 1 ? 'it counts' : 'they count'} as done here)`);
  for (const x of r.justStarted ?? []) {
    L.push(x.worktree
      ? `  in progress: ${x.id} (its helper is in worktree ${x.worktree}, started ${x.agoMin} min ago, nothing changed yet; offered again once that folder is gone)`
      : `  in progress: ${x.id} (helper started ${x.agoMin} min ago and has not said where it works yet; offered again ${x.leftMin} min from now if it still has not)`);
  }
  if (r.running?.leftover?.length) L.push(`  leftover copies (landed, nothing unsaved): ${r.running.leftover.map((x) => `${x.branch} (#${x.number} merged)`).join(', ')}`);
  L.push('');

  L.push('READY TO MERGE');
  if (gh) L.push(`  ${gh}`);
  else {
    if (r.merge.length) r.merge.forEach((x, i) => L.push(`  ${i + 1}. #${x.number} ${x.title}${x.tick ? ' (roadmap tick: merge-pr.mjs --tick, no review needed)' : ''}`));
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

/**
 * The record line for one report, or null when the repository is not known. It feeds O9's "ready work left idle":
 * top, the top-ranked ready row; start, what the "how to run" line told the front door to start now; inProgress, the
 * rows helper worktrees are building with no pull request yet (a row being built is started, not idle).
 */
export function topRecordLine(report, now) {
  if (!report.repo) return null;
  const inProgress = [...new Set([...(report.inWorktree ?? []).map((x) => x.id), ...(report.justStarted ?? []).map((x) => x.id), ...(report.running?.worktrees ?? []).flatMap((w) => w.rows ?? [])])];
  return JSON.stringify({ at: now.toISOString(), repo: report.repo, top: report.start[0]?.id ?? null, start: report.plan?.start ?? [], inProgress, prsKnown: report.prsKnown === true });
}

/** Adds one line to the record file, making its folder when needed. */
export const appendLine = (file, line) => { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${line}\n`); };

/**
 * recordFile: where the top-card line goes (the command line passes topRecordFile(home); tests and other callers pass
 * none, so nothing is written). os: node's os module, read for the machine's load (the command line passes it; tests
 * and other callers pass none or their own, so a busy test machine prints no warning).
 */
export async function main(argv = process.argv.slice(2), { io, fs = realFs, print = (l) => console.log(l), warn = (l) => console.error(l), stuckFile = stuckFileOf(homedir()), recordFile = null, append = appendLine, os = null, startedFile = null } = {}) {
  const o = parseArgs(argv, USAGE, { switches: ['--allow-no-checks'], values: ['--merged'] });
  if (o.error) { print(o.error); return 1; }
  if (!fs.isDir(o.root)) { print(`ready: ${o.root} is not a folder\n${USAGE}`); return 1; }
  if (!io) io = realIo(GH_GIT);
  const report = await ready({ root: o.root, io, fs, allowNoChecks: o.switches['--allow-no-checks'] === true, stuckFile, load: os ? machineLoad(os) : null, merged: mergedIds(o.values['--merged']), startedFile });
  if (o.json) print(JSON.stringify(report, null, 2));
  else render(report).forEach((l) => print(l));
  const line = recordFile ? topRecordLine(report, io.now()) : null;
  if (line) try { append(recordFile, line); } catch (e) { warn(`ready: the day's record line could not be written to ${recordFile} (${reason(e)})`); }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2), { recordFile: process.env[NO_RECORD_ENV] === '1' ? null : topRecordFile(homedir()), os: nodeOs, startedFile: startedFileOf(homedir()) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`ready: ${e.message}`); process.exitCode = 1; });
}
