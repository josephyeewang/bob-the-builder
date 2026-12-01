#!/usr/bin/env node
// idea.mjs — the command the /idea skill runs. Every answer is plain words for the owner; the skill shows it as is.
//
//   node idea.mjs wording                       the planner's wording (Lead wording + this layer's card fields)
//   node idea.mjs check    <plan file>          the plan's problems, or "ready to read back" and its code
//   node idea.mjs readback <plan file>          the read-back the owner answers with Go, Change or Not now
//   node idea.mjs go       <plan file> --code <code from the read-back>
//                                               records the cards, starts each card in AO, lands their roadmap rows
//   node idea.mjs status   [idea id]            "where are we?": every card, its AO status, pull request and stamp
//   Options: --root <product folder> (default: here) · --config <file> (default: <root>/.bob/ao.json)
//   Exit: 0 done · 1 refused (the reason is printed) · 2 usage or setup error

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blueprintModules, hasBlueprint, rowPath } from '../blueprint/rows.mjs';
import { aoClient } from './ao-client.mjs';
import { saveIdea } from './cards-store.mjs';
import { nodeFs, readConfig } from './config.mjs';
import { goIdea } from './go.mjs';
import { PLANNER_WORDING, checkIdeaPlan, parsePlan, planCode, readBackPlan } from './idea-plan.mjs';
import { whereAreWe } from './status.mjs';

export const USAGE = 'usage: idea.mjs wording | check <plan> | readback <plan> | go <plan> --code <code> | status [idea] [--root <dir>] [--config <file>]';

export function parseArgs(argv) {
  const o = { cmd: argv[0], args: [], root: process.cwd(), config: null, code: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root' || a === '--config' || a === '--code') {
      if (i + 1 >= argv.length) return { error: `${a} needs a value` };
      o[a.slice(2)] = argv[++i];
    } else if (a.startsWith('--')) return { error: `unknown option ${a}` };
    else o.args.push(a);
  }
  o.root = path.resolve(o.root);
  return o;
}

/** Runs one command. → { code: exit code, text }. `io` carries fs, the AO client maker and the clock (tests pass fakes). */
export async function runIdea(argv, { fs = nodeFs, makeAo = (url) => aoClient({ baseUrl: url }), now = () => new Date().toISOString(), stampOf, prOf, land } = {}) {
  const o = parseArgs(argv);
  if (o.error) return { code: 2, text: `${o.error}\n${USAGE}` };
  if (o.cmd === 'wording') return { code: 0, text: PLANNER_WORDING.join('\n\n') };
  if (!['check', 'readback', 'go', 'status'].includes(o.cmd)) return { code: 2, text: USAGE };
  const cfg = readConfig(o.root, { fs, file: o.config });
  if (!cfg.ok) return { code: 2, text: `Can't run: ${cfg.reason}.` };
  const config = cfg.config;
  if (o.cmd === 'status') {
    const r = await whereAreWe({ config, fs, ao: makeAo(config.aoUrl), stampOf, prOf, idea: o.args[0] ?? null, save: (state) => saveIdea({ stateDir: config.stateDir, state, fs }) });
    return { code: 0, text: r.text };
  }
  const file = o.args[0];
  if (!file) return { code: 2, text: USAGE };
  const planPath = path.resolve(o.root, file);
  if (!fs.exists(planPath)) return { code: 1, text: `There is no plan file at ${planPath}.` };
  const planText = fs.read(planPath);
  if (o.cmd === 'go') {
    if (!o.code) return { code: 2, text: 'Go needs --code, the plan code the read-back showed.' };
    const r = await goIdea({ planText, code: o.code, config, configFile: o.config ? path.resolve(o.root, o.config) : null, fs, ao: makeAo(config.aoUrl), now: now(), ...(land ? { land } : {}) });
    return { code: r.ok ? 0 : 1, text: r.text };
  }
  const parsed = parsePlan(planText);
  if (!parsed.ok) return { code: 1, text: `The plan can't be read: ${parsed.reason}.` };
  const withBlueprint = hasBlueprint(config.root, fs);
  const problems = checkIdeaPlan(parsed.plan, { permission: config.permission, modules: withBlueprint ? blueprintModules(config.root, fs) : null });
  if (problems.length) return { code: 1, text: `The plan has ${problems.length} problem(s) to fix before it is read back:\n${problems.map((p) => `- ${p}`).join('\n')}` };
  const code = planCode(planText);
  if (o.cmd === 'check') return { code: 0, text: `The plan is ready to read back. Plan code ${code}.` };
  return { code: 0, text: readBackPlan(parsed.plan, { code, permission: config.permission, rowExists: withBlueprint ? (id) => fs.exists(rowPath(config.root, id)) : null }) };
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  runIdea(process.argv.slice(2)).then((r) => { console.log(r.text); process.exit(r.code); }, (e) => { console.error(`idea.mjs: ${e?.stack ?? e}`); process.exit(2); });
}
