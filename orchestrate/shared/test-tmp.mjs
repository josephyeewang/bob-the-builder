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
// removed. When this module loads, it reads every ledger whose process has ended and removes the folders it lists
// (only real folders it could have made, directly in the temp folder; never a link or anything outside it).

import { mkdtempSync, rmSync, existsSync, chmodSync, readdirSync, lstatSync, appendFileSync, readFileSync, renameSync, unlinkSync, writeFileSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { after } from 'node:test';

// Every lane's prefixes: a module (m1-, m10-, ...) or one of the names lanes already use. The guard looks for these.
export const PREFIX = /^(m\d{1,2}|orch|air|sg|hist|roles|scan)-([a-z0-9-]*-)?$/;
export const OURS = /^(m\d{1,2}|orch|air|sg|hist|roles|scan)-/;
// A folder tempDir() made: a prefix, then the 6 letters or digits mkdtemp adds. Nothing else is swept.
export const MADE = /^(m\d{1,2}|orch|air|sg|hist|roles|scan)-([a-z0-9-]*-)?[A-Za-z0-9]{6}$/;

const made = [];
const ledgers = new Set();   // ledgers this process writes
const claims = new Set();    // ledgers this process claimed in a sweep and kept, because a folder would not go
// The ledger's name: a process id, and while one process clears it, `.sweep-<its id>-<random token>` after it (the
// token keeps one sweeper's claim from overwriting another's).
export const LEDGER = /^\.bob-test-tmp-(\d+)(?:\.sweep-(\d+)(?:-[0-9a-f]+)?)?$/;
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

// Remove every folder this process made. One that won't go doesn't stop the rest. A ledger is deleted only once every
// folder it lists is gone; otherwise it is rewritten with the ones left, so a later run can still find them.
export function removeAll() {
  const left = [];
  for (const dir of made.splice(0)) {
    try { remove(dir); } catch { /* checked just below */ }
    if (existsSync(dir)) left.push(dir);
  }
  made.push(...left);
  for (const l of ledgers) {
    const mine = left.filter((d) => ledgerFor(d) === l);
    if (mine.length === 0) { try { unlinkSync(l); } catch { /* gone already */ } ledgers.delete(l); }
    else { try { writeFileSync(l, `${mine.join('\n')}\n`); } catch { /* keep the old one */ } }
  }
  if (left.length) throw new Error(`test temp folder left behind: ${left.join(', ')}`);
}

// Is process `pid` still running? EPERM means it runs as someone else: still running.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

// A ledger line is swept only if it names a folder directly in `dir` (the exact path tempDir() would write: no trailing
// slash, no `..`), with a name tempDir() could have made, that is a real folder (not a link) owned by this user. A
// trailing slash would make rmSync follow a link and delete its target outside the temp folder; a link, or anything
// else, is left alone.
function sweepable(dir, p) {
  if (!p || p !== join(dir, basename(p)) || !MADE.test(basename(p))) return false;
  let st;
  try { st = lstatSync(p); } catch { return false; }
  return st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid();
}

/**
 * Remove the folders listed in every ledger in `dir` whose process has ended (a test run that was killed), then the
 * ledger. Only the folders sweepable() accepts. Never throws. Returns the folders removed.
 *
 * Known cost, left as is: this runs synchronously when the module loads, so a temp folder holding many ledgers or big
 * leftovers slows the first import of every test file until it is cleared. Normally there is nothing to sweep.
 */
export function sweepKilled({ dir = tmpdir(), isAlive = alive } = {}) {
  const removed = [];
  dir = join(dir, '.').replace(/\/+$/, '') || '/';
  let names = [];
  try { names = readdirSync(dir); } catch { return removed; }
  for (const n of names) {
    const m = LEDGER.exec(n);
    if (!m) continue;
    const owner = Number(m[2] ?? m[1]);
    const here = join(dir, n);
    // Our own id on a ledger we did not write is left over from an ended process that had the same id.
    if (owner === process.pid ? (ledgers.has(here) || claims.has(here)) : isAlive(owner)) continue;
    // Claim it first, so two runs starting together don't both clear it.
    const claimed = join(dir, `.bob-test-tmp-${m[1]}.sweep-${process.pid}-${randomBytes(6).toString('hex')}`);
    try { renameSync(here, claimed); } catch { continue; }
    let text = '';
    try { text = readFileSync(claimed, 'utf8'); } catch { /* unreadable: drop it */ }
    // The id may have been given to a new process between the check and the claim; if so, give the ledger back.
    if (owner !== process.pid && isAlive(owner)) {
      try { linkSync(claimed, here); } catch { try { appendFileSync(here, text); } catch { continue; } }
      try { unlinkSync(claimed); } catch { /* gone already */ }
      continue;
    }
    const left = [];
    for (const p of text.split('\n')) {
      if (!sweepable(dir, p)) continue;
      try { remove(p); } catch { /* checked just below */ }
      if (existsSync(p)) left.push(p); else removed.push(p);
    }
    if (left.length === 0) { try { unlinkSync(claimed); } catch { /* gone already */ } }
    else { try { writeFileSync(claimed, `${left.join('\n')}\n`); claims.add(claimed); } catch { /* keep it as it was */ } }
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
