// after-merge-check.mjs: the cheap after-merge flag (design §0.1, "the review before merge, with a cheap after-merge flag
// if a merge skipped it"). On a push to main it finds the pull request that commit merged and reads the bob/review
// statuses on that pull request's head. Unless the newest one is a success posted by one of the expected logins, with no
// Material verdict on that head, it opens an issue naming the pull request and the head. It undoes nothing.
//
// A commit on main that no pull request merged is flagged the same way, except a push whose only changes are the
// roadmap files tick-row-native.mjs writes after a merge (TICK_PATHS).
//
// A product repo copies this file to .github/workflows/after-merge-check.mjs, beside after-merge-check.yml (the
// pattern of ao/main-guard). Plain Node, no dependencies; gh is the runner's own, signed in with the job's token.
// It checks the pushed commit (github.sha), the one a squash merge makes; a push of several commits is judged by its last.
//
// Settings, from the workflow's environment:
//   REVIEW_LOGINS  the logins whose bob/review success counts (the owner's, the one review-pr.mjs runs as), comma or
//                  space separated. Empty: every merge is flagged, saying the setting is missing. A status's name is not
//                  proof: anyone with write access, or a workflow using GITHUB_TOKEN, can post "bob/review: success".
//   TICK_PATHS     the paths a direct push may change without a pull request; a path ending in / covers its folder.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAIN_REF = 'refs/heads/main';
export const CONTEXT = 'bob/review'; // ao/review/stamp.mjs STATUS_CONTEXT; this file is copied alone, so it is named here
// ao/review/review.mjs MATERIAL_FAILURE, named here for the same reason.
const MATERIAL = /^\d+ Material finding\(s\); see the comment$/;
export const DEFAULT_TICK_PATHS = 'docs/blueprint/rows/ docs/blueprint/BLUEPRINT.md';
export const LOOKUPS = 3;
const SHA = /^[0-9a-f]{40}$/;
const short = (s) => String(s).slice(0, 7);
const words = (s) => String(s ?? '').split(/[\s,]+/).filter(Boolean);

/** True when every changed path is one of the tick paths (a folder path ends in /). */
export function onlyTickFiles(files, tickPaths) {
  const paths = words(tickPaths);
  return Array.isArray(files) && files.length > 0 && files.every((f) => paths.some((p) => (p.endsWith('/') ? String(f).startsWith(p) : f === p)));
}

/**
 * One push → what to do. Never throws.
 * { ref, sha, prs, statuses, logins, files, tickPaths } (prs: GitHub's pull requests for the commit; statuses: the
 * merged head's statuses, newest first, with creator.login; files: the commit's changed paths, read only with no pull
 * request) →
 *   { action: 'ignore', reason }                     not main, no commit to check, or only the roadmap tick's files
 *   { action: 'ok', reason }                          the merged head's newest bob/review is a trusted success
 *   { action: 'no-pr', reason }                       no merged pull request made this commit
 *   { action: 'unreviewed', pr, head, reason }        anything else
 */
export function decide({ ref, sha, prs = [], statuses = null, logins = '', files = null, tickPaths = DEFAULT_TICK_PATHS } = {}) {
  if (ref !== MAIN_REF) return { action: 'ignore', reason: `the push was to ${ref}, not main` };
  if (!SHA.test(String(sha ?? ''))) return { action: 'ignore', reason: 'the push names no commit (main was deleted?)' };
  const pr = (Array.isArray(prs) ? prs : []).find((p) => p?.merged_at && p.merge_commit_sha === sha);
  if (!pr) {
    if (onlyTickFiles(files, tickPaths)) return { action: 'ignore', reason: `${short(sha)} changes only the roadmap tick's files` };
    return { action: 'no-pr', reason: `no merged pull request made ${short(sha)}` };
  }
  const head = pr.head?.sha;
  const ours = (statuses ?? []).filter((s) => s?.context === CONTEXT);
  const trusted = words(logins);
  const bad = (why) => ({ action: 'unreviewed', pr: pr.number, head, reason: `#${pr.number} merged with its head ${short(head)} ${why}` });
  if (!trusted.length) return bad('unchecked: no reviewer login is set (REVIEW_LOGINS, from the BOB_REVIEW_LOGINS repository variable)');
  if (!ours.length) return bad('not reviewed (bob/review: none)');
  if (ours.some((s) => s.state === 'failure' && MATERIAL.test(String(s.description ?? '')))) return bad('carrying a Material verdict');
  const [newest] = ours;
  if (newest.state !== 'success') return bad(`not passed by the review (bob/review: ${newest.state})`);
  const by = String(newest.creator?.login ?? '');
  if (!trusted.includes(by)) return bad(`passed by a bob/review success that ${by || 'an unknown login'} posted, not ${trusted.join(' or ')}`);
  return { action: 'ok', reason: `#${pr.number}'s head ${short(head)} was reviewed (posted by ${by})` };
}

/** The issue for a decision → { title, body } | null. */
export function issueFor(d, { repo, sha, runUrl } = {}) {
  const run = runUrl ? `\n\nCheck run: ${runUrl}` : '';
  if (d.action === 'no-pr') return { title: `after-merge check: ${short(sha)} reached main without a reviewed pull request`, body: `Commit ${sha} reached main, but no merged pull request made it, so no review before merge looked at it.\n\nNothing was undone. Have it reviewed now (open a pull request that reverts and re-applies it, or review the commit by hand).\n\nCommit: https://github.com/${repo}/commit/${sha}${run}` };
  if (d.action === 'unreviewed') return { title: `after-merge check: #${d.pr} merged without a passing review (${short(d.head)})`, body: `${d.reason}.\n\nThe merge should have waited for a bob/review success, posted by the owner's login, on exactly that commit (merge-pr.mjs refuses otherwise). Nothing was undone. Have a fresh reviewer read the merged change now, and put any fix in a follow-up pull request.\n\nPull request: https://github.com/${repo}/pull/${d.pr}\nMerged as: ${sha}${run}` };
  return null;
}

/**
 * The whole run, with gh given as `run(cmd, args)` so the tests can watch it, and `wait(ms)` between lookups: GitHub
 * can take a few seconds to link a fresh merge commit to its pull request, so the lookup is tried LOOKUPS times.
 * → exit code.
 */
export function check(env, { run, log = () => {}, wait = () => {} } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const sha = env.CHECK_SHA;
  let prs = [];
  let statuses = null;
  let files = null;
  try {
    if (env.CHECK_REF === MAIN_REF && SHA.test(String(sha ?? ''))) {
      let pr;
      for (let i = 0; i < LOOKUPS && !pr; i += 1) {
        if (i) wait(10_000);
        prs = JSON.parse(run('gh', ['api', `repos/${repo}/commits/${sha}/pulls`]) || '[]');
        pr = prs.find((p) => p?.merged_at && p.merge_commit_sha === sha);
      }
      if (pr?.head?.sha) statuses = JSON.parse(run('gh', ['api', `repos/${repo}/commits/${pr.head.sha}/statuses?per_page=100`]) || '[]');
      else files = (JSON.parse(run('gh', ['api', `repos/${repo}/commits/${sha}`]) || '{}').files ?? []).map((f) => f?.filename);
    }
  } catch (e) { log(`after-merge check: GitHub could not be read: ${String(e?.stderr || e?.message || e)}`); return 1; }
  const d = decide({ ref: env.CHECK_REF, sha, prs, statuses, logins: env.REVIEW_LOGINS, files, tickPaths: env.TICK_PATHS || DEFAULT_TICK_PATHS });
  log(`after-merge check: ${d.action}: ${d.reason}`);
  const issue = issueFor(d, { repo, sha, runUrl: env.CHECK_RUN_URL });
  if (!issue) return 0;
  try {
    const dup = JSON.parse(run('gh', ['issue', 'list', '--repo', repo, '--state', 'open', '--search', `"${issue.title}" in:title`, '--json', 'title']) || '[]').some((i) => i.title === issue.title);
    if (!dup) run('gh', ['issue', 'create', '--repo', repo, '--title', issue.title, '--body', issue.body]);
  } catch (e) { log(`after-merge check: the issue could not be opened: ${String(e?.stderr || e?.message || e)}`); return 1; }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const { GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_RUN_URL, REVIEW_LOGINS, TICK_PATHS } = process.env;
  process.exitCode = check({ GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_RUN_URL, REVIEW_LOGINS, TICK_PATHS }, { run, wait, log: (m) => console.log(m) });
}
