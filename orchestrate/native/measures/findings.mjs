// The review findings file, read for the scorecard's 30-day repeat measure: ~/.bob/review/findings.jsonl, one JSON
// object per finding:
//   {"repo":"owner/repo","pr":12,"sha":"<commit>","date":"YYYY-MM-DD or an ISO time","severity":"material|minor|cosmetic","kind":"<kebab-case kind>"}
// Used when present; the review does not write it yet (a later change to orchestrate/native/review/ adds the writer,
// roadmap row R-RG-3). Until then the scorecard falls back to the audit ledger and says so. This file only reads it.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dayStart, DAY_MS, localDay } from './common.mjs';

export const findingsFile = (home) => join(home, '.bob', 'review', 'findings.jsonl');
const KIND = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEVERITY = new Set(['material', 'minor', 'cosmetic']);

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
    const pr = Number(o?.pr);
    if (!o || typeof o.repo !== 'string' || !Number.isInteger(pr) || pr < 1 || !day || !SEVERITY.has(o.severity) || !KIND.test(String(o.kind ?? ''))) { bad += 1; continue; }
    findings.push({ repo: o.repo, pr, day, severity: o.severity, kind: o.kind });
  }
  return { findings, bad };
}

/**
 * The same kind of Material finding within `days`: one pull request is one occasion of a kind (dated by its first
 * finding of that kind). A kind repeats in the month when two of its occasions are `days` apart or less and the later
 * one falls in the month. → { forRepo, inMonth, kinds, repeats: [{ kind, first: { pr, day }, second: { pr, day } }] }
 */
export function findingRepeats(findings, { repo, from, to, days = 30 }) {
  const mine = findings.filter((f) => f.repo.toLowerCase() === String(repo).toLowerCase());
  const material = mine.filter((f) => f.severity === 'material');
  const inWin = (day) => dayStart(day) >= dayStart(localDay(from)) && dayStart(day) < to;
  const occ = new Map(); // kind → Map pr → earliest day
  for (const f of material) {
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
  return { forRepo: mine.length, inMonth: material.filter((f) => inWin(f.day)).length, kinds: occ.size, repeats };
}
