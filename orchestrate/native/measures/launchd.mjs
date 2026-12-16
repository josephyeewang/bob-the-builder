#!/usr/bin/env node
// Prints the launchd job that keeps the scorecard, to save in the owner's own LaunchAgents folder. It only prints: it
// installs and loads nothing. The job runs as the owner (a LaunchAgent has no UserName), from this checkout.
//
//   node orchestrate/native/measures/launchd.mjs --dir <repo folder> [--weekly] [other scorecard.mjs options]
//
//   monthly (the default): local.bob.scorecard, on the 1st of each month at 8:00, runs
//            scorecard.mjs --dir <repo> --save   (last month's full scorecard, kept in ~/.bob/measures/)
//   --weekly: local.bob.scorecard-weekly, every Monday at 8:30, runs
//            scorecard.mjs --dir <repo> --month current --light --save   (the month to date, without GitHub: the
//            touch count, repeats and lessons; cheap)
// Both keep the page as ~/.bob/measures/scorecard-<YYYY-MM-DD>.md with the change since the last saved one, and the
// week counts of the owner's touches as touches-<YYYY-Www>.json. Their log is ~/.bob/measures/scorecard.log.
// Print it from the main checkout: a job printed from a worktree breaks when the worktree is removed.
//
// To switch it on later, by hand: save the output as ~/Library/LaunchAgents/<label>.plist, then
// `launchctl bootstrap gui/$(id -u) <that file>`.

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { plistXml, stableNode } from '../../ao/gate/launchd.mjs';
import { jobPath } from '../review/launchd.mjs';
import { parseOptions } from './common.mjs';
import { measuresDir } from './touches.mjs';

export const LABELS = Object.freeze({ monthly: 'local.bob.scorecard', weekly: 'local.bob.scorecard-weekly' });
export const WHEN = Object.freeze({ monthly: { day: 1, hour: 8, minute: 0 }, weekly: { weekday: 1, hour: 8, minute: 30 } });
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'scorecard.mjs');
const PASS = { dir: 'one', repo: 'one', ledger: 'one', lessons: 'one', findings: 'one' };
const USAGE = 'usage: launchd.mjs --dir <repo folder> [--weekly] [--repo owner/repo] [--ledger <file>] [--lessons <folder>] [--findings <file>]';

/** The job's scorecard arguments: --dir made absolute (launchd has no working folder), then the job's own. */
export function jobArgs(argv, weekly) {
  const o = parseOptions(argv, PASS, USAGE);
  if (!o.dir) throw new Error(`--dir is needed: the job has no working folder\n${USAGE}`);
  const args = [];
  for (const [k, v] of Object.entries(o)) args.push(`--${k}`, k === 'repo' ? v : resolve(v));
  return weekly ? [...args, '--month', 'current', '--light', '--save'] : [...args, '--save'];
}

export function plist({ argv = [], home = homedir(), node = stableNode(process.execPath), path = jobPath({ home }) } = {}) {
  const weekly = argv.includes('--weekly');
  const args = jobArgs(argv.filter((a) => a !== '--weekly'), weekly);
  const w = weekly ? WHEN.weekly : WHEN.monthly;
  const when = weekly
    ? `  <key>StartCalendarInterval</key>\n  <dict><key>Weekday</key><integer>${w.weekday}</integer><key>Hour</key><integer>${w.hour}</integer><key>Minute</key><integer>${w.minute}</integer></dict>`
    : `  <key>StartCalendarInterval</key>\n  <dict><key>Day</key><integer>${w.day}</integer><key>Hour</key><integer>${w.hour}</integer><key>Minute</key><integer>${w.minute}</integer></dict>`;
  return plistXml({ label: weekly ? LABELS.weekly : LABELS.monthly, args: [node, SCRIPT, ...args], when, env: [['PATH', path], ['HOME', home]], log: join(measuresDir(home), 'scorecard.log') });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { process.stdout.write(plist({ argv: process.argv.slice(2) })); } catch (e) { console.error(`launchd: ${e.message}`); process.exitCode = 1; }
}
