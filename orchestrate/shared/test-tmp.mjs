// test-tmp.mjs — temp folders for tests that are always removed, pass or fail.
//
// WHY. Test temp folders that were never removed filled a Mac's disk (lead, 29 Oct 2026). Every orchestrate test that
// needs a folder asks here; tmp-guard.test.mjs fails any orchestrate test code that calls mkdtemp itself (bar the files
// it lists as not switched yet) and any whole run that leaves one of these folders behind. Production scripts may make
// their own run-time folder and remove it themselves (LEAD-CALLS L36).
//
//   import { tempDir } from '../../shared/test-tmp.mjs';
//   const dir = tempDir('m10-reader-');   // a lane or module prefix (PREFIX below), then a name, then '-'   // removed by an after() hook when this test file ends, even on failure
//
// After removing them, the hook checks each folder is gone and fails the run if one is left. Import this module at
// the top of the test file (a static import), never inside a test.
//
// A KILLED RUN. Neither the hook nor the exit handler runs when a test process is killed (a timeout, a closed tab, the
// machine under load): its folders stayed, thousands of them, ~10 GB an hour on a Mac mini (lead, 1 Dec 2026). So each
// process lists what it makes in a small ledger file beside the folders (.bob-test-tmp-<pid>), deleted once they are
// removed. When this module loads, it reads every ledger whose process has ended and removes the folders it lists.

import { mkdtempSync, rmSync, existsSync, chmodSync, readdirSync, lstatSync, appendFileSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, isAbsolute } from 'node:path';
import { after } from 'node:test';

// Every lane's prefixes: a module (m1-, m10-, ...) or one of the names lanes already use. The guard looks for these.
export const PREFIX = /^(m\d{1,2}|orch|air|sg|hist|roles|scan)-([a-z0-9-]*-)?$/;
export const OURS = /^(m\d{1,2}|orch|air|sg|hist|roles|scan)-/;

const made = [];
const ledgers = new Set();
// The ledger's name: a process id, and while one process clears it, `.sweep-<its id>` after it.
export const LEDGER = /^\.bob-test-tmp-(\d+)(?:\.sweep-(\d+))?$/;
const ledgerFor = (dir) => join(dirname(dir), `.bob-test-tmp-${process.pid}`);
// Hooked when this file is first imported, at the top level: an after() first called inside a test body belongs to that
// test only, so the folders later tests make would be left (seen 29 Oct 2026: 57 folders left by one run). The exit
// handler catches a run that ends without the hook (a crash, or a process.exit in a test).
after(removeAll);
process.on('exit', () => { try { removeAll(); } catch { /* the after hook already failed the run */ } });

// A test may have taken write permission off a folder; give it back so the folder can be removed.
function unlock(dir) {
  try { chmodSync(dir, 0o700); } catch { /* gone or not ours */ }
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const p = join(dir, n);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    if (st.isDirectory()) unlock(p);
    else if (!st.isSymbolicLink()) { try { chmodSync(p, 0o600); } catch { /* ignore */ } }
  }
}

function remove(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch { unlock(dir); rmSync(dir, { recursive: true, force: true }); }
}

export function removeAll() {
  for (const dir of made.splice(0)) {
    remove(dir);
    if (existsSync(dir)) throw new Error(`test temp folder left behind: ${dir}`);
  }
  for (const l of ledgers) { try { unlinkSync(l); } catch { /* gone already */ } }
  ledgers.clear();
}

// Is process `pid` still running? EPERM means it runs as someone else: still running.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

/**
 * Remove the folders listed in every ledger in `dir` whose process has ended (a test run that was killed), then the
 * ledger. Only names in `dir` itself that tempDir() could have made; a link is removed, never followed. Never throws.
 * Returns the folders removed.
 */
export function sweepKilled({ dir = tmpdir(), isAlive = alive } = {}) {
  const removed = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return removed; }
  for (const n of names) {
    const m = LEDGER.exec(n);
    if (!m) continue;
    const owner = Number(m[2] ?? m[1]);
    if (owner === process.pid || isAlive(owner)) continue;
    // Claim it first, so two runs starting together don't both clear it.
    const claimed = join(dir, `.bob-test-tmp-${m[1]}.sweep-${process.pid}`);
    try { renameSync(join(dir, n), claimed); } catch { continue; }
    let lines = [];
    try { lines = readFileSync(claimed, 'utf8').split('\n'); } catch { /* unreadable: drop it */ }
    for (const p of lines) {
      if (!p || !isAbsolute(p) || dirname(p) !== dir.replace(/\/+$/, '') || !OURS.test(basename(p))) continue;
      try { remove(p); if (!existsSync(p)) removed.push(p); } catch { /* not ours to remove: leave it */ }
    }
    try { unlinkSync(claimed); } catch { /* gone already */ }
  }
  return removed;
}
sweepKilled();

export function tempDir(prefix) {
  if (typeof prefix !== 'string' || !PREFIX.test(prefix)) throw new Error(`temp prefix must look like m10-name- or orch-: ${prefix}`);
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  const ledger = ledgerFor(dir);
  ledgers.add(ledger);
  appendFileSync(ledger, `${dir}\n`);
  return dir;
}
