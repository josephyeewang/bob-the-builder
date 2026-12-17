// The roadmap tick through a pull request, for a branch that refuses direct pushes (a repository rule saying "main
// needs a pull request"). merge-pr.mjs ticks a merged pull request's row with one roadmap-only commit pushed straight
// to the branch it merged into; when that push is refused, tickByPr puts the very same change on a branch
// `bob/tick-<row>-<pr>` instead, opens a pull request whose description says `No row: roadmap tick for #<pr>`, waits
// for its checks (up to TICK_WAIT_MS, reading it every TICK_POLL_MS) and merges it through merge-pr.mjs's own gate in
// its tick mode: a pull request that changes only the roadmap tick's files (after-merge-check.mjs TICK_PATHS) needs
// green checks but no bob/review pass, just as a direct tick push needs none. Checks that fail, or that are not green
// in time, leave the pull request open; its number is said, with the command that merges it later.
//
//   tickByPr({ io, repo, n, into, ids, sha, files, message, land, gitUrl, merge, print, sleep, clock, waitMs, pollMs,
//              allowNoChecks })
//     → { ok: true, pr } | { ok: true, already: true } | { ok: false, reason, pr? }   (pr: the tick pull request)

import { readPr, checksGreen, checkState, isStampStatus } from '../../ao/gate/github.mjs';
import { HEX40 } from '../../ao/review/stamp.mjs';

// Longer than a full CI run (about 20 minutes on Bob), so a tick whose checks go green merges in the same call.
export const TICK_WAIT_MS = 45 * 60_000;
export const TICK_POLL_MS = 30_000;
// The prefix is after-merge-check.mjs's (it is copied alone into a product, so the one definition lives there).
export { TICK_BRANCH_PREFIX } from './after-merge-check.mjs';
import { TICK_BRANCH_PREFIX } from './after-merge-check.mjs';

/** The branch a tick pull request is sent from. */
export const tickBranch = (ids, n) => `${TICK_BRANCH_PREFIX}${ids.join('_')}-${n}`;
/** The description line that lets a tick pull request through merge-pr.mjs's row rule. */
export const tickNoRow = (n) => `No row: roadmap tick for #${n}`;
/** A direct push the branch refused, as land-roadmap.mjs words it (not a race: that one it retries itself). */
export const isPushRefused = (reason) => /^the push to .+ was refused/.test(String(reason ?? ''));

const first = (s) => String(s ?? '').trim().split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 240);

/** The tick pull request's description. */
export function tickPrBody({ ids, repo, n, sha, into }) {
  return [
    `Marks roadmap row${ids.length > 1 ? 's' : ''} ${ids.join(', ')} done after ${repo}#${n} merged (${String(sha).slice(0, 12)}).`,
    '',
    `${into} refuses direct pushes, so merge-pr.mjs sends the roadmap tick as this pull request. It changes only the roadmap tick's files under docs/blueprint/, so it merges on green checks without a bob/review pass (merge-pr.mjs --tick); anything else in it would need a normal review.`,
    '',
    tickNoRow(n),
    '',
  ].join('\n');
}

/** Makes `branch` at `into`'s head on GitHub, unless it is there already (an earlier try). → { ok, created } | { ok: false, reason } */
export async function branchFrom(io, repo, into, branch) {
  const r = await io.gh(['api', `repos/${repo}/git/ref/heads/${into}`, '--jq', '.object.sha']);
  const head = String(r.stdout ?? '').trim();
  if (r.code !== 0 || !HEX40.test(head)) return { ok: false, reason: `${into}'s head could not be read (${first(r.stderr) || 'no commit named'})` };
  const c = await io.gh(['api', '-X', 'POST', `repos/${repo}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${head}`]);
  if (c.code === 0) return { ok: true, created: true };
  if (/Reference already exists/i.test(`${c.stderr}${c.stdout}`)) return { ok: true, created: false };
  return { ok: false, reason: `the branch ${branch} could not be made (${first(c.stderr) || `gh ended ${c.code}`})` };
}

/** The open pull request from `branch`, or a new one. → { ok: true, pr, existed } | { ok: false, reason } */
export async function openTickPr(io, { repo, into, branch, title, body }) {
  const l = await io.gh(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number']);
  if (l.code === 0) {
    let open = [];
    try { open = JSON.parse(l.stdout || '[]'); } catch { open = []; }
    const n = open.find((p) => Number.isInteger(p?.number))?.number;
    if (n) return { ok: true, pr: n, existed: true };
  }
  const c = await io.gh(['pr', 'create', '--repo', repo, '--base', into, '--head', branch, '--title', title, '--body-file', '-'], { input: body });
  const m = /\/pull\/(\d+)\s*$/.exec(String(c.stdout ?? '').trim());
  if (c.code !== 0 || !m) return { ok: false, reason: `the tick pull request could not be opened (${first(c.stderr) || 'gh named no pull request'})` };
  return { ok: true, pr: Number(m[1]), existed: false };
}

/**
 * One look at the tick pull request's checks. → 'merged' | 'closed' | 'green' | 'failed' | 'waiting', with why.
 */
export async function checksNow(io, repo, n, { allowNoChecks = false } = {}) {
  let v;
  try { v = await readPr(io, repo, n); } catch (e) { return { state: 'waiting', why: e.message }; }
  if (v.state === 'MERGED') return { state: 'merged' };
  if (v.state !== 'OPEN') return { state: 'closed', why: `it is ${String(v.state).toLowerCase()}` };
  const g = checksGreen(v.checks, { allowNoChecks });
  if (g.green) return { state: 'green' };
  if (v.checks.some((c) => !isStampStatus(c) && checkState(c) === 'failed')) return { state: 'failed', why: g.why };
  return { state: 'waiting', why: g.why };
}

/**
 * Whether a merge refusal of a green tick pull request may clear by waiting: merge-pr's own "Run this again" (the
 * head or base moved while it was read), a check still running, or GitHub's base-moved / try-again answers. Anything
 * else (a review the repository requires, the owner's yes, files outside the tick) will not change while it waits.
 */
export const MERGE_MAY_CLEAR = /Run this again|is still running|Base branch was modified|try again/i;

export async function tickByPr({ io, repo, n, into, ids, sha, files, message, land, gitUrl, merge, print, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now(), waitMs = TICK_WAIT_MS, pollMs = TICK_POLL_MS, allowNoChecks = false }) {
  const branch = tickBranch(ids, n);
  const b = await branchFrom(io, repo, into, branch);
  if (!b.ok) return { ok: false, reason: b.reason };
  let l;
  try { l = await land({ repo, base: branch, files, message, io, ...(gitUrl ? { gitUrl } : {}) }); } catch (e) { l = { ok: false, reason: e.message }; }
  if (!l.ok) return { ok: false, reason: `the tick could not be put on ${branch} either: ${l.reason}` };
  const title = message;
  const pr = await openTickPr(io, { repo, into, branch, title, body: tickPrBody({ ids, repo, n, sha, into }) });
  if (!pr.ok) {
    // Nothing changed on a branch just made from the base: the rows were done already there.
    if (l.already && b.created) return { ok: true, already: true };
    return { ok: false, reason: pr.reason };
  }
  print(`${into} refuses direct pushes, so the tick went to ${repo}#${pr.pr} (branch ${branch}); waiting up to ${Math.round(waitMs / 60_000)} minutes for its checks.`);
  const end = clock() + waitMs;
  let last = 'its checks have not finished';
  for (;;) {
    const c = await checksNow(io, repo, pr.pr, { allowNoChecks });
    if (c.state === 'merged') return { ok: true, pr: pr.pr };
    if (c.state === 'closed' || c.state === 'failed') return { ok: false, pr: pr.pr, reason: `${repo}#${pr.pr} ${c.state === 'failed' ? `has a failed check (${c.why})` : c.why}` };
    if (c.state === 'green') {
      const lines = [];
      const code = await merge({ io, repo, n: pr.pr, base: into, allowNoChecks, tickPr: true, print: (x) => lines.push(x) });
      if (code === 0) { for (const x of lines) print(x); return { ok: true, pr: pr.pr }; }
      last = lines.join(' ').slice(0, 400) || 'the merge was refused';
      // A refusal waiting will not change stops at once, with its reason.
      if (!MERGE_MAY_CLEAR.test(last)) return { ok: false, pr: pr.pr, reason: `${repo}#${pr.pr} could not be merged: ${last}` };
    } else last = c.why ?? last;
    if (clock() + pollMs > end) return { ok: false, pr: pr.pr, reason: `${repo}#${pr.pr} was not merged within ${Math.round(waitMs / 60_000)} minutes (${last})` };
    await sleep(pollMs);
  }
}
