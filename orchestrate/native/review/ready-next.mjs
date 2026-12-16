// After a merge, what is ready to start next: when Bob has orchestrate/native/next/ready.mjs, merge-pr.mjs runs
// `node <bob>/orchestrate/native/next/ready.mjs <repo-path>` and prints its output under the heading "Ready next".
// No such file: nothing is printed. The product's checkout is --path when given, else the folder merge-pr.mjs runs in
// when its origin remote is that repository; neither: one line says so.
//
//   readyNext({ repo, path, print, script, exists, run, here }) → { ran: bool, why? }
//   run(checkoutDir) → { code, stdout, stderr }: runs READY_SCRIPT, and only it, on that folder (tests pass their own).

import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { githubRepoOf } from './launchd.mjs';

const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const READY_SCRIPT = join(BOB, 'orchestrate', 'native', 'next', 'ready.mjs');
export const READY_TIMEOUT_MS = 60_000;

/** The checkout of `repo` this process runs in → its folder, or null. */
export function checkoutHere(repo, startDir = process.cwd()) {
  try {
    const topDir = execFileSync('git', ['-C', startDir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const url = execFileSync('git', ['-C', topDir, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return githubRepoOf(url)?.toLowerCase() === repo.toLowerCase() ? topDir : null;
  } catch { return null; }
}

const readyScriptPath = READY_SCRIPT;
const runReady = (checkoutDir) => new Promise((resolve) => {
  execFile(process.execPath, [readyScriptPath, checkoutDir], { encoding: 'utf8', timeout: READY_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (e, stdout, stderr) => {
    resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? e?.message ?? '') });
  });
});

export async function readyNext({ repo, path = null, print, script = READY_SCRIPT, exists = existsSync, run = runReady, here = checkoutHere }) {
  if (!exists(script)) return { ran: false, why: 'absent' };
  const dir = path ?? here(repo);
  if (!dir) {
    print(`Ready next: not read, since no checkout of ${repo} is known here (run merge-pr.mjs from that checkout, or pass --path <folder>).`);
    return { ran: false, why: 'no-checkout' };
  }
  const r = await run(dir);
  print('Ready next');
  const out = r.stdout.trim();
  print(out || '(ready.mjs printed nothing)');
  if (r.code !== 0) print(`(ready.mjs ended ${r.code}${r.stderr.trim() ? `: ${r.stderr.trim().slice(0, 300)}` : ''})`);
  return { ran: true };
}
