#!/usr/bin/env node
// The stamp reviewer's launchd entry: one pass, then exit. `node run.mjs --config <path>` (or AO_LAYER_CONFIG).
// Each stamp the pass writes runs the merge gate straight away, so a stamped pull request merges in seconds rather
// than on the gate's next minute.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { ownerDir } from './stamp.mjs';
import { realIo } from './io.mjs';
import { reviewPass } from './review.mjs';
import { gateOnce } from '../gate/gate.mjs';
import { alertsToken } from '../gate/alert.mjs';

export function configPath(argv, vars) {
  const i = argv.indexOf('--config');
  return i >= 0 ? argv[i + 1] : vars.AO_LAYER_CONFIG;
}

/**
 * `runGate()` one at a time: a call while it runs asks for one more run after it, so a stamp written during a gate
 * pass is never missed. → the trigger; `trigger.idle()` resolves when nothing is left to run.
 */
export function serialGate(runGate) {
  let busy = null;
  let again = false;
  const trigger = () => {
    if (busy) { again = true; return busy; }
    busy = (async () => {
      try { do { again = false; await runGate(); } while (again); } finally { busy = null; }
    })();
    return busy;
  };
  trigger.idle = () => busy ?? Promise.resolve();
  return trigger;
}

/** One review pass that runs the gate after each stamp. `gate`: gate.mjs gateOnce (tests pass a fake). → the log lines. */
export async function reviewThenGate({ cfg, io, gate = gateOnce }) {
  const lines = [];
  // If launchd's own gate pass holds the lock, wait up to 30 s for it rather than leave the stamp to the next minute.
  const trigger = serialGate(async () => { for (const l of await gate({ cfg, io, retries: 6 })) lines.push(`gate: ${l}`); });
  // Not awaited inside the pass: the next review starts while the gate merges.
  const said = await reviewPass({ cfg, io, onStamp: () => { trigger().catch((e) => lines.push(`gate: ${e.message}`)); } });
  await trigger.idle();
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
  for (const line of await reviewThenGate({ cfg, io })) io.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e) => { console.error(`stamp reviewer: ${e.message}`); process.exitCode = 1; });
}
