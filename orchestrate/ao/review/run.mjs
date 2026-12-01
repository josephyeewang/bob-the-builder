#!/usr/bin/env node
// The stamp reviewer's launchd entry: one pass, then exit. `node run.mjs --config <path>` (or AO_LAYER_CONFIG).
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { ownerDir } from './stamp.mjs';
import { realIo } from './io.mjs';
import { reviewPass } from './review.mjs';
import { withLock } from '../gate/lock.mjs';
import { alertsToken } from '../gate/alert.mjs';

export function configPath(argv, vars) {
  const i = argv.indexOf('--config');
  return i >= 0 ? argv[i + 1] : vars.AO_LAYER_CONFIG;
}

export async function main(argv = process.argv.slice(2), vars = process.env) {
  const cfg = loadConfig(configPath(argv, vars));
  ownerDir(cfg.stampDir);
  ownerDir(cfg.stateDir);
  alertsToken(cfg); // no way to tell the owner, no reviewing (L1374)
  const io = realIo(cfg);
  // A review can take many minutes; a lock older than twice the pass's longest run is from a pass that died.
  const r = await withLock(cfg.stateDir, 'review', 2 * cfg.reviewer.timeoutMin * 60_000 * cfg.reviewer.maxPerPass, () => reviewPass({ cfg, io }));
  for (const line of r.ran ? r.result : [r.why]) io.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e) => { console.error(`stamp reviewer: ${e.message}`); process.exitCode = 1; });
}
