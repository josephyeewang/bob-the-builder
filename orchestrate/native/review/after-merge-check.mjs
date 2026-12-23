// after-merge-check.mjs: the cheap after-merge flag (design §0.1, "the review before merge, with a cheap after-merge flag
// if a merge skipped it"). On a push to the checked branch it compares the branch before and after the push
// (github.event.before...github.sha) and judges EVERY commit the push added:
//   - a commit a merged pull request made (its merge commit is in the push) passes only when that pull request's head
//     carries a bob/review success posted by an expected login, with a review's own words, and no Material verdict;
//     from the auditor when the pull request carries a Tier 1 label; given on its diff against this branch, from a
//     merge base that is in the branch the merge landed on (so a stacked pull request passed on feat-a..feat-b and then
//     retargeted here, which merged all of feat-a, is flagged);
//   - a commit no pull request made passes only when it is not a merge commit and changes nothing but the roadmap files
//     (a file elsewhere counts only when its change sits wholly inside its Blueprint blocks: rules.mjs diffConfinedToBlocks)
//     tick-row-native.mjs writes after a merge (TICK_PATHS);
//   - so does a merged pull request with no review pass when it is a roadmap tick: its head branch is this
//     repository's own `bob/tick-…` (TICK_BRANCH_PREFIX), its head's statuses were read in full (a list, fewer than
//     STATUS_MAX) with no Material verdict among them (noMaterialVerdict), and its merge commit is the
//     push's only commit from it, is not a merge commit and changes nothing but TICK_PATHS (merge-pr.mjs opens such a
//     tick pull request when the branch refuses direct pushes). It is no riskier than the direct tick it stands in for;
//   - anything else is flagged. So is a forced push, a push with no earlier commit to compare with, and any list longer
//     than one reading shows (commits, files or statuses): what can't be read in full is flagged, never passed.
// One issue names every offending commit. It undoes nothing.
//
// Advisory only: the same push can change this file or its workflow, so it catches a mistake, not a deliberate pusher.
// A merge made with a workflow's GITHUB_TOKEN starts no workflow run, so it is not checked at all; nor is a push whose
// commit message carries a CI skip marker: GitHub skips every push workflow for it. Such a push is not lost, though:
// with CHECK_WORKFLOW set, a run compares from the head of this workflow's last successful run on the branch (when that
// is behind the push), not only from github.event.before, so the next push that does run examines the skipped commits
// too. A run that failed (GitHub could not be read) is not a successful run, so its commits are examined again as well.
// merge-pr.mjs names the squash commit's subject and body, so its own merges carry no marker from the branch.
//
// A product repo copies this file to .github/workflows/after-merge-check.mjs, beside after-merge-check.yml (the
// pattern of ao/main-guard). Plain Node, no dependencies; gh is the runner's own, signed in with the job's token.
//
// Settings, from the workflow's environment:
//   CHECK_BRANCH   the branch checked (default main); the workflow's `on.push.branches` must name the same one.
//   REVIEW_LOGINS  the logins whose bob/review success counts (the owner's, the one review-pr.mjs runs as), comma or
//                  space separated, any letter case. Empty: every merge is flagged, saying the setting is missing. A
//                  status's name is not proof: anyone with write access, or a workflow using GITHUB_TOKEN, can post
//                  "bob/review: success".
//   TICK_PATHS     extra paths a direct push may change without a pull request, added to DEFAULT_TICK_PATHS, never in
//                  place of them: a product's older workflow copy that lists fewer pages cannot flag a tick that also
//                  writes a newer page. A path ending in / covers its folder.
//   TIER1_LABELS   the labels that make a pull request Tier 1, needing the auditor's pass (default tier-1).
//   CHECK_WORKFLOW this workflow's file name (after-merge-check.yml): where the last successful run is looked up, so a
//                  push no run checked (a CI skip marker) is examined by the next. Unset: from github.event.before only.

import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

// "Diff confined to Blueprint blocks" lives once, in the Blueprint's scripts/blueprint/rules.mjs (D-060). This file is
// copied alone into a product's .github/workflows/, so the judge is found beside the checkout when the program starts
// (loadBlockJudge: three folders up from orchestrate/native/review/ in Bob, two from .github/workflows/ in a product)
// and handed to check(); importing this module loads nothing more. Not found (a product without the Blueprint checks),
// no file outside the tick paths ever passes as a tick: the safe answer.
const NO_JUDGE = () => false;
/** → the "diff confined to Blueprint blocks" test from the checkout's rules.mjs, or a judge that always says no. */
export async function loadBlockJudge() {
  const beside = (rel) => existsSync(fileURLToPath(new URL(rel, import.meta.url)));
  try {
    // Each import names its file as a plain string, so node and the install-closure test can follow it.
    if (beside('../../../scripts/blueprint/rules.mjs')) return (await import('../../../scripts/blueprint/rules.mjs')).diffConfinedToBlocks ?? NO_JUDGE;
    if (beside('../../scripts/blueprint/rules.mjs')) return (await import('../../scripts/blueprint/rules.mjs')).diffConfinedToBlocks ?? NO_JUDGE;
  } catch { /* unreadable: no judge */ }
  return NO_JUDGE;
}

export const DEFAULT_BRANCH = 'main';
export const CONTEXT = 'bob/review'; // ao/review/stamp.mjs STATUS_CONTEXT; this file is copied alone, so it is named here
// ao/review/review.mjs MATERIAL_FAILURE and native/review/pr.mjs PASSED, named here for the same reason.
export const MATERIAL = /^\d+ Material finding\(s\); see the comment(?: \(reviewer: Codex \(Claude unavailable: [a-z ]{1,40}\)\))?$/;
export const PASSED = /^0 Material on this commit \((reviewer|auditor)\) base=([A-Za-z0-9._/-]{1,200})@([0-9a-f]{12})(?: ask=([a-z0-9,-]{1,120}))?(?: by=(codex))?$/;
export const DEFAULT_TIER1_LABELS = 'tier-1';
export const DEFAULT_TICK_PATHS = 'docs/blueprint/rows/ docs/blueprint/BLUEPRINT.md docs/blueprint/BLUEPRINT-deck.html';
// The head branch a roadmap tick pull request comes from (merge-pr.mjs / tick-pr.mjs make it), in this repository.
export const TICK_BRANCH_PREFIX = 'bob/tick-';
export const LOOKUPS = 3;
// The most one reading shows: a compare's commits, a commit's files, a page of statuses.
export const COMMITS_MAX = 250;
export const FILES_MAX = 300;
export const STATUS_MAX = 100;
const SHA = /^[0-9a-f]{40}$/;
const ZERO = /^0{40}$/;
const short = (s) => String(s).slice(0, 7);
const words = (s) => String(s ?? '').split(/[\s,]+/).filter(Boolean);

/** The paths a tick may change: the defaults plus whatever TICK_PATHS adds. → space-separated string. */
export function tickPathsFrom(extra) {
  return [...new Set(words(`${DEFAULT_TICK_PATHS} ${extra ?? ''}`))].join(' ');
}

/** True when every changed path is one of the tick paths (a folder path ends in /). */
export function onlyTickFiles(files, tickPaths) {
  const paths = words(tickPaths);
  return Array.isArray(files) && files.length > 0 && files.every((f) => paths.some((p) => (p.endsWith('/') ? String(f).startsWith(p) : f === p)));
}

/**
 * True when every changed path is a tick path, or a file whose change `confined(path)` says sits only inside its
 * Blueprint blocks (the page builder's refill, D-060). TICK_PATHS is never widened for this.
 */
export function tickChange(files, tickPaths, confined = () => false) {
  return Array.isArray(files) && files.length > 0 && files.every((f) => onlyTickFiles([f], tickPaths) || confined(f) === true);
}

/** A file's whole text at a commit, read raw from GitHub, or null when it isn't there or can't be read. */
export function fileAt(run, repo, file, ref) {
  if (!SHA.test(String(ref ?? ''))) return null;
  const at = String(file).split('/').map(encodeURIComponent).join('/');
  try { return run('gh', ['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${at}?ref=${ref}`]); } catch { return null; }
}
/** → (path) => whether that file's change from `parent` to `sha` is confined to its Blueprint blocks. */
export const confinedAt = (run, repo, sha, parent, judge = NO_JUDGE) => (file) => judge(fileAt(run, repo, file, parent), fileAt(run, repo, file, sha)) === true;

/**
 * The push itself. → { ignore: reason } | { flag: reason } | null (go on and compare)
 */
export function pushProblem({ ref, branch = DEFAULT_BRANCH, before, sha, forced }) {
  if (ref !== `refs/heads/${branch}`) return { ignore: `the push was to ${ref}, not ${branch}` };
  if (!SHA.test(String(sha ?? '')) || ZERO.test(sha)) return { ignore: `the push names no commit (${branch} was deleted?)` };
  if (String(forced) === 'true') return { flag: `it was a forced push to ${branch}, so commits may have been replaced and can't be judged one by one` };
  if (!SHA.test(String(before ?? '')) || ZERO.test(before)) return { flag: `the push has no earlier commit of ${branch} to compare with` };
  return null;
}

/**
 * Whether a pull request's head was reviewed. statuses: that head's, newest first, with creator.login; base: the branch
 * it merged into; tier1: it carries a Tier 1 label. → null | why. The merge base the pass names is checked by check().
 */
export function reviewProblem(statuses, logins, { base = DEFAULT_BRANCH, tier1 = false } = {}) {
  const trusted = words(logins).map((l) => l.toLowerCase());
  if (!trusted.length) return 'is unchecked: no reviewer login is set (REVIEW_LOGINS, from the BOB_REVIEW_LOGINS repository variable)';
  if (!Array.isArray(statuses)) return 'has statuses that could not be read';
  if (statuses.length >= STATUS_MAX) return `has ${STATUS_MAX} or more statuses, more than one reading shows, so its review can't be told`;
  const ours = statuses.filter((s) => s?.context === CONTEXT);
  if (!ours.length) return 'is not reviewed (bob/review: none)';
  if (ours.some(isMaterial)) return 'carries a Material verdict';
  const [newest] = ours;
  if (newest.state !== 'success') return `is not passed by the review (bob/review: ${newest.state})`;
  const m = PASSED.exec(String(newest.description ?? ''));
  if (!m) return `has a bob/review success that says ${JSON.stringify(String(newest.description ?? '').slice(0, 80))}, not a review's pass`;
  const by = String(newest.creator?.login ?? '');
  if (!trusted.includes(by.toLowerCase())) return `has a bob/review success that ${by || 'an unknown login'} posted, not ${words(logins).join(' or ')}`;
  if (tier1 && m[1] !== 'auditor') return 'carries a Tier 1 label but was passed by the reviewer, not an audit';
  if (m[2] !== base) return `was passed on its diff against ${m[2]}, not against ${base}, which it merged into`;
  return null;
}

/** Whether one status is a bob/review Material verdict. The one test: reviewProblem and noMaterialVerdict both use it. */
export const isMaterial = (s) => s?.context === CONTEXT && s.state === 'failure' && MATERIAL.test(String(s.description ?? ''));

/**
 * Whether a head's statuses were read in full and none is a Material verdict: the one condition a roadmap tick needs
 * from them. reviewProblem's reason can't tell this, since it returns an unread list, a full page or no reviewer login
 * before it looks for a Material verdict. → bool (false when unreadable)
 */
export const noMaterialVerdict = (statuses) => Array.isArray(statuses) && statuses.length < STATUS_MAX
  && !statuses.some(isMaterial);

/** The merge base (12 hex) the newest bob/review pass names, once reviewProblem said null. */
export const passedFrom = (statuses) => PASSED.exec(String(statuses.find((s) => s?.context === CONTEXT).description))[3];

/**
 * One commit of the push. prs: GitHub's pull requests for it; inPush: the push's commit shas; files: its changed
 * paths (null when not read). → { pr } | { tick: true } | { why }
 */
export function commitVerdict({ commit, prs, inPush, files, tickPaths = DEFAULT_TICK_PATHS, confined = () => false }) {
  const pr = (Array.isArray(prs) ? prs : []).find((p) => p?.merged_at && inPush.has(p.merge_commit_sha));
  if (pr) return { pr };
  if ((commit.parents ?? []).length !== 1) return { why: 'is a merge commit no merged pull request made' };
  if (Array.isArray(files) && files.length >= FILES_MAX) return { why: `changes ${FILES_MAX} or more files, more than one reading shows` };
  if (tickChange(files, tickPaths, confined)) return { tick: true };
  return { why: 'reached the branch without a merged pull request' };
}

/**
 * Where this run's comparison starts: the head of this workflow's last successful run on the branch, when that commit is
 * behind the push's own starting point (so commits pushed with no run in between, a skipped push say, are examined
 * now), else the push's own `before`. A lookup that fails falls back to `before`, saying so. → { from, note }
 */
export function startOf(run, { repo, branch, before, workflow }) {
  if (!workflow) return { from: before, note: null };
  try {
    const runs = readJson(run, ['api', `repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=${encodeURIComponent(branch)}&event=push&status=success&per_page=1`]);
    const last = String(runs?.workflow_runs?.[0]?.head_sha ?? '');
    if (!SHA.test(last) || last === before) return { from: before, note: null };
    const st = String(readJson(run, ['api', `repos/${repo}/compare/${last}...${before}`])?.status ?? '');
    if (st !== 'ahead') return { from: before, note: `the last checked commit ${short(last)} is not behind ${short(before)} (${st || 'no answer'}), so only this push is examined` };
    return { from: last, note: `examining from ${short(last)}, the last commit a run checked, so pushes no run checked are examined too` };
  } catch (e) {
    return { from: before, note: `the last checked commit could not be read (${String(e?.stderr || e?.message || e).slice(0, 120)}), so only this push is examined` };
  }
}

/** The issue for a list of offending commits → { title, body } | null. */
export function issueFor(offenders, { repo, branch = DEFAULT_BRANCH, before, sha, runUrl } = {}) {
  if (!offenders.length) return null;
  const range = SHA.test(String(before ?? '')) && !ZERO.test(before) ? `${short(before)}..${short(sha)}` : short(sha);
  const lines = offenders.map((o) => `- ${o.sha === sha && o.whole ? 'The push' : `[\`${short(o.sha)}\`](https://github.com/${repo}/commit/${o.sha})`}${o.pr ? ` (#${o.pr})` : ''}: ${o.why}.`);
  return {
    title: `after-merge check: ${branch} got ${offenders.length} unreviewed change(s) (${range})`,
    body: `A push to ${branch} (${range}) added work that no passing review looked at:\n\n${lines.join('\n')}\n\nA merge should wait for a bob/review success, posted by the owner's login, on exactly the pull request's head (merge-pr.mjs refuses otherwise); a direct push may change only the roadmap tick's files. Nothing was undone. Have a fresh reviewer read these changes now, and put any fix in a follow-up pull request.${runUrl ? `\n\nCheck run: ${runUrl}` : ''}`,
  };
}

const readJson = (run, args) => JSON.parse(run('gh', args) || 'null');

/**
 * A merged pull request that is a roadmap tick: it comes from this repository's own bob/tick-… branch (not a fork, not
 * another branch), its merge commit is the only commit of the push that came from it, has one parent (a squash, not a
 * merge) and changes nothing but the tick paths, read whole. → bool
 */
export function tickMerge({ run, repo, pr, commits, found, byMerge, tickPaths, judge = NO_JUDGE }) {
  const parent = byMerge.get(pr.merge_commit_sha)?.parents?.[0]?.sha;
  if (!String(pr.head?.ref ?? '').startsWith(TICK_BRANCH_PREFIX)) return false;
  if (String(pr.head?.repo?.full_name ?? '').toLowerCase() !== String(repo).toLowerCase()) return false;
  const mine = commits.filter((c) => found.get(c.sha)?.pr?.number === pr.number);
  if (mine.length !== 1 || mine[0].sha !== pr.merge_commit_sha) return false;
  if ((byMerge.get(pr.merge_commit_sha)?.parents ?? []).length !== 1) return false;
  const files = readJson(run, ['api', `repos/${repo}/commits/${pr.merge_commit_sha}`])?.files ?? [];
  // As merge-pr --tick (tickFilesProblem): no file removed, and none renamed in from outside the tick paths, whose old
  // place changes too.
  if (files.some((f) => f?.status === 'removed' || (f?.previous_filename && !onlyTickFiles([f.previous_filename], tickPaths)))) return false;
  // A file outside the tick paths passes only when its change is the page builder's block refill (D-060).
  return files.length < FILES_MAX && tickChange(files.map((f) => f?.filename), tickPaths, confinedAt(run, repo, pr.merge_commit_sha, parent, judge));
}

/**
 * The whole run, with gh given as `run(cmd, args)` so the tests can watch it, and `wait(ms)` between lookups: GitHub
 * can take a few seconds to link a fresh merge commit to its pull request, so the commits still with none are looked
 * up again, all together, after one wait: LOOKUPS rounds at most, so a long push waits no longer than a short one.
 * → exit code.
 */
export function check(env, { run, log = () => {}, wait = () => {}, judge = NO_JUDGE } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const branch = env.CHECK_BRANCH || DEFAULT_BRANCH;
  const sha = env.CHECK_SHA;
  let before = env.CHECK_BEFORE;
  const tickPaths = tickPathsFrom(env.TICK_PATHS);
  const p = pushProblem({ ref: env.CHECK_REF, branch, before, sha, forced: env.CHECK_FORCED });
  if (p?.ignore) { log(`after-merge check: ignored: ${p.ignore}`); return 0; }
  const offenders = [];
  try {
    if (p?.flag) offenders.push({ sha, whole: true, why: p.flag });
    else {
      const start = startOf(run, { repo, branch, before, workflow: env.CHECK_WORKFLOW });
      if (start.note) log(`after-merge check: ${start.note}`);
      before = start.from;
      const cmp = readJson(run, ['api', `repos/${repo}/compare/${before}...${sha}`]) ?? {};
      const commits = Array.isArray(cmp.commits) ? cmp.commits : [];
      if (cmp.status !== 'ahead') offenders.push({ sha, whole: true, why: `the branch did not simply move ahead (GitHub's comparison says ${JSON.stringify(String(cmp.status ?? 'nothing'))})` });
      else if (commits.length >= COMMITS_MAX || Number(cmp.total_commits) !== commits.length) offenders.push({ sha, whole: true, why: `the push holds ${cmp.total_commits} commit(s), and one comparison lists at most ${COMMITS_MAX}, so not all could be checked` });
      else {
        const inPush = new Set(commits.map((c) => c?.sha));
        const prs = new Map();
        const files = new Map();
        let waiting = commits;
        const found = new Map();
        for (let i = 0; i < LOOKUPS && waiting.length; i += 1) {
          if (i) wait(10_000);
          const still = [];
          for (const commit of waiting) {
            const v = commitVerdict({ commit, prs: readJson(run, ['api', `repos/${repo}/commits/${commit.sha}/pulls`]), inPush, files: null, tickPaths });
            if (v.pr) { found.set(commit.sha, v); continue; }
            if (!files.has(commit.sha)) files.set(commit.sha, (readJson(run, ['api', `repos/${repo}/commits/${commit.sha}`])?.files ?? []).map((f) => f?.filename));
            const w = commitVerdict({ commit, prs: [], inPush, files: files.get(commit.sha), tickPaths, confined: confinedAt(run, repo, commit.sha, commit.parents?.[0]?.sha, judge) });
            found.set(commit.sha, w);
            if (!w.tick) still.push(commit); // a roadmap tick needs no pull request, so no wait for one
          }
          waiting = still;
        }
        const byMerge = new Map(commits.map((c) => [c.sha, c]));
        for (const commit of commits) {
          const v = found.get(commit.sha);
          if (v.pr) prs.set(v.pr.number, v.pr);
          else if (v.why) offenders.push({ sha: commit.sha, why: v.why });
        }
        const tier1Labels = words(env.TIER1_LABELS || DEFAULT_TIER1_LABELS);
        for (const pr of prs.values()) {
          const head = pr.head?.sha;
          const tier1 = (pr.labels ?? []).some((l) => tier1Labels.includes(l?.name));
          let why;
          let statuses = null;
          if (!SHA.test(String(head ?? ''))) why = 'names no head commit';
          else {
            statuses = readJson(run, ['api', `repos/${repo}/commits/${head}/statuses?per_page=${STATUS_MAX}`]);
            why = reviewProblem(statuses, env.REVIEW_LOGINS, { base: branch, tier1 });
            if (!why) {
              // The diff that merged starts at the merge base of the branch it landed on and the head; it is inside the
              // reviewed diff when the merge base the pass names is in that branch.
              const from = passedFrom(statuses);
              const landedOn = byMerge.get(pr.merge_commit_sha)?.parents?.[0]?.sha;
              const st = SHA.test(String(landedOn ?? '')) ? String(readJson(run, ['api', `repos/${repo}/compare/${from}...${landedOn}`])?.status ?? '') : '';
              if (st !== 'ahead' && st !== 'identical') why = `was passed on its diff from ${from.slice(0, 7)}, which is not in the ${branch} it merged onto`;
            }
          }
          // A Material verdict is never waved through as a tick, nor a head whose statuses could not all be read.
          if (why && noMaterialVerdict(statuses) && tickMerge({ run, repo, pr, commits, found, byMerge, tickPaths, judge })) {
            log(`after-merge check: #${pr.number} is a roadmap tick (it changes only ${tickPaths}), so it needs no review`);
            why = null;
          }
          if (why) offenders.push({ sha: pr.merge_commit_sha, pr: pr.number, why: `merged with its head ${short(head)}, which ${why}` });
        }
      }
    }
  } catch (e) { log(`after-merge check: GitHub could not be read: ${String(e?.stderr || e?.message || e)}`); return 1; }
  for (const o of offenders) log(`after-merge check: flagged ${short(o.sha)}${o.pr ? ` (#${o.pr})` : ''}: ${o.why}`);
  const issue = issueFor(offenders, { repo, branch, before, sha, runUrl: env.CHECK_RUN_URL });
  if (!issue) { log(`after-merge check: ok: every commit of ${short(before)}..${short(sha)} was reviewed or a roadmap tick`); return 0; }
  try {
    const dup = (readJson(run, ['issue', 'list', '--repo', repo, '--state', 'open', '--search', `"${issue.title}" in:title`, '--json', 'title']) ?? []).some((i) => i.title === issue.title);
    if (!dup) run('gh', ['issue', 'create', '--repo', repo, '--title', issue.title, '--body', issue.body]);
  } catch (e) { log(`after-merge check: the issue could not be opened: ${String(e?.stderr || e?.message || e)}`); return 1; }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const { GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_BEFORE, CHECK_FORCED, CHECK_BRANCH, CHECK_RUN_URL, CHECK_WORKFLOW, REVIEW_LOGINS, TICK_PATHS, TIER1_LABELS } = process.env;
  process.exitCode = check({ GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_BEFORE, CHECK_FORCED, CHECK_BRANCH, CHECK_RUN_URL, CHECK_WORKFLOW, REVIEW_LOGINS, TICK_PATHS, TIER1_LABELS }, { run, wait, log: (m) => console.log(m), judge: await loadBlockJudge() });
}
