// The review findings file (roadmap row R-RG-3): ~/.bob/review/findings.jsonl, one JSON line per finding of every
// review that finished (a pass or a Material verdict; a review that could not finish writes nothing):
//   {"repo":"owner/repo","pr":12,"sha":"<40 hex>","date":"<ISO time>","severity":"material|minor|cosmetic","kind":"<kind>","reviewer":"claude|codex"}
// The writer is here (appendFindings, called by ao/review/review.mjs settleReview and native/review/review-pr.mjs
// settle); the reader is native/measures/findings.mjs, the scorecard's 30-day repeat measure. Both use this file's
// FINDING_LINE_FIELDS, findingsFile and lineProblem, so what is written is what is read.
//
// `kind` is the finding's own `kind` (M5 verdict-file.mjs FINDING_KINDS, which the reviewer is asked to name), or
// UNSORTED_KIND when the reviewer gave none. Writing never fails a review: an error is handed back for a warning.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FINDING_LEVELS, FINDING_KINDS } from '../../modules/M5-review-audit/verdict-file.mjs';

/** The fields of one line, in the order they are written. */
export const FINDING_LINE_FIELDS = Object.freeze(['repo', 'pr', 'sha', 'date', 'severity', 'kind', 'reviewer']);
/** The kind written for a finding whose reviewer named none. The repeat measure leaves it out: it is not one kind. */
export const UNSORTED_KIND = 'unsorted';
/** A kind as the file holds it: kebab-case (every FINDING_KINDS entry, UNSORTED_KIND, and older lines' own words). */
export const KIND = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Who reviewed, as a line names it. */
export const REVIEWERS = Object.freeze(['claude', 'codex']);

export const findingsFile = (home) => join(home, '.bob', 'review', 'findings.jsonl');

/** One finding's kind as written: its own when it is a known kind, else UNSORTED_KIND. */
export const kindOf = (f) => (FINDING_KINDS.includes(f?.kind) ? f.kind : UNSORTED_KIND);

/**
 * Whether a parsed line can be read → why | null. The reader counts a line with a problem as bad. `reviewer` is not
 * required (a line written before it was recorded has none); when present it is one of REVIEWERS.
 */
export function lineProblem(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'not a JSON object';
  if (typeof o.repo !== 'string' || !o.repo) return 'no repo';
  const pr = Number(o.pr);
  if (!Number.isInteger(pr) || pr < 1) return 'no pull request number';
  if (!FINDING_LEVELS.includes(o.severity)) return `severity is not one of ${FINDING_LEVELS.join(', ')}`;
  if (!KIND.test(String(o.kind ?? ''))) return 'kind is not kebab-case';
  if (o.reviewer !== undefined && !REVIEWERS.includes(o.reviewer)) return `reviewer is not one of ${REVIEWERS.join(', ')}`;
  return null;
}

/** The lines one finished review adds: one per finding, fields in FINDING_LINE_FIELDS order. */
export function findingLines({ repo, pr, sha, date, notes, reviewer }) {
  return (notes ?? []).map((f) => {
    const o = { repo, pr, sha, date, severity: f.level, kind: kindOf(f), reviewer };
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
