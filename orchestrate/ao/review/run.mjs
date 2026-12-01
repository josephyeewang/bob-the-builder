#!/usr/bin/env node
// The stamp reviewer's launchd entry: one pass, then exit. `node run.mjs --config <path>` (or AO_LAYER_CONFIG).
// Each stamp the pass writes starts the merge gate's own launchd job at once (kickGate), so a stamped pull request merges
// in seconds rather than on the gate's next minute, and this pass never waits for merges: the next review pass starts
// on time. If the start fails, the gate's own 60 s pass merges it.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { ownerDir } from './stamp.mjs';
import { realIo } from './io.mjs';
import { reviewPass } from './review.mjs';
import { askGateRerun } from '../gate/gate.mjs';
import { JOBS } from '../gate/launchd.mjs';
import { alertsToken } from '../gate/alert.mjs';

export function configPath(argv, vars) {
  const i = argv.indexOf('--config');
  return i >= 0 ? argv[i + 1] : vars.AO_LAYER_CONFIG;
}

/**
 * Asks the merge gate for a pass now: the rerun file (gate.mjs askGateRerun, so a gate already running makes one more
 * pass), then `launchctl kickstart` of the gate's job. → null, or a log line saying the 60 s pass will do it.
 */
export async function kickGate({ cfg, io, uid = process.getuid?.() }) {
  try { askGateRerun(cfg, io.now()); } catch (e) { return `the gate's rerun file could not be written (${e.code ?? e.message}); its own 60 s pass will merge it`; }
  const r = await io.launchctl(['kickstart', `gui/${uid}/${JOBS.gate.label}`]);
  return r.code === 0 ? null : `the gate could not be started now (launchctl ended ${r.code}: ${String(r.stderr).trim().slice(0, 160)}); its own 60 s pass will merge it`;
}

/** One review pass; each stamp starts the gate (kickGate), and the pass never waits for it. → the log lines. */
export async function reviewThenKick({ cfg, io, kick = kickGate }) {
  const lines = [];
  const said = await reviewPass({ cfg, io, onStamp: async () => { const w = await kick({ cfg, io }); if (w) lines.push(`gate: ${w}`); } });
  return [...said, ...lines];
}

export async function main(argv = process.argv.slice(2), vars = process.env) {
  const cfg = loadConfig(configPath(argv, vars));
  ownerDir(cfg.stampDir);
  ownerDir(cfg.stateDir);
  alertsToken(cfg); // no way to tell the owner, no reviewing (L1374)
  const io = realIo(cfg);
  // No lock on the whole pass: each head is claimed while it is reviewed (review.mjs), and launchd never starts the job
  // again while it still runs.
  for (const line of await reviewThenKick({ cfg, io })) io.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e) => { console.error(`stamp reviewer: ${e.message}`); process.exitCode = 1; });
}
