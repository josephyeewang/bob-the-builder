#!/usr/bin/env node
// The main tab's merge, refusing an unreviewed head (design §0.1: helpers open pull requests, the main tab merges).
// It merges only a pull request into the default branch (or --base) whose checks are all green on the current head
// (the AO gate's own checksGreen, refusing a list gh may have cut at 100) AND whose head's newest bob/review status is a
// success posted by the owner's own login (`gh api user`), with no Material verdict ever posted on that head. The merge
// names that head (`gh pr merge --squash --match-head-commit <sha>`), so a commit pushed after the reading is refused by
// GitHub too. Otherwise it prints why and merges nothing.
//
//   node orchestrate/native/review/merge-pr.mjs <owner/repo> <pr-number> [--allow-no-checks] [--base <branch>]
//   Exit: 0 merged · 1 not merged
//
// Why the poster is checked: a status's name is not proof. Anyone with write access, or a workflow in the pull request
// itself using its GITHUB_TOKEN, can post "bob/review: success"; only the owner's login (the one review-pr.mjs runs
// as) counts. --allow-no-checks is refused when the repository has workflow files or the head has any check suite,
// since checks may still be on their way. The local stamp files (~/.bob/review/stamps) are a record, not checked here,
// because the review may have run on another Mac.

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { readPr, checksGreen, isStampStatus } from '../../ao/gate/github.mjs';
import { HEX40 } from '../../ao/review/stamp.mjs';
import { nativeConfig } from './config.mjs';
import { takeBase, latestReview, ownerLogin, defaultBranch, ciPresent, checksCut, repoAndPr } from './pr.mjs';

const short = (sha) => String(sha).slice(0, 7);

/**
 * → { merge: true, head } | { merge: false, why } — on one reading of the pull request and of its head's statuses.
 * facts: base (the branch it must target), login (the owner gh runs as), review (pr.mjs latestReview of the head),
 * ci (pr.mjs ciPresent, read only when the head has no checks and --allow-no-checks was given).
 */
export function mayMerge(view, { allowNoChecks = false, base, login, review = null, ci = null } = {}) {
  if (view.state !== 'OPEN') return { merge: false, why: `it is ${String(view.state).toLowerCase()}, not open` };
  if (view.draft) return { merge: false, why: 'it is a draft' };
  if (!HEX40.test(view.head ?? '')) return { merge: false, why: 'it names no head commit' };
  if (view.base !== base) return { merge: false, why: `it targets ${view.base}, not ${base} (pass --base ${view.base} if that is meant)` };
  const cut = checksCut(view.checks);
  if (cut) return { merge: false, why: cut };
  const g = checksGreen(view.checks, { allowNoChecks });
  if (!g.green) return { merge: false, why: `its checks are not green on ${short(view.head)}: ${g.why}` };
  if (allowNoChecks && !view.checks.some((c) => !isStampStatus(c))) {
    if (!ci) return { merge: false, why: 'whether checks may still appear was not read' };
    if (ci.present) return { merge: false, why: `--allow-no-checks is only for a repository with no checks at all, and ${ci.why}` };
  }
  if (!review) return { merge: false, why: `${short(view.head)} has not been reviewed: run review-pr.mjs first` };
  if (review.materialSeen) return { merge: false, why: `${short(view.head)} has a Material verdict: fix the findings on the pull request and push` };
  if (review.state !== 'SUCCESS') return { merge: false, why: `the review of ${short(view.head)} is ${review.state.toLowerCase()}, not passed` };
  if (!login || review.by !== login) return { merge: false, why: `the bob/review success on ${short(view.head)} was posted by ${review.by || 'an unknown login'}, not by ${login || 'you'}, so it is not trusted: run review-pr.mjs` };
  return { merge: true, head: view.head };
}

export async function mergeOne({ io, repo, n, allowNoChecks = false, base = null, print }) {
  let d;
  try {
    const view = await readPr(io, repo, n);
    const [into, login, review] = await Promise.all([base ?? defaultBranch(io, repo), ownerLogin(io), HEX40.test(view.head ?? '') ? latestReview(io, repo, view.head) : null]);
    const noChecks = !view.checks.some((c) => !isStampStatus(c));
    const ci = allowNoChecks && noChecks && HEX40.test(view.head ?? '') ? await ciPresent(io, repo, view.head) : null;
    d = mayMerge(view, { allowNoChecks, base: into, login, review, ci });
  } catch (e) { print(`Not merged: ${e.message}`); return 1; }
  if (!d.merge) { print(`Not merged: ${repo}#${n}: ${d.why}.`); return 1; }
  const r = await io.gh(['pr', 'merge', String(n), '--repo', repo, '--squash', '--match-head-commit', d.head]);
  if (r.code !== 0) { print(`Not merged: GitHub refused ${repo}#${n} at ${short(d.head)}: ${String(r.stderr).trim().slice(0, 300)}`); return 1; }
  print(`Merged ${repo}#${n} at ${short(d.head)} (reviewed, checks green).`);
  return 0;
}

export function parseArgs(argv) {
  const allowNoChecks = argv.includes('--allow-no-checks');
  const usage = 'usage: merge-pr.mjs <owner/repo> <pr-number> [--allow-no-checks] [--base <branch>]';
  const b = takeBase(argv.filter((a) => a !== '--allow-no-checks'), usage);
  if (b.error) return b;
  const t = repoAndPr(b.rest, usage);
  return t.error ? t : { ...t, allowNoChecks, ...(b.base ? { base: b.base } : {}) };
}

export async function main(argv = process.argv.slice(2), { io, print = (l) => console.log(l) } = {}) {
  const o = parseArgs(argv);
  if (o.error) { print(o.error); return 1; }
  if (!io) {
    try { io = realIo(nativeConfig()); } catch (e) { print(`merge-pr: ${e.message}`); return 1; }
  }
  return mergeOne({ io, repo: o.repo, n: o.n, allowNoChecks: o.allowNoChecks, base: o.base ?? null, print });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`merge-pr: ${e.message}`); process.exitCode = 1; });
}
