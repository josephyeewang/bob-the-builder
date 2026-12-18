// The review findings file, read for the scorecard's 30-day repeat measure: ~/.bob/review/findings.jsonl, one JSON
// object per finding:
//   {"repo":"owner/repo","pr":12,"sha":"<commit>","date":"YYYY-MM-DD or an ISO time","severity":"material|minor|cosmetic","kind":"<kebab-case kind>","reviewer":"claude|codex"}
// Every finished review writes it (roadmap row R-RG-3): ao/review/findings-log.mjs appends one line per finding, with
// the kind the reviewer named, and holds the line's one definition (its fields, the file's place, what a readable line
// is), which this reader uses. With no file, or nothing in it for the repository, the scorecard falls back to the audit
// ledger and says so. This file only reads it.

import { readFileSync } from 'node:fs';
import { addDays, dayStart, DAY_MS, localDay, REPEAT_DAYS } from './common.mjs';
import { findingsFile, lineProblem, UNSORTED_KIND } from '../../ao/review/findings-log.mjs';

export { findingsFile };

/** The finding's local day: a plain YYYY-MM-DD as written, an ISO time in this Mac's time zone; null when unreadable. */
export function findingDay(date) {
  const s = String(date ?? '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : localDay(d);
}

/**
 * Reads the file. → { missing: true } | { findings: [{ repo, pr, day, severity, kind }], bad } — a line that is not
 * JSON, or lacks a repo, a pull request number, a readable date, a known severity or a kebab-case kind, counts in `bad`.
 */
export function readFindings(file, readFile = (f) => readFileSync(f, 'utf8')) {
  let text;
  try { text = readFile(file); } catch (e) { if (e?.code === 'ENOENT') return { missing: true }; throw e; }
  const findings = [];
  let bad = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { bad += 1; continue; }
    const day = findingDay(o?.date);
    if (lineProblem(o) || !day) { bad += 1; continue; }
    findings.push({ repo: o.repo, pr: Number(o.pr), day, severity: o.severity, kind: o.kind, ...(typeof o.id === 'string' ? { id: o.id } : {}) });
  }
  return { findings, bad };
}

/**
 * The same kind of Material finding within `days`. One problem is one occasion: a finding keeps its id however many
 * rounds or pull requests (a reopened one, the same change from a new branch) restate it, so it is dated by its first
 * line and never repeats itself. Lines with no id (written before ids) are one occasion per pull request. A kind repeats in the
 * month when an occasion of it, on another pull request, comes `days` or fewer after an earlier one of a DIFFERENT
 * finding, the later in the month. → { forRepo, inMonth, kinds, repeats: [{ kind, first: { pr, day }, second: { pr, day } }] }
 */
export function findingRepeats(findings, { repo, from, to, days = REPEAT_DAYS }) {
  const mine = findings.filter((f) => f.repo.toLowerCase() === String(repo).toLowerCase());
  const material = mine.filter((f) => f.severity === 'material');
  const inWin = (day) => dayStart(day) >= dayStart(localDay(from)) && dayStart(day) < to;
  // A line written before ids is grouped as before: its pull request is one occasion of its kind.
  const keyOf = (f) => (f.id ? `id:${f.id}` : `pr:${f.pr}`);
  const occ = new Map(); // kind → Map finding key → its first { pr, day }
  material.forEach((f) => {
    if (f.kind === UNSORTED_KIND) return; // the reviewer named no kind: not one kind of problem, so never a repeat
    if (!occ.has(f.kind)) occ.set(f.kind, new Map());
    const m = occ.get(f.kind);
    const k = keyOf(f);
    if (!m.has(k) || f.day < m.get(k).day) m.set(k, { pr: f.pr, day: f.day });
  });
  const repeats = [];
  for (const [kind, m] of occ) {
    const list = [...m.values()].sort((a, b) => a.day.localeCompare(b.day) || a.pr - b.pr);
    for (let j = 1; j < list.length; j += 1) {
      if (!inWin(list[j].day)) continue;
      const near = list.slice(0, j).reverse().find((x) => x.pr !== list[j].pr && dayStart(list[j].day) - dayStart(x.day) <= days * DAY_MS);
      if (near) { repeats.push({ kind, first: near, second: list[j] }); break; }
    }
  }
  // One problem once: its Material count is the distinct ids in the month (a line with no id counts on its own).
  const seen = new Set();
  const inMonth = material.filter((f) => inWin(f.day)).filter((f) => {
    if (!f.id) return true;
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  }).length;
  const firstDay = mine.reduce((d, f) => (!d || f.day < d ? f.day : d), null);
  return { forRepo: mine.length, inMonth, kinds: occ.size, repeats, firstDay };
}

/**
 * Whether the findings file covers the whole window for this repository: it holds lines for it, and its first one is
 * REPEAT_DAYS or more before the window's first day, since a repeat on that first day looks back that far. Any later
 * start and the window is counted from the audit ledger instead, so a number is never built from days the file never
 * saw. → { use, firstDay, needed } (needed: the latest first day that covers the window)
 */
export function findingsCover(result, { from }, days = REPEAT_DAYS) {
  const needed = localDay(addDays(from, -days));
  if (!result?.forRepo) return { use: false, firstDay: null, needed };
  return { use: result.firstDay <= needed, firstDay: result.firstDay, needed };
}
