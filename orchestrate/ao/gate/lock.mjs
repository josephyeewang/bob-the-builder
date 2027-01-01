// One pass at a time. launchd never starts a job again while it still runs, but a hand-run pass could overlap it.
//
// A lock is a folder. Its holder writes who it is inside (holder.json: its process id, when that process started, and
// a word of its own for this one taking), so a lock whose holder is no longer running on this Mac (it was killed, the
// Mac restarted) is free at once, not an hour later. "No longer running" is the record module's one test
// (M9-record/lock.mjs processDead, lesson L830): the process is gone, or its id now belongs to a process with another
// start time, both read in UTC and one fixed shape so a change of time zone or language never makes a running holder
// look gone; anything that can't be read or compared counts as still running. Where there is no record to read (an
// older lock, a holder that had not written it yet), a lock is a dead pass's once it is older than `staleMs`, as
// before. A lock older than `staleMs` is taken over whoever holds it.
//
// takeLock gives back a handle, and releaseLock removes the folder only while it is still that handle's: a pass whose
// lock was taken over (it ran past staleMs) does not remove the lock of the pass that took it.

import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { processDead, ownPidStart, realProbe } from '../../modules/M9-record/lock.mjs';

const HOLDER = 'holder.json';

/** Who takes locks here: this process. Tests give their own. */
export const realSelf = Object.freeze({ pid: process.pid, start: () => ownPidStart() });

/** A lock folder's holder record → { pid, pid_start, nonce }, or null when there is none that can be read. */
function holderOf(dir) {
  try {
    const h = JSON.parse(readFileSync(join(dir, HOLDER), 'utf8'));
    return Number.isInteger(h?.pid) && h.pid > 0 ? { pid: h.pid, pid_start: h.pid_start ?? null, nonce: typeof h.nonce === 'string' ? h.nonce : null } : null;
  } catch { return null; }
}

/**
 * What a lock folder is now → 'free' (not there), 'held', or why it may be taken over: 'dead' (its holder is provably
 * not running on this Mac any more), 'old' (older than staleMs; its holder may still run) or 'broken' (a link that
 * leads nowhere sits at the lock's path: no pass makes one, nobody holds it, and left there it would block the lock
 * for good). `look`: how the folder is read (tests).
 */
function stateOf(dir, staleMs, now, probe, look = statSync) {
  let age;
  try { age = now - look(dir).mtimeMs; } catch {
    try { return lstatSync(dir).isSymbolicLink() ? 'broken' : 'free'; } catch { return 'free'; }
  }
  if (age >= staleMs) return 'old';
  const h = holderOf(dir);
  return h && processDead(h, probe) ? 'dead' : 'held';
}

/**
 * Takes the lock `name` without waiting. → a handle { dir, nonce }, to give back with releaseLock, or null when
 * another holds it. `onTakeover(why)`: told when the lock was another pass's and is taken over ('dead' | 'old', as
 * stateOf; a broken link cleared away is nobody's pass and is not told). `probe`: how a process is looked at
 * (M9-record/lock.mjs realProbe); `self`: who takes it; `look`: how the lock folder is read (tests).
 */
export function takeLock(stateDir, name, staleMs, now = Date.now(), { probe = realProbe, self = realSelf, onTakeover = null, look = statSync } = {}) {
  const dir = join(stateDir, `${name}.lock`);
  const nonce = randomBytes(8).toString('hex');
  const take = () => {
    try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    // Who holds it. A record that can't be written leaves the lock to its age, as before; what was written of it is
    // removed, since half a record would carry no word and the taker could never give the lock back (releaseLock).
    try { writeFileSync(join(dir, HOLDER), `${JSON.stringify({ pid: self.pid, pid_start: self.start(), nonce })}\n`, { mode: 0o600 }); } catch {
      try { rmSync(join(dir, HOLDER), { force: true }); } catch { /* nothing to remove */ }
    }
    return true;
  };
  if (take()) return { dir, nonce };
  const state = stateOf(dir, staleMs, now, probe, look);
  if (state === 'held') return null;
  // 'free': it went away between the two looks. Nothing is removed then: a third taker may hold it by now.
  // 'broken': only the link is removed (unlink never removes a folder, so a taker's lock that replaced it is safe).
  if (state === 'broken') { try { unlinkSync(dir); } catch { return null; } }
  else if (state !== 'free') rmSync(dir, { recursive: true, force: true });
  if (!take()) return null;
  if ((state === 'dead' || state === 'old') && onTakeover) onTakeover(state);
  return { dir, nonce };
}

/**
 * Gives back a lock takeLock returned, only while it is still that taking's: the folder's record carries its word.
 * A folder that is another taking's now (this one was taken over), or is gone, is left alone. → whether it was removed.
 * A folder with no record at all (it could not be written) is taken to be this one's, as before.
 */
export function releaseLock(lock) {
  if (!lock || typeof lock.dir !== 'string') return false;
  let text;
  try { text = readFileSync(join(lock.dir, HOLDER), 'utf8'); } catch (e) {
    if (e?.code !== 'ENOENT') return false;
    try { statSync(lock.dir); } catch { return false; } // the folder itself is gone
    text = null; // a folder with no record
  }
  if (text !== null) {
    let nonce;
    try { nonce = JSON.parse(text)?.nonce; } catch { return false; }
    if (nonce !== lock.nonce) return false;
  }
  rmSync(lock.dir, { recursive: true, force: true });
  return true;
}

/** Whether the lock `name` is held now: it is there, its holder is not provably gone, and it is not older than staleMs. */
export function lockHeld(stateDir, name, staleMs, now = Date.now(), { probe = realProbe } = {}) {
  return stateOf(join(stateDir, `${name}.lock`), staleMs, now, probe) === 'held';
}

export async function withLock(stateDir, name, staleMs, fn, now = Date.now()) {
  const lock = takeLock(stateDir, name, staleMs, now);
  if (!lock) return { ran: false, why: `another ${name} pass is running` };
  try { return { ran: true, result: await fn() }; } finally { releaseLock(lock); }
}
