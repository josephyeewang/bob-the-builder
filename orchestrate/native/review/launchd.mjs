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

import { accessSync, constants, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { plistXml, stableNode } from '../../ao/gate/launchd.mjs';
import { REPO, BRANCH } from './config.mjs';

export const LABEL = 'local.bob.native-review';
export const DEFAULT_EVERY = 600;
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'review-pr.mjs');

const isExe = (p) => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } };

// The folder of the claude your own shell runs (the first one on its PATH), so the timer reviews with the same Claude
// Code as your tabs. With launchd's fixed list, an old Homebrew copy was found first and refused the reviewer's
// --restricted option. Falls back to ~/.local/bin, where Claude Code's own installer puts it.
export function claudeDir({ searchPath = process.env.PATH ?? '', home = homedir(), exe = isExe } = {}) {
  const found = searchPath.split(':').find((d) => d.startsWith('/') && exe(join(d, 'claude')));
  return found ?? join(home, '.local', 'bin');
}

/** The PATH a launchd job runs with: your claude's folder first, then the system folders, Homebrew and ~/.local/bin.
 *  One definition for every Bob launchd job (the review timer, the weekly lessons list). */
export function jobPath({ home = homedir(), claude = claudeDir({ home }) } = {}) {
  const dirs = [claude, '/usr/bin', '/bin', '/usr/sbin', '/sbin', '/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')];
  return dirs.filter((d, i) => dirs.indexOf(d) === i).join(':');
}

export function plist({ repos, every = DEFAULT_EVERY, allowNoChecks = false, base = null, home = homedir(), node = stableNode(process.execPath), claude = claudeDir({ home }) }) {
  if (!repos?.length || repos.some((r) => !REPO.test(r))) throw new Error('name at least one repository, written owner/repo');
  if (!Number.isInteger(every) || every < 60) throw new Error('--every is a whole number of seconds, at least 60');
  if (base !== null && (typeof base !== 'string' || !BRANCH.test(base) || base.startsWith('-'))) throw new Error('--base needs a branch name');
  const args = [node, SCRIPT, '--open', ...repos, ...(allowNoChecks ? ['--allow-no-checks'] : []), ...(base !== null ? ['--base', base] : [])];
  // launchd's own PATH has neither claude nor Homebrew's gh. Your claude's folder comes first, so an older copy found
  // elsewhere on the list never runs instead. Every other tool in that folder comes first too: fine for ~/.local/bin,
  // and the printed note below names the folder so you can check it before reloading.
  const path = jobPath({ home, claude });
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
  try {
    const dir = claudeDir();
    process.stdout.write(plist({ ...parseArgs(process.argv.slice(2)), claude: dir }));
    console.error(`launchd: the timer will run ${join(dir, 'claude')} (the first claude on your PATH, else ~/.local/bin)`);
  } catch (e) { console.error(`launchd: ${e.message}`); process.exitCode = 1; }
}
