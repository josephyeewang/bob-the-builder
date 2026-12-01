#!/usr/bin/env node
// The merge gate's launchd entry: one pass, then exit. `node run.mjs --config <path>` (or AO_LAYER_CONFIG).
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../review/config.mjs';
import { ownerDir } from '../review/stamp.mjs';
import { realIo } from '../review/io.mjs';
import { configPath } from '../review/run.mjs';
import { gatePass } from './gate.mjs';
import { withLock } from './lock.mjs';
import { alertsToken } from './alert.mjs';

export async function main(argv = process.argv.slice(2), vars = process.env) {
  const cfg = loadConfig(configPath(argv, vars));
  ownerDir(cfg.stampDir);
  ownerDir(cfg.stateDir);
  alertsToken(cfg); // no way to tell the owner, no merging (L1374)
  const io = realIo(cfg);
  const r = await withLock(cfg.stateDir, 'gate', 15 * 60_000, () => gatePass({ cfg, io }));
  for (const line of r.ran ? r.result : [r.why]) io.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e) => { console.error(`merge gate: ${e.message}`); process.exitCode = 1; });
}
