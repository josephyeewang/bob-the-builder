#!/usr/bin/env node
// gap-seed.mjs — adds the missing rows to gap-fillers.yaml from the lists Bob already keeps, so nobody types them.
//
// WHY. The default watch (scripts/default-watch.mjs) can only notice that an AI tool now does something unasked if
// every Bob capability has a row saying what gap it fills. Hand-typed, that list would miss things and go stale.
//
// WHERE ROWS COME FROM (one row each):
//   - every numbered rule in the core's rule index (read with the shared reader in
//     orchestrate/native/measures/rule-tags.mjs, the same one scripts/rule-tags-check.mjs uses);
//   - every Engineering Principle in build-protocol-core.md;
//   - every guard hook in scripts/hooks/;
//   - every band of the audit lens library (audit-lenses/README.md);
//   - every decision in decision-log.md whose "Revisit trigger" or "What would change it" line names something an AI
//     tool itself can do;
//   - every not-doing note in docs/blueprint/decided.yaml whose revisit line names an AI tool or carries a
//     "re-check by" date (that date becomes the row's recheck_by).
//
// IT NEVER OVERWRITES. A row that exists is left exactly as it is, apart from gaining any standard field it lacks.
// The seed fills only what a list can tell it (id, kind, where, title, backstop, a re-check date written in the
// source). What the gap is, whether it is the owner's choice or Bob's own machinery, and what we would see if the AI
// did it unasked are a person's judgement, filled in afterwards; scripts/gap-record-check.mjs fails until they are.
//
// Usage: node scripts/gap-seed.mjs [--root DIR] [--dry-run]
// Exit: 0 = written (or nothing to add) · 2 = the record or a source could not be read.

import { readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isEnforced } from '../orchestrate/native/measures/rule-tags.mjs';
import { AI_TOOL, FILE, decisionTriggers, emptyChecked, hookFiles, lensBands, load, notDoing, principles, recheckDateIn,
  ruleIndex, skeleton, slug, write } from './lib/gap-fillers.mjs';

export const HEADER = `# gap-fillers.yaml — what each Bob capability is for, and how we would notice it is no longer needed.
#
# Bob fills the gap between what an AI tool does unasked and what should be done. A gap filled today can become the
# tool's default tomorrow. Each row is one Bob capability:
#   class           gap = it exists because the AI does not do this unasked · owner-choice = the owner chose it (it
#                   never expires) · plumbing = Bob's own machinery
#   gap             one plain line: what the AI does not do by default
#   default_signal  what we would see if the AI did it unasked
#   probe           a probe in scripts/probes/, or "none" with judged_on and recheck_by (at most 90 days later)
#   checked         the tool versions the row was last checked against (empty = not since the baseline below)
#                   (codex there is the Codex version installed at that check; its release notes are not read yet)
#   probe_results   each real run of the row's probe, newest last
#   last_verdict    keep | edit | merge | drop | none
#   backstop        yes = a hook or script enforces it, so the most that can ever go is the wording, never the check
#   status          active | retired (a retired row names the decision and the commit)
#
# Rows are added by scripts/gap-seed.mjs and kept honest by scripts/gap-record-check.mjs. scripts/default-watch.mjs
# reads this file and only ever proposes; no script edits a rule or an instruction file.
# baseline: the tool versions installed when the rows were first judged.`;

/** Every row the lists call for, in a stable order. */
export function wanted(root) {
  const rows = [];
  for (const [n, { title, tag }] of [...ruleIndex(root)].sort((a, b) => a[0] - b[0])) {
    rows.push(skeleton({ id: `rule-${String(n).padStart(2, '0')}`, kind: 'rule', where: `rules.md Rule ${n}`, title, backstop: isEnforced(tag) }));
  }
  for (const [n, title] of [...principles(root)].sort((a, b) => a[0] - b[0])) {
    rows.push(skeleton({ id: `principle-${String(n).padStart(2, '0')}`, kind: 'principle', where: `build-protocol-core.md Engineering Principle ${n}`, title }));
  }
  for (const name of hookFiles(root, readdirSync)) {
    rows.push(skeleton({ id: `hook-${slug(name.replace(/\.[a-z]+$/, ''))}`, kind: 'hook', where: `scripts/hooks/${name}`, title: `The ${name.replace(/\.[a-z]+$/, '')} hook`, backstop: true }));
  }
  for (const [n, name] of [...lensBands(root)].sort((a, b) => a[0] - b[0])) {
    rows.push(skeleton({ id: `lens-band-${n}`, kind: 'lens-band', where: `audit-lenses/README.md Band ${n}`, title: `Audit lenses: ${name}` }));
  }
  for (const d of decisionTriggers(root)) {
    // The revisit line itself stays in the decision log (one home); the row points at it.
    rows.push(skeleton({ id: `revisit-${d.id.toLowerCase()}`, kind: 'step', where: `decision-log.md ${d.id}`, title: `Revisit line of ${d.id}: ${d.title}`.slice(0, 160), recheck_by: recheckDateIn(d.trigger) }));
  }
  for (const n of notDoing(root)) {
    const date = recheckDateIn(n.revisit_if);
    if (n.revisit_if === 'none' || !(date || AI_TOOL.test(n.revisit_if) || AI_TOOL.test(n.what))) continue;
    rows.push(skeleton({ id: `not-doing-${slug(n.what)}`, kind: 'coordination', where: `docs/blueprint/decided.yaml not_doing "${n.what}"`, title: `Not doing: ${n.what}`, recheck_by: date }));
  }
  return rows;
}

/** Adds the missing rows and the missing standard fields; changes nothing a row already says. → { record, added, filled } */
export function seed(record, want) {
  const have = new Map(record.rows.map((r) => [r.id, r]));
  const wheres = new Set(record.rows.map((r) => r.where));
  const added = [];
  const filled = [];
  const rows = record.rows.map((r) => {
    const blank = skeleton({ id: r.id, kind: '', where: '', title: '' });
    const lacks = Object.keys(blank).filter((k) => !(k in r) && !['kind', 'where', 'title'].includes(k));
    if (!lacks.length) return r;
    filled.push(r.id);
    return { ...r, ...Object.fromEntries(lacks.map((k) => [k, k === 'checked' ? emptyChecked() : blank[k]])) };
  });
  for (const w of want) {
    // A row a person renamed still covers its source: the place it points at is what counts.
    if (have.has(w.id) || wheres.has(w.where)) continue;
    rows.push(w);
    added.push(w.id);
  }
  return { record: { ...record, header: record.header || HEADER, rows }, added, filled };
}

export function run({ argv = [], print = console.log, warn = console.error } = {}) {
  const ri = argv.indexOf('--root');
  const root = resolve(ri >= 0 ? argv[ri + 1] : join(dirname(fileURLToPath(import.meta.url)), '..'));
  let record;
  try { record = load(root); } catch (e) { warn(`gap-seed: ${FILE} could not be read: ${e.message}`); return 2; }
  const want = wanted(root);
  if (!want.some((w) => w.kind === 'rule')) { warn('gap-seed: no rule index rows found in build-protocol-core.md; nothing was written'); return 2; }
  const { record: next, added, filled } = seed(record, want);
  if (!argv.includes('--dry-run') && (added.length || filled.length || record.missing)) writeFileSync(join(root, FILE), write(next));
  print(`gap-seed: ${added.length} row${added.length === 1 ? '' : 's'} added${added.length ? ` (${added.join(', ')})` : ''}; ${filled.length} existing row${filled.length === 1 ? '' : 's'} given a missing field; ${next.rows.length} rows in ${FILE}${argv.includes('--dry-run') ? ' (dry run: nothing written)' : ''}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = run({ argv: process.argv.slice(2) });
