// What ready.mjs and restart.mjs share: their arguments, the repository's GitHub name, the open pull requests with
// their descriptions, and the outside world they read (gh and git through ao/review/io.mjs, the files through node).
// Neither script starts, merges or pushes anything: they read and report, and the front door acts (Rule 35). The one
// write is ready.mjs's top-card record line (topRecordFile). The started stamps (startedFile) are written by
// started.mjs only, and only read by ready.mjs.
//
//   parseArgs(argv, { values }) → { root, json, values } | { error }
//   githubRepo(io, root)        → 'owner/repo' | null   from the checkout's origin remote
//   openPrsWithBodies(io, repo) → [{ number, head, branch, base, draft, title, labels, checks, body, author }]
//   localDay(date)              → YYYY-MM-DD in the Mac's own time zone
//   topRecordFile(home)         → ~/.bob/next/ready-top.jsonl, where ready.mjs adds one dated line each time it prints
//                                 its list (the one thing it writes: what topped READY TO START, for the scorecard)
//   startedFile(home)           → ~/.bob/next/started.json: which rows a helper was started on (below)
//   realFs                      → { exists, read, list, isDir, real }
//   isBuildingPr(pr)            → does this open pull request count as editing work in flight (all but a roadmap tick)

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openPrs, json } from '../../ao/gate/github.mjs';
import { repoFromUrl } from '../review/config.mjs';
import { TICK_BRANCH_PREFIX } from '../review/after-merge-check.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';

/** The commands realIo (ao/review/io.mjs) runs; these scripts use only gh and git. */
export const GH_GIT = Object.freeze({ ghPath: 'gh', gitPath: 'git', claudePath: 'claude' });

/**
 * argv → { root, json, values, switches } | { error }. `values` names the flags that take one value (e.g.
 * ['--handoff']); `switches` the flags that take none (e.g. ['--allow-no-checks']).
 */
export function parseArgs(argv, usage, { values = [], switches = [] } = {}) {
  const out = { root: null, json: false, values: {}, switches: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (switches.includes(a)) out.switches[a] = true;
    else if (values.includes(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) return { error: `${a} needs a value\n${usage}` };
      out.values[a] = v;
      i += 1;
    } else if (a.startsWith('--')) return { error: `unknown option ${a}\n${usage}` };
    else if (out.root === null) out.root = resolve(a);
    else return { error: `one repository path only\n${usage}` };
  }
  if (out.root === null) return { error: usage };
  return out;
}

/** What the report says when githubRepo finds no GitHub repository. */
export const NO_REMOTE = 'this checkout has no GitHub origin remote';

/** The checkout's GitHub repository, from its origin remote's address. → 'owner/repo' | null */
export async function githubRepo(io, root) {
  const r = await io.git(['-C', root, 'remote', 'get-url', 'origin']);
  if (r.code !== 0) return null;
  return repoFromUrl(r.stdout);
}

/**
 * Every open pull request (gh lists at most 100; `cut` says when that many came back), in the gate's own shape
 * (ao/gate/github.mjs openPrs) with its description and author added from one more listing.
 */
export async function openPrsWithBodies(io, repo) {
  const prs = await openPrs(io, repo);
  const extra = json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', 'number,body,author']), `list the descriptions of ${repo}`);
  const by = new Map((Array.isArray(extra) ? extra : []).map((p) => [p.number, p]));
  return {
    cut: prs.length >= 100,
    prs: prs.map((p) => ({ ...p, body: String(by.get(p.number)?.body ?? ''), author: String(by.get(p.number)?.author?.login ?? '') })),
  };
}

/**
 * The top-card record: one JSON line per ready.mjs run ({ at, repo, top, start, inProgress, prsKnown }; start, what
 * the "how to run" line said to start now, from 23 Dec 2026; inProgress, the rows helper worktrees were building, from
 * 1 Jan 2027); measures/scorecard.mjs reads it (O9).
 */
export const topRecordFile = (home) => join(home, '.bob', 'next', 'ready-top.jsonl');
/** Set to 1 in ready.mjs's environment and it writes no top-card line (merge-pr's after-merge run, review/ready-next.mjs). */
export const NO_RECORD_ENV = 'BOB_READY_NO_RECORD';

// ── started stamps: a helper was started on this row ─────────────────────────────────────────────────────────────────
// A row made on the owner's go is `building` at once, and nothing in a helper's worktree says which row it builds
// until its pull request names it. Without a record of the start, the row would be offered again while its helper
// works, and the same card started twice. A stamp is that record. It means "a helper was started on this row", never
// "the row was added": a row added on a go and not yet started has no stamp, is ready to start, and counts as idle.
// Two writers, both through started.mjs, on this Mac:
//   - the front door, when it starts a helper on a row: a stamp with no worktree (the helper's folder is not known
//     yet). It holds for START_GRACE_MS only.
//   - the helper, as its first act: a stamp naming its own worktree. It holds for as long as that folder exists, with
//     no clock, however long the build takes; ready.mjs reads that worktree's changes as the row's.
// Why START_GRACE_MS is 30 minutes: it bounds only the gap between the front door starting a helper and that helper's
// first act, which is stamping itself. It is not a limit on build time. A helper that has not stamped itself in 30
// minutes never started (dead on arrival), so the row is offered again. A helper's own stamp can't hold forever
// either: once its worktree is gone (it died and its copy was cleaned up, or it finished) the row is offered again.
// A stamp is only ever read for a row that is still open and in no pull request.
export const startedFile = (home) => join(home, '.bob', 'next', 'started.json');
export const START_GRACE_MS = 30 * 60_000;
const repoKey = (repo) => String(repo ?? '').toLowerCase();

/** The stamps file → { 'owner/repo': { 'R-X': { at, worktree } } }; a missing or unreadable file is no stamps. */
export function readStarted(file, read = (f) => readFileSync(f, 'utf8')) {
  try {
    const v = JSON.parse(read(file));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

/**
 * Does this stamp still hold its row? stamp: { at (ISO), worktree (path | null) }. → null (it does not) |
 * { at (ms), worktree, until (ms | null) }: until is when a stamp with no worktree stops holding.
 */
export function startedHold(stamp, { now, exists = existsSync }) {
  // The stored time goes through the one reader of stored times: unreadable, or more than a minute ahead, holds nothing.
  const at = pastTime(stamp?.at, now.getTime());
  if (at === null) return null;
  const worktree = typeof stamp.worktree === 'string' && stamp.worktree ? stamp.worktree : null;
  if (worktree) return exists(worktree) ? { at, worktree, until: null } : null;
  const age = Math.max(0, now.getTime() - at);
  return age < START_GRACE_MS ? { at, worktree: null, until: at + START_GRACE_MS } : null;
}

/**
 * Stamps a row as started, and drops every stamp that no longer holds, so the file never grows. → the stamp written.
 * repo: 'owner/name'; row: its id; at: Date; worktree: the helper's folder, when known.
 */
export function stampStarted({ file, repo, row, at, worktree = null, exists = existsSync, read, write = (f, t) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t); } }) {
  const all = readStarted(file, read);
  const kept = {};
  for (const [r, rows] of Object.entries(all)) {
    for (const [id, s] of Object.entries(rows && typeof rows === 'object' ? rows : {})) if (startedHold(s, { now: at, exists })) (kept[r] ??= {})[id] = s;
  }
  const stamp = { at: at.toISOString(), worktree: worktree ? resolve(worktree) : null };
  // A front-door stamp (no worktree) never replaces a helper's own stamp that still holds: that one knows more.
  const had = kept[repoKey(repo)]?.[String(row)];
  if (!stamp.worktree && had?.worktree) return had;
  (kept[repoKey(repo)] ??= {})[String(row)] = stamp;
  write(file, `${JSON.stringify(kept, null, 2)}\n`);
  return stamp;
}

/** The stamps that hold now for one repository → Map rowId → startedHold's answer. */
export function startedRows(file, repo, { now, exists = existsSync, read } = {}) {
  const out = new Map();
  if (!file || !repo) return out;
  for (const [id, s] of Object.entries(readStarted(file, read)[repoKey(repo)] ?? {})) {
    const h = startedHold(s, { now, exists });
    if (h) out.set(id, h);
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
export const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A short reason from an error, for one line of a report. */
export const reason = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 200);

export const realFs = {
  exists: (p) => existsSync(p),
  read: (p) => readFileSync(p, 'utf8'),
  list: (p) => readdirSync(p),
  isDir: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
  real: (p) => { try { return realpathSync(p); } catch { return p; } },
};

/**
 * Does this pull request count as editing work in flight? Every one does (a helper's, the front door's own, a draft),
 * except a roadmap tick (branch bob/tick-…), which merge-pr.mjs opens after a merge and which edits only the row it
 * ticks. Reads headRefName (the listing's field) or branch (the gate's openPrs shape). There is no fixed count of
 * helpers at once (the owner, 1 Jan 2027): ready.mjs holds new starts only for a live reason it can name.
 */
export const isBuildingPr = (pr) => !String(pr?.headRefName ?? pr?.branch ?? '').startsWith(TICK_BRANCH_PREFIX);
