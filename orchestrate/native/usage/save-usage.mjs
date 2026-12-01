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
// { used_percentage, resets_at } or null when the status line did not carry it. Nothing is written when neither window
// is there (a session shows no usage before its first answer from the API).
//
// Several tabs write the same file. A tab that has been idle still shows the figure from its last answer, which can be
// lower than a busier tab's newer one. Within one window (the same reset time) usage only grows, so the higher figure
// is kept. A window the new reading lacks is carried over from the file; band.mjs ignores it once its reset has passed.

import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pastTime } from '../../shared/still-waiting.mjs';

export const USAGE_FILE = () => process.env.BOB_USAGE_FILE || join(homedir(), '.bob', 'usage.json');
// Two readings of one window can carry reset times a little apart; within this they are the same window.
export const SAME_WINDOW_MS = 120_000;
// The status line runs often. A reading that changes nothing and is this fresh is not written again (creating and
// renaming a file is the slow part).
export const REWRITE_AFTER_MS = 30_000;

const num = (x) => typeof x === 'number' && Number.isFinite(x);

/** One window from the status line, or null when it is missing or not numbers. */
export function windowFrom(w) {
  if (!w || typeof w !== 'object') return null;
  if (!num(w.used_percentage) || !num(w.resets_at)) return null;
  return { used_percentage: w.used_percentage, resets_at: w.resets_at };
}

/** The window to keep: the new one, but the old figure when it is the same window and higher. */
export function mergeWindow(prev, next) {
  if (!next) return prev ?? null;
  if (prev && Math.abs(prev.resets_at - next.resets_at) * 1000 <= SAME_WINDOW_MS && prev.used_percentage > next.used_percentage) {
    return { ...next, used_percentage: prev.used_percentage };
  }
  return next;
}

function readPrev(file, now) {
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'));
    const seen = pastTime(d?.observed_at, now);
    return { five_hour: windowFrom(d?.five_hour), seven_day: windowFrom(d?.seven_day), seen };
  } catch {
    return { five_hour: null, seven_day: null, seen: null };
  }
}

/** Saves the reading in `input` (the status line's JSON text). Returns { written, reason? }; never throws. */
export function saveUsage({ input, file = USAGE_FILE(), now = Date.now() } = {}) {
  let tmp = null;
  try {
    const rl = JSON.parse(input)?.rate_limits;
    const h5 = windowFrom(rl?.five_hour);
    const week = windowFrom(rl?.seven_day);
    if (!h5 && !week) return { written: false, reason: 'no usage in the status line yet' };
    const prev = readPrev(file, now);
    const doc = {
      v: 1,
      source: 'statusline',
      observed_at: new Date(now).toISOString(),
      five_hour: mergeWindow(prev.five_hour, h5),
      seven_day: mergeWindow(prev.seven_day, week),
    };
    const same = JSON.stringify([doc.five_hour, doc.seven_day]) === JSON.stringify([prev.five_hour, prev.seven_day]);
    if (same && prev.seen !== null && now >= prev.seen && now - prev.seen < REWRITE_AFTER_MS) return { written: false, reason: 'unchanged and fresh' };
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    tmp = `${file}.${process.pid}.${now}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(doc)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
    tmp = null;
    return { written: true, doc };
  } catch (e) {
    if (tmp) { try { rmSync(tmp, { force: true }); } catch { /* nothing to do */ } }
    return { written: false, reason: String(e?.message ?? e) };
  }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (isMain()) {
  try { saveUsage({ input: readFileSync(0, 'utf8') }); } catch { /* silent by design */ }
  process.exit(0);
}
