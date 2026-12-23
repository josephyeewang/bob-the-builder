#!/usr/bin/env node
// goal-change-check.mjs — a change to the Blueprint's goal carries the owner's yes, in their words (D-058).
//
// WHY. A Blueprint's goal drifted in a real project by promotion, not by decision: a back-end document's goal ("what
// this back end must achieve") was lifted into the top-level goal during a rewrite of the page, and every later review
// compared each version with the one before it, never with the owner's words. The goal is the owner's, so changing it
// is the owner's call, recorded where the next reader will look: a decision-log entry with an "Owner's words" line.
//
// WHAT. It compares the change with a base commit. When docs/blueprint/decided.yaml's goal differs (spacing aside), the
// same change must add a decision-log entry (any file named decision-log.md) that quotes the owner, as
// rules.mjs ownerQuotesIn reads it: one recogniser, shared with orchestrate's Learning measure. Writing the goal for the
// first time (no decided.yaml before, or the template's placeholder) is not a change; the schema check's goal_source
// ties a first goal to the owner's words. It reads committed history only (base...HEAD), as CI sees a pull request.
//
// Usage: node scripts/blueprint/goal-change-check.mjs [DIR] [--base REF]
//        Without --base: where this branch left origin/$GITHUB_BASE_REF, origin/main or main (git merge-base).
// Exit:  0 = the goal did not change, or it changed with the owner's words · 1 = REFUSED (the goal changed, no
//        owner's words) · 2 = cannot run (not a git repository, or no base to compare with).
// Needs rules.mjs and yaml-lite.mjs beside it.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { parseYaml } from './yaml-lite.mjs';
import { isPlaceholder, ownerQuotesIn } from './rules.mjs';

const FILE = 'docs/blueprint/decided.yaml';
const args = process.argv.slice(2);
const bi = args.findIndex((a) => a === '--base' || a.startsWith('--base='));
let base = bi < 0 ? null : args[bi].includes('=') ? args[bi].split('=').slice(1).join('=') : args[bi + 1];
const rest = args.filter((_, i) => bi < 0 || (i !== bi && !(i === bi + 1 && !args[bi].includes('='))));
const DIR = path.resolve(rest[0] ?? '.');

const git = (...a) => execFileSync('git', ['-C', DIR, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const tryGit = (...a) => { try { return git(...a); } catch { return null; } };
const stop = (code, msg) => { process[code === 0 ? 'stdout' : 'stderr'].write(`goal-change-check: ${msg}\n`); process.exit(code); };

if (tryGit('rev-parse', '--git-dir') === null) stop(2, `${DIR} is not a git repository`);
if (bi >= 0 && !base) stop(2, '--base needs a commit or branch');
if (!base) {
  const ci = process.env.GITHUB_BASE_REF;
  const head = git('rev-parse', 'HEAD').trim();
  for (const c of [...new Set([...(ci ? [`origin/${ci}`] : []), 'origin/main', 'main'])]) {
    const mb = tryGit('merge-base', c, 'HEAD')?.trim();
    if (mb && mb !== head) { base = mb; break; }
  }
  if (!base) stop(2, 'no base to compare with (on the default branch itself, or no origin/main or main); pass --base REF');
}
if (tryGit('rev-parse', '--verify', '--quiet', `${base}^{commit}`) === null) stop(2, `the base ${base} is not a commit here`);

// The goal at a commit, spacing ignored; null when there is no decided.yaml or the goal is still the placeholder.
function goalAt(ref) {
  const text = tryGit('show', `${ref}:${FILE}`);
  if (text === null) return null;
  let data;
  try { data = parseYaml(text, `${ref}:${FILE}`); } catch (e) { stop(2, `cannot read ${FILE} at ${ref.slice(0, 12)}: ${e.message}`); }
  const g = typeof data?.goal === 'string' ? data.goal.replace(/\s+/g, ' ').trim() : '';
  return g && !isPlaceholder(g) ? g : null;
}

const before = goalAt(base);
const after = goalAt('HEAD');
if (before === null) stop(0, after === null ? 'no goal written yet — nothing to check' : 'the goal is written for the first time — the schema check ties it to its goal_source');
if (before === after) stop(0, `the goal is unchanged since ${base.slice(0, 12)}`);
const diff = git('diff', `${base}...HEAD`, '--', ':(glob)**/decision-log.md');
const quoted = ownerQuotesIn(diff);
if (quoted.length) stop(0, `the goal changed and ${quoted.join(', ')} records the owner's words — OK`);
stop(1, `REFUSED: this change rewrites the Blueprint's goal (${FILE}) but adds no decision-log entry with the owner's words. The goal is the owner's: add a "### D-<next>" entry with a line like Owner's words (date): "<their exact words>", or put the goal back.\n  was: ${before}\n  now: ${after ?? '(removed or placeholder)'}`);
