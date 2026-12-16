// What the reviewer and the gate read from GitHub, through gh as the owner. One reading of a pull request gives its head
// commit and the checks on that commit together, so "green" is always about the head it names.
//
//   openPrs(io, repo)          → [{ number, head, branch, base, draft, title, labels, checks }]
//   readPr(io, repo, n)        → { number, state, head, branch, headOwner, headRepo, base, draft, title, labels, checks, mergeable, comments }
//   removedAndPaths(io, repo, n) → { paths: [..], removed: [..], files: [{ path, status, previous_path, changes, patch }] }
//   checksGreen(checks, { allowNoChecks }) → { green, why }
//   checkState(check) → 'ok' | 'running' | 'failed'
//   postStatus(io, repo, sha, state, description)

import { STATUS_CONTEXT } from '../review/stamp.mjs';

export const json = (r, what) => {
  if (r.code !== 0) throw new Error(`${what}: gh failed (${r.code}): ${String(r.stderr).trim().slice(0, 300)}`);
  try { return JSON.parse(r.stdout); } catch { throw new Error(`${what}: gh answered something that is not JSON`); }
};

const labelsOf = (pr) => (pr.labels ?? []).map((l) => l?.name).filter((x) => typeof x === 'string');

export async function openPrs(io, repo) {
  const r = await io.gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', 'number,headRefOid,headRefName,baseRefName,isDraft,title,labels,statusCheckRollup']);
  return json(r, `list ${repo}`).map((p) => ({ number: p.number, head: p.headRefOid, branch: p.headRefName ?? '', base: p.baseRefName, draft: p.isDraft === true, title: p.title ?? '', labels: labelsOf(p), checks: Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [] }));
}

export async function readPr(io, repo, n) {
  const r = await io.gh(['pr', 'view', String(n), '--repo', repo, '--json', 'number,state,headRefOid,headRefName,headRepositoryOwner,headRepository,baseRefName,isDraft,title,labels,statusCheckRollup,mergeable,comments']);
  const p = json(r, `read ${repo}#${n}`);
  const headOwner = String(p.headRepositoryOwner?.login ?? '');
  const headName = String(p.headRepository?.name ?? '');
  return {
    number: p.number,
    state: p.state,
    head: p.headRefOid,
    branch: p.headRefName ?? '',
    headOwner,
    // The head repository's owner/name ('' when GitHub names none, a deleted fork's, say).
    headRepo: headOwner && headName ? `${headOwner}/${headName}` : '',
    base: p.baseRefName,
    draft: p.isDraft === true,
    title: p.title ?? '',
    labels: labelsOf(p),
    checks: Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [],
    mergeable: p.mergeable ?? 'UNKNOWN',
    comments: (p.comments ?? []).map((c) => ({ author: c?.author?.login ?? '', body: String(c?.body ?? ''), at: c?.createdAt ?? '' })),
  };
}

/** Every file the pull request touches, and the ones it removes (GitHub lists up to 3000). */
export async function removedAndPaths(io, repo, n) {
  // The diffs come too, so native/review/risk.mjs reads this one list rather than fetching it again.
  const r = await io.gh(['api', '--paginate', `repos/${repo}/pulls/${n}/files?per_page=100`, '--jq', '.[] | {status, filename, previous_filename, changes, patch}']);
  if (r.code !== 0) throw new Error(`files of ${repo}#${n}: gh failed (${r.code})`);
  const rows = String(r.stdout).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const files = rows.map((x) => ({ path: x.filename, status: x.status, previous_path: x.previous_filename ?? undefined, changes: x.changes ?? undefined, patch: x.patch ?? undefined }));
  return { paths: rows.map((x) => x.filename), removed: rows.filter((x) => x.status === 'removed').map((x) => x.filename), files };
}

const OK_RUN = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const WAITING_STATUS = new Set(['PENDING', 'EXPECTED']);

/** Our own mirror status (the review stamp), which is not a check. */
export const isStampStatus = (c) => c?.__typename === 'StatusContext' && c.context === STATUS_CONTEXT;

/** One check, as 'ok' | 'running' | 'failed': the same reading checksGreen makes, for "where are we?" to word. */
export function checkState(c) {
  if (c?.__typename === 'StatusContext') return c.state === 'SUCCESS' ? 'ok' : WAITING_STATUS.has(c.state) ? 'running' : 'failed';
  if (c?.status !== 'COMPLETED') return 'running';
  return OK_RUN.has(c.conclusion) ? 'ok' : 'failed';
}

/**
 * Green: every check on the head finished well, our own mirror status left out, and at least one check there unless the
 * repository says it has none. A check still running, or one that failed, is not green.
 */
export function checksGreen(checks, { allowNoChecks = false } = {}) {
  const real = checks.filter((c) => !isStampStatus(c));
  if (!real.length) return allowNoChecks ? { green: true, why: 'no checks (allowed for this repository)' } : { green: false, why: 'no checks have run on this commit' };
  for (const c of real) {
    const st = checkState(c);
    if (st === 'ok') continue;
    if (c?.__typename === 'StatusContext') return { green: false, why: `${c.context} is ${String(c.state).toLowerCase()}` };
    return { green: false, why: st === 'running' ? `${c?.name ?? 'a check'} is still running` : `${c.name ?? 'a check'} ended ${String(c.conclusion).toLowerCase()}` };
  }
  return { green: true, why: `${real.length} check(s) passed` };
}

export async function postStatus(io, repo, sha, state, description) {
  const r = await io.gh(['api', '-X', 'POST', `repos/${repo}/statuses/${sha}`, '-f', `state=${state}`, '-f', `context=${STATUS_CONTEXT}`, '-f', `description=${description.slice(0, 140)}`]);
  return r.code === 0;
}
