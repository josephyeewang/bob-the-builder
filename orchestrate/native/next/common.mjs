// What ready.mjs and restart.mjs share: their arguments, the repository's GitHub name, the open pull requests with
// their descriptions, and the outside world they read (gh and git through ao/review/io.mjs, the files through node).
// Neither script starts, merges or pushes anything: they read and report, and the front door acts (Rule 34). The one
// write is ready.mjs's top-card record line (topRecordFile).
//
//   parseArgs(argv, { values }) → { root, json, values } | { error }
//   githubRepo(io, root)        → 'owner/repo' | null   from the checkout's origin remote
//   openPrsWithBodies(io, repo) → [{ number, head, branch, base, draft, title, labels, checks, body, author }]
//   localDay(date)              → YYYY-MM-DD in the Mac's own time zone
//   topRecordFile(home)         → ~/.bob/next/ready-top.jsonl, where ready.mjs adds one dated line each time it prints
//                                 its list (the one thing it writes: what topped READY TO START, for the scorecard)
//   realFs                      → { exists, read, list, isDir, real }
//   CAPS, isBuildingPr(pr)      → Rule 35's caps on helpers that edit files, and which pull requests count against them

import { existsSync, readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openPrs, json } from '../../ao/gate/github.mjs';
import { repoFromUrl } from '../review/config.mjs';
import { TICK_BRANCH_PREFIX } from '../review/after-merge-check.mjs';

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
 * The top-card record: one JSON line per ready.mjs run ({ at, repo, top, ready, start, prsKnown }; start, what the "how
 * to run" line said to start now, from 23 Dec 2026); measures/scorecard.mjs reads it (O9).
 */
export const topRecordFile = (home) => join(home, '.bob', 'next', 'ready-top.jsonl');
/** Set to 1 in ready.mjs's environment and it writes no top-card line (merge-pr's after-merge run, review/ready-next.mjs). */
export const NO_RECORD_ENV = 'BOB_READY_NO_RECORD';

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
 * Rule 35's caps ("Shape the work", D-061): helpers that edit files at once, per project and per machine. Merge and
 * review are the bottleneck, so a fourth writer on one project mostly waits or collides. ready.mjs sizes its "start"
 * list by the project cap; measures/maximizer.mjs counts the days over a cap and the free slots left idle.
 */
export const CAPS = Object.freeze({ editingPerProject: 3, editingPerMachine: 5 });

/**
 * Does this pull request count as editing work in flight against the caps? Every one does (a helper's, the front
 * door's own, a draft), except a roadmap tick (branch bob/tick-…), which merge-pr.mjs opens after a merge and which
 * edits only the row it ticks. Reads headRefName (the listing's field) or branch (the gate's openPrs shape).
 */
export const isBuildingPr = (pr) => !String(pr?.headRefName ?? pr?.branch ?? '').startsWith(TICK_BRANCH_PREFIX);
