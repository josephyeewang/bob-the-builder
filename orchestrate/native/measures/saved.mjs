// Kept scorecards and their trend. scorecard.mjs --save writes the page to ~/.bob/measures/scorecard-<YYYY-MM-DD>.md
// and its headline numbers beside it as scorecard-<YYYY-MM-DD>.json; every page compares its numbers with the last
// saved scorecard of the same repository (made before this one), so the trend is on the page itself.
//
// A second repository's scorecard on the same day gets the repository in its name
// (scorecard-<YYYY-MM-DD>-<owner>-<repo>.md), so one never overwrites another's.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { duration, percent } from './common.mjs';

const SAVED = /^scorecard-\d{4}-\d{2}-\d{2}(?:-[A-Za-z0-9_.-]+)?\.json$/;

/** The file name (without extension) this repository's scorecard of `day` is kept under in `dir`. */
export function savedBase(dir, repo, day, readFile = (f) => readFileSync(f, 'utf8')) {
  const plain = `scorecard-${day}`;
  try {
    const o = JSON.parse(readFile(join(dir, `${plain}.json`)));
    if (o?.repo && o.repo !== repo) return `${plain}-${repo.replace(/[^A-Za-z0-9_.-]+/g, '-')}`;
  } catch { /* none yet, or unreadable: the plain name */ }
  return plain;
}

/** The newest saved scorecard of `repo` other than `exceptBase`. → { base, made, label, light, measures } | null */
export function readSaved(dir, repo, exceptBase, { readDir = (d) => readdirSync(d), readFile = (f) => readFileSync(f, 'utf8') } = {}) {
  let names;
  try { names = readDir(dir); } catch { return null; }
  let best = null;
  for (const n of names.filter((x) => SAVED.test(x))) {
    const base = n.slice(0, -'.json'.length);
    if (base === exceptBase) continue;
    let o;
    try { o = JSON.parse(readFile(join(dir, n))); } catch { continue; }
    if (o?.repo !== repo || typeof o.made !== 'string' || !o.measures) continue;
    if (!best || o.made > best.made) best = { base, ...o };
  }
  return best;
}

/** Writes the page and its numbers. → { md, json } (the two files) */
export function saveScorecard(dir, base, { repo, label, light, measures, now, page }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const put = (f, text) => { writeFileSync(`${f}.tmp`, text, { mode: 0o600 }); renameSync(`${f}.tmp`, f); };
  const md = join(dir, `${base}.md`);
  const json = join(dir, `${base}.json`);
  put(json, `${JSON.stringify({ repo, label, light: Boolean(light), made: now.toISOString(), measures }, null, 1)}\n`);
  put(md, page.endsWith('\n') ? page : `${page}\n`);
  return { md, json };
}

const share = (x) => (x && x.whole ? (100 * x.part) / x.whole : null);
const points = (a, b) => { const d = Math.round(b - a); return d === 0 ? 'no change' : `${d > 0 ? 'up' : 'down'} ${Math.abs(d)} point${Math.abs(d) === 1 ? '' : 's'}`; };
const count = (a, b) => { const d = b - a; return d === 0 ? 'no change' : `${d > 0 ? 'up' : 'down'} ${Math.abs(d)}`; };

/**
 * The trend lines: each measure both scorecards counted, then → now. A measure only one of them counted is left out
 * (a light run counts no rework rate or merge wait). → [line]
 */
export function trendLines(prev, cur) {
  const p = prev.measures;
  const c = cur;
  const out = [];
  const pct = (name, a, b) => { const x = share(a); const y = share(b); if (x !== null && y !== null) out.push(`${name}: ${percent(a.part, a.whole)} → ${percent(b.part, b.whole)} (${points(x, y)}).`); };
  const num = (name, a, b) => { if (Number.isFinite(a) && Number.isFinite(b)) out.push(`${name}: ${a} → ${b} (${count(a, b)}).`); };
  pct('Rework rate', p.rework, c.rework);
  num('Repeats in review findings', p.findingRepeats, c.findingRepeats);
  num('Repeats in the audit ledger', p.ledgerRepeats, c.ledgerRepeats);
  num('Repeats in the lessons lists', p.lessonRepeats, c.lessonRepeats);
  if (Number.isFinite(p.mergeWaitMedianMs) && Number.isFinite(c.mergeWaitMedianMs)) out.push(`Merge wait (median): ${duration(p.mergeWaitMedianMs)} → ${duration(c.mergeWaitMedianMs)}.`);
  pct('Lessons made into checks', p.intoChecks, c.intoChecks);
  if (p.touches && c.touches) {
    num('Owner messages per active day', p.touches.perActiveDay, c.touches.perActiveDay);
    num('Owner messages outside the front door', p.touches.outside, c.touches.outside);
    num('Pastes', p.touches.pastes, c.touches.pastes);
  }
  return out;
}
