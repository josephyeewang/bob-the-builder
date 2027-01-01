// Kept scorecards and their trend. scorecard.mjs --save writes the page to ~/.bob/measures/scorecard-<window>.md and
// its headline numbers beside it as .json, named by the window it covers: scorecard-<YYYY-MM>-full for a month,
// scorecard-<YYYY-Www>-light for a week. Two windows never share a file, whatever day they are saved on (a backfill of
// two months on one day keeps both), and the monthly and weekly pages never share one. Saving the same window again
// replaces its page, on purpose (a month saved to date and later whole keeps only the whole one). A second
// repository's page of the same window gets the repository in its name too.
//
// The trend compares like with like: a full (monthly) page with the last saved full page of an earlier whole month, a
// light (weekly) page with the last saved light page of an earlier whole week. A full page never takes a light page as
// its baseline, and a page covering part of a month or week is never a baseline.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { duration, localDay, percent } from './common.mjs';
import { isoWeek } from './touches.mjs';
import { OVER_MS } from './maximizer.mjs';

/** The line a merge's wait was counted against on pages saved before 1 Jan 2027 (they keep no readyWaitOverMs). */
export const OLD_OVER_MS = 4 * 3_600_000;

const SAVED = /^scorecard-(?:\d{4}-\d{2}-full|\d{4}-W\d{2}-light)(?:-[A-Za-z0-9_.-]+)?\.json$/;
export const kindOf = (light) => (light ? 'light' : 'full');

/** The window a page is kept under: 'YYYY-MM' for a month (full), 'YYYY-Www' for a week (light). */
export const windowKey = (win, light) => (light ? isoWeek(win.from) : localDay(win.from).slice(0, 7));

/** The file name (without extension) this repository's page of the window `win` and kind is kept under in `dir`. */
export function savedBase(dir, repo, win, light, readFile = (f) => readFileSync(f, 'utf8')) {
  const plain = `scorecard-${windowKey(win, light)}-${kindOf(light)}`;
  try {
    const o = JSON.parse(readFile(join(dir, `${plain}.json`)));
    if (o?.repo && o.repo !== repo) return `${plain}-${repo.replace(/[^A-Za-z0-9_.-]+/g, '-')}`;
  } catch { /* none yet, or unreadable: the plain name */ }
  return plain;
}

/**
 * The baseline: the newest saved page of `repo`, of the same kind, covering a whole window (not "to date") that
 * started before `from`, other than `exceptBase`. → { base, made, label, light, from, to, measures } | null
 */
export function readSaved(dir, repo, { light, from, exceptBase = null, readDir = (d) => readdirSync(d), readFile = (f) => readFileSync(f, 'utf8') }) {
  let names;
  try { names = readDir(dir); } catch { return null; }
  let best = null;
  for (const n of names.filter((x) => SAVED.test(x))) {
    const base = n.slice(0, -'.json'.length);
    if (base === exceptBase) continue;
    let o;
    try { o = JSON.parse(readFile(join(dir, n))); } catch { continue; }
    if (o?.repo !== repo || typeof o.made !== 'string' || !o.measures || Boolean(o.light) !== Boolean(light)) continue;
    if (o.toDate || typeof o.from !== 'string' || !(new Date(o.from) < from)) continue;
    if (!best || o.from > best.from || (o.from === best.from && o.made > best.made)) best = { base, ...o };
  }
  return best;
}

/** Writes the page and its numbers. → { md, json } (the two files) */
export function saveScorecard(dir, base, { repo, win, light, measures, now, page }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const put = (f, text) => { writeFileSync(`${f}.tmp`, text, { mode: 0o600 }); renameSync(`${f}.tmp`, f); };
  const md = join(dir, `${base}.md`);
  const json = join(dir, `${base}.json`);
  const record = { repo, label: win.label, light: Boolean(light), from: win.from.toISOString(), to: win.to.toISOString(), toDate: Boolean(win.toDate), made: now.toISOString(), measures };
  put(json, `${JSON.stringify(record, null, 1)}\n`);
  put(md, page.endsWith('\n') ? page : `${page}\n`);
  return { md, json };
}

const share = (x) => (x && x.whole ? (100 * x.part) / x.whole : null);
const points = (a, b) => { const d = Math.round(b - a); return d === 0 ? 'no change' : `${d > 0 ? 'up' : 'down'} ${Math.abs(d)} point${Math.abs(d) === 1 ? '' : 's'}`; };
const change = (a, b) => { const d = Math.round(10 * (b - a)) / 10; return d === 0 ? 'no change' : `${d > 0 ? 'up' : 'down'} ${Math.abs(d)}`; };

/**
 * The trend lines: each measure both pages counted, then → now. The rework rate and merge wait are counted only on
 * full (monthly) pages, so they trend month against month. → [line]
 */
export function trendLines(prev, cur) {
  const p = prev.measures;
  const c = cur;
  const out = [];
  const pct = (name, a, b) => { const x = share(a); const y = share(b); if (x !== null && y !== null) out.push(`${name}: ${percent(a.part, a.whole)} → ${percent(b.part, b.whole)} (${points(x, y)}).`); };
  const num = (name, a, b) => { if (Number.isFinite(a) && Number.isFinite(b)) out.push(`${name}: ${a} → ${b} (${change(a, b)}).`); };
  pct('Rework rate', p.rework, c.rework);
  num('Repeats in review findings', p.findingRepeats, c.findingRepeats);
  num('Repeats in the audit ledger', p.ledgerRepeats, c.ledgerRepeats);
  num('Repeats in the lessons lists', p.lessonRepeats, c.lessonRepeats);
  if (Number.isFinite(p.mergeWaitMedianMs) && Number.isFinite(c.mergeWaitMedianMs)) out.push(`Merge wait (median): ${duration(p.mergeWaitMedianMs)} → ${duration(c.mergeWaitMedianMs)}.`);
  // Each page keeps the line it counted waits against (readyWaitOverMs); a page saved before that was kept counted at
  // 4 hours. Two pages counted against different lines are not compared: the numbers are not the same measure.
  const was = Number.isFinite(p.readyWaitOverMs) ? p.readyWaitOverMs : OLD_OVER_MS;
  const now = Number.isFinite(c.readyWaitOverMs) ? c.readyWaitOverMs : OVER_MS;
  if (was === now) num(`Merges that waited over ${duration(now)} after ready, no named reason`, p.readyWaitOver, c.readyWaitOver);
  else if (Number.isFinite(p.readyWaitOver) && Number.isFinite(c.readyWaitOver)) out.push(`Merges that waited after ready, no named reason: not comparable (the earlier page counted waits over ${duration(was)}: ${p.readyWaitOver}; this one counts waits over ${duration(now)}: ${c.readyWaitOver}).`);
  num('Rows built twice', p.duplicateBuilds, c.duplicateBuilds);
  num('Go to live (median days)', p.goToLiveMedianDays, c.goToLiveMedianDays);
  pct('Lessons made into checks', p.intoChecks, c.intoChecks);
  if (p.touches && c.touches) {
    num('Owner messages', p.touches.messages, c.touches.messages);
    num('Owner messages per active day', p.touches.perActiveDay, c.touches.perActiveDay);
    num('Owner messages outside the front door', p.touches.outside, c.touches.outside);
    num('Pastes', p.touches.pastes, c.touches.pastes);
  }
  if (p.oneDoor && c.oneDoor) {
    // A page with One Door days not counted (saved before these counts existed, or with no record left) is low by
    // whatever happened then, so its counts are not compared: the line says so instead.
    const gap = (x) => (Number.isFinite(x.daysNotCounted) ? x.daysNotCounted : 0);
    if (gap(p.oneDoor) || gap(c.oneDoor)) {
      const n = gap(p.oneDoor) + gap(c.oneDoor);
      out.push(`One Door counts (pastes between tabs, "what do I paste?", commands typed, asks to run): not comparable: ${n} day${n === 1 ? '' : 's'} not counted (the earlier page ${gap(p.oneDoor)}, this page ${gap(c.oneDoor)}).`);
    } else {
      num('Pastes between tabs', p.oneDoor.relays, c.oneDoor.relays);
      num('Asked "what do I paste?"', p.oneDoor.pasteAsks, c.oneDoor.pasteAsks);
      num('Commands typed in an AI tab', p.oneDoor.commands, c.oneDoor.commands);
      num('Times an AI tab asked the owner to run something', p.oneDoor.runAsks, c.oneDoor.runAsks);
    }
  }
  // Learning (O10, learning.mjs): each line only when both pages counted it.
  if (p.learning && c.learning) {
    num('Stale rules proposed for removal', p.learning.pruneProposals, c.learning.pruneProposals);
    pct('Repeated finding kinds on a lessons list within 7 days', p.learning.caught, c.learning.caught);
    num('Rules added', p.learning.rulesAdded, c.learning.rulesAdded);
    num('Checks added', p.learning.checksAdded, c.learning.checksAdded);
    num('Changes to the AI\'s own instructions with no yes from the owner', p.learning.selfEditsWithoutYes, c.learning.selfEditsWithoutYes);
  }
  return out;
}
