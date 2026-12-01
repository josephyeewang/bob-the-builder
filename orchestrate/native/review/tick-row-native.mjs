#!/usr/bin/env node
// After a merge, mark a roadmap row done with no AO and no /idea card: the row is named, not looked up from a card.
// It is the AO tick's own row step (ao/blueprint/rows.mjs markRowDone): status done, the merge date, a receipt naming the
// pull request and merge commit, the Blueprint page rebuilt at that commit and its checks run; a check the change
// breaks puts the row back. Running it again for the same pull request changes nothing. Committing the changed files
// is the caller's.
//
//   node orchestrate/native/review/tick-row-native.mjs <repo-path> <row-id> --pr <owner/repo#number>
//        --sha <merge commit> [--now <ISO time>] [--json]
//   Exit: 0 done (or already done) · 1 refused · 2 usage error

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodeFs } from '../../ao/front-door/config.mjs';
import { markProblem, markRowDone, readFlags, rowIdProblem, runScript, tickInputProblem } from '../../ao/blueprint/rows.mjs';
import { REPO } from './config.mjs';

const refuse = (reason) => ({ ok: false, reason, text: `Roadmap not changed: ${reason}.` });

/** → { ok: true, already?, changed, text } | { ok: false, reason, text } */
export function tickRowNative({ root, rowId, repo, number, sha, now, fs = nodeFs, run = runScript }) {
  const bad = rowIdProblem(rowId) ?? tickInputProblem({ repo, number, sha, now, repoPattern: REPO });
  if (bad) return refuse(bad);
  const m = markRowDone({ repo, number, sha, root, rowId, now, fs, run });
  if (m.state === 'no-blueprint') return refuse(`${root} has no Blueprint (docs/blueprint/blueprint.yaml), so there is no roadmap row to mark`);
  if (m.state === 'missing' || m.state === 'unreadable') return refuse(m.reason);
  if (m.state === 'already') return { ok: true, already: true, changed: [], text: `Row ${rowId} was already done for ${repo}#${number}; nothing changed.` };
  if (m.state === 'bad' || m.state === 'broke') return refuse(markProblem(m, rowId));
  return { ok: true, changed: m.changed, text: [`Row ${rowId} is done: ${m.receipt}, ${m.on}. Blueprint page rebuilt at ${sha.slice(0, 12)}. Commit ${m.changed.map((f) => path.relative(root, f)).join(' and ')}.`, ...m.notes].join('\n') };
}

export function parseArgs(argv) {
  const o = readFlags(argv, { start: { json: false }, values: { '--pr': 'pr', '--sha': 'sha', '--now': 'now' }, switches: { '--json': ['json', true] }, positional: true });
  if (o.error) return o;
  if (o.pos.length !== 2) return { error: 'name the repo path and the row id' };
  [o.root, o.rowId] = o.pos;
  const m = /^([^#\s]+)#(\d+)$/.exec(o.pr ?? '');
  if (!m) return { error: '--pr <owner/repo#number> is needed, naming the merged pull request' };
  if (!o.sha) return { error: '--sha <merge commit> is needed (git rev-parse HEAD in the product checkout after pulling main)' };
  o.repo = m[1];
  o.number = Number(m[2]);
  return o;
}

const USAGE = 'usage: tick-row-native.mjs <repo-path> <row-id> --pr <owner/repo#number> --sha <merge commit> [--now <ISO>] [--json]';

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.error) { console.error(`tick-row-native: ${o.error}\n${USAGE}`); process.exit(2); }
  const r = tickRowNative({ root: path.resolve(o.root), rowId: o.rowId, repo: o.repo, number: o.number, sha: o.sha, now: o.now ?? new Date().toISOString() });
  console.log(o.json ? JSON.stringify(r) : r.text);
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
