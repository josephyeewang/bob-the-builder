#!/usr/bin/env node
// Prints the launchd job that writes the lessons list every Monday at 8:00, to save in the owner's own LaunchAgents
// folder. It only prints: it installs and loads nothing. The job runs as the owner (a LaunchAgent has no UserName),
// from this checkout, so gh signs in as the owner and claude uses the owner's own login. Any options are passed on to
// lessons.mjs (checked first); with none, it reads ~/.bob/lessons.json. Print it from the main checkout: a job printed
// from a worktree breaks when the worktree is removed.
//
//   node orchestrate/native/lessons/launchd.mjs [lessons.mjs options]
//
// To switch it on later, by hand: save the output as ~/Library/LaunchAgents/local.bob.lessons.plist, then
// `launchctl bootstrap gui/$(id -u) <that file>`.

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { plistXml, stableNode } from '../../ao/gate/launchd.mjs';
import { outDir, parseArgs } from './config.mjs';

export const LABEL = 'local.bob.lessons';
export const WHEN = Object.freeze({ weekday: 1, hour: 8, minute: 0 }); // Monday 8:00
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'lessons.mjs');

export function plist({ argv = [], home = homedir(), node = stableNode(process.execPath) } = {}) {
  parseArgs(argv); // a bad option is refused now, not on Monday morning
  // claude is often in ~/.local/bin; launchd's own PATH has neither it nor Homebrew's gh. (The same list as
  // review/launchd.mjs, which keeps its own inline.)
  const path = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')].join(':');
  const when = `  <key>StartCalendarInterval</key>\n  <dict><key>Weekday</key><integer>${WHEN.weekday}</integer><key>Hour</key><integer>${WHEN.hour}</integer><key>Minute</key><integer>${WHEN.minute}</integer></dict>`;
  return plistXml({ label: LABEL, args: [node, SCRIPT, ...argv], when, env: [['PATH', path], ['HOME', home]], log: join(outDir(home), 'lessons.log') });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { process.stdout.write(plist({ argv: process.argv.slice(2) })); } catch (e) { console.error(`launchd: ${e.message}`); process.exitCode = 1; }
}
