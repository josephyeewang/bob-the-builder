#!/usr/bin/env node
// goal-change-check.mjs — a change to the Blueprint's goal carries the owner's yes, in their words (D-058).
//
// WHY. A Blueprint's goal drifted in a real project by promotion, not by decision: a back-end document's goal ("what
// this back end must achieve") was lifted into the top-level goal during a rewrite of the page, and every later review
// compared each version with the one before it, never with the owner's words. The goal is the owner's, so changing it
// is the owner's call, recorded where the next reader will look: a decision-log entry with an "Owner's words" line.
//
// WHAT. It compares the change with a base commit (committed history only, base...HEAD, as CI sees a pull request) and
// reads docs/blueprint/decided.yaml's goal and goal_source at both ends.
//   • The goal CHANGED (spacing aside): the change must add a decision-log entry (any file named decision-log.md) that
//     quotes the owner AND is about the goal: its heading names the goal, or its text holds the new goal sentence. An
//     entry quoting the owner about something else does not count. The owner's-words recogniser is rules.mjs's, shared
//     with orchestrate's Learning measure.
//   • The goal is FILLED for the first time (none before, or the template's placeholder): such an entry, or a
//     goal_source that already existed before the change.
//   • goal_source is NEW or CHANGED (with either of the above, or alone): it must name a file that existed before the
//     change, or a decision-log entry that quotes the owner. A change can't write its own citation.
// The schema check then holds the goal to the sentence its source says.
//
// Usage: node scripts/blueprint/goal-change-check.mjs [DIR] [--base REF]
//        Without --base: where this branch left origin/$GITHUB_BASE_REF, origin/main or main (git merge-base).
// Exit:  0 = nothing to check, or the change carries the owner's words · 1 = REFUSED · 2 = cannot run (not a git
//        repository, or no base to compare with).
// Needs rules.mjs and yaml-lite.mjs beside it.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { parseYaml } from './yaml-lite.mjs';
import { OWNER_QUOTE, addedEntries, goalSourceOf, holdsGoal, isPlaceholder, sectionOf } from './rules.mjs';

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

// decided.yaml at a commit → { goal, source } (goal null when absent or the placeholder; source as goal_source wrote it).
function factsAt(ref) {
  const text = tryGit('show', `${ref}:${FILE}`);
  if (text === null) return { goal: null, source: '' };
  let data;
  try { data = parseYaml(text, `${ref}:${FILE}`); } catch (e) { stop(2, `cannot read ${FILE} at ${ref.slice(0, 12)}: ${e.message}`); }
  const g = typeof data?.goal === 'string' ? data.goal.replace(/\s+/g, ' ').trim() : '';
  const src = goalSourceOf(data);
  return { goal: g && !isPlaceholder(g) ? g : null, source: src ? `${src.path}#${src.anchor}` : '', src };
}

const before = factsAt(base);
const after = factsAt('HEAD');
const goalChanged = before.goal !== null && before.goal !== after.goal;
const goalFilled = before.goal === null && after.goal !== null;
const sourceChanged = after.source !== '' && after.source !== before.source;
if (!goalChanged && !goalFilled && !sourceChanged) {
  stop(0, before.goal === null && after.goal === null ? 'no goal written yet — nothing to check' : `the goal and its goal_source are unchanged since ${base.slice(0, 12)}`);
}

// The entries this change adds that quote the owner about the goal: the heading names the goal, or the text holds it.
const entries = addedEntries(git('diff', `${base}...HEAD`, '--', ':(glob)**/decision-log.md'));
const aboutGoal = entries.filter((e) => e.quoted && (/\bgoal\b/i.test(e.heading) || (after.goal && holdsGoal(e.text, after.goal))));
const quotedOther = entries.filter((e) => e.quoted && !aboutGoal.includes(e)).map((e) => e.id);

// The goal_source is trusted when its file existed before this change, or it names a decision-log entry quoting the owner.
function sourceProblem() {
  if (!after.src) return null;
  if (tryGit('cat-file', '-e', `${base}:${after.src.path}`) !== null) return null;
  const now = tryGit('show', `HEAD:${after.src.path}`);
  const part = now === null ? null : sectionOf(now, after.src.anchor);
  if (/decision-log\.md$/.test(after.src.path) && after.src.anchor && part && part.split('\n').some((l) => OWNER_QUOTE.test(l))) return null;
  return `goal_source "${after.source.replace(/#$/, '')}" is new in this change: cite a file that existed before it, or a decision-log entry with the owner's words`;
}

const problems = [];
const srcProblem = sourceChanged || goalFilled ? sourceProblem() : null;
if (srcProblem) problems.push(srcProblem);
if (goalChanged && !aboutGoal.length) {
  problems.push(`this change rewrites the Blueprint's goal but adds no decision-log entry with the owner's words about it${quotedOther.length ? ` (${quotedOther.join(', ')} quotes the owner, but neither names the goal nor holds the new goal sentence)` : ''}`);
}
if (goalFilled && !aboutGoal.length && (!after.src || srcProblem)) {
  problems.push(`this change writes the goal for the first time with neither a decision-log entry of the owner's words about it nor a goal_source that existed before the change`);
}
if (problems.length) {
  stop(1, `REFUSED: ${problems.join('; ')}. The goal is the owner's: add a "### D-<next>" entry about the goal with a line like Owner's words (date): "<their exact words>", or put the goal back.\n  was: ${before.goal ?? '(none yet)'}\n  now: ${after.goal ?? '(removed or placeholder)'}`);
}
const why = aboutGoal.length ? `${aboutGoal.map((e) => e.id).join(', ')} records the owner's words about it` : `its goal_source ${after.source.replace(/#$/, '')} existed before the change or quotes the owner`;
stop(0, `the goal ${goalChanged ? 'changed' : goalFilled ? 'is written for the first time' : 'cites a new goal_source'} and ${why} — OK`);
