#!/usr/bin/env node
// gap-record-check.mjs — keeps gap-fillers.yaml honest: every Bob capability has a row, every row points at
// something real, and every gap filler says how we would notice the gap closing.
//
// WHY. The default watch (scripts/default-watch.mjs) proposes trimming Bob when an AI tool starts doing something
// unasked. It can only do that for capabilities the record lists. A rule with no row is a rule nobody will ever
// re-examine; a row with no probe and no re-check date is a judgement nobody will ever repeat.
//
// FAILS (exit 1) when:
//   1. a numbered rule (the core's rule index), an Engineering Principle, a guard hook (scripts/hooks/) or a lens band
//      (audit-lenses/README.md) has no row pointing at it;
//   2. an active row points at something that no longer exists (a rule, principle, band, decision, not-doing note or
//      file), or names a probe that is not in scripts/probes/;
//   3. an active row of class "gap" has neither a probe nor a dated judgement (judged_on, and a recheck_by no more
//      than 90 days after it);
//   4. a row is malformed: a duplicate id, a value outside the allowed words, an empty class, gap or default_signal,
//      a retired row with no decision or commit;
//   5. the backstop rule is broken: a hook row, or a rule the index tags SCRIPT, HOOK or GATE, is not marked
//      backstop: yes; or a backstop row's last_verdict is "drop" (the wording can go, the check cannot).
//   6. something typed in by hand is malformed: a probe run (probe_results) that does not name the row's probe, one
//      of pass / fail / could not tell, a version as x.y.z, a model and a date; or a `checked` stamp with a bad
//      version or date, or with any Codex version (Codex's notes are not read, so none can be true).
// WARNS (still exit 0, printed as WARNING lines) when a row's recheck_by date has passed.
//
// Usage: node scripts/gap-record-check.mjs [--root DIR] [--today YYYY-MM-DD]
// Exit: 0 = the record holds (warnings may be printed) · 1 = a failure above · 2 = the record could not be read.

import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEnforced } from '../orchestrate/native/measures/rule-tags.mjs';
import { CLASSES, FILE, ISO_DAY, KINDS, MAX_RECHECK_DAYS, STATUSES, VERDICTS, daysBetween, decisionIds, hookFiles, lensBands,
  load, localDay, notDoing, principles, ruleIndex, ruleTexts } from './lib/gap-fillers.mjs';
import { isMain } from './lib/gap-fillers.mjs';

export const PROBES_DIR = 'scripts/probes';
export const probeExists = (root, id) => /^[a-z0-9-]+$/.test(id) && existsSync(join(root, PROBES_DIR, `${id}.mjs`));

const VERSION = /^\d+\.\d+\.\d+$/;
export const PROBE_VERDICTS = Object.freeze(['pass', 'fail', 'could not tell']);
/**
 * A row's probe runs are typed in by hand, and two passes on two versions are what allow an outright "drop". So each
 * run names the row's own probe, one of the three verdicts, a version as x.y.z, a model and a date. → [problems]
 */
export function probeResultProblems(r) {
  if (r.probe_results === undefined || r.probe_results === '') return [];
  if (!Array.isArray(r.probe_results)) return ['probe_results is not a list'];
  const out = [];
  r.probe_results.forEach((p, i) => {
    const at = `probe_results ${i + 1}`;
    if (!p || typeof p !== 'object') { out.push(`${at} is not a run (probe, result, claude_code, model, date)`); return; }
    if (!p.probe || String(p.probe) !== String(r.probe)) out.push(`${at}: names the probe "${p.probe ?? ''}", but the row's probe is "${r.probe ?? ''}"`);
    if (!PROBE_VERDICTS.includes(p.result)) out.push(`${at}: result "${p.result ?? ''}" is not one of ${PROBE_VERDICTS.join(', ')}`);
    if (!VERSION.test(String(p.claude_code ?? ''))) out.push(`${at}: claude_code "${p.claude_code ?? ''}" is not a version (x.y.z)`);
    if (!String(p.model ?? '').trim()) out.push(`${at}: model is empty`);
    if (!ISO_DAY.test(String(p.date ?? ''))) out.push(`${at}: date "${p.date ?? ''}" is not a date (YYYY-MM-DD)`);
  });
  return out;
}

/** `checked` is the stamp the watch writes: a Claude Code version with its date, or empty; never a Codex version. → [problems] */
export function checkedProblems(r) {
  const c = r.checked;
  if (c === undefined) return [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['checked is not a set of fields (claude_code, model, codex, date)'];
  const out = [];
  const v = String(c.claude_code ?? '');
  const d = String(c.date ?? '');
  if (v && !VERSION.test(v)) out.push(`checked.claude_code "${v}" is not a version (x.y.z)`);
  if (d && !ISO_DAY.test(d)) out.push(`checked.date "${d}" is not a date (YYYY-MM-DD)`);
  if (v && !d) out.push('checked names a version but no date');
  if (String(c.codex ?? '')) out.push('checked.codex is set, but Codex\'s release notes are not read yet, so no row can have been checked against a Codex version');
  return out;
}

/** Does the thing this row points at still exist? → null when it does, else what is missing. */
export function missingTarget(root, where, ctx) {
  let m;
  if ((m = /^rules\.md Rule (\d+)$/.exec(where))) return ctx.ruleText.has(Number(m[1])) ? null : `rules.md has no Rule ${m[1]}`;
  if ((m = /^build-protocol-core\.md Engineering Principle (\d+)$/.exec(where))) return ctx.principles.has(Number(m[1])) ? null : `the core has no Engineering Principle ${m[1]}`;
  if ((m = /^audit-lenses\/README\.md Band (\d+)$/.exec(where))) return ctx.bands.has(Number(m[1])) ? null : `the lens library has no Band ${m[1]}`;
  if ((m = /^decision-log\.md (D-\d+)$/.exec(where))) return ctx.decisions.has(m[1]) ? null : `decision-log.md has no ${m[1]}`;
  if ((m = /^docs\/blueprint\/decided\.yaml not_doing "(.+)"$/.exec(where))) return ctx.notDoing.has(m[1]) ? null : `decided.yaml has no not-doing note "${m[1]}"`;
  const file = where.split(' ')[0];
  if (!file) return 'it names no place';
  return existsSync(join(root, file)) ? null : `${file} does not exist`;
}

export function check({ root, today }) {
  const problems = [];
  const warnings = [];
  const record = load(root);
  if (record.missing) return { problems: [`${FILE} does not exist; run node scripts/gap-seed.mjs`], warnings, rows: [] };
  const index = ruleIndex(root);
  const ctx = { ruleText: ruleTexts(root), principles: principles(root), bands: lensBands(root), decisions: decisionIds(root),
    notDoing: new Set(notDoing(root).map((n) => n.what)) };
  const active = record.rows.filter((r) => r.status !== 'retired');
  const wheres = new Set(record.rows.map((r) => r.where));

  // 1. Everything Bob lists has a row (a retired row still counts: the record says what happened to it).
  for (const n of [...index.keys()].sort((a, b) => a - b)) if (!wheres.has(`rules.md Rule ${n}`)) problems.push(`Rule ${n} has no row`);
  for (const n of [...ctx.principles.keys()].sort((a, b) => a - b)) if (!wheres.has(`build-protocol-core.md Engineering Principle ${n}`)) problems.push(`Engineering Principle ${n} has no row`);
  for (const f of hookFiles(root, readdirSync)) if (!wheres.has(`scripts/hooks/${f}`)) problems.push(`the hook scripts/hooks/${f} has no row`);
  for (const n of [...ctx.bands.keys()].sort((a, b) => a - b)) if (!wheres.has(`audit-lenses/README.md Band ${n}`)) problems.push(`lens band ${n} has no row`);

  const seen = new Set();
  for (const r of record.rows) {
    const at = `row ${r.id || '(no id)'}`;
    if (!r.id) problems.push('a row has no id');
    else if (seen.has(r.id)) problems.push(`${at}: the id is used twice`);
    seen.add(r.id);
    // 4. Shape.
    if (!KINDS.includes(r.kind)) problems.push(`${at}: kind "${r.kind}" is not one of ${KINDS.join(', ')}`);
    if (!CLASSES.includes(r.class)) problems.push(`${at}: class ${r.class ? `"${r.class}" is not one of ${CLASSES.join(', ')}` : 'is empty (gap, owner-choice or plumbing; a person judges it)'}`);
    if (!VERDICTS.includes(r.last_verdict)) problems.push(`${at}: last_verdict "${r.last_verdict}" is not one of ${VERDICTS.join(', ')}`);
    if (!STATUSES.includes(r.status)) problems.push(`${at}: status "${r.status}" is not active or retired`);
    if (!['yes', 'no'].includes(r.backstop)) problems.push(`${at}: backstop must be yes or no`);
    if (!r.gap) problems.push(`${at}: gap is empty (one plain line: what the AI does not do by default)`);
    if (!r.default_signal) problems.push(`${at}: default_signal is empty (what we would see if the AI did it unasked)`);
    for (const f of ['judged_on', 'recheck_by']) if (r[f] && !ISO_DAY.test(r[f])) problems.push(`${at}: ${f} "${r[f]}" is not a date (YYYY-MM-DD)`);
    if (r.status === 'retired') {
      if (!r.retired?.decision || !r.retired?.commit) problems.push(`${at}: a retired row names its decision and its commit (retired: decision, commit)`);
      continue;
    }
    // 2. It points at something real.
    const gone = missingTarget(root, r.where ?? '', ctx);
    if (gone) problems.push(`${at}: points at something that no longer exists (${gone})`);
    const hasProbe = r.probe && r.probe !== 'none';
    if (hasProbe && !probeExists(root, r.probe)) problems.push(`${at}: names the probe "${r.probe}", which is not in ${PROBES_DIR}/`);
    // 3. A gap filler says how we would notice.
    if (r.class === 'gap' && !hasProbe) {
      if (!ISO_DAY.test(r.judged_on) || !ISO_DAY.test(r.recheck_by)) problems.push(`${at}: a gap row needs a probe, or a dated judgement (judged_on and recheck_by)`);
      else if (daysBetween(r.judged_on, r.recheck_by) > MAX_RECHECK_DAYS) problems.push(`${at}: recheck_by is ${daysBetween(r.judged_on, r.recheck_by)} days after judged_on; the most is ${MAX_RECHECK_DAYS}`);
      else if (daysBetween(r.judged_on, r.recheck_by) < 0) problems.push(`${at}: recheck_by is before judged_on`);
    }
    // 5. The backstop rule.
    const rule = /^rules\.md Rule (\d+)$/.exec(r.where ?? '');
    const enforced = r.kind === 'hook' || (rule && index.has(Number(rule[1])) && isEnforced(index.get(Number(rule[1])).tag));
    if (enforced && r.backstop !== 'yes') problems.push(`${at}: a hook or script enforces it, so it must say backstop: yes`);
    if (r.backstop === 'yes' && r.last_verdict === 'drop') problems.push(`${at}: a backstop row can never be "drop"; the most that goes is the wording, and the check stays`);
    // 6. What was typed in by hand is well formed: a mistyped version or verdict must not count as evidence.
    for (const p of probeResultProblems(r)) problems.push(`${at}: ${p}`);
    for (const p of checkedProblems(r)) problems.push(`${at}: ${p}`);
    if (ISO_DAY.test(r.recheck_by) && r.recheck_by < today) warnings.push(`${at}: its re-check was due ${r.recheck_by} (${r.title || r.where})`);
  }
  return { problems, warnings, rows: record.rows, active };
}

export function run({ argv = [], print = console.log, warn = console.error, now = new Date() } = {}) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const root = resolve(opt('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const today = opt('--today') ?? localDay(now);
  let result;
  try { result = check({ root, today }); } catch (e) { warn(`gap-record-check: ${FILE} could not be read: ${e.message}`); return 2; }
  for (const w of result.warnings) print(`WARNING ${w}`);
  if (result.problems.length) {
    for (const p of result.problems) warn(`FAIL ${p}`);
    warn(`gap-record-check: ${result.problems.length} problem${result.problems.length === 1 ? '' : 's'} in ${FILE}`);
    return 1;
  }
  const gaps = result.active.filter((r) => r.class === 'gap');
  const probed = gaps.filter((r) => r.probe && r.probe !== 'none').length;
  print(`gap-record-check: OK — ${result.rows.length} rows; ${gaps.length} gap rows (${probed} with a probe, ${gaps.length - probed} with a dated judgement); ${result.warnings.length} past their re-check date`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = run({ argv: process.argv.slice(2) });
