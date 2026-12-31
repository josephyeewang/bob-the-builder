// numbers-check.mjs — what the Blueprint says about a product's live re-check of its shown numbers (D-066, roadmap
// row R-OR-08).
//
// WHY. Audit lens L37 describes a standing check a product runs for itself: it re-checks the numbers the product shows
// against their live source. Until now nothing told the owner whether a product has that check, when it last ran or
// what it found, so "described" could pass for "running". This reads what the product has saved and words one line
// for the Blueprint's summary. It runs no check itself: the check stays in the product, where its data and its
// access already are.
//
// WHAT IT READS.
//   • docs/blueprint/blueprint.yaml `numbers_check:` (optional): `applies: "yes"` when the product shows numbers
//     people act on, `"no"` with a `why:` when it does not; `reports:` is the folder its reports are saved in
//     (default audit-artifacts/, where L37 writes them).
//   • the newest L37 report in that folder, by the day in its name: L37-perpetual-data-fidelity-crawler-<day>.json
//     (the lens's "JSON sidecar"). Only what the report states is repeated; a count it leaves out is said to be
//     left out, never guessed. The report must be saved in the repo, or a rebuild elsewhere reads a different page.
//
// The line is the same for the same files and as-of day: no clock is read. "Overdue" is counted from the
// Blueprint's as-of day, not from today.

import fs from 'node:fs';
import path from 'node:path';
import { NUMBERS_OVERDUE_DAYS, numbersText as text, reportsDirOf } from './rules.mjs';

export const NUMBERS_LABEL = 'Live re-check of shown numbers';
const REPORT = /^L37-perpetual-data-fidelity-crawler-(\d{4}-\d{2}-\d{2})\.json$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const realDay = (s) => DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const dayNum = (s) => Math.round(Date.parse(`${s}T00:00:00Z`) / 86400000);
const sayDay = (s) => { const d = new Date(`${s}T00:00:00Z`); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The block's own rules (what "applies" may say, which folder is allowed) are in rules.mjs, which schema-check.mjs
// reads too.
// → { state, text }. state: undeclared | not-needed | none | unreadable | ran. text is plain words for the page; the
// page builder escapes it.
export function numbersCheck(root, blueprint) {
  const nc = blueprint?.numbers_check;
  if (nc === undefined || nc === null || typeof nc !== 'object' || Array.isArray(nc) || !['yes', 'no'].includes(text(nc.applies))) {
    return { state: 'undeclared', text: 'not declared yet. Say in blueprint.yaml (numbers_check) whether this product shows numbers people act on' };
  }
  if (text(nc.applies) === 'no') return { state: 'not-needed', text: `not needed: ${text(nc.why) || 'no reason written'}` };

  const dir = reportsDirOf(nc);
  const abs = dir === null ? null : path.join(root, dir);
  const names = abs && fs.existsSync(abs) && fs.statSync(abs).isDirectory()
    ? fs.readdirSync(abs).filter((n) => REPORT.test(n) && realDay(n.match(REPORT)[1])).sort()
    : [];
  if (!names.length) {
    return { state: 'none', text: `no run is known: no report saved in ${dir ?? 'the reports folder'}/ (audit lens L37 saves one per run)` };
  }
  const name = names[names.length - 1];
  const ranOn = name.match(REPORT)[1];
  let report;
  try { report = JSON.parse(fs.readFileSync(path.join(abs, name), 'utf8')); } catch { report = null; }
  if (report === null || typeof report !== 'object' || Array.isArray(report)) {
    return { state: 'unreadable', text: `the newest report, ${dir}/${name}, could not be read, so nothing is known about the last run` };
  }

  const asOf = text(blueprint.as_of);
  const age = realDay(asOf) ? dayNum(asOf) - dayNum(ranOn) : null;
  const overdue = age !== null && age > NUMBERS_OVERDUE_DAYS;
  const parts = [`last ran ${sayDay(ranOn)}${overdue ? ` (overdue: ${age} days before this page's as-of day; over ${NUMBERS_OVERDUE_DAYS} is overdue)` : ''}`];
  // Three answers, never two: yes, no, or the report does not say (a missing flag is not read as "no").
  const flag = report.executed_against_live_data;
  const live = flag === true;
  parts.push(live ? 'checked against the live source'
    : flag === false ? 'did NOT reach the live source, so nothing was re-checked'
      : 'whether it reached the live source: not stated in the report, so no re-check is shown');
  const defects = count(report.confirmed_defects);
  const tested = count(report.hypotheses_tested);
  const unverified = count(report.could_not_verify_live);
  const NOT_STATED = 'not stated in the report';
  parts.push(defects === null ? `confirmed defects: ${NOT_STATED}` : plural(defects, 'confirmed defect', 'confirmed defects'));
  parts.push(tested === null ? `checks run: ${NOT_STATED}` : `${plural(tested, 'check', 'checks')} run${flag === false ? ', none against the live source' : ''}`);
  // Zero unverified is the quiet case; a count left out is said, never read as zero.
  if (unverified === null) parts.push(`could not be verified live: ${NOT_STATED}`);
  else if (unverified > 0) parts.push(`${unverified} could not be verified live`);
  return { state: 'ran', text: parts.join(' · ') };
}
