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
import { claudeNote, findClaude, jobPath } from '../review/launchd.mjs';

export const LABEL = 'local.bob.lessons';
export const WHEN = Object.freeze({ weekday: 1, hour: 8, minute: 0 }); // Monday 8:00
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'lessons.mjs');

/** A launchd StartCalendarInterval for a weekly ({ weekday }) or monthly ({ day }) time, shared by the native
 *  lessons and scorecard jobs (lessons/launchd.mjs, measures/launchd.mjs). ao/gate/launchd.mjs still writes its own. */
export function calendarWhen({ weekday, day, hour, minute = 0 }) {
  const on = weekday !== undefined ? `<key>Weekday</key><integer>${weekday}</integer>` : `<key>Day</key><integer>${day}</integer>`;
  return `  <key>StartCalendarInterval</key>\n  <dict>${on}<key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>`;
}

export function plist({ argv = [], home = homedir(), node = stableNode(process.execPath), claude = findClaude({ home }).dir } = {}) {
  parseArgs(argv); // a bad option is refused now, not on Monday morning
  // The same PATH as the review timer: your own claude's folder first, so an older copy never answers.
  const path = jobPath({ home, claude });
  const when = calendarWhen(WHEN);
  return plistXml({ label: LABEL, args: [node, SCRIPT, ...argv], when, env: [['PATH', path], ['HOME', home]], log: join(outDir(home), 'lessons.log') });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const found = findClaude();
    process.stdout.write(plist({ argv: process.argv.slice(2), claude: found.dir }));
    console.error(`launchd: ${claudeNote(found)}`);
  } catch (e) { console.error(`launchd: ${e.message}`); process.exitCode = 1; }
}
