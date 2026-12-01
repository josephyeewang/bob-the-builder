// One pass at a time. launchd never starts a job again while it still runs, but a hand-run pass could overlap it.
// A lock older than `staleMs` is from a pass that died, and is taken over.

import { mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export async function withLock(stateDir, name, staleMs, fn, now = Date.now()) {
  const dir = join(stateDir, `${name}.lock`);
  const take = () => { try { mkdirSync(dir, { mode: 0o700 }); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } };
  if (!take()) {
    let age = 0;
    try { age = now - statSync(dir).mtimeMs; } catch { /* gone meanwhile */ }
    if (age < staleMs) return { ran: false, why: `another ${name} pass is running` };
    rmSync(dir, { recursive: true, force: true });
    if (!take()) return { ran: false, why: `another ${name} pass is running` };
  }
  try { return { ran: true, result: await fn() }; } finally { rmSync(dir, { recursive: true, force: true }); }
}
