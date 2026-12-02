#!/usr/bin/env node
// save-usage.mjs — keeps the latest subscription usage that Claude Code's status line sees, in ~/.bob/usage.json.
//
// WHY. ORCHESTRATE slows work down before the subscription limit, never at it (design v4 §5.4). Since the 1 Dec 2026
// re-plan (design §0.1) it runs in the owner's normal tabs, so the usage comes from the one place Claude Code hands it
// out: the status line's JSON on stdin (`rate_limits.five_hour` and `rate_limits.seven_day`, each with
// `used_percentage` and `resets_at` in epoch seconds). Hooks are not given usage. The status line script tees its stdin
// here; band.mjs reads the file.
//
// RULES. Fast, silent, never loud: no output on any path, and every error exits 0, so a broken file never breaks the
// status line. The file is written atomically (a temporary file, then a rename) with mode 0600.
//
// What is written: { v: 1, source: 'statusline', observed_at, five_hour, seven_day }, each window
// { used_percentage, resets_at }, or { malformed: true } when the status line carried it but not as a number and a
// reset time, or with a reset further away than the window is long (band.mjs reads that as unknown, never as 0%), or null when the status line did not carry it. Nothing is
// written when neither window is there (a session shows no usage before its first answer from the API).
//
// Several tabs write the same file. A tab that has been idle still shows the figure from its last answer, which can be
// lower than a busier tab's newer one, or belong to a window that has already reset. So, window by window:
// - a new window whose reset time is at or before now is dropped (the file's window is kept);
// - a new window that resets earlier than the file's (beyond SAME_WINDOW_MS) never replaces it: it is older;
// - within one window (the same reset time) usage only grows, so the higher figure is kept;
// - a malformed new window never replaces a good one still running; with none, it is kept as malformed;
// - a window the new reading lacks is carried over from the file; band.mjs ignores it once its reset has passed.

import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, basename, join } from 'node:path';
import { pastTime } from '../../shared/still-waiting.mjs';
import { isMain } from './is-main.mjs';
// _test is M11's only export of its window lengths; imported, not copied (I7).
import { _test as M11_SPANS } from '../../modules/M11-dispatcher/usage.mjs';

export const USAGE_FILE = () => process.env.BOB_USAGE_FILE || join(homedir(), '.bob', 'usage.json');
// Two readings of one window can carry reset times a little apart; within this they are the same window.
export const SAME_WINDOW_MS = 120_000;
// The status line runs often. A reading that changes nothing and is this fresh is not written again (creating and
// renaming a file is the slow part).
export const REWRITE_AFTER_MS = 30_000;
// A temporary file this old was left by a writer that stopped between write and rename; it is removed on the next write.
export const OLD_TMP_MS = 60_000;
export const MALFORMED = Object.freeze({ malformed: true });
// A reset time may sit this far past the window's length (clock drift) before the window counts as malformed.
export const SPAN_SLACK_MS = 2 * 60_000;
// Each window's length, by its key in the status line.
export const SPANS = Object.freeze({ five_hour: M11_SPANS.H5_MS, seven_day: M11_SPANS.WEEK_MS });

const num = (x) => typeof x === 'number' && Number.isFinite(x);
const good = (w) => Boolean(w) && !w.malformed;

/**
 * One window: null when it is not there, MALFORMED when it is there but unreadable, else { used_percentage, resets_at }.
 * Given `now` and the window's length `span`, a reset further away than the length (plus SPAN_SLACK_MS) is MALFORMED
 * too: no such window exists, and as MALFORMED it can never win the merge.
 */
export function windowFrom(w, { now, span } = {}) {
  if (w === undefined || w === null) return null;
  if (typeof w !== 'object' || w.malformed === true) return MALFORMED;
  if (!num(w.used_percentage) || w.used_percentage < 0 || !num(w.resets_at) || w.resets_at <= 0) return MALFORMED;
  if (num(now) && num(span) && w.resets_at * 1000 - now > span + SPAN_SLACK_MS) return MALFORMED;
  return { used_percentage: w.used_percentage, resets_at: w.resets_at };
}

/** The window to keep, from the file's (`prev`) and the new reading's (`next`); see the header. */
export function mergeWindow(prev, next, now) {
  prev = prev ?? null;
  if (next === null || next === undefined) return prev;
  if (next.malformed) return good(prev) && prev.resets_at * 1000 > now ? prev : MALFORMED;
  if (next.resets_at * 1000 <= now) return prev;
  if (!good(prev)) return next;
  const gap = (next.resets_at - prev.resets_at) * 1000;
  if (gap < -SAME_WINDOW_MS) return prev;
  if (gap <= SAME_WINDOW_MS && prev.used_percentage > next.used_percentage) return { ...next, used_percentage: prev.used_percentage };
  return next;
}

function readPrev(file, now) {
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'));
    const seen = pastTime(d?.observed_at, now);
    return { five_hour: windowFrom(d?.five_hour, { now, span: SPANS.five_hour }), seven_day: windowFrom(d?.seven_day, { now, span: SPANS.seven_day }), seen };
  } catch {
    return { five_hour: null, seven_day: null, seen: null };
  }
}

function removeOldTmp(file) {
  try {
    const dir = dirname(file);
    const stem = `${basename(file)}.`;
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(stem) || !name.endsWith('.tmp')) continue;
      try { if (Date.now() - statSync(join(dir, name)).mtimeMs > OLD_TMP_MS) rmSync(join(dir, name), { force: true }); } catch { /* next one */ }
    }
  } catch { /* nothing to clean */ }
}

/** Saves the reading in `input` (the status line's JSON text). Returns { written, reason? }; never throws. */
export function saveUsage({ input, file = USAGE_FILE(), now = Date.now() } = {}) {
  let tmp = null;
  try {
    const rl = JSON.parse(input)?.rate_limits;
    const h5 = windowFrom(rl?.five_hour, { now, span: SPANS.five_hour });
    const week = windowFrom(rl?.seven_day, { now, span: SPANS.seven_day });
    if (!h5 && !week) return { written: false, reason: 'no usage in the status line yet' };
    const prev = readPrev(file, now);
    const doc = {
      v: 1,
      source: 'statusline',
      observed_at: new Date(now).toISOString(),
      five_hour: mergeWindow(prev.five_hour, h5, now),
      seven_day: mergeWindow(prev.seven_day, week, now),
    };
    const same = JSON.stringify([doc.five_hour, doc.seven_day]) === JSON.stringify([prev.five_hour, prev.seven_day]);
    if (same && prev.seen !== null && now >= prev.seen && now - prev.seen < REWRITE_AFTER_MS) return { written: false, reason: 'unchanged and fresh' };
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    tmp = `${file}.${process.pid}.${now}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(doc)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
    tmp = null;
    removeOldTmp(file);
    return { written: true, doc };
  } catch (e) {
    if (tmp) { try { rmSync(tmp, { force: true }); } catch { /* nothing to do */ } }
    return { written: false, reason: String(e?.message ?? e) };
  }
}

if (isMain(import.meta.url)) {
  try { saveUsage({ input: readFileSync(0, 'utf8') }); } catch { /* silent by design */ }
  process.exit(0);
}
