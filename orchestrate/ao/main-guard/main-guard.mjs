// main-guard.mjs: put main back when someone not allowed pushed it (AO layer, adoption plan §4 piece 6, §5 step 5).
//
// A product repo copies this file to .github/workflows/main-guard.mjs, beside main-guard.yml. It sits under
// .github/workflows/ on purpose: a token without the "workflows" permission (the robot's) can't change any file there,
// so a push to main can't rewrite the guard that judges it.
//
// What it does on one push to main:
// - the guard's own restore push (it pushes as github-actions[bot]): nothing;
// - no allowed-merger list in the repo's settings (the MAIN_GUARD_ALLOWED variable): nothing is undone; one issue
//   says the guard is not set up (opened once, not on every push);
// - a pusher on the list: nothing;
// - anyone else: main is force-pushed back to the commit it held before this push, leased on the exact pushed commit
//   (so a later push is never thrown away), and an issue names the commit and the pusher.
// It holds no product name, account or key: the allowed list and the repo are read from the workflow's environment.
// Plain Node, no dependencies; git and gh are the runner's own.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAIN_REF = 'refs/heads/main';
export const SELF_LOGIN = 'github-actions[bot]';
export const ZERO = '0'.repeat(40);
export const UNCONFIGURED_TITLE = 'main-guard is not set up: pushes to main are not being checked';
const SHA = /^[0-9a-f]{40}$/;
// A GitHub login: letters, digits and single dashes, at most 39; an app's login ends in [bot].
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/;

/** The repo variable's text → { ok: true, logins } | { ok: false, reason }. Commas, spaces or new lines between logins. */
export function parseAllowed(raw) {
  const parts = String(raw ?? '').split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return { ok: false, reason: 'the MAIN_GUARD_ALLOWED repository variable is missing or empty' };
  const bad = parts.find((p) => !LOGIN.test(p));
  if (bad) return { ok: false, reason: `MAIN_GUARD_ALLOWED holds ${JSON.stringify(bad.slice(0, 60))}, which is not a GitHub login` };
  if (parts.some((p) => p.toLowerCase() === SELF_LOGIN)) return { ok: false, reason: `MAIN_GUARD_ALLOWED may not list ${SELF_LOGIN}: the guard's own pushes are told apart already` };
  return { ok: true, logins: parts };
}

/**
 * One push → what to do. Never throws.
 * { ref, actor, before, after, allowed } (allowed: the variable's raw text) →
 *   { action: 'ignore', reason }                    nothing to do (not main, or the guard's own restore push)
 *   { action: 'unconfigured', reason }              open the "not set up" issue, undo nothing
 *   { action: 'allow', reason }                     an allowed merger pushed
 *   { action: 'alert', reason }                     not allowed, but there is nothing to put back (main was created)
 *   { action: 'restore', target, lease, reason }    push `target` to main, only if main is still at `lease`
 *                                                   ('' means "main must not exist": the push deleted it)
 */
export function decide({ ref, actor, before, after, allowed } = {}) {
  if (ref !== MAIN_REF) return { action: 'ignore', reason: `the push was to ${ref}, not main` };
  if (String(actor ?? '').toLowerCase() === SELF_LOGIN) return { action: 'ignore', reason: 'the guard\'s own push (github-actions[bot])' };
  const list = parseAllowed(allowed);
  if (!list.ok) return { action: 'unconfigured', reason: list.reason };
  if (!SHA.test(String(before ?? '')) || !SHA.test(String(after ?? ''))) return { action: 'alert', reason: 'the push event does not name two commits, so main can\'t be checked or put back' };
  if (typeof actor !== 'string' || !actor) return { action: 'alert', reason: 'the push event names no pusher' };
  if (list.logins.some((l) => l.toLowerCase() === actor.toLowerCase())) return { action: 'allow', reason: `${actor} is an allowed merger` };
  if (before === ZERO) return { action: 'alert', reason: `${actor} created main; there is no earlier commit to put back` };
  return { action: 'restore', target: before, lease: after === ZERO ? '' : after, reason: `${actor} is not an allowed merger` };
}

const short = (s) => (SHA.test(s) ? s.slice(0, 7) : String(s));
const mention = (logins) => (logins.length ? `\n\ncc ${logins.map((l) => `@${l.replace(/\[bot\]$/, '')}`).join(' ')}` : '');

/** The issue for a decision and how the restore went → { title, body } | null (null: no issue). */
export function issueFor(d, { repo, actor, before, after, allowed, restored, error, runUrl } = {}) {
  const logins = parseAllowed(allowed).logins ?? [];
  const run = runUrl ? `\n\nGuard run: ${runUrl}` : '';
  const commit = after === ZERO ? 'deleted main' : `pushed ${after}`;
  if (d.action === 'unconfigured') return { title: UNCONFIGURED_TITLE, body: `main-guard ran on a push to main but did nothing, because ${d.reason}.\n\nSet the repository variable MAIN_GUARD_ALLOWED (Settings → Secrets and variables → Actions → Variables) to the GitHub logins allowed to push main, separated by commas. Until then no push to main is undone.${run}` };
  if (d.action === 'alert') return { title: `main-guard: unchecked push to main by ${actor || 'an unknown pusher'}`, body: `${d.reason}.\n\nPusher: ${actor || 'unknown'}\nCommit: ${after}\n\nNothing was undone. Look at main by hand.${run}${mention(logins)}` };
  if (d.action !== 'restore') return null;
  if (restored) return { title: `main-guard put main back: ${short(after)} pushed by ${actor}`, body: `${actor} ${commit}, but is not on the allowed list (MAIN_GUARD_ALLOWED).\n\nmain was put back to ${before}.\n\nThe pushed work is not lost: commit ${after} still exists. To keep it, open a pull request from it and merge it the usual way.\n\nCompare: https://github.com/${repo}/compare/${before}...${after}${run}${mention(logins)}` };
  return { title: `main-guard could NOT put main back: ${short(after)} pushed by ${actor}`, body: `${actor} ${commit}, but is not on the allowed list (MAIN_GUARD_ALLOWED). Putting main back to ${before} failed:\n\n${String(error ?? 'unknown error').slice(0, 2000)}\n\nIf main has moved on since (a newer push), the guard's run for that push has judged it. Otherwise put main back by hand.${run}${mention(logins)}` };
}

/** The whole run, with git and gh given as `run(cmd, args, opts)` so the tests can watch it. → exit code. */
export function guard(env, { run, log = () => {} } = {}) {
  const x = { repo: env.GITHUB_REPOSITORY, actor: env.GUARD_ACTOR, before: env.GUARD_BEFORE, after: env.GUARD_AFTER, allowed: env.MAIN_GUARD_ALLOWED, runUrl: env.GUARD_RUN_URL };
  const d = decide({ ref: env.GUARD_REF, ...x });
  log(`main-guard: ${d.action}: ${d.reason}`);
  if (d.action === 'ignore' || d.action === 'allow') return 0;
  let restored = false; let error;
  if (d.action === 'restore') {
    try {
      run('git', ['fetch', '--no-tags', 'origin', d.target]);
      run('git', ['push', `--force-with-lease=${MAIN_REF}:${d.lease}`, 'origin', `${d.target}:${MAIN_REF}`]);
      restored = true;
      log(`main-guard: main put back to ${d.target}`);
    } catch (e) { error = String(e?.stderr || e?.message || e); log(`main-guard: restore failed: ${error}`); }
  }
  const issue = issueFor(d, { ...x, restored, error });
  let issued = false;
  try {
    // The "not set up" issue is opened once: an open one with the same title is enough.
    const dup = d.action === 'unconfigured'
      && JSON.parse(run('gh', ['issue', 'list', '--repo', x.repo, '--state', 'open', '--search', `"${UNCONFIGURED_TITLE}" in:title`, '--json', 'title']) || '[]').some((i) => i.title === UNCONFIGURED_TITLE);
    if (!dup) run('gh', ['issue', 'create', '--repo', x.repo, '--title', issue.title, '--body', issue.body]);
    issued = true;
  } catch (e) { log(`main-guard: the issue could not be opened: ${String(e?.stderr || e?.message || e)}`); }
  // Red when the guard could not do its job, so the failed run is a second alert.
  if (d.action === 'restore' && !restored) return 1;
  return issued ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  // Only the named variables are handed on; gh reads its token from the environment itself, never from a word.
  const { GITHUB_REPOSITORY, GUARD_REF, GUARD_ACTOR, GUARD_BEFORE, GUARD_AFTER, GUARD_RUN_URL, MAIN_GUARD_ALLOWED } = process.env;
  process.exitCode = guard({ GITHUB_REPOSITORY, GUARD_REF, GUARD_ACTOR, GUARD_BEFORE, GUARD_AFTER, GUARD_RUN_URL, MAIN_GUARD_ALLOWED }, { run, log: (m) => console.log(m) });
}
