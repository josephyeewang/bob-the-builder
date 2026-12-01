#!/usr/bin/env node
// The main tab's merge, refusing an unreviewed head (design §0.1: helpers open pull requests, the main tab merges).
// On one reading of the pull request it merges only when its checks are green on the current head (the AO gate's own
// checksGreen) AND a "bob/review" success status sits on that exact head (isStampStatus), and the merge names that head
// (`gh pr merge --squash --match-head-commit <sha>`), so a commit pushed after the reading is refused by GitHub too.
// Otherwise it prints why and merges nothing.
//
//   node orchestrate/native/review/merge-pr.mjs <owner/repo> <pr-number> [--allow-no-checks]
//   Exit: 0 merged · 1 not merged
//
// What it trusts: the bob/review status, which any login with write access to the repository could post. In the
// native setup every tab runs as the owner, and helpers never merge, so the status is the line it holds; the local
// stamp files (~/.bob/review/stamps) are a record, not checked here, because the review may have run on another Mac.

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { readPr, checksGreen } from '../../ao/gate/github.mjs';
import { HEX40 } from '../../ao/review/stamp.mjs';
import { nativeConfig } from './config.mjs';
import { reviewState, repoAndPr } from './pr.mjs';

const short = (sha) => String(sha).slice(0, 7);

/** → { merge: true, head } | { merge: false, why } — on one reading of the pull request. */
export function mayMerge(view, { allowNoChecks = false } = {}) {
  if (view.state !== 'OPEN') return { merge: false, why: `it is ${String(view.state).toLowerCase()}, not open` };
  if (view.draft) return { merge: false, why: 'it is a draft' };
  if (!HEX40.test(view.head ?? '')) return { merge: false, why: 'it names no head commit' };
  const g = checksGreen(view.checks, { allowNoChecks });
  if (!g.green) return { merge: false, why: `its checks are not green on ${short(view.head)}: ${g.why}` };
  const st = reviewState(view.checks);
  if (st !== 'SUCCESS') {
    return { merge: false, why: st === null
      ? `${short(view.head)} has not been reviewed: run review-pr.mjs first`
      : `the review of ${short(view.head)} is ${st.toLowerCase()}, not passed${st === 'FAILURE' ? ': fix the findings on the pull request and push' : ''}` };
  }
  return { merge: true, head: view.head };
}

export async function mergeOne({ io, repo, n, allowNoChecks = false, print }) {
  let view;
  try { view = await readPr(io, repo, n); } catch (e) { print(`Not merged: ${e.message}`); return 1; }
  const d = mayMerge(view, { allowNoChecks });
  if (!d.merge) { print(`Not merged: ${repo}#${n}: ${d.why}.`); return 1; }
  const r = await io.gh(['pr', 'merge', String(n), '--repo', repo, '--squash', '--match-head-commit', d.head]);
  if (r.code !== 0) { print(`Not merged: GitHub refused ${repo}#${n} at ${short(d.head)}: ${String(r.stderr).trim().slice(0, 300)}`); return 1; }
  print(`Merged ${repo}#${n} at ${short(d.head)} (reviewed, checks green).`);
  return 0;
}

export function parseArgs(argv) {
  const allowNoChecks = argv.includes('--allow-no-checks');
  const rest = argv.filter((a) => a !== '--allow-no-checks');
  const usage = 'usage: merge-pr.mjs <owner/repo> <pr-number> [--allow-no-checks]';
  const t = repoAndPr(rest, usage);
  return t.error ? t : { ...t, allowNoChecks };
}

export async function main(argv = process.argv.slice(2), { io, print = (l) => console.log(l) } = {}) {
  const o = parseArgs(argv);
  if (o.error) { print(o.error); return 1; }
  if (!io) {
    try { io = realIo(nativeConfig()); } catch (e) { print(`merge-pr: ${e.message}`); return 1; }
  }
  return mergeOne({ io, repo: o.repo, n: o.n, allowNoChecks: o.allowNoChecks, print });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`merge-pr: ${e.message}`); process.exitCode = 1; });
}
