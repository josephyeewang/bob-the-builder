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
 * The same kind of Material finding within `days`: one pull request is one occasion of a kind (dated by its first
 * finding of that kind). A kind repeats in the month when two of its occasions are `days` apart or less and the later
 * one falls in the month. → { forRepo, inMonth, kinds, repeats: [{ kind, first: { pr, day }, second: { pr, day } }] }
 */
export function findingRepeats(findings, { repo, from, to, days = REPEAT_DAYS }) {
  const mine = findings.filter((f) => f.repo.toLowerCase() === String(repo).toLowerCase());
  const material = mine.filter((f) => f.severity === 'material');
  const inWin = (day) => dayStart(day) >= dayStart(localDay(from)) && dayStart(day) < to;
  const occ = new Map(); // kind → Map pr → earliest day
  for (const f of material) {
    if (f.kind === UNSORTED_KIND) continue; // the reviewer named no kind: not one kind of problem, so never a repeat
    if (!occ.has(f.kind)) occ.set(f.kind, new Map());
    const m = occ.get(f.kind);
    if (!m.has(f.pr) || f.day < m.get(f.pr)) m.set(f.pr, f.day);
  }
  const repeats = [];
  for (const [kind, m] of occ) {
    const list = [...m].map(([pr, day]) => ({ pr, day })).sort((a, b) => a.day.localeCompare(b.day) || a.pr - b.pr);
    for (let j = 1; j < list.length; j += 1) {
      if (!inWin(list[j].day)) continue;
      const near = list.slice(0, j).reverse().find((x) => dayStart(list[j].day) - dayStart(x.day) <= days * DAY_MS);
      if (near) { repeats.push({ kind, first: near, second: list[j] }); break; }
    }
  }
  // One problem once: a finding restated as still not resolved on a later head of the same pull request carries the
  // same id (findings-log.mjs findingId), so it counts once in the month, not once per round. Lines with no id count each.
  const seen = new Set();
  const inMonth = material.filter((f) => inWin(f.day)).filter((f) => {
    if (!f.id) return true;
    const key = `${f.pr} ${f.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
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
