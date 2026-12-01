#!/usr/bin/env node
// band.mjs — the usage band (green | amber | red | unknown) from the reading save-usage.mjs keeps in ~/.bob/usage.json.
//
// The band rules are M11's, imported, not copied: `bands()` in orchestrate/modules/M11-dispatcher/usage.mjs decides
// the band from the week figure, the 5-hour figure and the weekly pace (week % used ÷ share of the week gone). This file
// only turns the status line's reading into the reading `bands()` takes, and hands it the lines below.
//
// The lines are the sample rules file's (orchestrate/modules/M10-rules/fixtures/policy.yaml, `usage:`), which are
// design v4 §5.4's table. band.test.mjs fails if the two drift apart. Joe's tabs are not one product, so no product's
// rules file is read here.
//
// Reading the file (design §5.4, rail A8: unknown is never zero):
// - no file, a file that is not JSON, no readable time or one in the future (shared pastTime), or a reading older
//   than STALE_AFTER_MIN → unknown;
// - a window that is there but is not a percent and a reset time (save-usage marks it `malformed`), or resets further
//   away than the window is long → unknown; a figure at or above 100 counts as 100 (the limit is reached: red);
// - a window the status line did not carry, or whose reset time has passed → that window is ignored;
// - both windows ignored → unknown.
// Unknown is treated as amber by the hook (usage-hook.mjs).
//
// Only `band` is used. M11's `own_building` is ORCHESTRATE's own share of the week and gates only work the Dispatcher
// starts (M11 usage.mjs header, M3); Joe's tabs read `band`.
//
// CLI: `node band.mjs` prints one plain line, such as `usage: amber (5-hour 82%, resets 14:10)`.

import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
// _test is M11's only export of its window lengths; imported, not copied (I7).
import { bands, _test as M11_SPANS } from '../../modules/M11-dispatcher/usage.mjs';
import { KEYS } from '../../modules/M11-dispatcher/keys.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { USAGE_FILE } from './save-usage.mjs';

// The sample rules file's `usage:` block (fixtures/policy.yaml). pace_min_share is left out: M11 keys.mjs defaults it.
export const LINES = Object.freeze({
  [KEYS.amberPace]: 0.85, [KEYS.amberWeek]: 70, [KEYS.amberH5]: 70, [KEYS.ownBuildingShare]: 70,
  [KEYS.redPace]: 1.0, [KEYS.redWeek]: 85, [KEYS.redH5]: 80,
  [KEYS.reservePct]: 55, [KEYS.noTier1ProdAbove]: 90,
});
export const STALE_AFTER_MIN = 15;
const SPAN_SLACK_MS = 2 * 60_000;
const { H5_MS, WEEK_MS } = M11_SPANS;

// The rules interface M11's `need()` reads (get, then dec or num). Only the lines above answer.
const rules = Object.freeze({
  get: (k) => (Object.hasOwn(LINES, k) ? LINES[k] : undefined),
  dec: (k) => LINES[k],
  num: (k) => LINES[k],
});

// A percent, or NaN. At or above 100 is 100: the limit is reached, which is red, not unknown.
const pct = (x) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.min(x, 100) : NaN);
const unknown = (reason) => ({ band: 'unknown', reason, h5: null, week: null });

/** Turns the saved document into a band. `doc` is the parsed file, or undefined when there is none. */
export function bandFrom(doc, { now = Date.now(), staleMin = STALE_AFTER_MIN } = {}) {
  if (doc === undefined) return unknown('no usage reading yet: the status line has not saved one');
  if (!doc || typeof doc !== 'object') return unknown('the usage reading is not readable');
  // pastTime (I4): ISO text no more than a minute ahead of now, or null.
  const seen = pastTime(doc.observed_at, now);
  if (seen === null) return unknown('the usage reading has no readable time, or one in the future');
  const ageMin = Math.floor((now - seen) / 60_000);
  if (now - seen > staleMin * 60_000) return unknown(`the usage reading is ${ageMin} minutes old`);

  const kept = {};
  const skipped = [];
  for (const [key, name, span] of [['five_hour', '5-hour', H5_MS], ['seven_day', 'week', WEEK_MS]]) {
    const w = doc[key];
    if (w == null) { skipped.push(`no ${name} figure`); continue; }
    if (typeof w !== 'object' || w.malformed === true || Number.isNaN(pct(w.used_percentage))) return unknown(`the ${name} figure is not a percent`);
    if (typeof w.resets_at !== 'number' || !Number.isFinite(w.resets_at)) return unknown(`the ${name} reset time is missing`);
    const r = w.resets_at * 1000;
    if (r <= now) { skipped.push(`the ${name} window reset after this reading`); continue; }
    if (r - now > span + SPAN_SLACK_MS) return unknown(`the ${name} reset time is beyond the window's length`);
    kept[key] = { pct: pct(w.used_percentage), resets: r };
  }
  if (!kept.five_hour && !kept.seven_day) return unknown(skipped.join('; '));

  // M11's reading. With the week ignored, a week of 0% that has just started stands in: it is below every week line
  // and leaves the pace out (no share of the week has gone), so only the 5-hour figure decides. With the 5-hour window
  // ignored, h5 null is M11's "no 5-hour line applies" (L1331).
  const reading = {
    ok: true,
    week: kept.seven_day?.pct ?? 0,
    weekResets: kept.seven_day?.resets ?? now + WEEK_MS,
    h5: kept.five_hour?.pct ?? null,
    observedAt: doc.observed_at,
  };
  const b = bands({ rules, reading, now });
  const reason = b.reason.split(', ').filter((x) => !x.startsWith('own building')).join(', ') || 'within every line';
  return { band: b.band, reason, pace: b.pace, h5: kept.five_hour ?? null, week: kept.seven_day ?? null, skipped };
}

/** Reads the file and returns the band. Never throws. */
export function readBand({ file = USAGE_FILE(), now = Date.now(), staleMin, read = readFileSync } = {}) {
  let text;
  try { text = read(file, 'utf8'); } catch (e) {
    return e?.code === 'ENOENT' ? bandFrom(undefined, { now, staleMin }) : unknown('the usage file could not be read');
  }
  let doc;
  try { doc = JSON.parse(text); } catch { return unknown('the usage reading is not readable'); }
  try { return bandFrom(doc, { now, staleMin }); } catch (e) { return unknown(`the band could not be worked out (${e?.message ?? e})`); }
}

const hhmm = (ms, timeZone) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(ms);
const dayHhmm = (ms, timeZone) => `${new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone }).format(ms)} ${hhmm(ms, timeZone)}`;
const whole = (x) => Math.round(x);

/** One plain line: `usage: amber (5-hour 82%, resets 14:10; week 40%, resets Thu 09:00)`. */
export function describe(b, { timeZone } = {}) {
  if (b.band === 'unknown') return `usage: unknown, treated as amber (${b.reason})`;
  const parts = [];
  if (b.h5) parts.push(`5-hour ${whole(b.h5.pct)}%, resets ${hhmm(b.h5.resets, timeZone)}`);
  if (b.week) parts.push(`week ${whole(b.week.pct)}%, resets ${dayHhmm(b.week.resets, timeZone)}`);
  if (b.pace !== null && b.pace !== undefined) parts.push(`pace ${b.pace.toFixed(2)}`);
  return `usage: ${b.band} (${parts.join('; ')})`;
}

if (isMain(import.meta.url)) {
  let line;
  try { line = describe(readBand()); } catch (e) { line = `usage: unknown, treated as amber (${e?.message ?? e})`; }
  process.stdout.write(`${line}\n`);
}
