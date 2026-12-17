// The review findings file (roadmap row R-RG-3): ~/.bob/review/findings.jsonl, one JSON line per finding of every
// review that finished (a pass or a Material verdict; a review that could not finish writes nothing):
//   {"repo":"owner/repo","pr":12,"sha":"<40 hex>","date":"<ISO time>","severity":"material|minor|cosmetic","kind":"<kind>","reviewer":"claude|codex","id":"<12 hex>"}
// The writer is here (appendFindings, called by ao/review/review.mjs reviewPr for the AO reviewer and by
// native/review/review-pr.mjs settle); the reader is native/measures/findings.mjs, the scorecard's 30-day repeat
// measure. Both use this file's FINDING_LINE_FIELDS, findingsFile and lineProblem, so what is written is what is read.
//
// `kind` is the finding's own `kind` (M5 verdict-file.mjs FINDING_KINDS, which the reviewer is asked to name), a
// near-miss mapped to one (kindOf), or UNSORTED_KIND. `id` names the problem, not the round: a finding restated on a
// later head as still not resolved (native/review/pr.mjs restated, written with STILL) keeps the id of the finding it
// restates, so the reader counts it once. Writing never fails a review: an error is handed back for a warning.

import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FINDING_LEVELS, FINDING_KINDS } from '../../modules/M5-review-audit/verdict-file.mjs';

/** The fields of one line, in the order they are written. */
export const FINDING_LINE_FIELDS = Object.freeze(['repo', 'pr', 'sha', 'date', 'severity', 'kind', 'reviewer', 'id']);
/** The kind written for a finding whose reviewer named none. The repeat measure leaves it out: it is not one kind. */
export const UNSORTED_KIND = 'unsorted';
/** A kind as the file holds it: kebab-case (every FINDING_KINDS entry, UNSORTED_KIND, and older lines' own words). */
export const KIND = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Who reviewed, as a line names it. */
export const REVIEWERS = Object.freeze(['claude', 'codex']);
/** How a finding restated as still not resolved is written: the original's words first (native/review/pr.mjs restated). */
export const STILL = ' — still not resolved: ';

export const findingsFile = (home) => join(home, '.bob', 'review', 'findings.jsonl');

// Plain near-misses a reviewer may write instead of a listed kind. Anything not here and not listed is "unsorted".
const NEAR = Object.freeze({
  bug: 'wrong-result', logic: 'wrong-result', correctness: 'wrong-result', regression: 'breaks-other-code',
  'edge-case': 'missing-case', test: 'missing-test', tests: 'missing-test', testing: 'missing-test',
  errors: 'error-handling', 'error': 'error-handling', secret: 'security', secrets: 'security',
  duplicate: 'dead-or-duplicate-code', 'dead-code': 'dead-or-duplicate-code', duplication: 'dead-or-duplicate-code',
  copy: 'unclear-copy', wording: 'unclear-copy', design: 'design-drift', a11y: 'accessibility',
  performance: 'speed', perf: 'speed', docs: 'docs-drift', documentation: 'docs-drift', data: 'numbers',
});

/** One finding's kind as written: a listed kind (any letter case, spaces or underscores for hyphens), a near-miss mapped to one, else UNSORTED_KIND. */
export function kindOf(f) {
  if (typeof f?.kind !== 'string') return UNSORTED_KIND;
  const k = f.kind.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (FINDING_KINDS.includes(k)) return k;
  return NEAR[k] ?? UNSORTED_KIND;
}

/** The problem a finding names, the same on every round: its words up to STILL, hashed. */
export const findingId = (f) => createHash('sha256').update(String(f?.says ?? '').split(STILL)[0].trim()).digest('hex').slice(0, 12);

/**
 * Whether a parsed line can be read → why | null. The reader counts a line with a problem as bad. `reviewer` and `id`
 * are not required (a line written before they were recorded has none); when present they are checked.
 */
export function lineProblem(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'not a JSON object';
  if (typeof o.repo !== 'string' || !o.repo) return 'no repo';
  const pr = Number(o.pr);
  if (!Number.isInteger(pr) || pr < 1) return 'no pull request number';
  if (!FINDING_LEVELS.includes(o.severity)) return `severity is not one of ${FINDING_LEVELS.join(', ')}`;
  if (!KIND.test(String(o.kind ?? ''))) return 'kind is not kebab-case';
  if (o.reviewer !== undefined && !REVIEWERS.includes(o.reviewer)) return `reviewer is not one of ${REVIEWERS.join(', ')}`;
  if (o.id !== undefined && !/^[0-9a-f]{12}$/.test(String(o.id))) return 'id is not 12 hex';
  return null;
}

/** The lines one finished review adds: one per finding, fields in FINDING_LINE_FIELDS order. */
export function findingLines({ repo, pr, sha, date, notes, reviewer }) {
  return (notes ?? []).map((f) => {
    const o = { repo, pr, sha, date, severity: f.level, kind: kindOf(f), reviewer, id: findingId(f) };
    return Object.fromEntries(FINDING_LINE_FIELDS.map((k) => [k, o[k]]));
  });
}

/**
 * Appends one finished review's findings to `file`. Never throws: → null when written (or nothing to write), else the
 * warning to print. `append` is for tests.
 */
export function appendFindings(file, review, { append = appendFileSync, mkdir = mkdirSync } = {}) {
  try {
    const lines = findingLines(review);
    if (!lines.length) return null;
    mkdir(dirname(file), { recursive: true, mode: 0o700 });
    append(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''), { mode: 0o600 });
    return null;
  } catch (e) {
    return `the review's findings could not be added to ${file} (${e?.code ?? e?.message}); the review itself stands`;
  }
}
