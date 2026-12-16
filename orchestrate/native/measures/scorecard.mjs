#!/usr/bin/env node
// The monthly scorecard (design v4 §1.5; targets P5.5 and P6.4): one page per repository and month with the measures
// that can be counted today, each with how it is counted, and the ones that can't be counted yet marked "not counted:
// needs <X>", never guessed. It reads GitHub, the repository's git history, its audit-ledger.json and the weekly
// lessons lists in ~/.bob/lessons, the review findings in ~/.bob/review/findings.jsonl and the owner's local chat
// records (counts only, touches.mjs); it posts nothing. With --save it keeps the page as
// ~/.bob/measures/scorecard-<YYYY-MM-DD>.md (and its numbers beside it as .json) and the week counts as
// touches-<YYYY-Www>.json; every page shows the change against the last saved scorecard of the same repository.
//
//   node orchestrate/native/measures/scorecard.mjs [--dir <repo folder>] [--repo owner/repo] [--month YYYY-MM|current]
//        [--ledger <audit-ledger.json>] [--lessons <folder>] [--findings <findings.jsonl>] [--save] [--light]
//
// The month defaults to the last full calendar month (this Mac's time zone). The current month reads "to date".
// --light skips GitHub (no rework rate, no merge wait): the cheap weekly run.
//
// The measures (each one's heuristic is printed with it):
//   Rework rate        merged pull requests that are rework, as a share of the month's merges. Rework (the owner's
//                      choice, D-047): the title or the description says fix, revert or undo (any form of the word)
//                      AND the pull request changed a file that another pull request merged in the 14 days before it
//                      also changed. Files that a quarter or more of the month's merges changed (at least 4 of them),
//                      like a changelog, are bookkeeping and left out of the file test; they are listed. The title
//                      alone, the words alone, and the words or a shared file are printed below it as other readings.
//   Repeats            the same kind of Material finding within 30 days. From the review findings
//                      (~/.bob/review/findings.jsonl, one line per finding: repo, pr, sha, date, severity, kind) when
//                      that file exists: a kind of Material finding seen on one pull request and again on another within
//                      30 days, the later in the month. Without that file, from audit-ledger.json: a Tier-1 entry with
//                      Material findings whose class of work had another such entry in the 30 days before it (the ledger
//                      records Material counts by class of work, not each finding's kind, so this is a coarse stand-in).
//                      From the lessons lists (every list, even one made after the month, since occasions carry their
//                      own dates): a repeated-problem class with two separate occasions 30 days apart or less, the later
//                      one in the month.
//   Merge wait         from opened (draft time included) to merged, median and longest, over the month's merges.
//   Lessons made into checks  of every repeated-problem class in the lessons lists made by the month's end, the share
//                      that has a check: the list confirmed an existing check, or a fix commit in --dir names the class
//                      on a Class: line closed at rung 2 or higher (a check, a fresh review or the mistake made
//                      impossible). Lines ticked in the lists are counted beside it.
//   Touches            how often the owner stepped in (touches.mjs): per ISO week, messages typed, pastes, tabs
//                      typed in per day and messages outside the day's busiest tab (a heuristic, named on the page).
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
import { addDays, dayStart, DAY_MS, duration, localDay, median, parseOptions, percent, repoOf, SEARCH_CAP, searchAll } from './common.mjs';
import { tickedClasses } from '../lessons/ticks.mjs';
import { countTouches, HEURISTIC, measuresDir, projectOf, saveWeeks, summary, weekly, weeksBetween, weekStart } from './touches.mjs';
import { findingRepeats, findingsFile, readFindings } from './findings.mjs';
import { readSaved, savedBase, saveScorecard, trendLines } from './saved.mjs';

export const USAGE = 'usage: scorecard.mjs [--dir <repo folder>] [--repo owner/repo] [--month YYYY-MM|current] [--ledger <audit-ledger.json>] [--lessons <folder>] [--findings <findings.jsonl>] [--save] [--light]';
export const REWORK_DAYS = 14;
export const REPEAT_DAYS = 30;
export const BOOKKEEPING_SHARE = 0.25;
export const BOOKKEEPING_MIN = 4;
export const GH_FILES_CAP = 100;
export const REWORK_WORDS = /\b(?:(?:bug|hot)?fix(?:e[sd]|ing)?|revert(?:s|ed|ing)?|undo(?:es|ne|ing)?|undid)\b/i;
const SPEC = { dir: 'one', repo: 'one', month: 'one', ledger: 'one', lessons: 'one', findings: 'one' };
const FLAGS = ['--save', '--light'];

export const NOT_COUNTED = Object.freeze([
  ['Pushes acted on', "each push to the owner tagged decision, flag or information, and a record of whether he acted on it; pushes aren't tagged or logged yet"],
  ['Allowance per finished card', "usage per card; only the account's 5-hour and weekly percentages are saved"],
  ['Time from go to live', "the time of the owner's go on each card; a go isn't recorded with a time yet"],
]);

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
  return { from, to: toDate ? now : end, label: toDate ? `${name}, to date (${localDay(now)})` : name, toDate };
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
  const { list, partial } = await searchAll(async (range) => json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'merged', '--search', `merged:${range}`, '--limit', String(SEARCH_CAP), '--json', 'number,title,body,createdAt,mergedAt,files']), what), sinceDay, untilDay);
  const prs = list.map((p) => ({ number: p.number, title: p.title ?? '', body: p.body ?? '', createdAt: p.createdAt, mergedAt: p.mergedAt, files: (p.files ?? []).map((f) => f.path).filter(Boolean) }));
  return { prs, partial, capped: prs.filter((p) => p.files.length >= GH_FILES_CAP).map((p) => p.number) };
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

export function render({ repo, win, rw, wait, ledger, lessons, intoChecks, notes, light = false, found = null, touches = null, trend = null }) {
  const out = [`# Scorecard: ${repo}, ${win.label}`, ''];
  out.push(`From ${localDay(win.from)} to ${localDay(new Date(win.to.getTime() - (win.toDate ? 0 : 1)))}. Each measure says how it is counted.`, '');

  out.push('## Rework rate', '');
  if (light) out.push('Not counted in this light run (it skips GitHub); the monthly scorecard counts it.');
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
  if (found && !found.missing) {
    const r = found.result;
    out.push(`Review findings: **${r.repeats.length}** kind${r.repeats.length === 1 ? '' : 's'} of Material finding came back within ${REPEAT_DAYS} days in the month (${r.inMonth} Material finding${r.inMonth === 1 ? '' : 's'} for ${repo} in the month; ${r.kinds} kind${r.kinds === 1 ? '' : 's'} seen in all).${r.repeats.map((x) => ` \`${x.kind}\`: #${x.first.pr} on ${x.first.day}, then #${x.second.pr} on ${x.second.day}.`).join('')}`);
    out.push(`How it is counted: from ${found.file}, grouped by each finding's kind; one pull request is one occasion of a kind, and a kind counts when a second pull request has it within ${REPEAT_DAYS} days of an earlier one, the later in the month.${found.bad ? ` ${found.bad} line${found.bad === 1 ? '' : 's'} of the file could not be read and ${found.bad === 1 ? 'was' : 'were'} left out.` : ''}`);
  }
  const useLedger = !found || found.missing || !found.result.forRepo;
  if (useLedger && found && !found.missing) out.push(`The findings file holds nothing for ${repo} yet, so the audit ledger is shown as well.`);
  if (useLedger && found?.missing) out.push(`Review findings: not counted: needs ${found.file} (each review appends its findings there), so this falls back to the audit ledger.`);
  if (!useLedger) { /* the findings file is the measure; the ledger's coarse stand-in is not shown */ } else if (ledger.missing) out.push(`Audit ledger: not counted: needs an audit-ledger.json (${ledger.missing}).`);
  else {
    const r = ledger.result;
    out.push(`Audit ledger: **${r.repeats.length}** repeat${r.repeats.length === 1 ? '' : 's'} (${r.inMonth} entr${r.inMonth === 1 ? 'y' : 'ies'} in the month, ${r.withMaterial} Tier-1 with Material findings).${r.repeats.map((x) => ` Class of work "${x.entry.class_of_work}": ${x.entry.ran} ("${clip(x.entry.audit)}") after ${x.after.ran} ("${clip(x.after.audit)}").`).join('')}`);
    out.push('The ledger records Material counts by class of work, not each finding\'s kind, so this groups by class of work: a coarse stand-in. Counting it by kind needs each Material finding\'s kind written in the ledger.');
    if (r.leftOut) out.push(`Left out: ${r.leftOut} Tier-1 entr${r.leftOut === 1 ? 'y' : 'ies'} with Material findings in the month whose class of work is "mixed" or not given. A mixed entry covers several kinds of work, so it can't be matched to one kind.`);
  }
  if (lessons.missing) out.push(`Lessons lists: not counted: needs a weekly lessons list (none in ${lessons.missing}; run lessons/lessons.mjs).`);
  else {
    const r = lessons.result;
    out.push(`Lessons lists: **${r.repeats.length}** class${r.repeats.length === 1 ? '' : 'es'} came back within ${REPEAT_DAYS} days in the month, of ${r.classes} repeated-problem class${r.classes === 1 ? '' : 'es'} in ${lessons.count} list${lessons.count === 1 ? '' : 's'}.${r.repeats.map((x) => ` \`${x.class}\`: ${x.first}, then ${x.second}.`).join('')}`);
    out.push('These are repeated problems of every kind the lessons list gathers (corrections, review findings, fix commits), not only Material findings. Each occasion is dated as the list dates it (a memory note by the day its file last changed).');
  }
  out.push('');

  out.push('## Merge wait', '');
  if (light) out.push('Not counted in this light run (it skips GitHub); the monthly scorecard counts it.');
  else if (!wait) out.push('Not counted: the merged pull requests could not be read (see below).');
  else if (!wait.count) out.push('No pull requests were merged in the month.');
  else out.push(`Median **${duration(wait.median)}**, longest **${duration(wait.longest.ms)}** (#${wait.longest.number}), over ${wait.count} merges. Measured from opened (draft time included) to merged.`);
  out.push('');

  out.push('## Lessons made into checks', '');
  if (lessons.missing || !intoChecks) out.push(`Not counted: needs a weekly lessons list made by the month's end (${lessons.missing ? `none in ${lessons.missing}` : 'the lists there were all made after it'}).`);
  else if (!intoChecks.classes.length) out.push(`Not counted: the ${lessons.count} lessons list${lessons.count === 1 ? '' : 's'} made by the month's end hold no repeated problem yet.`);
  else {
    const made = intoChecks.classes.filter((c) => c.check);
    const ticked = intoChecks.classes.filter((c) => c.ticked).length;
    out.push(`**${percent(made.length, intoChecks.classes.length)}** (${made.length} of ${intoChecks.classes.length} repeated-problem classes in the lists made by the month's end). Ticked by the owner: ${ticked}.`);
    out.push(`How it is counted: a class has a check when the list confirmed an existing one, or a fix commit names it on a Class: line closed at rung 2 or higher.${intoChecks.fixesNote ?? ''}`);
    for (const c of intoChecks.classes) out.push(`- \`${c.class}\`: ${c.check ?? 'no check yet'}${c.ticked ? ' (ticked)' : ''}`);
  }
  out.push('');

  out.push('## Touches: how often the owner stepped in', '');
  if (!touches) out.push('Not counted: the chat records could not be read (see below).');
  else {
    const t = touches.month;
    out.push(`**${t.messages}** message${t.messages === 1 ? '' : 's'} typed by the owner in this project over ${t.activeDays} active day${t.activeDays === 1 ? '' : 's'} (${t.perActiveDay} a day), **${t.outside}** of them outside the front door, and ${t.pastes} paste${t.pastes === 1 ? '' : 's'}.`);
    out.push('', '| Week | Messages | Pastes | Tabs typed in per day (mean, most) | Outside the front door |', '|---|---|---|---|---|');
    for (const w of touches.weeks) out.push(`| ${w.week}${w.partial ? ' (part)' : ''} | ${w.messages} | ${w.pastes} | ${w.tabsPerDayMean}, ${w.tabsPerDayMost} | ${w.outside} |`);
    out.push('', `How it is counted: messages the owner typed in Claude Code tabs whose folder is ${touches.project} (or one of its worktrees), and in Codex sessions run there; tool results, system and hook text, compaction summaries, messages from other sessions or agents, and pasted blocks are left out; pastes are counted on their own. Weeks are ISO weeks; a week the month only partly covers is marked "(part)" and shows the whole week. Outside the front door is a heuristic: ${HEURISTIC}. Only counts are read out; no message text.`);
  }
  out.push('');

  if (trend) {
    out.push('## Change since the last saved scorecard', '');
    if (!trend.prev) out.push('No earlier saved scorecard of this repository yet, so there is no trend; this one is the first (run with --save to keep it).');
    else {
      out.push(`Against the scorecard saved ${trend.prev.made.slice(0, 10)} (${trend.prev.label}${trend.prev.light ? ', a light run' : ''}).${win.toDate || String(trend.prev.label).includes('to date') ? ' One of the two covers part of a month, so its totals are for fewer days; the shares and the per-day figure compare fairly.' : ''}`, '');
      if (!trend.lines.length) out.push('No measure was counted on both.');
      for (const l of trend.lines) out.push(`- ${l}`);
    }
    out.push('');
  }

  out.push('## Not counted yet', '');
  for (const [m, needs] of NOT_COUNTED) out.push(`- ${m}: not counted: needs ${needs}.`);
  out.push('');
  out.push('## What was read', '');
  for (const n of notes) out.push(`- ${n}`);
  return `${out.join('\n')}\n`;
}

// ---------- the command ----------

function mergeCell(acc, c) {
  acc.messages += c.messages; acc.pastes += c.pastes; acc.pasteOnly += c.pasteOnly; acc.outside += c.outside;
  Object.assign(acc.days, c.days);
}

/** Whether the whole ISO week `w` ('YYYY-Www') lies inside the window. */
function wholeWeekIn(w, win) {
  const [y, n] = w.split('-W').map(Number);
  const monday = weekStart(new Date(y, 0, 4));
  monday.setDate(monday.getDate() + 7 * (n - 1));
  return monday >= win.from && addDays(monday, 7) <= win.to;
}

export async function run({ argv = [], io = null, now = new Date(), home = homedir(), readFile = (f) => readFileSync(f, 'utf8'), readDir = (d) => readdirSync(d), countTouchesFn = countTouches, print = console.log, warn = console.error } = {}) {
  let o;
  let win;
  const flags = new Set(argv.filter((a) => FLAGS.includes(a)));
  try { o = parseOptions(argv.filter((a) => !FLAGS.includes(a)), SPEC, USAGE); win = monthWindow(o.month, now); } catch (e) { warn(`scorecard: ${e.message}`); return 2; }
  const light = flags.has('--light');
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
  if (light) notes.push('merged pull requests: not read (a light run skips GitHub)');
  else try {
    const fromDay = localDay(addDays(win.from, -REWORK_DAYS - 1));
    const toDay = localDay(addDays(win.to, 1));
    const got = await mergedPrs(theIo, repo, fromDay, toDay);
    rw = rework(got.prs, win);
    wait = mergeWait(got.prs, win);
    notes.push(`merged pull requests in ${repo} merged ${fromDay} to ${toDay} (the month, the ${REWORK_DAYS}-day look-back and a day either side for time zones): ${got.prs.length}${got.partial ? ` (read in part: one day held ${SEARCH_CAP} or more merges, more than GitHub's search returns)` : ''}`);
    if (got.partial) failed = true;
    if (got.capped.length) notes.push(`GitHub lists at most ${GH_FILES_CAP} files per pull request; ${got.capped.length} had that many, so their shared files may be undercounted: ${got.capped.map((n) => `#${n}`).join(', ')}`);
  } catch (e) { failed = true; notes.push(`merged pull requests in ${repo}: FAILED (${e.message})`); }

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
  try {
    // Repeats are dated by when each occasion happened, so every list counts, even one made after the month; the share
    // made into checks is as of the month's end, so only the lists made by then.
    const every = readLessons(lessonsDir, localDay(now), readDir, readFile);
    const lists = every.lists.filter((x) => x.day <= lastDay);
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

  // Review findings (each review appends them); the ledger above is the fallback when there are none.
  const fFile = o.findings ? resolve(o.findings) : findingsFile(home);
  let found;
  try {
    const f = readFindings(fFile, readFile);
    if (f.missing) found = { missing: true, file: fFile };
    else {
      found = { file: fFile, bad: f.bad, result: findingRepeats(f.findings, { repo, ...win, days: REPEAT_DAYS }) };
      notes.push(`${fFile}: ${f.findings.length} findings, ${found.result.forRepo} for ${repo}${f.bad ? `, ${f.bad} unreadable lines left out` : ''}`);
    }
  } catch (e) { failed = true; found = { missing: true, file: fFile }; notes.push(`${fFile}: FAILED (${e.message})`); }

  // Touches: the ISO weeks the month touches, for this project's folder (and its worktrees).
  let touches = null;
  let counted = null;
  try {
    let project = root;
    try { project = realpathSync(root); } catch { /* as given */ }
    project = projectOf(project);
    counted = await countTouchesFn({ home, since: weekStart(win.from) });
    const turns = counted.turns.filter((t) => t.project === project);
    const acc = { messages: 0, pastes: 0, pasteOnly: 0, outside: 0, days: {} };
    for (const w of Object.values(weekly(turns.filter((t) => t.at >= win.from && t.at < win.to)))) for (const c of Object.values(w)) mergeCell(acc, c);
    const inMonth = summary(acc);
    const weeks = weeksBetween(win.from, new Date(win.to.getTime() - 1)).map((w) => ({ week: w, partial: !wholeWeekIn(w, win), ...summary(counted.weeks[w]?.[project]) }));
    touches = { project, weeks, month: { ...inMonth, perActiveDay: inMonth.activeDays ? Math.round((10 * inMonth.messages) / inMonth.activeDays) / 10 : 0 } };
    for (const n of counted.notes) notes.push(n);
    if (counted.partial) failed = true;
  } catch (e) { failed = true; notes.push(`chat records: FAILED (${e.message})`); }

  const measures = {
    rework: rw && rw.merges ? { part: rw.readings.wordsAndFile, whole: rw.merges } : null,
    findingRepeats: found && !found.missing ? found.result.repeats.length : null,
    ledgerRepeats: ledger.result ? ledger.result.repeats.length : null,
    lessonRepeats: lessons.result ? lessons.result.repeats.length : null,
    mergeWaitMedianMs: wait?.count ? wait.median : null,
    intoChecks: intoChecks?.classes?.length ? { part: intoChecks.classes.filter((c) => c.check).length, whole: intoChecks.classes.length } : null,
    touches: touches ? { messages: touches.month.messages, outside: touches.month.outside, pastes: touches.month.pastes, perActiveDay: touches.month.perActiveDay } : null,
  };
  const save = flags.has('--save');
  const keptDir = measuresDir(home);
  const base = savedBase(keptDir, repo, localDay(now), readFile);
  const prev = readSaved(keptDir, repo, save ? base : null, { readDir, readFile });
  const trend = { prev, lines: prev ? trendLines(prev, measures) : [] };
  const page = render({ repo, win, rw, wait, ledger, lessons, intoChecks, notes, light, found, touches, trend }).trimEnd();
  print(page);
  if (save) {
    try {
      const kept = saveScorecard(keptDir, base, { repo, label: win.label, light, measures, now, page });
      warn(`scorecard: saved ${kept.md}`);
      if (counted) for (const f of saveWeeks(home, counted.weeks, { now })) warn(`scorecard: saved ${f}`);
    } catch (e) { warn(`scorecard: could not save: ${e.message}`); return 2; }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`scorecard: ${e?.message ?? e}`); process.exitCode = 2; });
}
