// One pass at a time. launchd never starts a job again while it still runs, but a hand-run pass could overlap it.
// A lock older than `staleMs` is from a pass that died, and is taken over.

import { mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Takes the lock `name` without waiting. → its folder, to give back with releaseLock, or null when another holds it. */
export function takeLock(stateDir, name, staleMs, now = Date.now()) {
  const dir = join(stateDir, `${name}.lock`);
  const take = () => { try { mkdirSync(dir, { mode: 0o700 }); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } };
  if (take()) return dir;
  let age = 0;
  try { age = now - statSync(dir).mtimeMs; } catch { /* gone meanwhile */ }
  if (age < staleMs) return null;
  rmSync(dir, { recursive: true, force: true });
  return take() ? dir : null;
}

/** Gives back a lock takeLock returned. */
export function releaseLock(dir) {
  rmSync(dir, { recursive: true, force: true });
}

/** Whether the lock `name` is held now: it is there, and not yet old enough to be a dead pass's. */
export function lockHeld(stateDir, name, staleMs, now = Date.now()) {
  try { return now - statSync(join(stateDir, `${name}.lock`)).mtimeMs < staleMs; } catch { return false; }
}

export async function withLock(stateDir, name, staleMs, fn, now = Date.now()) {
  const dir = takeLock(stateDir, name, staleMs, now);
  if (!dir) return { ran: false, why: `another ${name} pass is running` };
  try { return { ran: true, result: await fn() }; } finally { releaseLock(dir); }
}
