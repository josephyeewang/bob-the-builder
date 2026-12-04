#!/usr/bin/env node
// The main tab's merge, refusing an unreviewed head (design §0.1: helpers open pull requests, the main tab merges).
// It merges only a pull request into the default branch (or --base) whose checks are all green on the current head
// (the AO gate's own checksGreen, refusing a list gh may have cut at 100) AND whose head's newest bob/review status is a
// success posted by the owner's own login (`gh api user`), in a review's own words ("0 Material on this commit (…)"),
// with no Material verdict ever posted on that head, from the auditor when the pull request carries a Tier 1 label
// now (a label added after a reviewer's pass asks for an audit first), and given on the diff that would merge now: the
// pass names the base branch and merge base it was given on, so a stacked pull request passed on feat-a..feat-b and
// then retargeted to main (which would merge all of feat-a) is refused, as is one whose base was rewritten. The merge
// names that head (`gh pr merge --squash --match-head-commit <sha>`), so a commit pushed after the reading is refused by
// GitHub too. A head whose commit message carries a CI skip marker is refused (GitHub ran no workflow on it, so its
// checks can look green with none of the tests run), and so is a title carrying one. A marker is not the only way no
// workflow starts (a push made with a workflow's GITHUB_TOKEN, or a fork's pull request awaiting approval, starts none
// either), so when a workflow file at the head surely runs for the pull request (workflows.mjs), a GitHub Actions check
// of such a workflow must be among the green ones. Right before the merge the pull request and its head's newest
// bob/review are read again: a base branch or labels changed since the first reading, or a pass that no longer counts
// (a Material verdict posted meanwhile, say), stop it. The squash commit's subject and
// body are named ("<title> (#n)" and "Reviewed at <sha12> (bob/review)."), so no commit message of the branch, with a
// marker or not, is carried into main. Otherwise it prints why and merges nothing.
//
//   node orchestrate/native/review/merge-pr.mjs <owner/repo> <pr-number> [--allow-no-checks] [--base <branch>]
//   Exit: 0 merged · 1 not merged
//
// Why the poster is checked: a status's name is not proof. Anyone with write access, or a workflow in the pull request
// itself using its GITHUB_TOKEN, can post "bob/review: success"; only the owner's login (the one review-pr.mjs runs
// as) counts. That is a line against other people and other workflows, not against your own machine: any process
// signed in as your gh login can post it. --allow-no-checks is refused when the base branch or the head has workflow
// files, or the head has any check suite, since checks may still be on their way. The local stamp files (~/.bob/review/stamps) are a record, not checked here,
// because the review may have run on another Mac.

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { readPr, checksGreen, isStampStatus } from '../../ao/gate/github.mjs';
import { HEX40 } from '../../ao/review/stamp.mjs';
import { nativeConfig, TIER1_LABELS } from './config.mjs';
import { takeBase, reviewState, latestReview, passProblem, baseDrift, ownerLogin, defaultBranch, ciPresent, checksCut, repoAndPr, headCommit, skipMarker, skipWhy } from './pr.mjs';
import { actionsMissing, actionsExpected, noActionsWhy } from './workflows.mjs';

const short = (sha) => String(sha).slice(0, 7);
const realChecks = (checks) => (checks ?? []).some((c) => !isStampStatus(c));
/** Green checks: whether a GitHub Actions run of some workflow is expected among them must be read (workflows.mjs). */
const actionsToRead = (view) => realChecks(view.checks);
const sameLabels = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

/**
 * → { merge: true, head } | { merge: false, why } — on one reading of the pull request and of its head's statuses.
 * facts: base (the branch it must target), login (the owner gh runs as), review (pr.mjs latestReview of the head),
 * ci (pr.mjs ciPresent, read only when the head has no checks and --allow-no-checks was given), tier1Labels, drift
 * (pr.mjs baseDrift: why the pass no longer covers the diff that would merge, or null), message (the head commit's
 * message: one with a CI skip marker ran no workflow, so its green checks prove nothing), actions (workflows.mjs
 * actionsExpected, read only when no check is a GitHub Actions run).
 */
export function mayMerge(view, { allowNoChecks = false, base, login, review = null, ci = null, tier1Labels = TIER1_LABELS, drift = null, message = null, actions = null } = {}) {
  if (view.state !== 'OPEN') return { merge: false, why: `it is ${String(view.state).toLowerCase()}, not open` };
  if (view.draft) return { merge: false, why: 'it is a draft' };
  if (!HEX40.test(view.head ?? '')) return { merge: false, why: 'it names no head commit' };
  if (view.base !== base) return { merge: false, why: `it targets ${view.base}, not ${base} (pass --base ${view.base} if that is meant)` };
  if (typeof message !== 'string') return { merge: false, why: 'its head commit\'s message was not read' };
  const skip = skipMarker(message);
  if (skip) return { merge: false, why: skipWhy(view.head, skip) };
  const inTitle = skipMarker(view.title);
  if (inTitle) return { merge: false, why: `its title carries the CI skip marker ${JSON.stringify(inTitle)}, which the merge commit's subject would carry into ${base}, so no check would run there. Take the marker out of the title` };
  const cut = checksCut(view.checks);
  if (cut) return { merge: false, why: cut };
  const g = checksGreen(view.checks, { allowNoChecks });
  if (!g.green) return { merge: false, why: `its checks are not green on ${short(view.head)}: ${g.why}` };
  if (actionsToRead(view)) {
    if (!actions) return { merge: false, why: 'whether a GitHub Actions run is expected on its head was not read' };
    if (actionsMissing(view.checks, actions)) return { merge: false, why: noActionsWhy(view.head, actions) };
  }
  if (allowNoChecks && !view.checks.some((c) => !isStampStatus(c))) {
    if (!ci) return { merge: false, why: 'whether checks may still appear was not read' };
    if (ci.present) return { merge: false, why: `--allow-no-checks is only for a repository with no checks at all, and ${ci.why}` };
  }
  const tier1 = (view.labels ?? []).some((l) => tier1Labels.includes(l));
  const why = passProblem(review, { login, tier1, base: view.base }) ?? drift;
  if (why) {
    const next = !review ? 'run review-pr.mjs first' : review.materialSeen ? 'fix the findings on the pull request and push' : 'run review-pr.mjs';
    return { merge: false, why: `${short(view.head)} ${why}: ${next}` };
  }
  return { merge: true, head: view.head, subject: `${view.title} (#${view.number})`, login, tier1 };
}

/** The squash commit's body: which head was reviewed. Named, so no commit message of the branch is carried into main. */
export const mergeBody = (head) => `Reviewed at ${String(head).slice(0, 12)} (bob/review).`;

export async function mergeOne({ io, repo, n, allowNoChecks = false, base = null, print }) {
  let d;
  let view;
  try {
    view = await readPr(io, repo, n);
    const hex = HEX40.test(view.head ?? '');
    const [into, login, review, commit] = await Promise.all([base ?? defaultBranch(io, repo), ownerLogin(io), hex ? latestReview(io, repo, view.head) : null, hex ? headCommit(io, repo, view.head) : null]);
    const noChecks = !view.checks.some((c) => !isStampStatus(c));
    const ci = allowNoChecks && noChecks && HEX40.test(view.head ?? '') ? await ciPresent(io, repo, { head: view.head, base: view.base }) : null;
    const drift = view.base === into && review && !passProblem(review, { login, base: view.base }) ? await baseDrift(io, repo, { review, base: view.base, head: view.head }) : null;
    const sameRepo = String(view.headOwner ?? '').toLowerCase() === repo.split('/')[0].toLowerCase();
    const actions = hex && view.base === into && actionsToRead(view) ? await actionsExpected(io, repo, { head: view.head, base: view.base, branch: view.branch, sameRepo }) : null;
    d = mayMerge(view, { allowNoChecks, base: into, login, review, ci, drift, message: commit?.message ?? null, actions });
  } catch (e) { print(`Not merged: ${e.message}`); return 1; }
  if (!d.merge) { print(`Not merged: ${repo}#${n}: ${d.why}.`); return 1; }
  // The decision was made on one reading; a retarget or a label change during the reads above would make it about
  // another merge (--match-head-commit covers only the head). So the pull request is read again, last thing.
  let again;
  try { again = await readPr(io, repo, n); } catch (e) { print(`Not merged: ${e.message}`); return 1; }
  if (again.base !== view.base) { print(`Not merged: ${repo}#${n} was retargeted from ${view.base} to ${again.base} while it was checked. Run this again.`); return 1; }
  if (!sameLabels(again.labels, view.labels)) { print(`Not merged: ${repo}#${n}'s labels changed while it was checked. Run this again.`); return 1; }
  let still;
  try { still = again.head === d.head && reviewState(again.checks) === 'SUCCESS' ? passProblem(await latestReview(io, repo, d.head), { login: d.login, tier1: d.tier1, base: view.base }) : 'its head or its bob/review status changed while it was checked'; } catch (e) { print(`Not merged: ${e.message}`); return 1; }
  if (still) { print(`Not merged: ${repo}#${n}: ${short(d.head)} ${still}. Run this again.`); return 1; }
  const r = await io.gh(['pr', 'merge', String(n), '--repo', repo, '--squash', '--match-head-commit', d.head, '--subject', d.subject, '--body', mergeBody(d.head)]);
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
