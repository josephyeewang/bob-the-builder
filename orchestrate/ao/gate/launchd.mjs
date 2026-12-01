#!/usr/bin/env node
// Prints the launchd job for the merge gate (every 60 s), the stamp reviewer (every 15 s; each stamp also starts the gate's job at once) or the weekly AO upstream
// check (Mondays 09:00, ../upstream/check-update.mjs), to save in the owner's own LaunchAgents folder as <label>.plist.
// Each runs as the owner (a LaunchAgent has no UserName), from this checkout.
// `node launchd.mjs --config <path> --job gate|review|upstream`
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../review/config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const JOBS = Object.freeze({
  gate: { label: 'local.bob.ao-gate', script: join(HERE, 'run.mjs'), every: 60 },
  review: { label: 'local.bob.ao-review', script: join(HERE, '..', 'review', 'run.mjs'), every: 15 },
  upstream: { label: 'local.bob.ao-upstream-check', script: join(HERE, '..', 'upstream', 'check-update.mjs'), weekly: { weekday: 1, hour: 9 } },
});
/**
 * The node to name in a job. process.execPath is Homebrew's versioned Cellar folder (…/Cellar/node/26.0.0/bin/node),
 * which `brew upgrade` deletes, and the job would then fail to start with no message. Homebrew's opt link
 * (…/opt/node/bin/node) follows the installed version, so it is used when it exists.
 */
export function stableNode(execPath, exists = existsSync) {
  const m = /^(.*)\/Cellar\/(node(?:@[A-Za-z0-9._-]+)?)\/[^/]+\/bin\/node$/.exec(execPath);
  if (!m) return execPath;
  const opt = `${m[1]}/opt/${m[2]}/bin/node`;
  return exists(opt) ? opt : execPath;
}

const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function plist({ job, configFile, stateDir, node = stableNode(process.execPath), path = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin' }) {
  const j = JOBS[job];
  if (!j) throw new Error('--job is gate, review or upstream');
  const when = j.weekly
    ? `  <key>StartCalendarInterval</key>
  <dict><key>Weekday</key><integer>${j.weekly.weekday}</integer><key>Hour</key><integer>${j.weekly.hour}</integer><key>Minute</key><integer>0</integer></dict>`
    : `  <key>StartInterval</key><integer>${j.every}</integer>
  <key>RunAtLoad</key><true/>`;
  return plistXml({ label: j.label, args: [node, j.script, '--config', configFile], when, env: [['PATH', path]], log: join(stateDir, `${job}.log`) });
}

/** A LaunchAgent plist: label, program arguments, the `when` keys as written, environment pairs and one log file. */
export function plistXml({ label, args, when, env, log }) {
  const argv = args.map((a) => `    <string>${x(a)}</string>`).join('\n');
  const vars = env.map(([k, v]) => `<key>${x(k)}</key><string>${x(v)}</string>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${x(label)}</string>
  <key>ProgramArguments</key>
  <array>
${argv}
  </array>
${when}
  <key>EnvironmentVariables</key>
  <dict>${vars}</dict>
  <key>StandardOutPath</key><string>${x(log)}</string>
  <key>StandardErrorPath</key><string>${x(log)}</string>
</dict>
</plist>
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const a = process.argv.slice(2);
  const at = (k) => (a.indexOf(k) >= 0 ? a[a.indexOf(k) + 1] : undefined);
  const configFile = resolve(at('--config') ?? '');
  const cfg = loadConfig(configFile);
  process.stdout.write(plist({ job: at('--job'), configFile, stateDir: cfg.stateDir }));
}
