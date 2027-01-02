#!/usr/bin/env node
// Says a helper was started on a roadmap row, so ready.mjs does not offer the row again while that helper works.
// A stamp means "a helper was started on this row", never "the row was added". Two callers:
//
//   node orchestrate/native/next/started.mjs <repo-path> <row-id>
//     The front door, when it starts a helper on the row (orchestrate/front-door.md section 5). The helper's folder
//     is not known yet, so this holds the row for 30 minutes only: the time until the helper's own stamp.
//   node orchestrate/native/next/started.mjs <repo-path> <row-id> --worktree <the helper's own folder>
//     The helper, as its first act (the helper rules, "How you work"). From then the row is held for as long as that
//     folder exists, with no clock, and ready.mjs reads that folder's changes as the row's. <repo-path> may be the
//     helper's folder itself: only its origin remote is read.
//
// It writes one stamp in ~/.bob/next/started.json (common.mjs stampStarted, where the 30 minutes are explained) and
// nothing else. What the row holds while stamped is its own `files:` list, read by ready.mjs from the row's file at
// each look (one source: nothing is copied into the stamp), so a stamped row with a files list never empties the
// start list; one with no files list counts as running work whose files are unknown, as any does.
// Exit 0 stamped · 1 the repository is not known · 2 usage error.

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { GH_GIT, githubRepo, stampStarted, startedFile, START_GRACE_MS } from './common.mjs';

const USAGE = 'usage: node orchestrate/native/next/started.mjs <repo-path> <row-id> [--worktree <the helper\'s folder>]';
const ROW = /^R-[A-Za-z0-9._-]{1,120}$/;

export function parseStarted(argv) {
  const pos = [];
  let worktree = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--worktree') {
      worktree = argv[i + 1];
      if (!worktree || worktree.startsWith('--')) return { error: `--worktree needs a folder\n${USAGE}` };
      i += 1;
    } else if (argv[i].startsWith('--')) return { error: `unknown option ${argv[i]}\n${USAGE}` };
    else pos.push(argv[i]);
  }
  if (pos.length !== 2) return { error: USAGE };
  if (!ROW.test(pos[1])) return { error: `"${pos[1].slice(0, 60)}" is not a row id (R-<module>-<n>)\n${USAGE}` };
  return { root: resolve(pos[0]), row: pos[1], worktree: worktree ? resolve(worktree) : null };
}

export async function main(argv, { io, file = startedFile(homedir()), print = (l) => console.log(l), now = () => new Date(), stamp = stampStarted } = {}) {
  const o = parseStarted(argv);
  if (o.error) { print(o.error); return 2; }
  const repo = await githubRepo(io ?? realIo(GH_GIT), o.root);
  if (!repo) { print(`started: ${o.root} has no GitHub origin remote, so the row's repository is not known; nothing was stamped.`); return 1; }
  const s = stamp({ file, repo, row: o.row, at: now(), worktree: o.worktree });
  print(s.worktree
    ? `${o.row} of ${repo} is marked as being built in ${s.worktree}: ready.mjs will not offer it again while that folder exists.`
    : `${o.row} of ${repo} is marked as started: ready.mjs will not offer it again for ${START_GRACE_MS / 60_000} minutes, the time its helper has to say where it works (started.mjs --worktree).`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`started: ${e.message}`); process.exitCode = 1; });
}
