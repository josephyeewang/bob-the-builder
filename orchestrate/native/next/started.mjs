#!/usr/bin/env node
// Says a helper was just started on a roadmap row, so ready.mjs does not offer the row again before the helper's first
// change. The front door runs it when it starts a helper on a row that add-row-native.mjs --land did not just add
// (that tool stamps the row itself): a row offered again after its helper died, or one added on another Mac.
//
//   node orchestrate/native/next/started.mjs <repo-path> <row-id> [--worktree <the helper's folder>]
//
// It writes one stamp in ~/.bob/next/started.json (common.mjs stampStarted) and nothing else. The stamp can't hold the
// row forever: with --worktree it holds while that folder exists, so a helper that died and whose copy was removed is
// offered again; without it, for 30 minutes, by when a live helper has changed a file and ready.mjs sees it by its
// worktree. Exit 0 stamped · 1 the repository is not known · 2 usage error.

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
  stamp({ file, repo, row: o.row, at: now(), worktree: o.worktree });
  print(o.worktree
    ? `${o.row} of ${repo} is marked as started: ready.mjs will not offer it again while ${o.worktree} exists.`
    : `${o.row} of ${repo} is marked as started: ready.mjs will not offer it again for ${START_GRACE_MS / 60_000} minutes, or once its helper's change or pull request shows.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`started: ${e.message}`); process.exitCode = 1; });
}
