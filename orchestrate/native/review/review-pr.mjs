#!/usr/bin/env node
// The review before every merge, run by the front door in the owner's own tabs (design §0.1, roadmap step 3; the AO
// layer it was first built for is parked). It reuses the built reviewer as it is
// (ao/review/review.mjs reviewPr: a clean temp copy of exactly the head, `claude -p --restricted` with Read, Grep and
// Glob only, M5's checklist and verdict format; Codex read-only when Claude can't review) and posts the green or red "bob/review" status on that head. What
// differs from the AO reviewer: the brief is the pull request's own description (no /idea card), it runs as the owner's
// own gh login on any repository that login can read, it needs no config file and no alerts login, and it prints.
//
//   node orchestrate/native/review/review-pr.mjs <owner/repo> <pr-number> [--allow-no-checks]
//     Reviews that pull request's current head. Prints "0 Material — stamped <sha7>" or the findings.
//   node orchestrate/native/review/review-pr.mjs --open (<owner/repo>... | --repos-file <file>) [--allow-no-checks] [--base <branch>]
//     The timer mode: reviews every open pull request into the default branch (or --base) whose checks are green and
//     whose head has no bob/review result, so pull requests from Codex or other tabs are reviewed too. launchd.mjs
//     prints a job that runs it. --repos-file reads the repositories from that file (~/.bob/review/repos.txt: one
//     owner/repo per line, # comments) on every run. It also records stuck work instead of skipping it silently: a pull
//     request open over an hour with no bob/review result, one with no checks at all, a green and passed one not merged
//     within 30 minutes (~/.bob/review/stuck.json; stuck.mjs prints it).
//     Every pull request due a review is started at once, with no fixed number at once and nothing holding one back: a
//     review is mostly waiting on the reviewer, and it is the step that lets finished work merge. Each is started as
//     its own process (`--due`, below) that outlives this run, so the run ends in seconds and the next one, a minute
//     later, starts whatever became due meanwhile. A pull request whose review is still going (its claim is held) is
//     left alone. Each review keeps its own claim, timeout and attempt count, and one that fails does not touch the
//     others.
//   node orchestrate/native/review/review-pr.mjs --due <owner/repo> <pr-number> <head> [--allow-no-checks]
//     What the timer mode starts for each due pull request, not a hand command: one review, printed whole under its
//     pull request's name when it ends (into the timer's log), a refusal or error once per head.
//   Exit: 0 reviewed with 0 Material (or nothing to do) · 1 anything else.
//
// A Material verdict is final for its commit, as in the AO reviewer: a head with a Material bob/review failure, or with
// a local Material marker (written before the status is posted, so a failed post can't re-roll it), or with a findings
// comment the owner's login posted on it (a review on another Mac whose red status failed to post: the red status is
// posted again), is not reviewed again; nor is a new commit, of any pull request in the repository, whose files (its
// git tree) are exactly those of a commit that got a Material verdict on this Mac. A review that could not finish
// posts nothing and may be run again. An earlier success counts only when the owner's own login posted it, in a
// review's own words, from the auditor on a Tier 1 pull request, and on the diff that would merge now: the pass names the base branch and the merge base it was given on, so
// a retargeted pull request (a stacked one moved onto main) or a rewritten base is reviewed again. The merge base
// posted is the one the reviewer's diff actually started from, and a base name the pass can't record is refused. The
// pass also records the kinds of change the owner asks to approve first that the reviewer named (pr.mjs askWords), so
// merge-pr.mjs waits for the owner's yes on exactly that commit.
//
// After a Material verdict, the next review of that change is not cold: the earlier Material findings go into its brief
// (the owner's findings comments on this pull request and on every pull request, open or closed, from the same branch
// of the same repository owner; this Mac's markers for those; and this Mac's markers whose diff has the same patch id,
// so the same change sent again from a new branch counts too). It must say for each one whether this head resolves
// it, and one it leaves out or calls unresolved keeps the verdict Material. An "E<n> not resolved" is written as the
// earlier finding it restates, so it is asked once next time. More than EARLIER_MAX earlier findings is refused, never
// cut, since one left out of the brief would never be answered.
//
// A head whose commit message carries a CI skip marker is refused: GitHub ran no workflow on it, so another check (a
// deploy preview, say) can be all that is there and look all green. A push made with a workflow's GITHUB_TOKEN, or a
// fork's pull request awaiting approval, starts no workflow either, so when a workflow file surely runs for the pull
// request (workflows.mjs), a head on which GitHub lists no successful run of such a workflow file, for the event that
// runs it, is refused too. When this Mac kept a Material verdict for the head but GitHub shows none, the red status (and the findings
// comment, if missing) is posted again before refusing.
//
// --allow-no-checks: a repository with no checks at all may be reviewed (the reviewer is told nothing ran). Without it
// a head needs at least one check, all green, as the AO gate asks. It is refused when the base branch or the head has
// workflow files, or the head has any check suite, since checks may still appear.
//
// The timer prints a refusal or error for a head once, not on every run, until what it says changes. A head the owner
// passed is final for the timer, unless the base was rewritten under the pass (pr.mjs baseDrift): that is reviewed again.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reviewPr, findingsComment, failedDescription, recordFindings, reviewerLabel } from '../../ao/review/review.mjs';
import { NO_CHECKS_NOTE } from '../../ao/review/prompt.mjs';
import { writeStamp, ownerDir, HEX40 } from '../../ao/review/stamp.mjs';
import { realIo } from '../../ao/review/io.mjs';
import { idOf, kindOf } from '../../ao/review/findings-log.mjs';
import { readPr, openPrs, checksGreen, checkState, postStatus, isStampStatus } from '../../ao/gate/github.mjs';
import { takeLock, releaseLock, lockHeld } from '../../ao/gate/lock.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { nativeConfig, readRepos } from './config.mjs';
import { readStuck, nextStuck, newlyStuck, writeStuck, ago } from './stuck.mjs';
import {
  takeBase, reviewState, latestReview, passProblem, passedDescription, passWordsProblem, mergeBaseOf, baseDrift, headCommit,
  skipMarker, skipWhy, changeComments, patchIdOf, commentedOn, earlierFindings, withEarlier, earlierAnswer, restated, EARLIER_MAX,
  ownerLogin, defaultBranch, ciPresent, checksCut, prBody, describeContext, badRepo, repoAndPr, materialCommentOn,
} from './pr.mjs';
import { actionsExpected, noActionsWhy } from './workflows.mjs';

const short = (sha) => String(sha).slice(0, 7);
const hasRealChecks = (checks) => checks.some((c) => !isStampStatus(c));
/** Whether the head is in the repository itself, not a fork (a push workflow runs in the head's own repository). */
const sameOwner = (repo, headOwner) => String(headOwner ?? '').toLowerCase() === repo.split('/')[0].toLowerCase();

// A review that could not finish is noted per head, so the timer tries a head at most maxAttempts times.
const errorFile = (cfg, repo, sha) => join(cfg.stateDir, 'errors', ...repo.split('/'), `${sha}.json`);
export function attemptsOf(cfg, repo, sha) {
  try { return JSON.parse(readFileSync(errorFile(cfg, repo, sha), 'utf8')).attempts ?? 0; } catch { return 0; }
}
function noteError(cfg, repo, sha, reason, now) {
  writeJson(errorFile(cfg, repo, sha), { attempts: attemptsOf(cfg, repo, sha) + 1, reason, time: now.toISOString() });
}

// The timer prints a head's refusal or error once: the last words printed are kept per head.
const saidFile = (cfg, repo, sha) => join(cfg.stateDir, 'said', ...repo.split('/'), `${sha}.json`);
function saidBefore(cfg, repo, sha, text) {
  try { if (JSON.parse(readFileSync(saidFile(cfg, repo, sha), 'utf8')).text === text) return true; } catch { /* not said yet */ }
  writeJson(saidFile(cfg, repo, sha), { text });
  return false;
}

function writeJson(file, value) {
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

// A Material verdict, kept here before the red status is posted, per head: { pr, branch, headOwner, tree, patchId, role,
// material, notes, time }. The branch and the patch id let a later pull request of the same change inherit its findings.
const materialDir = (cfg, repo) => join(cfg.stateDir, 'material', ...repo.split('/'));
export function materialMarks(cfg, repo) {
  let names;
  try { names = readdirSync(materialDir(cfg, repo)); } catch { return []; }
  return names.filter((f) => /^[0-9a-f]{40}\.json$/.test(f)).flatMap((f) => {
    try { return [{ sha: f.slice(0, 40), ...JSON.parse(readFileSync(join(materialDir(cfg, repo), f), 'utf8')) }]; } catch { return [{ sha: f.slice(0, 40), unread: true }]; }
  });
}

// The claims a review holds while it runs (ao/gate/lock.mjs; none waits: a claim that is held turns the review away,
// to be run again). Each names the process that holds it, so one left by a review that died (killed, the Mac
// restarted) is free at once on this Mac; one with no such record is taken over once it is older than twice the
// review's timeout, as before. A review that takes over a dead one's claim says so.
//   the commit        one review per head, never two.
//   the pull request, and its branch (same owner)
//                     a commit pushed while the one before it is still in review waits for that review to end, and is
//                     then given its Material findings; reviewed at once, it would be asked about none of them.
//   the files (tree)  a commit with exactly the files of one in review waits, and is refused if that one was Material.
//   the diff (patch id) the same change in another pull request waits, and is then given the first's findings.
// The Material verdicts kept on this Mac are read only once the claims are held, so none is missed in between.
const claimsDir = (cfg) => join(cfg.stateDir, 'reviewing');
const slugOf = (repo) => repo.replace('/', '__');
const claimName = (repo, head) => `${slugOf(repo)}__${head}`;
const prClaimName = (repo, n) => `${slugOf(repo)}__pr__${n}`;
const branchClaimName = (repo, headOwner, branch) => `${slugOf(repo)}__branch__${createHash('sha256').update(`${headOwner ?? ''}\n${branch}`).digest('hex').slice(0, 40)}`;
const claimStaleMs = (cfg) => 2 * cfg.reviewer.timeoutMin * 60_000;
/** Whether a review of that head is going now: its claim is there, and is not a dead review's (lock.mjs). */
export function claimHeld(cfg, repo, head, nowMs = Date.now()) {
  return lockHeld(claimsDir(cfg), claimName(repo, head), claimStaleMs(cfg), nowMs);
}
/** Whether a review of any commit of that pull request is going now. */
export function prClaimHeld(cfg, repo, n, nowMs = Date.now()) {
  return lockHeld(claimsDir(cfg), prClaimName(repo, n), claimStaleMs(cfg), nowMs);
}

const tier1Of = (cfg, labels) => (labels ?? []).some((l) => cfg.reviewer.tier1Labels.includes(l));

/**
 * Reviews one pull request's current head and posts bob/review. → 0 | 1. `onlyHead`: the head the timer saw; when the
 * pull request has moved on from it, nothing is reviewed here (the timer's next run takes up the new head).
 */
export async function reviewOne({ cfg, io, repo, n, allowNoChecks = false, print, onlyHead = null }) {
  let view;
  try { view = await readPr(io, repo, n); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
  if (view.state !== 'OPEN') { print(`Not reviewed: ${repo}#${n} is ${String(view.state).toLowerCase()}, not open.`); return 1; }
  const { head } = view;
  if (!HEX40.test(head ?? '')) { print(`Not reviewed: ${repo}#${n} names no head commit.`); return 1; }
  if (onlyHead && head !== onlyHead) { print(`Not reviewed: ${repo}#${n} moved on from ${short(onlyHead)} to ${short(head)} before its review started. The timer's next run takes up ${short(head)}.`); return 1; }
  const noChecks = !hasRealChecks(view.checks);
  const g = checksGreen(view.checks, { allowNoChecks });
  if (!g.green) {
    print(`Not reviewed: ${g.why} on ${short(head)}.${noChecks ? ' For a repository with no checks at all, pass --allow-no-checks.' : ' Run again when the checks are green.'}`);
    return 1;
  }
  const cut = checksCut(view.checks);
  if (cut) { print(`Not reviewed: ${cut}.`); return 1; }
  const claims = claimsDir(cfg);
  mkdirSync(claims, { recursive: true, mode: 0o700 });
  const mine = [];
  const said = new Set();
  const claim = (name) => {
    // A claim another review left is taken over, and what is known is said, once for each reason: its process is gone
    // from this Mac ('dead'), or the claim is older than twice the timeout ('old'; its review may still be running).
    // Taking over this very commit's claim is one failed attempt of the commit: its last review never finished, and
    // left no note of its own. So a commit whose review keeps dying stops after maxAttempts like any other failure.
    const lock = takeLock(claims, name, claimStaleMs(cfg), Date.now(), {
      onTakeover: (why) => {
        if (!said.has(why)) {
          print(why === 'dead'
            ? `(An earlier review of ${repo}#${n} or of the same change is no longer running on this Mac: it died without finishing. Its claim is taken over.)`
            : `(A claim on ${repo}#${n} or on the same change is more than ${Math.round(claimStaleMs(cfg) / 60_000)} minutes old, so it is taken over. Whether the review that left it still runs is not known.)`);
        }
        said.add(why);
        if (name === claimName(repo, head)) {
          try { noteError(cfg, repo, head, why === 'dead' ? 'an earlier review of this commit died without finishing' : 'an earlier review of this commit left its claim and never finished', io.now()); } catch { /* the attempt could not be noted */ }
        }
      },
    });
    if (lock) mine.push(lock);
    return Boolean(lock);
  };
  try {
    if (!claim(claimName(repo, head))) { print(`Not reviewed: a review of ${repo}#${n} at ${short(head)} is already running.`); return 1; }
    // Not a failed attempt: it waits. What is read when: this pull request's own comments came with the view read
    // above, before the claims; the comments of other pull requests from its branch, and this Mac's kept verdicts, are
    // read after the claims; and just before a pass is posted all the comments and kept verdicts are read again (the
    // second guard, in reviewClaimed), which is what catches a findings comment posted between the view and the claim.
    if (!claim(prClaimName(repo, n)) || (view.branch && !claim(branchClaimName(repo, view.headOwner, view.branch)))) {
      print(`Not reviewed: an earlier commit of ${repo}#${n}, or of its branch, is still being reviewed, so ${short(head)} waits: it is reviewed when that review ends, with its findings. Run again then.`);
      return 1;
    }
    return await reviewClaimed({ cfg, io, repo, n, allowNoChecks, print, view, noChecks, claim });
  } finally {
    for (const lock of mine) releaseLock(lock);
  }
}

/** The review itself, once the commit, its pull request and its branch are claimed (reviewOne). → 0 | 1 */
async function reviewClaimed({ cfg, io, repo, n, allowNoChecks, print, view, noChecks, claim }) {
  const { head } = view;
  let login;
  let prior;
  let commit;
  let mergeBase;
  let comments;
  try {
    [login, prior, commit, mergeBase, comments] = await Promise.all([
      ownerLogin(io), latestReview(io, repo, head), headCommit(io, repo, head), mergeBaseOf(io, repo, view.base, head),
      changeComments(io, repo, view),
    ]);
  } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
  const { tree } = commit;
  const skip = skipMarker(commit.message);
  if (skip) { print(`Not reviewed: ${skipWhy(head, skip)}.`); return 1; }
  let marks = materialMarks(cfg, repo);
  const mine = marks.find((m) => m.sha === head);
  // A findings comment the owner's login posted on this head is a Material verdict too: the review may have run on
  // another Mac whose red status failed to post after its comment did.
  const commented = materialCommentOn(comments, { login, head });
  if (prior?.materialSeen || mine || commented) {
    print(`Not reviewed again: ${short(head)} already has a Material verdict. A verdict is final for a commit: fix the findings on the pull request and push a new one.`);
    if (mine && !prior?.materialSeen) await repost({ io, repo, n, head, mark: mine, view, login, print });
    else if (commented && !prior?.materialSeen) {
      if (await postStatus(io, repo, head, 'failure', failedDescription(commented.material))) print(`(GitHub showed no Material verdict on ${short(head)}; the red bob/review status is posted again from the findings comment on it.)`);
      else print('(The red bob/review status could not be posted.)');
    }
    return 1;
  }
  if (!noChecks) {
    let expected;
    try { expected = await actionsExpected(io, repo, { head, base: view.base, branch: view.branch, sameRepo: sameOwner(repo, view.headOwner), headRepo: view.headRepo }); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
    if (expected.expected && !expected.ran) { print(`Not reviewed: ${noActionsWhy(head, expected)}.`); return 1; }
  }
  const sameFiles = () => {
    const same = marks.find((m) => m.tree === tree);
    if (same) print(`Not reviewed again: ${short(head)} has exactly the files of ${short(same.sha)} (#${same.pr}), which got a Material verdict. A new commit must change something: fix the findings and push.`);
    return Boolean(same);
  };
  if (sameFiles()) return 1;
  if (!claim(`${slugOf(repo)}__tree__${tree}`)) { print(`Not reviewed: a review of another commit with exactly the files of ${short(head)} is already running. Run again when it ends.`); return 1; }
  // Read again now that the files are claimed: a review of a commit with these files may have just ended Material.
  marks = materialMarks(cfg, repo);
  if (sameFiles()) return 1;
  const words = ['reviewer', 'auditor'].map((role) => passWordsProblem(role, { base: view.base, mergeBase })).find(Boolean);
  if (words) { print(`Not reviewed: ${repo}#${n}: ${words}.`); return 1; }
  // The earlier Material findings of this change: this pull request's, any other pull request's from the same branch
  // (one closed and opened again does not start cold), and (once the diff is made) those of the same diff, by patch id.
  const related = (m) => m.pr === n || (!!view.branch && m.branch === view.branch && (m.headOwner ?? '') === view.headOwner);
  let earlier = earlierFindings({ comments, login, marks: marks.filter(related) });
  if (earlier.length > EARLIER_MAX) { print(`Not reviewed: ${tooMany(earlier.length)}.`); return 1; }
  if (prior && !passProblem(prior, { login, tier1: tier1Of(cfg, view.labels), base: view.base })) {
    let drift;
    try { drift = await baseDrift(io, repo, { review: prior, base: view.base, head }); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
    if (!drift) { print(`0 Material — stamped ${short(head)} (already reviewed)`); return 0; }
  }
  if (allowNoChecks && noChecks) {
    let ci;
    try { ci = await ciPresent(io, repo, { head, base: view.base }); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
    if (ci.present) { print(`Not reviewed: --allow-no-checks is only for a repository with no checks at all, and ${ci.why}.`); return 1; }
  }
  let body;
  try { body = await prBody(io, repo, n); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
  let patchId = null;
  let sameChangeBusy = false;
  const twinsOf = (all) => (patchId ? all.filter((m) => m.patchId === patchId && !related(m)) : []);
  const contextOf = async ({ pkg }) => {
    patchId = await patchIdOf(io, pkg.diffFile);
    if (patchId && !claim(`${slugOf(repo)}__patch__${patchId}`)) { sameChangeBusy = true; throw new Error('a review of the same change is already running'); }
    // Read again now that the diff is claimed: a review of the same change may have just ended Material.
    marks = materialMarks(cfg, repo);
    earlier = earlierFindings({ comments, login, marks: [...marks.filter(related), ...twinsOf(marks)] });
    if (earlier.length > EARLIER_MAX) throw new Error(tooMany(earlier.length));
    return withEarlier(describeContext(body), earlier);
  };
  const pr = { number: n, head, branch: view.branch, base: view.base, title: view.title, labels: view.labels, headRepo: view.headRepo };
  const done = await reviewPr({ cfg, io, repo, pr, contextOf, readOnlyNote: noChecks ? NO_CHECKS_NOTE : undefined });
  // Not a review that could not finish (no attempt is counted): it waits for the other one to end.
  if (sameChangeBusy) { print(`Not reviewed: a review of the same change as ${repo}#${n} at ${short(head)} (another pull request with the same diff) is already running. Run again when it ends.`); return 1; }
  const res = held(done, earlier);
  if (res.outcome === 'pass') {
    // The second guard, for what the claims can't see (a review on another Mac, a claim that expired): the earlier
    // Material findings are read again just before the pass is posted. One this review was not asked about means the
    // pass is not posted; the head is reviewed again, with it, on a later run. Not a failed attempt. When the read
    // itself fails the pass is not posted either, and that is a failed attempt: one that keeps failing stops after
    // maxAttempts, like any review that could not finish.
    let arrived;
    try {
      const now = await readPr(io, repo, n);
      const all = materialMarks(cfg, repo);
      const known = new Set(earlier.map(findingKey));
      arrived = earlierFindings({ comments: await changeComments(io, repo, now), login, marks: [...all.filter(related), ...twinsOf(all)] }).filter((f) => !known.has(findingKey(f)));
    } catch (e) {
      const reason = `whether a Material verdict on an earlier commit arrived meanwhile could not be read (${e.message})`;
      noteError(cfg, repo, head, reason, io.now());
      print(`0 Material on ${short(head)}, but ${reason}, so the pass is not posted. Run again.`);
      return 1;
    }
    if (arrived.length) {
      print(`0 Material on ${short(head)}, but the pass is not posted: ${arrived.length} Material finding(s) on an earlier commit of this change (${[...new Set(arrived.map((f) => f.on))].join(', ')}) arrived while it was being reviewed, and this review was not asked about them. Run again: the next review is.`);
      return 1;
    }
  }
  return settle({ cfg, io, repo, n, head, tree, res, print, base: view.base, branch: view.branch, headOwner: view.headOwner, patchId });
}

/** One earlier finding, as earlierFindings tells them apart: by its id, else its file and words. */
const findingKey = (f) => (f.id ? `id:${f.id}` : `${f.file ?? ''}|${f.says}`);

/**
 * The review's result, held to the earlier Material findings: a pass that leaves one unanswered could not finish (it
 * posts nothing and is tried again), and one that calls any unresolved, at any level, is Material.
 */
function held(res, earlier) {
  if (!earlier.length || (res.outcome !== 'pass' && res.outcome !== 'blocked')) return res;
  const { missing, unresolved } = earlierAnswer(res.notes, earlier);
  // An "E<n> not resolved" is written as the earlier finding it restates, so the next review asks it once, not twice.
  const notes = res.notes.map((f) => restated(f, earlier));
  if (res.outcome === 'pass' && missing.length) return { outcome: 'error', reason: `the review did not say whether the earlier Material finding(s) ${missing.map((k) => `E${k}`).join(', ')} are resolved` };
  if (res.outcome === 'pass' && unresolved.length) return { ...res, outcome: 'blocked', material: unresolved.length, notes };
  return res.outcome === 'blocked' ? { ...res, notes, material: Math.max(res.material, unresolved.length) } : res;
}

async function settle({ cfg, io, repo, n, head, tree, res, print, base, branch, headOwner, patchId }) {
  const now = io.now();
  const codex = res.reviewer?.name === 'codex';
  if (res.outcome === 'pass' || res.outcome === 'blocked') {
    // Every finished review adds its findings, with their kinds, to the findings file the scorecard reads. A write
    // that fails is said and never fails the review.
    const warn = recordFindings({ cfg, repo, n, head, now, res });
    if (warn) print(`(Warning: ${warn}.)`);
  }
  if (res.outcome === 'pass') {
    // The merge base posted is the one the review package's diff started from, so the pass names what was read. The
    // ask-first kinds the reviewer named go into the pass too (null, "did not say", is recorded as such), so merge-pr
    // reads them for exactly this commit and waits for the owner's yes.
    const on = { base, mergeBase: res.base, ask: Array.isArray(res.ask) ? res.ask : null, reviewer: res.reviewer };
    const words = HEX40.test(res.base ?? '') ? passWordsProblem(res.role, on) : 'the review named no merge base';
    if (words) {
      print(`0 Material on ${short(head)}, but the pass can't be posted: ${words}.`);
      return 1;
    }
    const minor = res.notes.filter((f) => f.level === 'minor');
    const cosmetic = res.notes.filter((f) => f.level === 'cosmetic');
    writeStamp(cfg.stampDir, {
      repo, pr: n, sha: head, time: now.toISOString(), reviewerModel: codex ? 'codex' : cfg.reviewer.model, modelsUsed: res.modelsUsed, role: res.role, ask: res.ask,
      minor: minor.length, cosmetic: cosmetic.length,
    });
    if (!(await postStatus(io, repo, head, 'success', passedDescription(res.role, on)))) {
      print(`0 Material on ${short(head)}, but the bob/review status could not be posted, so merge-pr.mjs will refuse it. Run this again.`);
      return 1;
    }
    print(`0 Material — stamped ${short(head)}`);
    if (codex) print(`  ${reviewerLabel(res.reviewer)}: the same prompt and verdict format, still needing 0 Material.`);
    for (const f of [...minor, ...cosmetic]) print(`  ${f.level}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${f.says}`);
    if (res.ask?.length) print(`  The reviewer says this change is one the owner asks to approve first: ${res.ask.join(', ')}. merge-pr.mjs will wait for the owner's yes (--owner-approved).`);
    if (!Array.isArray(res.ask)) print('  The reviewer did not say whether this change is one the owner asks to approve first; merge-pr.mjs treats it as one and will wait for the owner\'s yes (--owner-approved).');
    return 0;
  }
  if (res.outcome === 'blocked') {
    // Kept here first, so a red status that fails to post can't let the same commit be reviewed again.
    // A Codex verdict's mark keeps no words of Codex's: each finding's level, kind from the fixed list, its file when
    // the change touches that file, and its id. Its words are only in the local review log. So neither a repost nor the
    // next review's earlier findings (pr.mjs earlierFindings, restated) can carry them to GitHub.
    const onChange = (f) => Boolean(f.file) && (res.changed ?? []).includes(f.file);
    const notes = res.notes.filter((f) => f.level === 'material').map((f) => (codex
      ? { level: 'material', kind: kindOf(f), ...(onChange(f) ? { file: f.file } : {}), id: idOf(f, { repo, pr: n }) }
      : { ...(f.file ? { file: f.file } : {}), ...(f.line ? { line: f.line } : {}), ...(f.kind !== undefined ? { kind: f.kind } : {}), says: String(f.says).slice(0, 400), id: idOf(f, { repo, pr: n }) }));
    const codexMark = codex ? { reviewer: res.reviewer, localLog: res.localLog ?? null, changed: notes.map((f) => f.file).filter(Boolean) } : {};
    writeJson(join(materialDir(cfg, repo), `${head}.json`), { pr: n, branch, headOwner, tree, patchId, role: res.role, material: res.material, notes, ...codexMark, time: now.toISOString() });
    const text = findingsComment({ head, ...res, scoped: true });
    const c = await io.gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'], { input: text });
    const posted = await postStatus(io, repo, head, 'failure', failedDescription(res.material, res.reviewer));
    print(text.trimEnd());
    // Codex's own words, here only (the comment above carries none of them).
    if (codex) for (const f of res.notes) print(`  ${f.level}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${f.says}`);
    if (c.code !== 0) print('(The findings could not be posted on the pull request.)');
    if (!posted) print('(The red bob/review status could not be posted.)');
    return 1;
  }
  if (res.outcome === 'moved') { print(`Not reviewed: ${repo}#${n} moved past ${short(head)} while it was fetched. Run again.`); return 1; }
  noteError(cfg, repo, head, res.reason, now);
  print(`The review of ${repo}#${n} at ${short(head)} could not finish: ${res.reason}`);
  return 1;
}

const tooMany = (count) => `this change has ${count} earlier Material findings, more than one review is asked to answer (${EARLIER_MAX}); leaving any out would let it go unanswered, so it is not reviewed. Review it by hand`;

/**
 * This Mac kept a Material verdict for the head, but GitHub shows none (the red status or the comment failed to post,
 * or the verdict was given on another run): both are posted again from the kept verdict before refusing, so GitHub and
 * the pull request say what this Mac knows.
 */
async function repost({ io, repo, n, head, mark, view, login, print }) {
  if (mark.unread) { print(`(This Mac's kept Material verdict for ${short(head)} could not be read, so it is not posted again.)`); return; }
  const notes = (mark.notes ?? []).map((f) => ({ level: 'material', ...f }));
  const material = Number.isInteger(mark.material) && mark.material > 0 ? mark.material : Math.max(1, notes.length);
  if (!view.comments.some((c) => c.author === login && commentedOn(c.body) === short(head))) {
    const c = await io.gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'], { input: findingsComment({ head, role: mark.role ?? 'reviewer', material, notes, reviewer: mark.reviewer ?? null, changed: mark.changed ?? [], localLog: mark.localLog ?? null }) });
    if (c.code !== 0) print('(The findings could not be posted on the pull request.)');
  }
  if (await postStatus(io, repo, head, 'failure', failedDescription(material, mark.reviewer ?? null))) print(`(GitHub showed no Material verdict on ${short(head)}; the red bob/review status is posted again from this Mac's kept verdict.)`);
  else print('(The red bob/review status could not be posted.)');
}

/**
 * What the stuck list watches on a pull request before the review (stuck.mjs), or null: 'no-checks' (no check at all,
 * unless the repository is run with --allow-no-checks), else 'unreviewed' (no bob/review result on its head). A
 * pull request with a failing check, and session state, are left out: Claude Code's own agent view shows those.
 */
export function watchKind(checks, { allowNoChecks = false } = {}) {
  if (!hasRealChecks(checks)) return allowNoChecks ? null : 'no-checks';
  if (checks.some((c) => !isStampStatus(c) && checkState(c) === 'failed')) return null;
  const st = reviewState(checks);
  return st === 'SUCCESS' || st === 'FAILURE' ? null : 'unreviewed';
}

// A head whose review was refused or could not finish is tried again no sooner than this (the timer's earlier
// interval), so waking every minute does not ask GitHub the same questions about it every minute, and the three
// attempts a failing review gets stay 10 minutes apart (a failure that clears in a few minutes does not use them all
// up). A head never tried is started on the first run that sees it due. It is by the clock only: a refused head whose
// checks then change still waits out its 10 minutes.
//
// What one run asks GitHub, with nothing to start: per repository, its open pull requests and its default branch
// (unless --base); per pull request that is passed but not merged, its statuses and a comparison with its base. A
// refused or failed head adds its whole set of reads (a dozen or so) once every 10 minutes, in its own process.
export const RETRY_MS = 10 * 60_000;
const triedFile = (cfg, repo, sha) => join(cfg.stateDir, 'tried', ...repo.split('/'), `${sha}.json`);
function triedLately(cfg, repo, sha, nowMs, retryMs) {
  // A time that can't be read, or lies ahead of the clock, holds nothing back (pastTime).
  try {
    const t = pastTime(JSON.parse(readFileSync(triedFile(cfg, repo, sha), 'utf8')).time, nowMs);
    return t !== null && nowMs - t < retryMs;
  } catch { return false; }
}

/**
 * One due review, start to end, as the timer runs it (in its own process: startDetached). Its lines are kept and
 * printed in one piece when it ends, under its pull request's name, so reviews that run side by side never mix their
 * lines; a refusal or error is printed once per head. It never throws: a review that breaks is one failed review,
 * counted as an attempt of its commit. → 0 | 1
 */
export async function reviewDue({ cfg, io, repo, n, head, allowNoChecks = false, print, now = () => new Date() }) {
  const lines = [];
  let code;
  // The time it was tried is written as it starts, not only when it ends: a review whose process is killed outright
  // writes nothing more, and its head must still wait out RETRY_MS before the timer starts it again.
  try { writeJson(triedFile(cfg, repo, head), { time: now().toISOString() }); } catch { /* it is written again at the end */ }
  try {
    code = await reviewOne({ cfg, io, repo, n, allowNoChecks, onlyHead: head, print: (l) => lines.push(`  ${l}`) });
  } catch (e) {
    code = 1;
    lines.push(`  The review of ${repo}#${n} at ${short(head)} could not finish: ${e?.message ?? e}`);
    try { noteError(cfg, repo, head, String(e?.message ?? e), now()); } catch { /* the attempt could not be noted */ }
  }
  try {
    if (code) writeJson(triedFile(cfg, repo, head), { time: now().toISOString() });
    if (!code || !saidBefore(cfg, repo, head, lines.join('\n'))) print([`${repo}#${n} at ${short(head)}:`, ...lines].join('\n'));
  } catch (e) { print(`${repo}#${n} at ${short(head)}: its result could not be printed (${e?.message ?? e}).`); code = 1; }
  return code;
}

/**
 * Starts one due review as its own process, which outlives this one: `review-pr.mjs --due …`, in its own session (so
 * what ends the timer's run does not end it), printing into the same log. It does not wait. The review takes its claim
 * on the commit itself, as any review does; if it dies, its claims are free at once (they name its process).
 */
export function startDetached({ repo: repoName, n, head: headId, allowNoChecks = false }, { run = spawn, node: nodePath = process.execPath, script: scriptPath = fileURLToPath(import.meta.url), print = (l) => console.log(l) } = {}) {
  // The words on the child's command line: this script, a repository's name, a pull request's number and a commit id.
  const prId = String(n);
  const child = run(nodePath, [scriptPath, '--due', repoName, prId, headId, ...(allowNoChecks ? ['--allow-no-checks'] : [])], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  child.on('error', (e) => print(`${repoName}#${prId} at ${short(headId)}: its review could not be started (${e?.message ?? e}).`));
  child.unref();
}

/**
 * The timer mode: every open pull request with green checks and no bob/review result at its head is started (`start`:
 * startDetached) at once, with no fixed number at once, and this returns without waiting for any review: the next run
 * starts whatever became due meanwhile. Left alone: a head whose review is going now (its claim is held), and one
 * refused or failed less than `retryMs` ago. It also records stuck work in the stuck file (stuck.mjs): a pull request
 * left with no review result, one with no checks at all, and a green, passed one left unmerged; each newly stuck one
 * is printed once. → 0, or 1 when a repository or a review result could not be read.
 */
export async function reviewOpen({ cfg, io, repos, allowNoChecks = false, base = null, print, now = () => new Date(), start = (d) => startDetached(d, { print }), retryMs = RETRY_MS }) {
  let worst = 0;
  let login = null;
  const due = [];
  const seen = [];
  const keep = [];
  const failed = new Set();
  for (const repo of repos) {
    let prs;
    let into;
    try { [prs, into] = await Promise.all([openPrs(io, repo), base ?? defaultBranch(io, repo)]); } catch (e) { print(e.message); worst = 1; failed.add(repo); continue; }
    for (const p of [...prs].sort((a, b) => a.number - b.number)) {
      if (p.draft || !HEX40.test(p.head ?? '') || p.base !== into) continue;
      const watch = (kind) => seen.push({ repo, pr: p.number, title: p.title, head: p.head, kind });
      // A red result is final for that head, and so is a green one the owner posted; a new push is a new head. A green
      // one someone else posted is not trusted, so that head is reviewed. A review that could not finish is tried again,
      // up to maxAttempts times.
      const st = reviewState(p.checks);
      // Not skipped silently: a pull request that never gets a review result, or never gets a check, is stuck work.
      const kind = watchKind(p.checks, { allowNoChecks });
      if (kind) watch(kind);
      if (st === 'FAILURE') continue;
      if (!checksGreen(p.checks, { allowNoChecks }).green) continue;
      if (st === 'SUCCESS') {
        try {
          login = login ?? await ownerLogin(io);
          const prior = await latestReview(io, repo, p.head);
          if (!prior || prior.materialSeen) continue;
          // A pass that counts is final, unless the base was rewritten under it: then the diff that would merge was
          // never reviewed, and reviewOne reviews it again.
          if (!passProblem(prior, { login, tier1: tier1Of(cfg, p.labels), base: p.base }) && !(await baseDrift(io, repo, { review: prior, base: p.base, head: p.head }))) {
            watch('ready'); // green and passed: it waits only for the merge
            continue;
          }
        } catch (e) {
          keep.push({ repo, pr: p.number, head: p.head }); // its review could not be read: its stuck clock is kept
          if (!saidBefore(cfg, repo, p.head, e.message)) print(e.message);
          worst = 1;
          continue;
        }
      }
      if (attemptsOf(cfg, repo, p.head) >= cfg.reviewer.maxAttempts) continue;
      // A review of this head is going now (started by an earlier run, or by hand): left alone, and not said.
      // So is one whose pull request has an earlier commit in review: it is started when that review ends.
      if (claimHeld(cfg, repo, p.head) || prClaimHeld(cfg, repo, p.number)) continue;
      if (triedLately(cfg, repo, p.head, now().getTime(), retryMs)) continue;
      due.push({ repo, n: p.number, head: p.head, allowNoChecks });
    }
  }
  // The stuck list comes from what was listed, not from the reviews.
  recordStuck({ cfg, seen, keep, failed, now: now(), print });
  // Every due review is started now, and none is waited for: each prints its own result when it ends.
  const started = [];
  for (const d of due) {
    try { start(d); started.push(d); } catch (e) { print(`${d.repo}#${d.n} at ${short(d.head)}: its review could not be started (${e?.message ?? e}).`); worst = 1; }
  }
  if (started.length) print(`${started.length} review(s) started: ${started.map((d) => `${d.repo}#${d.n}`).join(', ')}. Each prints its result when it ends.`);
  return worst;
}

/** Writes this run's stuck list and prints the newly stuck pull requests. A file that can't be read or written is said, never fatal. */
function recordStuck({ cfg, seen, keep, failed, now, print }) {
  const file = cfg.stuckFile ?? join(dirname(cfg.stateDir), 'stuck.json');
  let before;
  try { before = readStuck(file); } catch (e) { print(`(The stuck list could not be read, so it starts again: ${e.message}.)`); before = { items: [] }; }
  const next = nextStuck({ before, seen, failed, now, keep });
  for (const i of newlyStuck(before, next)) print(`Stuck: ${i.repo}#${i.pr} "${i.title}": ${i.reason} (for ${ago(i.since, now)}).`);
  try { writeStuck(file, next); } catch (e) { print(`(The stuck list could not be written: ${e.message}.)`); }
}

export function parseArgs(argv) {
  const allowNoChecks = argv.includes('--allow-no-checks');
  const usage = 'usage: review-pr.mjs <owner/repo> <pr-number> [--allow-no-checks]  |  review-pr.mjs --open (<owner/repo>... | --repos-file <file>) [--allow-no-checks] [--base <branch>]';
  const b = takeBase(argv.filter((a) => a !== '--allow-no-checks'), usage);
  if (b.error) return b;
  let { rest } = b;
  const { base } = b;
  // --due <owner/repo> <pr-number> <head>: what the timer mode starts for each due pull request.
  if (rest[0] === '--due') {
    if (base || rest.length !== 4 || !HEX40.test(rest[3])) return { error: `--due is what the timer starts: --due <owner/repo> <pr-number> <head>\n${usage}` };
    const t = repoAndPr(rest.slice(1, 3), usage);
    return t.error ? t : { mode: 'due', ...t, head: rest[3], allowNoChecks };
  }
  // --repos-file <file>: the repositories are read from that file (repos.txt) on every run, so editing it needs no new job.
  let reposFile = null;
  const f = rest.indexOf('--repos-file');
  if (f >= 0) {
    reposFile = rest[f + 1];
    if (typeof reposFile !== 'string' || !reposFile || reposFile.startsWith('--')) return { error: `--repos-file needs a file\n${usage}` };
    rest = [...rest.slice(0, f), ...rest.slice(f + 2)];
  }
  if (rest[0] === '--open') {
    const repos = rest.slice(1);
    if (reposFile && repos.length) return { error: `name the repositories or --repos-file, not both\n${usage}` };
    if (reposFile) return { mode: 'open', reposFile, allowNoChecks, ...(base ? { base } : {}) };
    if (!repos.length) return { error: `--open needs at least one owner/repo, or --repos-file\n${usage}` };
    const bad = repos.map((r) => badRepo(r, usage)).find(Boolean);
    if (bad) return { error: bad };
    return { mode: 'open', repos, allowNoChecks, ...(base ? { base } : {}) };
  }
  if (reposFile) return { error: `--repos-file is for --open\n${usage}` };
  if (base) return { error: `--base is for --open\n${usage}` };
  const t = repoAndPr(rest, usage);
  return t.error ? t : { mode: 'one', ...t, allowNoChecks };
}

export async function main(argv = process.argv.slice(2), { cfg, io, print = (l) => console.log(l), now = () => new Date(), start } = {}) {
  const o = parseArgs(argv);
  if (o.error) { print(o.error); return 1; }
  try { cfg = cfg ?? nativeConfig(); } catch (e) { print(`review-pr: ${e.message}`); return 1; }
  ownerDir(cfg.stampDir);
  ownerDir(cfg.stateDir);
  io = io ?? realIo(cfg);
  if (o.reposFile) {
    try { o.repos = readRepos(o.reposFile); } catch (e) { print(`review-pr: ${e.message}`); return 1; }
  }
  if (o.mode === 'due') return reviewDue({ cfg, io, repo: o.repo, n: o.n, head: o.head, allowNoChecks: o.allowNoChecks, print, now });
  return o.mode === 'open'
    ? reviewOpen({ cfg, io, repos: o.repos, allowNoChecks: o.allowNoChecks, base: o.base ?? null, print, now, ...(start ? { start } : {}) })
    : reviewOne({ cfg, io, repo: o.repo, n: o.n, allowNoChecks: o.allowNoChecks, print });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`review-pr: ${e.message}`); process.exitCode = 1; });
}
