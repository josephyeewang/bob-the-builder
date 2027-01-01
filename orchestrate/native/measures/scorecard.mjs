#!/usr/bin/env node
// The monthly scorecard (design v4 §1.5; targets P5.5 and P6.4): one page per repository and month with the measures
// that can be counted today, each with how it is counted, and the ones that can't be counted yet marked "not counted:
// needs <X>", never guessed. It reads GitHub, the repository's git history, its audit-ledger.json and the weekly
// lessons lists in ~/.bob/lessons, the review findings file ~/.bob/review/findings.jsonl when present (every
// finished review writes it), the owner's local chat records (counts only, touches.mjs), the saved weekly touch counts, and the
// comments under the owner's GitHub name (shown as not counted, with why); it posts nothing. With --save it keeps the page as
// ~/.bob/measures/scorecard-<YYYY-MM>-full.md or scorecard-<YYYY-Www>-light.md (named by the window) (its numbers beside it as .json) and the week counts as
// touches-<YYYY-Www>.json; every page shows the change against the last saved page of the same kind (saved.mjs).
//
//   node orchestrate/native/measures/scorecard.mjs [--dir <repo folder>] [--repo owner/repo] [--month YYYY-MM|current]
//        [--ledger <audit-ledger.json>] [--lessons <folder>] [--findings <findings.jsonl>] [--save]
//   node orchestrate/native/measures/scorecard.mjs --light [--week YYYY-Www] [same options, no --month]
//
// Full (the default): one month, by default the last full calendar month (this Mac's time zone); the current month
// reads "to date". --light: one ISO week (Monday to Sunday), by default the last whole week, without the merged pull
// request reads (no rework rate, no merge wait): the cheap weekly run.
//
// The measures (each one's heuristic is printed with it):
//   Rework rate        merged pull requests that are rework, as a share of the month's merges. Rework (the owner's
//                      choice, D-047): the title or the description says fix, revert or undo (any form of the word)
//                      AND the pull request changed a file that another pull request merged in the 14 days before it
//                      also changed. Files that a quarter or more of the month's merges changed (at least 4 of them),
//                      like a changelog, are bookkeeping and left out of the file test; they are listed. The title
//                      alone, the words alone, and the words or a shared file are printed below it as other readings.
//   Repeats            the same kind of Material finding within 30 days. From the review findings
//                      file ~/.bob/review/findings.jsonl (one line per finding: repo, pr, sha, date, severity, kind,
//                      reviewer), which every finished review writes; used when present. From it: a kind of Material finding seen on
//                      one pull request and again on another within 30 days, the later in the window. Without it (or
//                      with nothing in it for this repository), from audit-ledger.json: a Tier-1 entry with
//                      Material findings whose class of work had another such entry in the 30 days before it (the ledger
//                      records Material counts by class of work, not each finding's kind, so this is a coarse stand-in).
//                      From the lessons lists (every list, even one made after the month, since occasions carry their
//                      own dates): a repeated-problem class with two separate occasions 30 days apart or less, the later
//                      one in the month.
//   Merge wait from opened  from opened (draft time included) to merged, median and longest, over the month's merges.
//   Keeps going (O9)   maximizer.mjs's five lines: merge wait from ready (checks green and a bob/review pass on the
//                      final head) to merged, over 30 minutes unless a named reason excuses it; duplicate builds (a row
//                      named by two or more pull requests opened in the window in any state, merged in it, or open;
//                      copies closed unmerged are named); go to live (the go date in a done row's trigger to the merge
//                      that ticked it, in whole days); top card taken (per day, from ready.mjs's dated record: every top row
//                      the list said to start was started that day and nothing was started off the list; days with
//                      no record say so, and a day no look read GitHub is not judged); ready work left idle (every row on
//                      ready.mjs's recorded start list that nothing started by the day's end and that was not done,
//                      as row-days, with no ceiling). More work open at once is never counted as a fault.
//   Lessons made into checks  of every repeated-problem class in the lessons lists made by the month's end, the share
//                      that has a check: the list confirmed an existing check, or a fix commit in --dir names the class
//                      on a Class: line closed at rung 2 or higher (a check, a fresh review or the mistake made
//                      impossible). Lines ticked in the lists are counted beside it.
//   Touches            how often the owner stepped in (touches.mjs), built day by day: a day a weekly save covers
//                      (touches-<week>.json) is read from it, any other day from the chat records while they still hold
//                      it (Claude Code deletes records after 30 days by default); a day neither holds is named, and the
//                      touch numbers and their trend are marked incomplete. Per ISO week: messages typed, pastes, tabs
//                      typed in per day and messages outside the day's busiest tab (a heuristic, named on the page). A
//                      week with more than 10 messages outside the front door says "consider fewer, larger cards".
//                      The owner's own GitHub comments are not counted: Bob's tools post under his name (left out by
//                      BOB_COMMENT_MARKERS) and so do AI tabs, by hand, with no marker; the page lists them under "Not
//                      counted yet" with the window's raw figures.
//   Learning           (objective O10; learning.mjs, which says how each is counted) stale rules proposed for removal
//                      (prune-rules.mjs, full run only), the share of repeated Material finding kinds that reached a
//                      lessons list within 7 days, rules added against checks added, and merged changes to the AI's
//                      own instructions with no yes from the owner (full run only), each named.
//   One Door           (objective O7; touches.mjs, ONE_DOOR_HOW says how each is counted) per ISO week, from the same
//                      days: pastes between tabs (an owner message repeating a block another tab's AI wrote in the 7
//                      days before, matched on fingerprints), "what do I paste?" asks (PASTE_ASKS), commands typed in
//                      an AI tab (a Terminal window can't be seen) and, as their visible proxy, AI messages asking the
//                      owner to run something (RUN_ASKS); target 0 of each. Days saved before these counts existed are
//                      named, not read as 0, and the trend then says the counts are not comparable.
//   Minimizer          (objective O11; usage.mjs, which says how each is counted) per ISO week and for the window, from
//                      every project's local Claude Code and Codex chat records, usage fields only: the share of model
//                      calls with more than 300k tokens of conversation (overall, the owner's tabs, helpers), calls by
//                      model and effort against the model-per-job rule, workers past 300k without compaction, and runs
//                      whose usage can't be read (counted as failed attempts).
//
// Exit: 0 = printed, every source read · 1 = printed, but a source failed or was read in part (it says which) ·
//       2 = cannot run.

import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { json } from '../../ao/gate/github.mjs';
import { outDir } from '../lessons/config.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { fixCommits, logArgs } from '../lessons/fix-commits.mjs';
import { REPEAT_DAYS, addDays, dayStart, DAY_MS, duration, localDay, median, parseOptions, percent, repoOf, SEARCH_CAP, searchAll } from './common.mjs';
import { tickedClasses } from '../lessons/ticks.mjs';
import { oneDoorLines } from './touches.mjs';
import { CHAT_KEEP_DAYS, countTouches, fromDays, githubComments, HEURISTIC, isoWeek, liveHolds, measuresDir, mondayOf, projectOf, readWeek, saveWeeks, summary, weekly, weekStart } from './touches.mjs';
import { findingRepeats, findingsCover, findingsFile, readFindings } from './findings.mjs';
import { readSaved, savedBase, saveScorecard, trendLines, windowKey } from './saved.mjs';
import { countUsage, usageKept, usageMeasures, usageSection } from './usage.mjs';
import { duplicateBuilds, goToLive, idleReady, mergeWaitFromReady, OVER_MS, readTopRecords, tickingMerge, topCardTaken } from './maximizer.mjs';
import { loadRows } from '../next/ready.mjs';
import { realFs, topRecordFile } from '../next/common.mjs';
import { isInstructionFile, learningKept, lessonsCaught, renderLearning, rulesVsChecks, selfEdits, snapshotAt } from './learning.mjs';
import { NO_RULE_FILE, pruneList } from './prune-rules.mjs';
import { ownerLogin } from '../review/pr.mjs';

export const USAGE = 'usage: scorecard.mjs [--dir <repo folder>] [--repo owner/repo] [--month YYYY-MM|current | --light [--week YYYY-Www]] [--ledger <audit-ledger.json>] [--lessons <folder>] [--findings <findings.jsonl>] [--save]';
/** More messages than this outside the front door in one week, and the page suggests fewer, larger cards (R-LS-1). */
export const LARGER_CARDS_OVER = 10;
export const REWORK_DAYS = 14;
export { REPEAT_DAYS }; // its one definition is common.mjs, which findings.mjs reads too
export const BOOKKEEPING_SHARE = 0.25;
export const BOOKKEEPING_MIN = 4;
export const GH_FILES_CAP = 100;
export const REWORK_WORDS = /\b(?:(?:bug|hot)?fix(?:e[sd]|ing)?|revert(?:s|ed|ing)?|undo(?:es|ne|ing)?|undid)\b/i;
const SPEC = { dir: 'one', repo: 'one', month: 'one', week: 'one', ledger: 'one', lessons: 'one', findings: 'one' };
const FLAGS = ['--save', '--light'];

export const NOT_COUNTED = Object.freeze([
  ['Pushes acted on', "each push to the owner tagged decision, flag or information, and a record of whether he acted on it; pushes aren't tagged or logged yet"],
  ['Allowance per finished card', "usage per card; only the account's 5-hour and weekly percentages are saved"],
]);
/** Why the owner's own GitHub comments are not a touch count yet (shown with the window's raw figures). */
export const GITHUB_COMMENTS_NEED = "a way to tell the comments the owner typed from those AI tabs write under his GitHub name: Bob's tools mark theirs and are left out, but a tab writing a comment by hand (fix notes, \"landed through…\", fresh reviews) carries no marker, and nearly every remaining comment is one of those";

/** The month to report: { from, to (exclusive), label, toDate }. `month` is 'YYYY-MM' or undefined (last full month). */
export function monthWindow(month, now) {
  let y;
  let m;
  if (month === 'current') month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  if (month === undefined) { y = now.getFullYear(); m = now.getMonth() - 1; if (m < 0) { m = 11; y -= 1; } } else {
    const r = /^(\d{4})-(\d{2})$/.exec(month);
    if (!r || Number(r[2]) < 1 || Number(r[2]) > 12) throw new Error(`--month needs a month like 2026-11 or current, not ${JSON.stringify(String(month).slice(0, 20))}`);
    y = Number(r[1]); m = Number(r[2]) - 1;
  }
  const from = new Date(y, m, 1);
  const end = new Date(y, m + 1, 1);
  if (from > now) throw new Error(`${month} has not started yet`);
  const toDate = end > now;
  const name = from.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  return { from, to: toDate ? now : end, label: toDate ? `${name}, to date (${localDay(now)})` : name, toDate, unit: 'month' };
}

/** The ISO week to report (a light run): { from (Monday), to (exclusive), label, toDate, unit }. `week` is 'YYYY-Www',
 *  or undefined for the last whole week before now. */
export function weekWindow(week, now) {
  let from;
  if (week === undefined) from = addDays(weekStart(now), -7);
  else {
    const r = /^(\d{4})-W(\d{2})$/.exec(String(week));
    if (!r || Number(r[2]) < 1 || Number(r[2]) > 53) throw new Error(`--week needs an ISO week like 2026-W50, not ${JSON.stringify(String(week).slice(0, 20))}`);
    from = addDays(weekStart(new Date(Number(r[1]), 0, 4)), 7 * (Number(r[2]) - 1));
    if (isoWeek(from) !== week) throw new Error(`${week} is not a week of ${r[1]}`);
  }
  if (from > now) throw new Error(`${week} has not started yet`);
  const end = addDays(from, 7);
  const toDate = end > now;
  const label = `week ${isoWeek(from)} (${localDay(from)} to ${localDay(addDays(end, -1))})${toDate ? `, to date (${localDay(now)})` : ''}`;
  return { from, to: toDate ? now : end, label, toDate, unit: 'week' };
}

// ---------- rework rate ----------

// A stored time is read through the one reader (build-rule I4): unreadable, or after the window's end plus a day (the
// search reads a day past the end for time zones), is null and the pull request is left out.
const readTime = (value, to) => pastTime(value, to.getTime() + DAY_MS);

/**
 * prs: [{ number, title, body, mergedAt (ISO), files: [path] }], any order, including the 14 days before the month.
 * → { merges, rework: [{ number, reasons: { title, body, overlap: { with, file } | null } }], bookkeeping: [path],
 *     byReason: { title, bodyOnly, overlapOnly }, readings: { title, words, file, wordsAndFile } }
 * readings are narrower counts printed beside the rate: the title alone; the title or description; and the words AND a
 * shared file (closest to the design's "merges that fix or undo work shipped in the last 14 days").
 */
export function rework(prs, { from, to, days = REWORK_DAYS }) {
  const t = (p) => readTime(p.mergedAt, to);
  const all = prs.filter((p) => t(p) !== null).sort((a, b) => t(a) - t(b) || a.number - b.number);
  const month = all.filter((p) => t(p) >= from.getTime() && t(p) < to.getTime());
  const touched = new Map();
  for (const p of month) for (const f of new Set(p.files)) touched.set(f, (touched.get(f) ?? 0) + 1);
  const bookkeeping = [...touched].filter(([, n]) => n >= BOOKKEEPING_MIN && n >= BOOKKEEPING_SHARE * month.length).map(([f]) => f).sort();
  const skip = new Set(bookkeeping);
  const out = [];
  const byReason = { title: 0, bodyOnly: 0, overlapOnly: 0 };
  const readings = { title: 0, words: 0, file: 0, wordsAndFile: 0 };
  for (const p of month) {
    const title = REWORK_WORDS.test(p.title ?? '');
    const body = REWORK_WORDS.test(p.body ?? '');
    let overlap = null;
    const mine = new Set(p.files.filter((f) => !skip.has(f)));
    const since = t(p) - days * DAY_MS;
    // The newest earlier merge that shares a file wins, so the evidence names the closest one.
    for (let i = all.indexOf(p) - 1; i >= 0 && !overlap; i -= 1) {
      const q = all[i];
      if (t(q) < since) break;
      if (t(q) === t(p)) continue;
      const f = q.files.find((x) => mine.has(x));
      if (f) overlap = { with: q.number, file: f };
    }
    if (title) readings.title += 1;
    if (title || body) readings.words += 1;
    if (overlap) readings.file += 1;
    if ((title || body) && overlap) readings.wordsAndFile += 1;
    if (title || body || overlap) {
      out.push({ number: p.number, reasons: { title, body, overlap } });
      if (title) byReason.title += 1; else if (body) byReason.bodyOnly += 1; else byReason.overlapOnly += 1;
    }
  }
  return { merges: month.length, rework: out, bookkeeping, byReason, readings };
}

// ---------- merge wait ----------

/** → { count, median (ms), longest: { number, ms } } or { count: 0 } */
export function mergeWait(prs, { from, to }) {
  const month = prs.map((p) => ({ p, m: readTime(p.mergedAt, to), c: readTime(p.createdAt, to) }))
    .filter(({ m, c }) => m !== null && c !== null && m >= from.getTime() && m < to.getTime());
  if (!month.length) return { count: 0 };
  const waits = month.map(({ p, m, c }) => ({ number: p.number, ms: m - c }));
  const longest = waits.reduce((a, b) => (b.ms > a.ms ? b : a));
  return { count: waits.length, median: median(waits.map((w) => w.ms)), longest };
}

// ---------- repeats ----------

/**
 * entries: the audit ledger's entries. A repeat: a Tier-1 entry in the month with material_found > 0 whose class of
 * work ('mixed' aside) had another Tier-1 entry with material_found > 0 in the 30 days before it (same day counts;
 * on the same day, only an entry listed earlier in the ledger). An entry whose class is 'mixed' (several kinds of
 * work in one entry) or not given can't be matched to one kind, so it is left out and counted in `leftOut`.
 * → { inMonth, withMaterial, leftOut, repeats: [{ entry, after }] }
 */
export function ledgerRepeats(entries, { from, to, days = REPEAT_DAYS }) {
  const ok = entries.map((e, i) => ({ e, i, day: String(e?.ran ?? '') })).filter(({ day }) => /^\d{4}-\d{2}-\d{2}$/.test(day));
  const inWin = (day) => { const d = dayStart(day); return d >= dayStart(localDay(from)) && d < to; };
  const material = ok.filter(({ e }) => e.tier === 1 && Number(e.material_found) > 0);
  const inMonth = ok.filter(({ day }) => inWin(day));
  const repeats = [];
  let leftOut = 0;
  for (const x of material.filter(({ day }) => inWin(day))) {
    if (!x.e.class_of_work || x.e.class_of_work === 'mixed') { leftOut += 1; continue; }
    const start = addDays(dayStart(x.day), -days);
    const before = material.filter((y) => y !== x && y.e.class_of_work === x.e.class_of_work && dayStart(y.day) >= start
      && (dayStart(y.day) < dayStart(x.day) || (y.day === x.day && y.i < x.i)));
    if (before.length) repeats.push({ entry: x.e, after: before[before.length - 1].e });
  }
  return { inMonth: inMonth.length, withMaterial: inMonth.filter(({ e }) => e.tier === 1 && Number(e.material_found) > 0).length, leftOut, repeats };
}

/**
 * bundles: the lessons lists' bundles ({ items, result: { groups } }). Each class's separate occasions, with the
 * earliest date seen for each, across every list. A class repeats in the month when two of its occasions are 30 days
 * apart or less and the later one falls in the month. → { classes, repeats: [{ class, first, second }] }
 */
export function lessonRepeats(bundles, { from, to, days = REPEAT_DAYS }) {
  const occ = new Map();
  for (const b of bundles) {
    const byId = new Map((b.items ?? []).map((i) => [i.id, i]));
    for (const g of b.result?.groups ?? []) {
      if (!occ.has(g.class)) occ.set(g.class, new Map());
      const m = occ.get(g.class);
      for (const id of g.evidence ?? []) {
        const it = byId.get(id);
        if (!it || !/^\d{4}-\d{2}-\d{2}$/.test(String(it.date))) continue;
        const k = it.occasion ?? it.pointer ?? id;
        if (!m.has(k) || it.date < m.get(k)) m.set(k, it.date);
      }
    }
  }
  const repeats = [];
  for (const [c, m] of occ) {
    const dates = [...m.values()].sort();
    for (let j = 1; j < dates.length; j += 1) {
      const later = dayStart(dates[j]);
      if (later < dayStart(localDay(from)) || later >= to) continue;
      const near = dates.slice(0, j).reverse().find((d) => later - dayStart(d) <= days * DAY_MS);
      if (near) { repeats.push({ class: c, first: near, second: dates[j] }); break; }
    }
  }
  return { classes: occ.size, repeats };
}

// ---------- lessons made into checks ----------

/** Lines ticked in a lessons list: the class names (the `class` at a ticked line's end). One reader: lessons/ticks.mjs. */
export { tickedClasses };

/**
 * lists: [{ day, bundle, md }] made by the month's end; fixes: fixCommits() of the repository. → { classes: [{ class,
 * check: 'existing' | 'fix commit <sha> rung N' | null, ticked }] }
 */
export function lessonsIntoChecks(lists, fixes) {
  const byClass = new Map();
  for (const { bundle, md } of lists) {
    const ticked = tickedClasses(md ?? '');
    for (const g of bundle.result?.groups ?? []) {
      const c = byClass.get(g.class) ?? { class: g.class, check: null, ticked: false };
      if (g.existing?.confirmed) c.check = c.check ?? `the list confirmed an existing check: ${g.existing.path}`;
      if (ticked.has(g.class)) c.ticked = true;
      byClass.set(g.class, c);
    }
  }
  for (const c of byClass.values()) {
    if (c.check) continue;
    const f = fixes.find((x) => x.rung !== null && x.rung >= 2 && x.classes.includes(c.class));
    if (f) c.check = `fix commit ${f.sha.slice(0, 9)} closed it at rung ${f.rung}`;
  }
  return { classes: [...byClass.values()] };
}

// ---------- reading ----------

/** Merged pull requests from `sinceDay` to `untilDay` (both included). → { prs, partial, capped: [number] } */
export async function mergedPrs(io, repo, sinceDay, untilDay) {
  const what = `list the merged pull requests of ${repo}`;
  const { list, partial } = await searchAll(async (range) => json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'merged', '--search', `merged:${range}`, '--limit', String(SEARCH_CAP), '--json', 'number,title,body,createdAt,mergedAt,files,headRefName,statusCheckRollup,comments,author']), what), sinceDay, untilDay);
  const prs = list.map((p) => ({ number: p.number, title: p.title ?? '', body: p.body ?? '', createdAt: p.createdAt, mergedAt: p.mergedAt, files: (p.files ?? []).map((f) => f.path).filter(Boolean), headRefName: p.headRefName ?? '', statusCheckRollup: p.statusCheckRollup ?? null, comments: (p.comments ?? []).map((c) => ({ body: String(c?.body ?? '') })), author: p.author?.login ?? null }));
  return { prs, partial, capped: prs.filter((p) => p.files.length >= GH_FILES_CAP).map((p) => p.number) };
}

/**
 * The pull requests opened from `sinceDay` to `untilDay` in any state, and every open one: what "duplicate builds" and
 * "top card taken" read, and when each was open for the cap measures. → { prs: [{ number, body, createdAt, mergedAt,
 * closedAt, state, headRefName }], partial }
 */
export async function openedPrs(io, repo, sinceDay, untilDay) {
  const fields = 'number,body,createdAt,mergedAt,closedAt,state,headRefName';
  const { list, partial } = await searchAll(async (range) => json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'all', '--search', `created:${range}`, '--limit', String(SEARCH_CAP), '--json', fields]), `list the pull requests opened in ${repo}`), sinceDay, untilDay);
  const open = json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', String(SEARCH_CAP), '--json', fields]), `list the open pull requests of ${repo}`);
  if (!Array.isArray(open)) throw new Error(`list the open pull requests of ${repo}: the answer was not a list`);
  const by = new Map();
  for (const p of [...list, ...open]) if (Number.isInteger(p?.number)) by.set(p.number, { number: p.number, body: p.body ?? '', createdAt: p.createdAt, mergedAt: p.mergedAt ?? null, closedAt: p.closedAt ?? null, state: String(p.state ?? ''), headRefName: p.headRefName ?? '' });
  return { prs: [...by.values()], partial: partial || open.length >= SEARCH_CAP };
}

/** The lessons lists in a folder: every <YYYY-MM-DD>.bundle.json (with its .md when there), up to `untilDay`. */
export function readLessons(folder, untilDay, readDir = (d) => readdirSync(d), readFile = (f) => readFileSync(f, 'utf8')) {
  let names;
  try { names = readDir(folder); } catch (e) { if (e?.code === 'ENOENT') return { lists: [], missing: true }; throw e; }
  const lists = [];
  for (const n of names.filter((x) => /^\d{4}-\d{2}-\d{2}\.bundle\.json$/.test(x)).sort()) {
    const day = n.slice(0, 10);
    if (day > untilDay) continue;
    const bundle = JSON.parse(readFile(join(folder, n)));
    let md = '';
    try { md = readFile(join(folder, `${day}.md`)); } catch { /* the list itself is optional here */ }
    lists.push({ day, bundle, md });
  }
  return { lists, missing: false };
}

// ---------- the page ----------

const clip = (t, n = 60) => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };

const prList = (xs, n = 8) => `${xs.slice(0, n).join(', ')}${xs.length > n ? ` and ${xs.length - n} more` : ''}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * O9 "Keeps going" (the Maximizer, maximizer.mjs): five lines, each with how it is counted. keep: { wait, dups, live,
 * top, idle } as run() counted them, each null when its source could not be read (then `why` says which). More work
 * running at once is never a fault here: there is no fixed count of helpers (the owner, 1 Jan 2027).
 */
export function renderKeepsGoing({ keep, light = false, unit = 'month' }) {
  const out = ['## Keeps going (O9, the Maximizer)', ''];
  if (light) return [...out, 'Not counted in this light weekly run (it does not read the pull requests); the monthly scorecard counts it.', ''];
  if (!keep) return [...out, 'Not counted: the pull requests could not be read (see below).', ''];
  const { wait, dups, live, top, idle } = keep;
  const overWords = duration(OVER_MS);
  // A wait counted as over the line never prints as the line itself: 30 minutes 20 seconds is over, and rounded to
  // the minute it would read "30 minutes". Within a minute of the line it is shown to the second (rounded up).
  const waitWords = (ms) => {
    if (ms <= OVER_MS || duration(ms) !== overWords) return duration(ms);
    const sec = Math.ceil(ms / 1000);
    return `${Math.floor(sec / 60)} minutes ${sec % 60} seconds`;
  };

  out.push(`**Merge wait from ready:** `);
  if (!wait) out[out.length - 1] += `not counted: ${keep.waitWhy ?? 'the merged pull requests could not be read'}.`;
  else if (!wait.measured) out[out.length - 1] += `no merge in the ${unit} could be measured${wait.left.length ? ` (${wait.left.length} left out, below)` : ''}.`;
  else {
    out[out.length - 1] += `**${wait.over.length}** of ${wait.measured} merges waited more than ${overWords} after they were ready with no named reason${wait.over.length ? ` (${prList(wait.over.map((x) => `#${x.number} ${waitWords(x.ms)}`))})` : ''}. Median ${duration(wait.median)}, longest ${waitWords(wait.longest.ms)} (#${wait.longest.number}).`;
    if (wait.excused.length) out.push(`Excused, over ${overWords} for a named reason: ${wait.excused.map((x) => `#${x.number} ${waitWords(x.ms)} (${x.why})`).join('; ')}.`);
  }
  if (wait?.left.length) out.push(`Left out, not ready by this test: ${plural(wait.left.length, 'merge')} (${[...new Set(wait.left.map((x) => x.why))].map((w) => `${wait.left.filter((x) => x.why === w).length} ${w}`).join('; ')}): ${prList(wait.left.map((x) => `#${x.number}`), 12)}.`);
  if (wait?.missingAfter?.length) out.push(`Not an excuse, an after: id that names no row (counted above as a wait with no reason): ${wait.missingAfter.map((x) => `#${x.number} (${x.row} after ${x.after})`).join('; ')}.`);
  if (wait?.readyAfterMerge.length) out.push(`Ready only after the merge (a check finished later), counted as no wait: ${wait.readyAfterMerge.map((n) => `#${n}`).join(', ')}.`);
  out.push(`How it is counted: a pull request is ready when every check on its final head has ended well and a bob/review pass is on that head (a roadmap tick, branch bob/tick-…, merges on checks alone, so only its checks count); ready is when the last of them finished, as GitHub records it. The wait is from ready to merged. A wait over ${overWords} (the owner's number, set on 1 Jan 2027; before that the line was 4 hours, so counts from earlier runs are not comparable) is excused only by a named reason: the owner's yes recorded on the pull request (an ask-first change), or a row it names that is held (waiting on the owner, or parked) or waits on an after: row that was not done yet (an after: id that names no row is no reason, and is named). Rows are read as they stand when the scorecard runs, so a row held or parked later also excuses an earlier wait; the excused merges are listed so that can be checked. A merge with no bob/review pass, or with a check that did not end green, on its final head was never ready by this test, so it is left out and named.`, '');

  out.push(`**Duplicate builds:** `);
  if (!dups) out[out.length - 1] += `not counted: ${keep.prsWhy ?? 'the pull requests could not be read'}.`;
  else out[out.length - 1] += `**${dups.duplicates.length}** row${dups.duplicates.length === 1 ? '' : 's'} named by more than one pull request, of ${dups.considered} pull requests opened or merged in the ${unit}, or open${dups.duplicates.length ? ` (${dups.duplicates.map((d) => `${d.row}: ${d.prs.map((n) => `#${n}`).join(', ')}${d.closed.length ? `, of which ${d.closed.map((n) => `#${n}`).join(', ')} closed unmerged` : ''}`).join('; ')})` : ''}.`;
  out.push(`How it is counted: every pull request opened in the ${unit}, whatever state it ended in (merged, open, or closed without merging), every one merged in it, and every one still open, is read for its \`Row: R-…\` lines; a row named by two or more of them counts once. A copy closed unmerged still counts, since the card was started twice, and is named, so a deliberate replacement can be told apart; a follow-up that names the same row on purpose counts too. "Still open" means open when the scorecard runs, so a past ${unit}'s count can change if it is run again later.`, '');

  out.push(`**Go to live:** `);
  if (!live) out[out.length - 1] += `not counted: ${keep.liveWhy ?? 'the rows or the merged pull requests could not be read'}.`;
  else if (!live.done.length) out[out.length - 1] += `no row was done in the ${unit}${live.left.length ? ` with a go date (${live.left.length} left out, below)` : ''}.`;
  else {
    const days = (d) => (d === 0 ? 'the same day' : `${d} day${d === 1 ? '' : 's'}`);
    out[out.length - 1] += `median **${days(live.median)}** from the owner's go to the merge that ticked the row, longest ${days(live.longest.days)} (${live.longest.id}), over ${plural(live.done.length, 'row')} done in the ${unit}.`;
    out.push(`Rows: ${live.done.map((d) => `${d.id} (go ${d.goDay}, #${d.number}, ${days(d.days)})`).join('; ')}.`);
  }
  if (live?.left.length) out.push(`Left out: ${live.left.map((x) => `${x.id} (${x.why})`).join('; ')}.`);
  if (live?.noReceipt.length) out.push(`Done rows with no merge receipt, so when they were done is not recorded: ${live.noReceipt.join(', ')}.`);
  out.push(`How it is counted: a row is done in the ${unit} when its status is done and the last merge its receipts name ("merged owner/repo#N") merged in the ${unit}. The go is the first date its trigger names; the trigger records the day, not the time, so this counts whole days (the same day is 0). There is no reading to the hour: the row file's first commit is no stand-in for the go, because a row added inside its own pull request first reaches main in the squash merge itself.`, '');

  out.push(`**Top card taken:** `);
  if (!top) out[out.length - 1] += `not counted: ${keep.topWhy ?? 'the top-card record could not be read'}.`;
  else if (!top.recorded) out[out.length - 1] += `not recorded yet: no day in the ${unit} has a line in ${keep.topFile} (ready.mjs writes one each time it prints its list, from ${TOP_RECORD_SINCE}).`;
  else {
    out[out.length - 1] += `**${top.taken}** of ${plural(top.compared, 'day')} every top row the list said to start was started that day, and nothing was started off the list (${top.recorded} day${top.recorded === 1 ? '' : 's'} recorded of ${keep.days} in the ${unit}).`;
    const not = top.days.filter((d) => d.taken === false);
    if (not.length) out.push(`Not taken: ${not.map((d) => `${d.day} (${[d.tops.filter((t) => t.number === null).length ? `top row offered and not started: ${d.tops.filter((t) => t.number === null).map((t) => t.row).join(', ')}` : '', d.offList.length ? `started off the list: ${d.offList.map((x) => `${x.row} (#${x.number})`).join(', ')}` : ''].filter(Boolean).join('; ')})`).join('; ')}.`);
    const open = top.days.filter((d) => d.taken === null);
    const whyNot = { 'no-github': 'no look that day read GitHub, so a row already in a pull request may have been on top', 'no-start': 'its lines carry no start list (written before ready.mjs recorded it)', 'not-over': 'the day is not over', 'none-offered': 'no look put its top row on the start list (the list held it back, or nothing was ready), and nothing was started off the list' };
    if (open.length) out.push(`Not judged: ${open.map((d) => `${d.day} (${whyNot[d.unjudged] ?? d.unjudged})`).join('; ')}.`);
  }
  if (top?.bad) out.push(`${plural(top.bad, 'line')} of the record could not be read and ${top.bad === 1 ? 'was' : 'were'} left out.`);
  out.push(`How it is counted: ready.mjs adds a dated line to ${keep.topFile ?? 'its record file'} each time it prints its list (a look), with the row on top of READY TO START and the rows it said to start now. The day is judged whole, and the order pull requests open in does not matter. Every look of the day counts if it read GitHub. A look offers its top row when that row is on its own start list and had not already merged when the look was made. An offered top row is started when a pull request naming it opens between that look and the day's end. A pull request is off the list when it is the first to name a row that was not on the start list of the last look before it, while that list named other rows, and no pull request merged in between (after a merge, merge-pr.mjs prints a fresh list that writes no line, so the start is not judged against the older one). Taken: every top row offered that day was started and nothing was started off the list. Not taken: an offered top row was not started by the day's end (one offered late and started after midnight counts here), or something was started off the list. Not judged: no look offered its top row, because the list held it back for whatever reason (no files list, a file shared with running work) or nothing was ready, and nothing was started off the list; no look read GitHub; the day is not over. So starting what the list says to start, in any order, never counts as not taken. Not seen: a helper that started a row that day in a worktree but opened its pull request on a later day. Days with no line are not recorded, not guessed.`, '');

  out.push(`**Ready work left idle:** `);
  if (!idle) out[out.length - 1] += `not counted: ${keep.topWhy ?? keep.prsWhy ?? keep.idleWhy ?? 'the top-card record or the pull requests could not be read'}.`;
  else if (!idle.recorded) out[out.length - 1] += `not recorded yet: no day in the ${unit} has a line in ${keep.topFile}.`;
  else {
    out[out.length - 1] += `**${idle.idleRowDays}** row-day${idle.idleRowDays === 1 ? '' : 's'} a row ready.mjs said to start was not started by the day's end, on ${plural(idle.daysWithIdle, 'day')} of ${idle.judged} judged (${idle.recorded} recorded of ${keep.days} in the ${unit}).`;
    const shown = idle.days.filter((d) => d.idle.length);
    if (shown.length) out.push(`Days: ${shown.map((d) => `${d.day} ${d.idle.join(', ')} (of start: ${d.start.join(', ')})`).join('; ')}.`);
    const why = { 'no-start': 'its last look was recorded before ready.mjs wrote what to start', 'no-github': 'its last look was made without reading GitHub', 'not-over': 'the day is not over' };
    for (const [k, words] of Object.entries(why)) {
      const ds = idle.days.filter((d) => d.unjudged === k);
      if (ds.length) out.push(`Not judged, ${words}: ${ds.map((d) => d.day).join(', ')}.`);
    }
    if (idle.unplaced?.length) out.push(`Not seen as a start, no readable opening or closing time: ${prList(idle.unplaced.map((n) => `#${n}`), 12)}.`);
  }
  out.push(`How it is counted: for each day, the last line ready.mjs added to ${keep.topFile ?? 'its record file'} is that day's final look, and its start list is what the "how to run" line told the front door to start now: every ready row it could show shares no file with running work or with the others, with no fixed count of helpers (before 1 Jan 2027 the list stopped at 3 per project, so earlier days could count at most 3). A row it said to wait on (beside running work whose files are not known, or a row with no files list while anything else runs or starts) is never on that list, so it never counts. Every row on the list counts as idle when no pull request opened from that look to the day's end names it and its roadmap tick had not merged by then; there is no ceiling, so six rows listed and none started is six. Not judged, never guessed: a day whose last line has no start list (lines before ready.mjs recorded it), one made without reading GitHub, and today until it is over. Not seen: days with no ready.mjs run; the hours between runs; a helper that started the row that day in a worktree but opened its pull request on a later day (it counts as idle).`, '');
  return out;
}

/** The first day the top-card record exists (the record began with this change). */
export const TOP_RECORD_SINCE = '17 Dec 2026';

export function render({ repo, win, rw, wait, ledger, lessons, intoChecks, notes, light = false, found = null, touches = null, trend = null, keep = null, usage = null, learning = null, now = new Date() }) {
  const unit = win.unit ?? 'month';
  const out = [`# Scorecard: ${repo}, ${win.label}${light ? ' (light weekly run)' : ''}`, ''];
  out.push(`From ${localDay(win.from)} to ${localDay(new Date(win.to.getTime() - (win.toDate ? 0 : 1)))}. Each measure says how it is counted.`, '');

  out.push('## Rework rate', '');
  if (light) out.push('Not counted in this light weekly run (it does not read the merged pull requests); the monthly scorecard counts it.');
  else if (!rw) out.push('Not counted: the merged pull requests could not be read (see below).');
  else if (!rw.merges) out.push('No pull requests were merged in the month.');
  else {
    const rd = rw.readings;
    out.push(`**${percent(rd.wordsAndFile, rw.merges)}** (${rd.wordsAndFile} of ${rw.merges} merges).`, '');
    const how = `How it is counted: a merged pull request is rework when its title or description says fix, revert or undo (any form of the word) AND it changed a file that another pull request merged in the ${REWORK_DAYS} days before it also changed.`;
    if (!rd.words) out.push(`${how} No merge this month mentions a fix, revert or undo, so nothing counts.`);
    else out.push(`${how} The file test removed ${rd.words - rd.wordsAndFile} of the ${rd.words} pull requests that say it; ${percent(rd.file, rw.merges)} of all merges share a file with a recent merge.${rd.words - rd.wordsAndFile <= 0.1 * rd.words ? ' So in practice the words decide it: read it as "the title or description mentions fix, revert or undo", which includes a description that mentions a fix in passing; it is not proof that recent work was redone.' : ' A description that mentions a fix in passing still counts, so it is not proof that recent work was redone.'}`);
    out.push(`Other readings, for the trend: the title alone ${percent(rd.title, rw.merges)} (${rd.title}) · the title or description, with no file test, ${percent(rd.words, rw.merges)} (${rd.words}) · either the words or a shared file ${percent(rw.rework.length, rw.merges)} (${rw.rework.length}; in a busy repository most pull requests share a file with a recent merge, so this one runs near 100%).`);
    out.push(rw.bookkeeping.length ? `Left out of the file test as bookkeeping (changed by a quarter or more of the month's merges, and at least ${BOOKKEEPING_MIN}): ${rw.bookkeeping.join(', ')}.` : `No file was changed by a quarter or more of the month's merges, so none was left out as bookkeeping.`);
    const ex = rw.rework.filter((r) => (r.reasons.title || r.reasons.body) && r.reasons.overlap).slice(-5)
      .map((r) => `#${r.number} (says it in the ${r.reasons.title ? 'title' : 'description'}; shares ${r.reasons.overlap.file} with #${r.reasons.overlap.with})`);
    if (ex.length) out.push(`Latest examples: ${ex.join(', ')}.`);
  }
  out.push('');

  out.push(`## Repeats: the same kind of Material finding within ${REPEAT_DAYS} days`, '');
  const cover = found && !found.missing ? findingsCover(found.result, win) : { use: false, firstDay: null };
  const useLedger = !cover.use;
  if (found && !found.missing && !useLedger) {
    const r = found.result;
    out.push(`Source used: the review findings file ${found.file}.`);
    out.push(`Review findings: **${r.repeats.length}** kind${r.repeats.length === 1 ? '' : 's'} of Material finding came back within ${REPEAT_DAYS} days in the ${unit} (${r.inMonth} Material finding${r.inMonth === 1 ? '' : 's'} for ${repo} in the ${unit}; ${r.kinds} kind${r.kinds === 1 ? '' : 's'} seen in all).${r.repeats.map((x) => ` \`${x.kind}\`: #${x.first.pr} on ${x.first.day}, then #${x.second.pr} on ${x.second.day}.`).join('')}`);
    out.push(`How it is counted: grouped by each finding's kind; one finding is one occasion, however many rounds or pull requests restate it as not resolved, and a kind counts when a different finding of it, on another pull request, comes within ${REPEAT_DAYS} days of an earlier one, the later in the ${unit}. The Material count is the distinct findings.${found.bad ? ` ${found.bad} line${found.bad === 1 ? '' : 's'} of the file could not be read and ${found.bad === 1 ? 'was' : 'were'} left out.` : ''}`);
  }
  if (useLedger) {
    const why = !found || found.missing ? `the review findings file (${found?.file ?? 'none named'}) is not there yet; every finished review writes it, and it is used when present`
      : cover.firstDay ? `the review's findings record for ${repo} starts on ${cover.firstDay} (${found.file}), and a repeat in this ${unit} looks back ${REPEAT_DAYS} days, to ${cover.needed}; earlier days come from the audit ledger, so the whole ${unit} is counted from it`
        : `the review findings file ${found.file} holds nothing for ${repo}`;
    out.push(`Source used: the audit ledger, because ${why}.`);
  }
  if (!useLedger) { /* the findings file is the measure; the ledger's coarse stand-in is not shown */ } else if (ledger.missing) out.push(`Audit ledger: not counted: needs an audit-ledger.json (${ledger.missing}).`);
  else {
    const r = ledger.result;
    out.push(`Audit ledger: **${r.repeats.length}** repeat${r.repeats.length === 1 ? '' : 's'} (${r.inMonth} entr${r.inMonth === 1 ? 'y' : 'ies'} in the ${unit}, ${r.withMaterial} Tier-1 with Material findings).${r.repeats.map((x) => ` Class of work "${x.entry.class_of_work}": ${x.entry.ran} ("${clip(x.entry.audit)}") after ${x.after.ran} ("${clip(x.after.audit)}").`).join('')}`);
    out.push('The ledger records Material counts by class of work, not each finding\'s kind, so this groups by class of work: a coarse stand-in. Counting it by kind needs each Material finding\'s kind written in the ledger.');
    if (r.leftOut) out.push(`Left out: ${r.leftOut} Tier-1 entr${r.leftOut === 1 ? 'y' : 'ies'} with Material findings in the ${unit} whose class of work is "mixed" or not given. A mixed entry covers several kinds of work, so it can't be matched to one kind.`);
  }
  if (lessons.missing) out.push(`Lessons lists: not counted: needs a weekly lessons list (none in ${lessons.missing}; run lessons/lessons.mjs).`);
  else {
    const r = lessons.result;
    out.push(`Lessons lists: **${r.repeats.length}** class${r.repeats.length === 1 ? '' : 'es'} came back within ${REPEAT_DAYS} days in the ${unit}, of ${r.classes} repeated-problem class${r.classes === 1 ? '' : 'es'} in ${lessons.count} list${lessons.count === 1 ? '' : 's'}.${r.repeats.map((x) => ` \`${x.class}\`: ${x.first}, then ${x.second}.`).join('')}`);
    out.push('These are repeated problems of every kind the lessons list gathers (corrections, review findings, fix commits), not only Material findings. Each occasion is dated as the list dates it (a memory note by the day its file last changed).');
  }
  out.push('');

  out.push('## Merge wait from opened', '');
  if (light) out.push('Not counted in this light weekly run (it does not read the merged pull requests); the monthly scorecard counts it.');
  else if (!wait) out.push('Not counted: the merged pull requests could not be read (see below).');
  else if (!wait.count) out.push('No pull requests were merged in the month.');
  else out.push(`Median **${duration(wait.median)}**, longest **${duration(wait.longest.ms)}** (#${wait.longest.number}), over ${wait.count} merges. Measured from opened (draft time included) to merged.`);
  out.push('');

  out.push(...renderKeepsGoing({ keep, light, unit }));

  out.push('## Lessons made into checks', '');
  if (lessons.missing || !intoChecks) out.push(`Not counted: needs a weekly lessons list made by the ${unit}'s end (${lessons.missing ? `none in ${lessons.missing}` : 'the lists there were all made after it'}).`);
  else if (!intoChecks.classes.length) out.push(`Not counted: the ${lessons.count} lessons list${lessons.count === 1 ? '' : 's'} made by the ${unit}'s end hold no repeated problem yet.`);
  else {
    const made = intoChecks.classes.filter((c) => c.check);
    const ticked = intoChecks.classes.filter((c) => c.ticked).length;
    out.push(`**${percent(made.length, intoChecks.classes.length)}** (${made.length} of ${intoChecks.classes.length} repeated-problem classes in the lists made by the ${unit}'s end). Ticked by the owner: ${ticked}.`);
    out.push(`How it is counted: a class has a check when the list confirmed an existing one, or a fix commit names it on a Class: line closed at rung 2 or higher.${intoChecks.fixesNote ?? ''}`);
    for (const c of intoChecks.classes) out.push(`- \`${c.class}\`: ${c.check ?? 'no check yet'}${c.ticked ? ' (ticked)' : ''}`);
  }
  out.push('');

  // Learning (O10): learning.mjs counts and renders it.
  if (learning) out.push(...renderLearning({ ...learning, light, unit }));

  out.push('## Touches: how often the owner stepped in', '');
  if (!touches) out.push('Not counted: the chat records could not be read (see below).');
  else {
    const t = touches.total;
    const cv = touches.coverage;
    out.push(`Days counted: ${cv.days - cv.missing.length} of ${cv.days} (${cv.fromSaved} from saved weekly counts, ${cv.fromLive} from chat records).`);
    if (cv.missing.length) out.push(`**Incomplete:** ${cv.missing.length} day${cv.missing.length === 1 ? '' : 's'} (${dayRanges(cv.missing)}) ${cv.missing.length === 1 ? 'has' : 'have'} no saved weekly count and ${cv.missing.length === 1 ? 'is' : 'are'} older than the ${CHAT_KEEP_DAYS} days Claude Code keeps chat records, so ${cv.missing.length === 1 ? 'it is' : 'they are'} left out. The numbers below and their trend are incomplete. The weekly job saves each week's counts so this does not happen.`);
    out.push('');
    out.push(`**${t.messages}** message${t.messages === 1 ? '' : 's'} typed by the owner in this project over ${t.activeDays} active day${t.activeDays === 1 ? '' : 's'} (${t.perActiveDay} a day), **${t.outside}** of them outside the front door, and ${t.pastes} paste${t.pastes === 1 ? '' : 's'}.`);
    out.push('', '| Week | Messages | Pastes | Tabs typed in per day (mean, most) | Outside the front door |', '|---|---|---|---|---|');
    for (const w of touches.weeks) out.push(`| ${w.week}${w.unfinished ? ' (not over)' : w.partial ? ' (part)' : ''}${w.missing ? ` (${w.missing} day${w.missing === 1 ? '' : 's'} missing)` : ''} | ${w.messages} | ${w.pastes} | ${w.tabsPerDayMean}, ${w.tabsPerDayMost} | ${w.outside} |`);
    const busy = touches.weeks.filter((w) => w.outside > LARGER_CARDS_OVER);
    if (busy.length) out.push('', `**Consider fewer, larger cards:** ${busy.map((w) => `${w.week} had ${w.outside} messages outside the front door`).join('; ')} (more than ${LARGER_CARDS_OVER} in a week). Larger cards mean fewer tabs to step into.`);
    out.push('', `How it is counted: messages the owner typed in Claude Code tabs whose folder is ${touches.project} (or one of its worktrees), and in Codex sessions run there; tool results, system and hook text, compaction summaries, messages from other sessions or agents, and pasted blocks are left out; pastes are counted on their own. Weeks are ISO weeks (Monday to Sunday); a week the ${unit} covers only in part is marked "(part)" ("(not over)" while it runs) and counts only its days inside the ${unit}. ${HEURISTIC[0].toUpperCase()}${HEURISTIC.slice(1)}. Only counts are read out; no message text.`);
  }
  out.push('');
  out.push(...oneDoorLines(touches, unit));

  // The minimizer (O11): model calls, conversation size and model per job, from usage.mjs.
  if (usage) out.push(...usageSection({ m: usage.measures, win, now, unreadable: usage.unreadable, unit }));

  if (trend) {
    out.push(`## Change since the last ${light ? 'light weekly' : 'full monthly'} scorecard`, '');
    out.push(`Saved pages are named by the ${unit} they cover (scorecard-${windowKey(win, light)}-${light ? 'light' : 'full'}); saving this ${unit} again replaces its earlier page.`, '');
    if (!trend.prev) out.push(`No earlier saved ${light ? 'light weekly' : 'full monthly'} scorecard of this repository covering a whole ${unit} before this one, so there is no trend yet. A ${light ? 'weekly' : 'monthly'} page is compared only with an earlier ${light ? 'weekly' : 'monthly'} page.`);
    else {
      out.push(`Against ${trend.prev.label} (saved ${trend.prev.made.slice(0, 10)}).${win.toDate ? ` This page covers the ${unit} only to date, so its totals are for fewer days; the shares and the per-day figure compare fairly.` : ''}`, '');
      if (trend.incomplete) out.push(`The touch and One Door lines are incomplete: ${trend.incomplete}.`, '');
      if (!trend.lines.length) out.push('No measure was counted on both.');
      for (const l of trend.lines) out.push(`- ${l}`);
    }
    out.push('');
  }

  out.push('## Not counted yet', '');
  for (const [m, needs] of NOT_COUNTED) out.push(`- ${m}: not counted: needs ${needs}.`);
  const gh = touches?.github;
  const raw = !gh ? '' : gh.error ? ` (the comments could not be read: ${gh.error})` : ` (this ${unit}: ${gh.total + gh.byBob} comments under your name on ${repo}'s pull requests and issues, ${gh.byBob} of them from Bob's tools, ${gh.total} with no marker)`;
  out.push(`- Your own comments on GitHub: not counted: needs ${GITHUB_COMMENTS_NEED}${raw}.`);
  out.push('');
  out.push('## What was read', '');
  for (const n of notes) out.push(`- ${n}`);
  return `${out.join('\n')}\n`;
}

// ---------- the command ----------

const dayStartOf = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d); };

/** The local days the window covers (a to-date window includes today). */
function daysIn(win) {
  const out = [];
  for (let d = new Date(win.from); d < win.to; d = addDays(d, 1)) out.push(localDay(d));
  return out;
}

/** Days as short ranges: 2026-12-01 to 2026-12-03, 2026-12-09. */
function dayRanges(days) {
  const out = [];
  for (const day of [...days].sort()) {
    const last = out[out.length - 1];
    if (last && localDay(addDays(dayStartOf(last.to), 1)) === day) last.to = day;
    else out.push({ from: day, to: day });
  }
  return out.map((r) => (r.from === r.to ? r.from : `${r.from} to ${r.to}`)).join(', ');
}

/** Whether the whole ISO week `w` ('YYYY-Www') lies inside the window. */
function wholeWeekIn(w, win) {
  const monday = mondayOf(w);
  return monday >= win.from && addDays(monday, 7) <= win.to;
}

/** The ISO weeks the window touches, oldest first. */
function weeksIn(win) {
  const out = [];
  for (let d = weekStart(win.from); d < win.to; d = addDays(d, 7)) out.push(isoWeek(d));
  return out;
}

/**
 * The O9 measures for one window (maximizer.mjs does the counting). merged: the merged pull requests run() read, or null
 * when they could not be read. Each measure whose source fails is null with its reason; the rest still count.
 * → { keep: { wait, dups, live, top, days, topFile, ...why }, failed }
 */
export async function keepsGoing({ io, repo, root, win, merged, home, readFile, notes }) {
  const keep = { wait: null, dups: null, live: null, top: null, idle: null, days: daysIn(win).length, topFile: topRecordFile(home) };
  let failed = false;
  const { rows, problems, blueprint } = loadRows(root, realFs);
  for (const p of problems) notes.push(`roadmap row skipped: ${p}`);
  if (!blueprint) notes.push(`roadmap rows: none in ${root} (no docs/blueprint/), so no row is held, waited on or done`);
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  // When each row's ticking merge happened (from the merged pull requests read), for the wait's excuses and the top card.
  const doneAt = new Map();
  if (merged) {
    const byNumber = new Map(merged.map((p) => [p.number, p]));
    for (const r of rows) {
      const n = tickingMerge(r, repo);
      const t = n !== null ? pastTime(byNumber.get(n)?.mergedAt, win.to.getTime() + DAY_MS) : null;
      if (t !== null) doneAt.set(String(r.id), t);
    }
    keep.wait = mergeWaitFromReady(merged, { ...win, rows: byId, doneAt });
    keep.live = goToLive(rows, byNumber, { repo, ...win });
    notes.push(`roadmap rows in ${root}: ${rows.length} (${keep.live.done.length} done in the ${win.unit ?? 'month'})`);
  } else {
    keep.waitWhy = 'the merged pull requests could not be read';
    keep.liveWhy = 'the merged pull requests could not be read';
  }
  let opened = null;
  try {
    const got = await openedPrs(io, repo, localDay(addDays(win.from, -1)), localDay(addDays(win.to, 1)));
    opened = got.prs;
    notes.push(`pull requests in ${repo} opened ${localDay(addDays(win.from, -1))} to ${localDay(addDays(win.to, 1))}, and every open one: ${opened.length}${got.partial ? ' (read in part)' : ''}`);
    if (got.partial) failed = true;
  } catch (e) { failed = true; notes.push(`pull requests opened in ${repo}: FAILED (${e.message})`); }
  if (opened && merged) keep.dups = duplicateBuilds([...merged, ...opened], win);
  else keep.prsWhy = 'the pull requests could not be read';
  let text = null;
  try { text = readFile(keep.topFile); } catch (e) {
    if (e?.code !== 'ENOENT') { failed = true; keep.topWhy = `${keep.topFile} could not be read (${e.message})`; notes.push(`${keep.topFile}: FAILED (${e.message})`); }
  }
  if (!keep.topWhy) {
    if (!opened) keep.topWhy = 'the pull requests could not be read';
    else {
      const rec = readTopRecords(text ?? '');
      keep.top = { ...topCardTaken(rec.records, [...(merged ?? []), ...opened], { repo, ...win, doneAt }), bad: rec.bad };
      // Without the merged pull requests, when each row was done is not known, so a row already done would read as
      // idle: not counted then.
      if (merged) keep.idle = idleReady(rec.records, [...merged, ...opened], { repo, ...win, doneAt });
      else keep.idleWhy = 'the merged pull requests could not be read, so which rows were already done is not known';
      notes.push(text === null ? `${keep.topFile}: not there yet` : `${keep.topFile}: ${rec.records.length} lines${rec.bad ? `, ${rec.bad} unreadable` : ''}`);
    }
  }
  return { keep, failed };
}

export async function run({ argv = [], io = null, now = new Date(), home = homedir(), readFile = (f) => readFileSync(f, 'utf8'), readDir = (d) => readdirSync(d), countTouchesFn = countTouches, countUsageFn = countUsage, print = console.log, warn = console.error } = {}) {
  let o;
  let win;
  const flags = new Set(argv.filter((a) => FLAGS.includes(a)));
  const light = flags.has('--light');
  try {
    o = parseOptions(argv.filter((a) => !FLAGS.includes(a)), SPEC, USAGE);
    if (light && o.month !== undefined) throw new Error('a light run covers one week: use --week, not --month');
    if (!light && o.week !== undefined) throw new Error('--week is for a light run (--light)');
    win = light ? weekWindow(o.week, now) : monthWindow(o.month, now);
  } catch (e) { warn(`scorecard: ${e.message}`); return 2; }
  const theIo = io ?? realIo({ ghPath: 'gh', gitPath: 'git', claudePath: 'claude' });
  const dir = resolve(o.dir ?? '.');
  const top = await theIo.git(['-C', dir, 'rev-parse', '--show-toplevel']);
  if (top.code !== 0) { warn(`scorecard: ${dir} is not a git repository`); return 2; }
  const root = top.stdout.trim();
  const repo = o.repo ?? await repoOf(theIo, dir);
  if (!repo) { warn(`scorecard: ${dir} has no GitHub remote; name the repository with --repo owner/repo`); return 2; }
  const notes = [];
  let failed = false;
  const lastDay = localDay(new Date(win.to.getTime() - 1));

  // Pull requests: from the rework look-back before the month, a day either side for time zones.
  let rw = null;
  let wait = null;
  let lastMerged = null;
  if (light) notes.push('merged pull requests: not read (a light weekly run skips them)');
  else try {
    const fromDay = localDay(addDays(win.from, -REWORK_DAYS - 1));
    const toDay = localDay(addDays(win.to, 1));
    const got = await mergedPrs(theIo, repo, fromDay, toDay);
    lastMerged = got.prs;
    rw = rework(got.prs, win);
    wait = mergeWait(got.prs, win);
    notes.push(`merged pull requests in ${repo} merged ${fromDay} to ${toDay} (the month, the ${REWORK_DAYS}-day look-back and a day either side for time zones): ${got.prs.length}${got.partial ? ` (read in part: one day held ${SEARCH_CAP} or more merges, more than GitHub's search returns)` : ''}`);
    if (got.partial) failed = true;
    if (got.capped.length) notes.push(`GitHub lists at most ${GH_FILES_CAP} files per pull request; ${got.capped.length} had that many, so their shared files may be undercounted: ${got.capped.map((n) => `#${n}`).join(', ')}`);
  } catch (e) { failed = true; notes.push(`merged pull requests in ${repo}: FAILED (${e.message})`); }

  // O9 "Keeps going": the merged pull requests above, the pull requests opened in the window and every open one, the
  // roadmap rows and the top-card record ready.mjs writes.
  let keep = null;
  if (!light) {
    const r = await keepsGoing({ io: theIo, repo, root, win, merged: lastMerged, home, readFile, notes });
    keep = r.keep;
    if (r.failed) failed = true;
  }

  const ledgerFile = o.ledger ? resolve(o.ledger) : join(root, 'audit-ledger.json');
  const ledger = {};
  try {
    const l = JSON.parse(readFile(ledgerFile));
    if (!Array.isArray(l?.entries)) throw new Error('it has no "entries" list');
    ledger.result = ledgerRepeats(l.entries, win);
    notes.push(`${ledgerFile}: ${l.entries.length} entries`);
  } catch (e) {
    if (e?.code === 'ENOENT') ledger.missing = `none at ${ledgerFile}`;
    else { failed = true; ledger.missing = `${ledgerFile} could not be read: ${e.message}`; notes.push(`${ledgerFile}: FAILED (${e.message})`); }
  }

  const lessonsDir = o.lessons ? resolve(o.lessons) : outDir(home);
  const lessons = {};
  let intoChecks = null;
  let allLists = null;
  try {
    // Repeats are dated by when each occasion happened, so every list counts, even one made after the month; the share
    // made into checks is as of the month's end, so only the lists made by then.
    const every = readLessons(lessonsDir, localDay(now), readDir, readFile);
    const lists = every.lists.filter((x) => x.day <= lastDay);
    allLists = every.missing ? [] : every.lists;
    if (every.missing || !every.lists.length) lessons.missing = lessonsDir;
    else {
      lessons.count = every.lists.length;
      lessons.result = lessonRepeats(every.lists.map((x) => x.bundle), win);
      const log = await theIo.git(logArgs(root));
      if (log.code !== 0) { failed = true; notes.push(`fix commits in ${root}: FAILED (git log ${log.code})`); }
      const fixes = log.code === 0 ? fixCommits(log.stdout).filter((f) => f.date <= lastDay) : [];
      intoChecks = lists.length ? lessonsIntoChecks(lists, fixes) : null;
      if (log.code !== 0 && intoChecks) intoChecks.fixesNote = ' The fix commits could not be read, so only confirmed existing checks count.';
      notes.push(`lessons lists in ${lessonsDir}: ${every.lists.length} (${every.lists.map((x) => x.day).join(', ')}); ${lists.length} made by ${lastDay}`);
      if (log.code === 0) notes.push(`fix commits with a Class: line in ${root} up to ${lastDay}: ${fixes.length}`);
    }
  } catch (e) { failed = true; lessons.missing = `${lessonsDir} could not be read: ${e.message}`; notes.push(`lessons lists: FAILED (${e.message})`); }

  // Review findings, which every finished review writes, used when the file is present; the ledger above is the
  // fallback when it is missing or holds nothing for this repository.
  const fFile = o.findings ? resolve(o.findings) : findingsFile(home);
  let found;
  try {
    const f = readFindings(fFile, readFile);
    if (f.missing) found = { missing: true, file: fFile };
    else {
      found = { file: fFile, bad: f.bad, findings: f.findings, result: findingRepeats(f.findings, { repo, ...win, days: REPEAT_DAYS }) };
      notes.push(`${fFile}: ${f.findings.length} findings, ${found.result.forRepo} for ${repo}${f.bad ? `, ${f.bad} unreadable lines left out` : ''}`);
    }
  } catch (e) { failed = true; found = { missing: true, file: fFile }; notes.push(`${fFile}: FAILED (${e.message})`); }

  // Touches: the window's days, by ISO week, for this project's folder (and its worktrees), and the owner's own comments
  // on the repository's pull requests and issues.
  let touches = null;
  let counted = null;
  try {
    let project = root;
    try { project = realpathSync(root); } catch { /* as given */ }
    project = projectOf(project);
    counted = await countTouchesFn({ home, since: weekStart(win.from) });
    // Day by day: a saved weekly count when one covers the day, else the chat records while they still hold it.
    const live = {};
    for (const ps of Object.values(weekly(counted.turns.filter((t) => t.project === project), (counted.asked ?? []).filter((a) => a.project === project)))) Object.assign(live, ps[project]?.days ?? {});
    const saved = {};
    for (const w of weeksIn(win)) {
      const f = readWeek(home, w, readFile);
      if (f) for (const day of f.covered) saved[day] = f.projects?.[project]?.days?.[day] ?? null;
    }
    const coverage = { days: 0, fromSaved: 0, fromLive: 0, missing: [] };
    const used = {};
    const missingByWeek = {};
    for (const day of daysIn(win)) {
      coverage.days += 1;
      if (day in saved) { coverage.fromSaved += 1; if (saved[day]) used[day] = saved[day]; } else if (liveHolds(day, now)) { coverage.fromLive += 1; if (live[day]) used[day] = live[day]; } else { coverage.missing.push(day); missingByWeek[isoWeek(dayStartOf(day))] = (missingByWeek[isoWeek(dayStartOf(day))] ?? 0) + 1; }
    }
    const total = summary(fromDays(used));
    const weeks = weeksIn(win).map((w) => {
      const ds = Object.fromEntries(Object.entries(used).filter(([day]) => isoWeek(dayStartOf(day)) === w));
      return { week: w, partial: !wholeWeekIn(w, win), unfinished: addDays(mondayOf(w), 7) > now, missing: missingByWeek[w] ?? 0, ...summary(fromDays(ds)) };
    });
    let github;
    try {
      github = await githubComments({ io: theIo, repo, from: win.from, to: win.to });
      notes.push(`comments under ${github.login} on ${repo}'s pull requests and issues: ${github.total} counted, ${github.byBob} posted by Bob's tools left out`);
    } catch (e) { github = { error: e.message, byWeek: {} }; notes.push(`comments under your GitHub name on ${repo}: could not be read (${e.message}); only a raw figure under "Not counted yet", so the run does not fail for it`); }
    touches = { project, weeks, github, coverage, total: { ...total, perActiveDay: total.activeDays ? Math.round((10 * total.messages) / total.activeDays) / 10 : 0 } };
    for (const n of counted.notes) notes.push(n);
    if (counted.partial) failed = true;
  } catch (e) { failed = true; notes.push(`chat records: FAILED (${e.message})`); }

  // The minimizer (O11): every project's model calls in the window, from the local chat records (usage.mjs).
  let usage = null;
  try {
    const u = await countUsageFn({ home, since: win.from, now });
    usage = { measures: usageMeasures(u.runs, win), unreadable: u.unreadable };
    for (const n of u.notes) notes.push(n);
    if (u.partial) failed = true;
  } catch (e) { failed = true; usage = { measures: null, unreadable: [] }; notes.push(`model usage: FAILED (${e.message})`); }

  // Learning (O10, learning.mjs): stale rules (full run), lessons caught within a week, rules against checks, and
  // changes to the AI's own instructions (full run).
  const learning = { prune: null, caught: null, rvc: null, self: null, why: {} };
  if (!found || found.missing || !found.findings) learning.why.caught = `the review findings file (${fFile}) is not there or could not be read`;
  else if (allLists === null) learning.why.caught = 'the lessons lists could not be read';
  else learning.caught = lessonsCaught(found.findings, allLists, { repo, ...win, now });
  try {
    const before = await snapshotAt(theIo, root, win.from);
    const after = await snapshotAt(theIo, root, win.to);
    if (!after) learning.why.rvc = 'the repository has no commit in the window';
    else learning.rvc = rulesVsChecks({ before, after });
    notes.push(`rule files and checks: ${before ? `commit ${before.sha.slice(0, 9)} before the ${win.unit}` : 'no commit before the window'} against ${after ? `commit ${after.sha.slice(0, 9)}` : 'none'}`);
  } catch (e) { failed = true; learning.why.rvc = `the history could not be read (${e.message})`; notes.push(`rule files and checks: FAILED (${e.message})`); }
  if (!light) {
    try {
      learning.prune = await pruneList({ io: theIo, dir: root, repo, now, readFile });
      for (const s of learning.prune.sources) notes.push(`prune-rules: ${s}`);
      if (learning.prune.failed) failed = true;
    } catch (e) {
      if (e?.code === NO_RULE_FILE) learning.why.prune = 'the repository has no rule file (rules.md, AGENTS.md or CLAUDE.md)';
      else { failed = true; learning.why.prune = `prune-rules could not run (${e.message})`; notes.push(`prune-rules: FAILED (${e.message})`); }
    }
    if (!lastMerged) learning.why.self = 'the merged pull requests could not be read';
    else {
      let owner = null;
      let ownerUnread = false;
      const needed = lastMerged.some((p) => (p.files ?? []).some(isInstructionFile));
      if (needed) { try { owner = await ownerLogin(theIo); } catch (e) { ownerUnread = true; notes.push(`your GitHub login: could not be read (${e.message}), so "the owner as author" was not tested`); } }
      const diffOf = async (n) => { const r = await theIo.gh(['pr', 'diff', String(n), '--repo', repo]); if (r.code !== 0) throw new Error(`gh pr diff ${n} failed (${r.code})`); return r.stdout; };
      learning.self = { ...await selfEdits(lastMerged, { ...win, owner, diffOf, filesCap: GH_FILES_CAP }), ownerUnread };
      if (learning.self.unreadDiffs.length) failed = true;
    }
  }

  // The same choice the page makes (findingsCover): the file only when it covers the whole window.
  const useFindings = Boolean(found && !found.missing && findingsCover(found.result, win).use);
  const measures = {
    rework: rw && rw.merges ? { part: rw.readings.wordsAndFile, whole: rw.merges } : null,
    // Only the source the page used, so the trend never compares a source this page did not use.
    findingRepeats: useFindings ? found.result.repeats.length : null,
    ledgerRepeats: !useFindings && ledger.result ? ledger.result.repeats.length : null,
    lessonRepeats: lessons.result ? lessons.result.repeats.length : null,
    mergeWaitMedianMs: wait?.count ? wait.median : null,
    readyWaitOver: keep?.wait?.measured ? keep.wait.over.length : null,
    // The line that count was taken against, so the trend never compares counts taken against different lines.
    readyWaitOverMs: keep?.wait?.measured ? OVER_MS : null,
    duplicateBuilds: keep?.dups ? keep.dups.duplicates.length : null,
    goToLiveMedianDays: keep?.live?.done.length ? keep.live.median : null,
    intoChecks: intoChecks?.classes?.length ? { part: intoChecks.classes.filter((c) => c.check).length, whole: intoChecks.classes.length } : null,
    oneDoor: touches ? { relays: touches.total.relays, pasteAsks: touches.total.pasteAsks, commands: touches.total.commands, runAsks: touches.total.runAsks, daysNotCounted: touches.coverage.missing.length + touches.total.doorMissing.length } : null,
    touches: touches ? { messages: touches.total.messages, outside: touches.total.outside, pastes: touches.total.pastes, perActiveDay: touches.total.perActiveDay, complete: !touches.coverage.missing.length, daysMissing: touches.coverage.missing.length } : null,
    usage: usageKept(usage?.measures),
    learning: learningKept(learning),
  };
  const save = flags.has('--save');
  const keptDir = measuresDir(home);
  const base = savedBase(keptDir, repo, win, light, readFile);
  const prev = readSaved(keptDir, repo, { light, from: win.from, exceptBase: save ? base : null, readDir, readFile });
  const short = (x, when) => (x && x.complete === false ? `${when} left out ${x.daysMissing} day${x.daysMissing === 1 ? '' : 's'}` : null);
  // The One Door counts also leave out days saved before they existed (doorMissing): named here too, not only the touch days.
  const door = (x, when) => (x && x.daysNotCounted ? `${when} has ${x.daysNotCounted} day${x.daysNotCounted === 1 ? '' : 's'} without One Door counts` : null);
  const gaps = prev ? [short(prev.measures?.touches, 'the earlier page'), short(measures.touches, 'this page'), door(prev.measures?.oneDoor, 'the earlier page'), door(measures.oneDoor, 'this page')].filter(Boolean) : [];
  const trend = { prev, lines: prev ? trendLines(prev, measures) : [], incomplete: gaps.length && prev?.measures?.touches && measures.touches ? gaps.join('; ') : null };
  const page = render({ repo, win, rw, wait, ledger, lessons, intoChecks, notes, light, found, touches, trend, keep, usage, learning, now }).trimEnd();
  print(page);
  if (save) {
    try {
      const kept = saveScorecard(keptDir, base, { repo, win, light, measures, now, page });
      warn(`scorecard: saved ${kept.md}`);
      if (counted) for (const f of saveWeeks(home, counted.weeks, { now, since: counted.since ?? weekStart(win.from), readFile })) warn(`scorecard: saved ${f}`);
    } catch (e) { warn(`scorecard: could not save: ${e.message}`); return 2; }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`scorecard: ${e?.message ?? e}`); process.exitCode = 2; });
}
