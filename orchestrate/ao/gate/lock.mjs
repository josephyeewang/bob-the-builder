// One pass at a time. launchd never starts a job again while it still runs, but a hand-run pass could overlap it.
//
// A lock is a folder. Its holder writes who it is inside (holder.json: its process id and when that process started),
// so a lock whose holder is no longer running on this Mac (it was killed, the Mac restarted) is free at once, not an
// hour later. The start time is there because a process id is used again: the same id with another start time is
// another process, so the holder is gone. Where that record can't be read (an older lock, a holder that had not
// written it yet, a Mac where process start times can't be read), a lock is a dead pass's once it is older than
// `staleMs`, as before. A lock older than `staleMs` is taken over whoever holds it.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HOLDER = 'holder.json';

/** Whether a process with that id is running on this Mac (one we may not signal is running). */
function running(pidId) {
  try { process.kill(pidId, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

/** When that process started, as `ps` words it (the same words for the same process every time), or null when unread. */
function startOf(pidId) {
  try {
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pidId)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    return out.trim() || null;
  } catch { return null; }
}

/** How processes are looked at; tests give their own. */
export const realProcs = Object.freeze({ pid: process.pid, running, startOf });

let ownStart; // this process's start, read once
const myStart = (procs) => {
  if (procs !== realProcs) return procs.startOf(procs.pid);
  if (ownStart === undefined) ownStart = startOf(process.pid);
  return ownStart;
};

/** A lock folder's holder record → { pid, started }, or null when there is none that can be read. */
function holderOf(dir) {
  try {
    const h = JSON.parse(readFileSync(join(dir, HOLDER), 'utf8'));
    return Number.isInteger(h?.pid) && h.pid > 0 && typeof h.started === 'string' && h.started ? { pid: h.pid, started: h.started } : null;
  } catch { return null; }
}

/**
 * What a lock folder is now → 'free' (not there), 'held', or why it may be taken over: 'dead' (its holder is not
 * running on this Mac any more) or 'old' (older than staleMs). A holder whose start time can't be read now is taken
 * to be running.
 */
function stateOf(dir, staleMs, now, procs) {
  let age;
  try { age = now - statSync(dir).mtimeMs; } catch { return 'free'; }
  if (age >= staleMs) return 'old';
  const h = holderOf(dir);
  if (!h) return 'held';
  if (!procs.running(h.pid)) return 'dead';
  const started = procs.startOf(h.pid);
  return started !== null && started !== h.started ? 'dead' : 'held';
}

/**
 * Takes the lock `name` without waiting. → its folder, to give back with releaseLock, or null when another holds it.
 * `onTakeover(why)`: told when the lock was a dead pass's and is taken over ('dead' | 'old', as stateOf).
 */
export function takeLock(stateDir, name, staleMs, now = Date.now(), { procs = realProcs, onTakeover = null } = {}) {
  const dir = join(stateDir, `${name}.lock`);
  const take = () => {
    try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    // Who holds it. A record that can't be written leaves the lock to its age, as before.
    try {
      const started = myStart(procs);
      if (started) writeFileSync(join(dir, HOLDER), `${JSON.stringify({ pid: procs.pid, started })}\n`, { mode: 0o600 });
    } catch { /* no record: the lock is judged by its age */ }
    return true;
  };
  if (take()) return dir;
  const state = stateOf(dir, staleMs, now, procs);
  if (state === 'held') return null;
  rmSync(dir, { recursive: true, force: true });
  if (!take()) return null;
  if (state !== 'free' && onTakeover) onTakeover(state);
  return dir;
}

/** Gives back a lock takeLock returned. */
export function releaseLock(dir) {
  rmSync(dir, { recursive: true, force: true });
}

/** Whether the lock `name` is held now: it is there, its holder is still running (where that can be read), and it is not older than staleMs. */
export function lockHeld(stateDir, name, staleMs, now = Date.now(), { procs = realProcs } = {}) {
  return stateOf(join(stateDir, `${name}.lock`), staleMs, now, procs) === 'held';
}

export async function withLock(stateDir, name, staleMs, fn, now = Date.now()) {
  const dir = takeLock(stateDir, name, staleMs, now);
  if (!dir) return { ran: false, why: `another ${name} pass is running` };
  try { return { ran: true, result: await fn() }; } finally { releaseLock(dir); }
}
