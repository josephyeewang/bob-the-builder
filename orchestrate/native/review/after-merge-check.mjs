// after-merge-check.mjs: the cheap after-merge flag (design §0.1, "the review before merge, with a cheap after-merge flag
// if a merge skipped it"). On a push to the checked branch it compares the branch before and after the push
// (github.event.before...github.sha) and judges EVERY commit the push added:
//   - a commit a merged pull request made (its merge commit is in the push) passes only when that pull request's head
//     carries a bob/review success posted by an expected login, with a review's own words, and no Material verdict;
//   - a commit no pull request made passes only when it is not a merge commit and changes nothing but the roadmap files
//     tick-row-native.mjs writes after a merge (TICK_PATHS);
//   - anything else is flagged. So is a forced push, a push with no earlier commit to compare with, and any list longer
//     than one reading shows (commits, files or statuses): what can't be read in full is flagged, never passed.
// One issue names every offending commit. It undoes nothing.
//
// Advisory only: the same push can change this file or its workflow, so it catches a mistake, not a deliberate pusher.
// A merge made with a workflow's GITHUB_TOKEN starts no workflow run, so it is not checked at all.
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
//   TICK_PATHS     the paths a direct push may change without a pull request; a path ending in / covers its folder.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BRANCH = 'main';
export const CONTEXT = 'bob/review'; // ao/review/stamp.mjs STATUS_CONTEXT; this file is copied alone, so it is named here
// ao/review/review.mjs MATERIAL_FAILURE and native/review/pr.mjs PASSED, named here for the same reason.
const MATERIAL = /^\d+ Material finding\(s\); see the comment$/;
export const PASSED = /^0 Material on this commit \((reviewer|auditor)\)$/;
export const DEFAULT_TICK_PATHS = 'docs/blueprint/rows/ docs/blueprint/BLUEPRINT.md';
export const LOOKUPS = 3;
// The most one reading shows: a compare's commits, a commit's files, a page of statuses.
export const COMMITS_MAX = 250;
export const FILES_MAX = 300;
export const STATUS_MAX = 100;
const SHA = /^[0-9a-f]{40}$/;
const ZERO = /^0{40}$/;
const short = (s) => String(s).slice(0, 7);
const words = (s) => String(s ?? '').split(/[\s,]+/).filter(Boolean);

/** True when every changed path is one of the tick paths (a folder path ends in /). */
export function onlyTickFiles(files, tickPaths) {
  const paths = words(tickPaths);
  return Array.isArray(files) && files.length > 0 && files.every((f) => paths.some((p) => (p.endsWith('/') ? String(f).startsWith(p) : f === p)));
}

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
 * Whether a pull request's head was reviewed. statuses: that head's, newest first, with creator.login. → null | why
 */
export function reviewProblem(statuses, logins) {
  const trusted = words(logins).map((l) => l.toLowerCase());
  if (!trusted.length) return 'is unchecked: no reviewer login is set (REVIEW_LOGINS, from the BOB_REVIEW_LOGINS repository variable)';
  if (!Array.isArray(statuses)) return 'has statuses that could not be read';
  if (statuses.length >= STATUS_MAX) return `has ${STATUS_MAX} or more statuses, more than one reading shows, so its review can't be told`;
  const ours = statuses.filter((s) => s?.context === CONTEXT);
  if (!ours.length) return 'is not reviewed (bob/review: none)';
  if (ours.some((s) => s.state === 'failure' && MATERIAL.test(String(s.description ?? '')))) return 'carries a Material verdict';
  const [newest] = ours;
  if (newest.state !== 'success') return `is not passed by the review (bob/review: ${newest.state})`;
  if (!PASSED.test(String(newest.description ?? ''))) return `has a bob/review success that says ${JSON.stringify(String(newest.description ?? '').slice(0, 80))}, not a review's pass`;
  const by = String(newest.creator?.login ?? '');
  if (!trusted.includes(by.toLowerCase())) return `has a bob/review success that ${by || 'an unknown login'} posted, not ${words(logins).join(' or ')}`;
  return null;
}

/**
 * One commit of the push. prs: GitHub's pull requests for it; inPush: the push's commit shas; files: its changed
 * paths (null when not read). → { pr } | { tick: true } | { why }
 */
export function commitVerdict({ commit, prs, inPush, files, tickPaths = DEFAULT_TICK_PATHS }) {
  const pr = (Array.isArray(prs) ? prs : []).find((p) => p?.merged_at && inPush.has(p.merge_commit_sha));
  if (pr) return { pr };
  if ((commit.parents ?? []).length !== 1) return { why: 'is a merge commit no merged pull request made' };
  if (Array.isArray(files) && files.length >= FILES_MAX) return { why: `changes ${FILES_MAX} or more files, more than one reading shows` };
  if (onlyTickFiles(files, tickPaths)) return { tick: true };
  return { why: 'reached the branch without a merged pull request' };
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
 * The whole run, with gh given as `run(cmd, args)` so the tests can watch it, and `wait(ms)` between lookups: GitHub
 * can take a few seconds to link a fresh merge commit to its pull request, so a commit with none is looked up LOOKUPS
 * times. → exit code.
 */
export function check(env, { run, log = () => {}, wait = () => {} } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const branch = env.CHECK_BRANCH || DEFAULT_BRANCH;
  const sha = env.CHECK_SHA;
  const before = env.CHECK_BEFORE;
  const tickPaths = env.TICK_PATHS || DEFAULT_TICK_PATHS;
  const p = pushProblem({ ref: env.CHECK_REF, branch, before, sha, forced: env.CHECK_FORCED });
  if (p?.ignore) { log(`after-merge check: ignored: ${p.ignore}`); return 0; }
  const offenders = [];
  try {
    if (p?.flag) offenders.push({ sha, whole: true, why: p.flag });
    else {
      const cmp = readJson(run, ['api', `repos/${repo}/compare/${before}...${sha}`]) ?? {};
      const commits = Array.isArray(cmp.commits) ? cmp.commits : [];
      if (cmp.status !== 'ahead') offenders.push({ sha, whole: true, why: `the branch did not simply move ahead (GitHub's comparison says ${JSON.stringify(String(cmp.status ?? 'nothing'))})` });
      else if (commits.length >= COMMITS_MAX || Number(cmp.total_commits) !== commits.length) offenders.push({ sha, whole: true, why: `the push holds ${cmp.total_commits} commit(s), and one comparison lists at most ${COMMITS_MAX}, so not all could be checked` });
      else {
        const inPush = new Set(commits.map((c) => c?.sha));
        const prs = new Map();
        for (const commit of commits) {
          let found = null;
          let files = null;
          for (let i = 0; i < LOOKUPS; i += 1) {
            if (i) wait(10_000);
            const v = commitVerdict({ commit, prs: readJson(run, ['api', `repos/${repo}/commits/${commit.sha}/pulls`]), inPush, files: null, tickPaths });
            if (v.pr) { found = v; break; }
            files = files ?? (readJson(run, ['api', `repos/${repo}/commits/${commit.sha}`])?.files ?? []).map((f) => f?.filename);
            found = commitVerdict({ commit, prs: [], inPush, files, tickPaths });
            if (found.tick) break; // a roadmap tick needs no pull request, so no wait for one
          }
          if (found.pr) prs.set(found.pr.number, found.pr);
          else if (found.why) offenders.push({ sha: commit.sha, why: `${found.why}` });
        }
        for (const pr of prs.values()) {
          const head = pr.head?.sha;
          const why = SHA.test(String(head ?? '')) ? reviewProblem(readJson(run, ['api', `repos/${repo}/commits/${head}/statuses?per_page=${STATUS_MAX}`]), env.REVIEW_LOGINS) : 'names no head commit';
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
  const { GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_BEFORE, CHECK_FORCED, CHECK_BRANCH, CHECK_RUN_URL, REVIEW_LOGINS, TICK_PATHS } = process.env;
  process.exitCode = check({ GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_BEFORE, CHECK_FORCED, CHECK_BRANCH, CHECK_RUN_URL, REVIEW_LOGINS, TICK_PATHS }, { run, wait, log: (m) => console.log(m) });
}
