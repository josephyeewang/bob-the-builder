#!/usr/bin/env node
// goal-change-check.mjs — a change to the Blueprint's goal carries the owner's yes, in their words (D-058).
//
// WHY. A Blueprint's goal drifted in a real project by promotion, not by decision: a back-end document's goal ("what
// this back end must achieve") was lifted into the top-level goal during a rewrite of the page, and every later review
// compared each version with the one before it, never with the owner's words. The goal is the owner's, so changing it
// is the owner's call, recorded where the next reader will look: a decision-log entry with an "Owner's words" line.
//
// WHAT. It compares the change with a base commit (committed history only, base...HEAD, as CI sees a pull request) and
// reads docs/blueprint/decided.yaml's goal and goal_source at both ends. When the goal changes (spacing aside), is
// written for the first time (over none or the template's placeholder), or goal_source changes, ONE RULE: it passes
// only if the goal sentence sits inside the quote marks of an owner's-words line in the section goal_source names (a
// decision entry, or a spec line that is itself such a quote). Only the strict form counts, a line starting
// Owner's words (<date>): "..." (rules.mjs ownerWordsPassages; "In his words" or "the owner said" do not), and only
// the text between its quote marks, read across wrapped lines. The line may be added by this change or older. Citing
// any other sentence, however old (a back-end document's own goal, say), is refused. Paths are read from DIR, the
// product root, as schema-check reads them; a missing decided.yaml at HEAD is an error.
//
// Usage: node scripts/blueprint/goal-change-check.mjs [DIR] [--base REF]
//        Without --base: where this branch left origin/$GITHUB_BASE_REF, origin/main or main (git merge-base).
// Exit:  0 = nothing to check, or the change carries the owner's words · 1 = REFUSED · 2 = cannot run (not a git
//        repository, or no base to compare with).
// Needs rules.mjs and yaml-lite.mjs beside it.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { parseYaml } from './yaml-lite.mjs';
import { addedEntries, goalSourceOf, goalText, isPlaceholder, ownerLinesHoldingGoal, ownerWordsPassages, sectionOf } from './rules.mjs';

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
  // "./" reads the path from DIR, the product root, as schema-check does, even when it is a subfolder of the repository.
  const text = tryGit('show', `${ref}:./${FILE}`);
  if (text === null) return { goal: null, source: '' };
  let data;
  try { data = parseYaml(text, `${ref}:${FILE}`); } catch (e) { stop(2, `cannot read ${FILE} at ${ref.slice(0, 12)}: ${e.message}`); }
  const g = typeof data?.goal === 'string' ? data.goal.replace(/\s+/g, ' ').trim() : '';
  const src = goalSourceOf(data);
  return { goal: g && !isPlaceholder(g) ? g : null, source: src ? `${src.path}#${src.anchor}` : '', src };
}

const before = factsAt(base);
const after = factsAt('HEAD');
// The Blueprint must be there at the head: a missing decided.yaml is an error, never "nothing to check".
if (tryGit('cat-file', '-e', `HEAD:./${FILE}`) === null) stop(2, `no ${FILE} at HEAD under ${DIR}; run it from the product root (the folder holding docs/blueprint/)`);
const goalChanged = before.goal !== null && before.goal !== after.goal;
const goalFilled = before.goal === null && after.goal !== null;
const sourceChanged = after.source !== '' && after.source !== before.source;
if (!goalChanged && !goalFilled && !sourceChanged) {
  stop(0, before.goal === null && after.goal === null ? 'no goal written yet — nothing to check' : `the goal and its goal_source are unchanged since ${base.slice(0, 12)}`);
}

const goal = after.goal;
if (goal === null && before.goal === null) stop(0, 'no goal written yet — nothing to check');
if (goal === null) {
  stop(1, `REFUSED: this change removes the Blueprint's goal (or puts the placeholder back). The goal is the owner's: put it back, or write the new one from their words.\n  was: ${before.goal}`);
}
// The owner's-words lines in the cited section, as committed, whose quote holds the goal; and whether each is new.
const cited = (() => {
  if (!after.src) return { lines: [], why: 'it names no goal_source' };
  const now = tryGit('show', `HEAD:./${after.src.path}`);
  const part = now === null ? null : sectionOf(now, after.src.anchor);
  if (part === null) return { lines: [], why: `goal_source ${after.source.replace(/#$/, '')} names no file or heading` };
  const lines = ownerLinesHoldingGoal(part, goal);
  return { lines, why: lines.length ? '' : `no owner's-words line in goal_source ${after.source.replace(/#$/, '')} holds the goal sentence inside its quote marks` };
})();
if (!cited.lines.length) {
  const what = goalChanged ? 'rewrites the Blueprint\'s goal' : goalFilled ? 'writes the Blueprint\'s goal for the first time' : 'gives the goal a new goal_source';
  const others = addedEntries(git('diff', `${base}...HEAD`, '--', ':(glob)**/decision-log.md')).filter((e) => e.quoted).map((e) => e.id);
  const other = others.length ? ` (${others.join(', ')} quotes the owner, but not the goal sentence)` : '';
  stop(1, `REFUSED: this change ${what}, but ${cited.why}${other}. The goal is the owner's sentence: add a "### D-<next>" entry with a line like Owner's words (date): "<their exact words, holding the goal>" and set goal_source to it, or put the goal back.\n  was: ${before.goal ?? '(none yet)'}\n  now: ${goal}`);
}
const old = tryGit('show', `${base}:./${after.src.path}`) ?? '';
const oldPassages = ownerWordsPassages(old).map(goalText);
const isOld = cited.lines.some((q) => oldPassages.includes(goalText(q)));
stop(0, `the goal ${goalChanged ? 'changed' : goalFilled ? 'is written for the first time' : 'cites a new goal_source'} and ${after.source.replace(/#$/, '')} holds it in the owner's words (${isOld ? 'a line older than this change' : 'a line this change adds'}) — OK`);
