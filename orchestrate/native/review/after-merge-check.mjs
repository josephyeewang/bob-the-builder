// after-merge-check.mjs: the cheap after-merge flag (design §0.1, "the review before merge, with a cheap after-merge flag
// if a merge skipped it"). On a push to main it finds the pull request that commit merged and looks at that pull
// request's head: with no "bob/review" success there, it opens an issue naming the pull request and the head. It
// undoes nothing. A commit on main that no pull request merged is flagged the same way.
//
// A product repo copies this file to .github/workflows/after-merge-check.mjs, beside after-merge-check.yml (the
// pattern of ao/main-guard). Plain Node, no dependencies; gh is the runner's own, signed in with the job's token.
// It checks the pushed commit (github.sha), the one a squash merge makes; a push of several commits is judged by its last.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAIN_REF = 'refs/heads/main';
export const CONTEXT = 'bob/review'; // ao/review/stamp.mjs STATUS_CONTEXT; this file is copied alone, so it is named here
const SHA = /^[0-9a-f]{40}$/;
const short = (s) => String(s).slice(0, 7);

/**
 * One push → what to do. Never throws.
 * { ref, sha, prs, statuses } (prs: GitHub's pull requests for the commit; statuses: the combined status's list for the
 * merged pull request's head) →
 *   { action: 'ignore', reason }                     not main, or no commit to check
 *   { action: 'ok', reason }                          the merged head had a bob/review success
 *   { action: 'no-pr', reason }                       no merged pull request made this commit
 *   { action: 'unreviewed', pr, head, reason }        the merged head had no bob/review success
 */
export function decide({ ref, sha, prs = [], statuses = null } = {}) {
  if (ref !== MAIN_REF) return { action: 'ignore', reason: `the push was to ${ref}, not main` };
  if (!SHA.test(String(sha ?? ''))) return { action: 'ignore', reason: 'the push names no commit (main was deleted?)' };
  const pr = (Array.isArray(prs) ? prs : []).find((p) => p?.merged_at && p.merge_commit_sha === sha);
  if (!pr) return { action: 'no-pr', reason: `no merged pull request made ${short(sha)}` };
  const head = pr.head?.sha;
  const ours = (statuses ?? []).filter((s) => s?.context === CONTEXT);
  if (ours.some((s) => s.state === 'success')) return { action: 'ok', reason: `#${pr.number}'s head ${short(head)} was reviewed` };
  const st = ours.length ? ours[0].state : 'none';
  return { action: 'unreviewed', pr: pr.number, head, reason: `#${pr.number} merged with its head ${short(head)} not passed by the review (bob/review: ${st})` };
}

/** The issue for a decision → { title, body } | null. */
export function issueFor(d, { repo, sha, runUrl } = {}) {
  const run = runUrl ? `\n\nCheck run: ${runUrl}` : '';
  if (d.action === 'no-pr') return { title: `after-merge check: ${short(sha)} reached main without a reviewed pull request`, body: `Commit ${sha} reached main, but no merged pull request made it, so no review before merge looked at it.\n\nNothing was undone. Have it reviewed now (open a pull request that reverts and re-applies it, or review the commit by hand).\n\nCommit: https://github.com/${repo}/commit/${sha}${run}` };
  if (d.action === 'unreviewed') return { title: `after-merge check: #${d.pr} merged without a passing review (${short(d.head)})`, body: `${d.reason}.\n\nThe merge should have waited for a bob/review success on exactly that commit (merge-pr.mjs refuses otherwise). Nothing was undone. Have a fresh reviewer read the merged change now, and put any fix in a follow-up pull request.\n\nPull request: https://github.com/${repo}/pull/${d.pr}\nMerged as: ${sha}${run}` };
  return null;
}

/** The whole run, with gh given as `run(cmd, args)` so the tests can watch it. → exit code. */
export function check(env, { run, log = () => {} } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const sha = env.CHECK_SHA;
  let prs = [];
  let statuses = null;
  try {
    if (env.CHECK_REF === MAIN_REF && SHA.test(String(sha ?? ''))) {
      prs = JSON.parse(run('gh', ['api', `repos/${repo}/commits/${sha}/pulls`]) || '[]');
      const pr = prs.find((p) => p?.merged_at && p.merge_commit_sha === sha);
      if (pr?.head?.sha) statuses = JSON.parse(run('gh', ['api', `repos/${repo}/commits/${pr.head.sha}/status`]) || '{}').statuses ?? [];
    }
  } catch (e) { log(`after-merge check: GitHub could not be read: ${String(e?.stderr || e?.message || e)}`); return 1; }
  const d = decide({ ref: env.CHECK_REF, sha, prs, statuses });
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
  const { GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_RUN_URL } = process.env;
  process.exitCode = check({ GITHUB_REPOSITORY, CHECK_REF, CHECK_SHA, CHECK_RUN_URL }, { run, log: (m) => console.log(m) });
}
