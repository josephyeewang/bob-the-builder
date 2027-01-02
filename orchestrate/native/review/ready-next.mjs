// After a merge, what is ready to start next: when Bob has orchestrate/native/next/ready.mjs, merge-pr.mjs runs
// `node <bob>/orchestrate/native/next/ready.mjs <repo-path>` and prints its output under the heading "Ready next".
// No such file: nothing is printed. The product's checkout is --path when given, else the folder merge-pr.mjs runs in
// when its origin remote is that repository; neither: one line says so.
//
// The rows the merge just finished are left out of that list: the checkout has not pulled the tick yet, so their files
// still say `building`, and without this the row just merged could top "ready to start". merge-pr.mjs passes the rows
// the merged pull request names (`merged`); ready.mjs gets them as --merged, counts them as done (so a row waiting on
// one is offered) and says which it left out.
//
//   readyNext({ repo, path, merged, print, script, exists, run, here }) → { ran: bool, why? }
//   run(checkoutDir, { merged }) → { code, stdout, stderr }: runs READY_SCRIPT, and only it, on that folder (tests
//   pass their own).

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { originUrlOf } from './launchd.mjs';
import { repoFromUrl } from './config.mjs';
import { foldKey } from '../../shared/plan-fingerprint.mjs';
import { NO_RECORD_ENV } from '../next/common.mjs';

/** Two owner/repo names for the same repository (GitHub ignores letter case): compared by the shared fold. */
const sameRepo = (a, b) => typeof a === 'string' && foldKey(a) !== null && foldKey(a) === foldKey(String(b));

// orchestrate/native/next/ready.mjs, named from this folder (orchestrate/native/review), so an installed copy finds it.
export const READY_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'next', 'ready.mjs');
export const READY_TIMEOUT_MS = 60_000;

/**
 * The checkout of `repo` this process runs in → its top folder, or null: the nearest folder at or above `startDir`
 * holding `.git`, when its origin remote is that repository. It reads files and starts no git.
 */
export function checkoutHere(repo, startDir = process.cwd(), { has = existsSync, originOf = originUrlOf } = {}) {
  for (let dir = startDir; ; dir = dirname(dir)) {
    if (has(join(dir, '.git'))) return sameRepo(repoFromUrl(originOf(dir)), repo) ? dir : null;
    if (dirname(dir) === dir) return null;
  }
}

const readyScriptPath = READY_SCRIPT;
/** Row ids as ready.mjs's --merged takes them: the well-formed ones, once each, comma-separated ('' for none). */
export const mergedArg = (merged) => [...new Set((Array.isArray(merged) ? merged : []).map((x) => String(x).trim()).filter((x) => /^R-[A-Za-z0-9._-]{1,120}$/.test(x)))].join(',');

/**
 * Runs ready.mjs on the checkout. env: the child's environment (tests give it a throwaway HOME). merged: the rows the
 * merge just finished, which ready.mjs leaves out (--merged). It always runs with NO_RECORD_ENV set: right after a
 * merge the checkout has not pulled the merge or its tick, so that look is not one the scorecard should read.
 */
export const runReady = (checkoutDir, { env = process.env, merged = [] } = {}) => new Promise((resolve) => {
  const left = mergedArg(merged);
  execFile(process.execPath, [readyScriptPath, checkoutDir, ...(left ? ['--merged', left] : [])], { encoding: 'utf8', timeout: READY_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: { ...env, [NO_RECORD_ENV]: '1' } }, (e, stdout, stderr) => {
    resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? e?.message ?? '') });
  });
});

export async function readyNext({ repo, path = null, merged = [], print, script = READY_SCRIPT, exists = existsSync, run = runReady, here = checkoutHere }) {
  if (!exists(script)) return { ran: false, why: 'absent' };
  const dir = path ?? here(repo);
  if (!dir) {
    print(`Ready next: not read, since no checkout of ${repo} is known here (run merge-pr.mjs from that checkout, or pass --path <folder>).`);
    return { ran: false, why: 'no-checkout' };
  }
  const r = await run(dir, { merged });
  print('Ready next');
  const out = r.stdout.trim();
  print(out || '(ready.mjs printed nothing)');
  if (r.code !== 0) print(`(ready.mjs ended ${r.code}${r.stderr.trim() ? `: ${r.stderr.trim().slice(0, 300)}` : ''})`);
  return { ran: true };
}
