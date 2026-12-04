#!/usr/bin/env node
// Prints the launchd job for the native reviewer's timer mode (`review-pr.mjs --open <repos>`), to save in the owner's
// own LaunchAgents folder. It only prints: it installs and loads nothing. The job runs as the owner (a LaunchAgent has
// no UserName), from this checkout, so gh signs in as the owner and claude uses the owner's own login. The job names
// this file's own folder, so print it from the main checkout: one printed from a worktree breaks when the worktree is
// removed.
//
//   node orchestrate/native/review/launchd.mjs <owner/repo>... [--every <seconds>] [--allow-no-checks] [--base <branch>]
//
// To switch it on later, by hand: save the output as ~/Library/LaunchAgents/local.bob.native-review.plist, then
// `launchctl bootstrap gui/$(id -u) <that file>`.

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { plistXml, stableNode } from '../../ao/gate/launchd.mjs';
import { REPO, BRANCH } from './config.mjs';

export const LABEL = 'local.bob.native-review';
export const DEFAULT_EVERY = 600;
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'review-pr.mjs');

export function plist({ repos, every = DEFAULT_EVERY, allowNoChecks = false, base = null, home = homedir(), node = stableNode(process.execPath) }) {
  if (!repos?.length || repos.some((r) => !REPO.test(r))) throw new Error('name at least one repository, written owner/repo');
  if (!Number.isInteger(every) || every < 60) throw new Error('--every is a whole number of seconds, at least 60');
  if (base !== null && (typeof base !== 'string' || !BRANCH.test(base) || base.startsWith('-'))) throw new Error('--base needs a branch name');
  const args = [node, SCRIPT, '--open', ...repos, ...(allowNoChecks ? ['--allow-no-checks'] : []), ...(base !== null ? ['--base', base] : [])];
  // claude is often in ~/.local/bin; launchd's own PATH has neither it nor Homebrew's gh.
  const path = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')].join(':');
  const when = `  <key>StartInterval</key><integer>${every}</integer>\n  <key>RunAtLoad</key><true/>`;
  return plistXml({ label: LABEL, args, when, env: [['PATH', path], ['HOME', home]], log: join(home, '.bob', 'review', 'review.log') });
}

export function parseArgs(argv) {
  const o = { repos: [], every: DEFAULT_EVERY, allowNoChecks: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--allow-no-checks') o.allowNoChecks = true;
    else if (argv[i] === '--every' && i + 1 < argv.length) o.every = /^\d+$/.test(argv[i + 1]) ? Number(argv[++i]) : NaN;
    else if (argv[i] === '--base') o.base = i + 1 < argv.length ? argv[++i] : '';
    else o.repos.push(argv[i]);
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { process.stdout.write(plist(parseArgs(process.argv.slice(2)))); } catch (e) { console.error(`launchd: ${e.message}`); process.exitCode = 1; }
}
