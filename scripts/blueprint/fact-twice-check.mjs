#!/usr/bin/env node
// fact-twice-check.mjs — "Owned fact written once": fail when hand-written text re-types a fact the Blueprint's
// fact files own (Blueprint & Roadmap, §3.5 test "Owned fact written once"; widens "each date written once").
//
// WHY. A fact typed in two places drifts: the data file gets re-dated, the copy in a chapter doesn't, and the
// reader can't tell which one is true. In the project this was learned on, the plan ended up written in six
// places. The cure is one home per fact (the fact files under docs/blueprint/) and a check that fails a change
// which types one of those facts again by hand. It is a plain text search, so it works before any page builder
// exists. That is why it is built first.
//
// WHAT IT OWNS (read from docs/blueprint/):
//   • dates: every full date (YYYY-MM-DD) anywhere in blueprint.yaml, decided.yaml, exit-tests.yaml, rows/*.yaml
//   • sentences: each objective's promise and each rule's text (decided.yaml), each competitor's one-liner
//     (blueprint.yaml)
//   • capability names (blueprint.yaml capabilities[].name), as a table cell: a re-typed capability-list row
// WHAT IT SCANS: the chapters named in blueprint.yaml (a file, or every .md under a folder), docs/blueprint/cards/
//   *.md, and any extra paths listed under `handwritten:`. Never the generated phone view or docs/blueprint/history/.
// WHAT FAILS: in that live text, (a) any date on or after the OLDEST date the data holds (a stale copy of a
//   moved date is the usual drift, so it need not equal a current date); dates may be ISO, "8 Nov 2026",
//   "Nov 8, 2026", or year-less "8 Nov" / "Sun 8 Nov" / "Nov 8" (the year taken as the one nearest the as-of
//   date; a year-less date needs a capitalised month and a day that is not a label's number, so "Product 2 may"
//   and "Phase 3 May" are not dates); (b) an owned sentence, ignoring case, spacing and *_`~ marks; (c) a table row with a cell that is
//   exactly a capability name.
// WHAT IT SKIPS, so honest text passes: the chapter banner line ("Chapter of the Blueprint…"); quotations (lines
//   starting with ">", and text inside "…" or “…”); frozen history (between <!-- frozen --> and <!-- /frozen -->);
//   dates older than the oldest date the data holds; dates that are part of a file name or path
//   (2026-10-28-report.md); placeholders like <YYYY-MM-DD>.
// NOT SKIPPED: a bare "generated" block (<!-- generated --> … <!-- /generated -->) inside a hand-written file. The page
//   builder fills only <!-- blueprint:<kind> --> blocks (below); a bare generated block is therefore hand-typed, so it
//   is reported and its facts are checked like any other text. Use a blueprint block or link to the Blueprint page.
// WARNS, NEVER FAILS, when a line in that text states a second overall goal ("The overall goal: …", "Goal: …") that is
//   not decided.yaml's goal (D-058), in that text or in the root README.md, AGENTS.md or CLAUDE.md: the goal has one home, and a chapter's own goal is how a Blueprint drifts from
//   the owner's words. A back-end chapter's goal for itself is fine once it says so without "overall".
// WARNS, NEVER FAILS, when a path under chapters: or handwritten: doesn't exist or holds no .md file, and when no file
//   was read at all. A check that scanned nothing must not look like one that found nothing.
// BLUEPRINT BLOCKS (D-060): a hand-written file may SHOW a fact through a <!-- blueprint:<kind> --> … <!-- /blueprint:<kind> -->
//   block (goal, objectives, not-doing, modules, roadmap) that render-blueprint.mjs fills from the fact files. FAILS
//   when a block's text differs from a fresh fill (a stale or hand-edited block), or a block is unknown or unclosed;
//   the lines inside a good block are skipped by every other test here. Blocks are read in the files below.
// A REWORDED COPY, judged by the section's shape, not its wording (D-060). Only where a second copy grows OUTSIDE the
//   Blueprint: the root README.md, AGENTS.md, CLAUDE.md, docs/build-manifest.md, docs/PROJECT-STATE.md and the spec
//   .bob/truth.json names (the Blueprint's own chapters and cards are held by the tests above instead): a heading, or a
//   bold label ending in a colon, whose last words name the goal or mission, objectives, modules, or the roadmap or
//   plan (lastWords and shapeOf below; "Goal of this script" and "Phase 2: Messaging" are not judged); a table keyed by
//   phase, milestone or stage with a status, progress, done or date column (the capability matrix and deviation tracker
//   pass); or a line opening with "Status as of". It passes when its section is a generated
//   block (with at most a short line beside it), or a pointer to the Blueprint page by the same test
//   status-twice-check.mjs uses (rules.mjs pointerProblem: at most 3 lines and 60 words, linking to
//   blueprint/BLUEPRINT.md), or carries <!-- fact-twice: ok <reason> --> as the first line under the heading (for a
//   bold label or table, the line above), for true history. Code blocks and frozen text are skipped. FAILS when the
//   project has .bob/truth.json (the Blueprint is its one truth); WARNS without it, or with --warn-shape.
// Needs rules.mjs and yaml-lite.mjs beside it (the date, placeholder, pointer and block rules live in rules.mjs, once),
// and ../lib/truth.mjs (the pointer links .bob/truth.json allows).
// LIMIT, said plainly: what is still not caught is the fact worded in ordinary paragraphs with no heading or label that
//   names it (a goal sentence in an intro paragraph, a plan in running prose under "Overview"), and a plan under a
//   heading that names it some other way ("What we build in March"); and any restated section in a file outside the
//   scope above (a domain spec, a design doc, an architecture contract: the Blueprint's chapters are read word for word
//   only). Status sections are status-twice-check.mjs's, not this check's. The review checks for the rest.
//
// Usage:  node scripts/blueprint/fact-twice-check.mjs [product-root] [--warn-shape]   (default: current folder)
// Exit:   0 = no owned fact typed twice · 1 = findings (each printed as path:line) · 2 = setup error

import fs from 'node:fs';
import path from 'node:path';
import { parseYaml, YamlLiteError } from './yaml-lite.mjs';
import { pointerLinks, readTruth, truthSpecFile } from '../lib/truth.mjs';
import { ISO, isPlaceholder, escapeNote, findBlocks, blockBody, BLOCK_ROOT_FILES, pointerProblem, wordCount, POINTER_MAX_LINES, POINTER_MAX_WORDS } from './rules.mjs';

const flags = { warnShape: false };
let rootArg = null;
for (const a of process.argv.slice(2)) {
  if (a === '--warn-shape') flags.warnShape = true;
  else if (a.startsWith('--')) { console.error(`fact-twice-check: unknown option ${a}`); process.exit(2); }
  else if (rootArg === null) rootArg = a;
  else { console.error(`fact-twice-check: unexpected argument ${a}`); process.exit(2); }
}
const root = path.resolve(rootArg || '.');
const bp = path.join(root, 'docs', 'blueprint');

function setupError(msg) {
  console.error(`fact-twice-check: ${msg}`);
  process.exit(2);
}

function load(rel, required) {
  const file = path.join(bp, rel);
  if (!fs.existsSync(file)) {
    if (required) setupError(`missing ${path.relative(root, file)} (copy it from Bob's templates/blueprint-roadmap/)`);
    return null;
  }
  try {
    return parseYaml(fs.readFileSync(file, 'utf8'), path.relative(root, file));
  } catch (e) {
    if (e instanceof YamlLiteError) setupError(e.message);
    throw e;
  }
}

const blueprint = load('blueprint.yaml', true) || {};
const decided = load('decided.yaml', true) || {};
const exitTests = load('exit-tests.yaml', false) || {};
const rowsDir = path.join(bp, 'rows');
const rows = fs.existsSync(rowsDir)
  ? fs.readdirSync(rowsDir).filter((n) => n.endsWith('.yaml')).sort().map((n) => load(path.join('rows', n), true))
  : [];

// ── the owned facts ──────────────────────────────────────────────────────────────────────────────────────────
const dates = [];
(function walk(v) {
  if (typeof v === 'string') {
    if (ISO.test(v.trim())) dates.push(v.trim());
  } else if (Array.isArray(v)) v.forEach(walk);
  else if (v && typeof v === 'object') Object.values(v).forEach(walk);
})([blueprint, decided, exitTests, rows]);
dates.sort();
const oldest = dates[0] || null;
const asOf = (typeof blueprint.as_of === 'string' && ISO.test(blueprint.as_of) && blueprint.as_of) || dates[dates.length - 1] || null;

// Filled in: real text, neither empty nor still the template's placeholder.
const filled = (s) => typeof s === 'string' && s.trim() !== '' && !isPlaceholder(s);
const norm = (s) => s.toLowerCase().replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
const normOwned = (s) => norm(s).replace(/[.;:!?]+$/, '');
const list = (v) => (Array.isArray(v) ? v : []);

const sentences = [];
for (const o of list(decided.objectives)) if (filled(o?.promise)) sentences.push({ kind: `objective ${o.id}'s promise`, text: o.promise });
for (const r of list(decided.rules)) if (filled(r?.text)) sentences.push({ kind: `rule ${r.id}`, text: r.text });
for (const k of list(blueprint.competitors)) if (filled(k?.one_liner)) sentences.push({ kind: `competitor ${k.id}'s one-liner`, text: k.one_liner });
const owned = sentences.map((s) => ({ ...s, n: normOwned(s.text) })).filter((s) => s.n.length >= 20);

// A line that states an overall goal (D-058), and the goal it must be if it does.
const GOAL_LINE = /\b(?:overall|top[- ]level|product(?:'s)?|main|primary|north[- ]star|ultimate)\s+goal\b|^[\W_]*(?:the\s+)?goal\s*(?:[:—]|\s-\s)/i;
const goalN = filled(decided.goal) ? normOwned(decided.goal) : null;
const goalNotes = [];
const GOAL_NOTE = "states an overall goal that is not decided.yaml's goal; the goal has one home (docs/blueprint/decided.yaml, cited to the owner's words), so link to it, or say whose goal this is (a module's own goal is not \"overall\")";
const checkGoalLine = (raw, at) => {
  if (goalN && GOAL_LINE.test(raw.trim().replace(/^[#\s\-*>|]+/, '')) && !norm(raw).includes(goalN)) goalNotes.push(`${at}: ${GOAL_NOTE}`);
};

const capNames = list(blueprint.capabilities)
  .filter((c) => filled(c?.name) && norm(c.name).length >= 4)
  .map((c) => ({ id: c.id, n: normOwned(c.name) }));

// ── the files to scan ────────────────────────────────────────────────────────────────────────────────────────
const targets = new Set();
const unread = []; // listed paths that gave the check nothing to read, so the result says so
const skipDirs = [path.join(bp, 'history')];
const generated = path.join(bp, 'BLUEPRINT.md');
// → how many .md files the path holds for the check to read, or null when it doesn't exist
function addPath(rel) {
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(root + path.sep)) setupError(`path outside the product: ${rel}`);
  if (!fs.existsSync(abs)) return null;
  if (fs.statSync(abs).isDirectory()) {
    return fs.readdirSync(abs).sort().reduce((n, name) => n + (addPath(path.join(rel, name)) ?? 0), 0);
  }
  if (!abs.endsWith('.md') || abs === generated || skipDirs.some((d) => abs.startsWith(d + path.sep))) return 0;
  targets.add(abs);
  return 1;
}
function addListed(rel, field) {
  const n = addPath(rel);
  if (!n) unread.push(`${rel} (${field}: ${n === null ? 'not found' : 'no .md file to read'})`);
}
for (const c of list(blueprint.chapters)) if (c && typeof c.path === 'string') addListed(c.path, 'chapters');
addPath(path.join('docs', 'blueprint', 'cards'));
for (const h of list(blueprint.handwritten)) if (typeof h === 'string') addListed(h, 'handwritten');

// ── dates written in prose ───────────────────────────────────────────────────────────────────────────────────
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// A month's short or full name only, never a longer word that starts like one ("6 Decision", "3 Marches").
const MONRE = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?![a-z])\\.?';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
function nearestYear(m, d) {
  if (!asOf) return null;
  const ay = Number(asOf.slice(0, 4));
  const ref = Date.parse(asOf);
  let best = null;
  for (const y of [ay - 1, ay, ay + 1]) {
    const t = Date.parse(ymd(y, m, d));
    if (best === null || Math.abs(t - ref) < Math.abs(best.t - ref)) best = { y, t };
  }
  return best.y;
}
// A year-less date ("8 Nov", "Nov 8") is easy to misread in prose, so it counts only when it reads as a date: the month
// is capitalised, so these two patterns match case-sensitively (the word "may" in "Product 2 may ship" is a verb, not a month), and the number is not a label's own
// number ("Product 2 May", "Phase 3 Mar"). A date with its year is a date in any case.
const LABEL_NUMBER = /\b(?:product|phase|step|part|version|v|chapter|stage|option|tier|level|round|module|section|item|rule|sprint|wave|batch|figure|appendix)\s*$/i;
const DATE_PATTERNS = [
  // ISO, not part of a file name or path: 2026-11-08 but not 2026-11-08-notes.md or /2026-11-08/
  { re: /(?<![\w/.-])(\d{4})-(\d{2})-(\d{2})(?![\w/-]|\.\w)/g, get: (m) => [m[1], m[2], m[3]] },
  { re: new RegExp(`\\b(\\d{1,2})\\s+${MONRE}\\s+(\\d{4})\\b`, 'gi'), get: (m) => [m[3], MON[m[2].slice(0, 3).toLowerCase()], m[1]] },
  { re: new RegExp(`\\b${MONRE}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'gi'), get: (m) => [m[3], MON[m[1].slice(0, 3).toLowerCase()], m[2]] },
  { re: new RegExp(`\\b(\\d{1,2})\\s+${MONRE}(?!\\s+\\d{4})\\b`, 'g'), get: (m) => [null, MON[m[2].slice(0, 3).toLowerCase()], m[1]], dayFirst: true },
  { re: new RegExp(`\\b${MONRE}\\s+(\\d{1,2})(?!\\d|,?\\s+\\d{4})\\b`, 'g'), get: (m) => [null, MON[m[1].slice(0, 3).toLowerCase()], m[2]] },
];
function datesIn(text) {
  const found = [];
  const taken = [];
  for (const { re, get, dayFirst } of DATE_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const s = m.index, e = s + m[0].length;
      if (taken.some(([a, b]) => s < b && e > a)) continue;
      if (dayFirst && LABEL_NUMBER.test(text.slice(0, s))) continue; // "Product 2 May": the number belongs to the label
      let [y, mo, d] = get(m);
      mo = Number(mo); d = Number(d);
      if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) continue;
      y = y === null ? nearestYear(mo, d) : Number(y);
      if (y === null) continue;
      taken.push([s, e]);
      found.push({ shown: m[0], iso: ymd(y, mo, d) });
    }
  }
  return found;
}

// ── generated blocks and section shapes (D-060) ──────────────────────────────────────────────────────────────
// Blocks are read in every file the page builder fills: the chapters, cards and handwritten files above, and the root
// README, AGENTS and CLAUDE files and the two status files older Bob projects keep (rules.mjs BLOCK_ROOT_FILES).
// Restated sections are read only where a second copy grows OUTSIDE the Blueprint: those root and status files, and
// the spec .bob/truth.json names. The Blueprint's own chapters and cards are part of it, held by the word-for-word and
// stale-block tests instead.
const facts = { decided, blueprint, rows };
const rootFiles = [];
for (const rel of BLOCK_ROOT_FILES) {
  const abs = path.join(root, rel);
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) rootFiles.push(abs);
}
const truthRead = readTruth(root);
const specFile = truthSpecFile(root, truthRead); // the same resolver render-blueprint.mjs fills it through
const blockTargets = new Set([...targets, ...rootFiles, ...(specFile ? [specFile] : [])]);
const shapeTargets = new Set([...rootFiles, ...(specFile ? [specFile] : [])]);
const blockLines = new Map(); // file → Set of 0-based line numbers inside a well-formed block, markers included
const blockFindings = [];
for (const file of [...blockTargets].sort()) {
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  const { blocks, problems } = findBlocks(text);
  const inside = new Set();
  for (const b of blocks) {
    for (let i = b.open; i <= b.close; i++) inside.add(i);
    if (b.body !== blockBody(b.kind, facts)) {
      blockFindings.push(`${rel}:${b.open + 1}: the blueprint:${b.kind} block differs from a fresh fill of the fact files; edit docs/blueprint/ (never the block) and run render-blueprint.mjs to refill it`);
    }
  }
  for (const p of problems) blockFindings.push(`${rel}:${p.line}: ${p.why}`);
  blockLines.set(file, inside);
}

// A heading or bold label that states one of the Blueprint's facts, read by its LAST words, so lead words never matter
// ("Development roadmap", "Implementation plan", "Goals and objectives", "🚀 Roadmap"). The label is cut at a subtitle (a
// colon, a bracket, a dash, or a hyphen with a space before it), emoji, punctuation and numbering are dropped, and so are
// a trailing year, quarter or half ("Roadmap 2027"); then its last word, or last two, must be a plan or fact term. A
// hyphen inside a word keeps the word whole, so "Next-day delivery" and "Goal-setting" are not terms, and a label that
// ends elsewhere ("Goal of this script", "Business plan pricing") is a topic, not the fact.
// "Plan" counts only as the product's plan: a bare "Plan" or "The plan", or a roadmap-type phrase (project, build,
// release, delivery, implementation, development, product, launch or phase plan). Every other "<x> plan" (observability,
// rollback, test, migration) is a build note the protocol asks for. Status is not judged here: status-twice-check.mjs
// owns it, one check per concern.
const GOAL = 'the goal or mission';
const OBJ = 'an objectives list';
const MODS = 'a modules list';
const PLAN = 'a roadmap or phase plan';
const STATUS_AS_OF = { what: 'a "Status as of" header', re: /\bstatus\s+as\s+of\b/i };
const STATUS_AS_OF_LINE = /^\s*(?:(?:[-*+>]|\d+[.)])\s+)*(?:\*\*|__)?\s*(?:(?:current|project)\s+)?status\s+as\s+of\b/i;
const PLAN_KINDS = ['project', 'build', 'release', 'delivery', 'implementation', 'development', 'product', 'launch', 'phase'];
const LAST_TWO = {
  'next steps': PLAN, 'success metrics': OBJ, 'key results': OBJ, 'north star': GOAL, 'mission statement': GOAL,
  ...Object.fromEntries(PLAN_KINDS.flatMap((k) => [[`${k} plan`, PLAN], [`${k} plans`, PLAN]])),
};
const LAST_ONE = {
  goal: GOAL, goals: GOAL, mission: GOAL, objective: OBJ, objectives: OBJ, okr: OBJ, okrs: OBJ, modules: MODS,
  roadmap: PLAN, roadmaps: PLAN, milestone: PLAN, milestones: PLAN, timeline: PLAN,
  now: PLAN, next: PLAN, later: PLAN, phases: PLAN,
};
// A bare "Plan" or "The plan" is the product's plan; "plan" after any other word is matched only through LAST_TWO.
const BARE_PLAN = (w) => (w.length === 1 && /^plans?$/.test(w[0])) || (w.length === 2 && w[0] === 'the' && /^plans?$/.test(w[1]));
// A plan's own slot as a subsection title: a quarter or half ("Q1 2027", "H2 2027") or a month and year ("March 2027").
const PERIOD = /^(?:q[1-4]|h[12]|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{4}$/i;
const DROP_LAST = /^(?:\d{4}(?:-\d{2,4})?|q[1-4]|h[12])$/;
// → the label's last words, as read for a term: [] when nothing is left.
function lastWords(label) {
  const head = String(label).replace(/[*_`~]/g, ' ').split(/\s*[:(—–]|\s+-(?:\s|$)/)[0].trim();
  if (PERIOD.test(head)) return ['__period__'];
  const words = head.toLowerCase().replace(/[^a-z0-9'’\s-]+/g, ' ').replace(/(^|\s)-+|-+(\s|$)/g, ' ').split(/\s+/).filter(Boolean);
  while (words.length && DROP_LAST.test(words[words.length - 1])) words.pop();
  return words;
}
const shapeOf = (label) => {
  if (STATUS_AS_OF.re.test(String(label).replace(/[*_`]/g, ''))) return STATUS_AS_OF;
  const w = lastWords(label);
  if (w[0] === '__period__') return { what: PLAN };
  if (BARE_PLAN(w)) return { what: PLAN };
  const what = LAST_TWO[w.slice(-2).join(' ')] ?? LAST_ONE[w[w.length - 1]];
  return what ? { what } : null;
};
// The one neutral grouping heading: "Phases" over per-phase build-note sections ("### Phase 1: Foundations"). It is judged
// by its own text only, so with none it states nothing, and each subsection is judged on its own heading. Every other
// shape is judged over its whole section, subsections included: "## Roadmap" over "### Now" / "### Next" is the plan.
const isNeutralGroup = (label) => { const w = lastWords(label); return w[w.length - 1] === 'phases'; };
// A phase table is status only when it is keyed by phase (its first column, after an optional #, is the phase,
// milestone or stage) AND a column says where each stands. The capability matrix (keyed by capability) and the
// deviation tracker (phase, deviations found, fixed, trend) are build notes and pass.
const KEY_COL = /^(phase|milestone|stage)s?$/;
const STATUS_COL = /^(status|state|progress|done|complete(?:d)?|completion|date|dates|due|eta|target date|finished|shipped|merged)$/;
function phaseStatusTable(header) {
  const cells = header.split('|').map((c) => c.replace(/[*_`]/g, '').trim().toLowerCase()).filter(Boolean);
  const key = cells[0] === '#' ? cells[1] : cells[0];
  return !!key && KEY_COL.test(key) && cells.some((c) => STATUS_COL.test(c));
}
// The pointers status-twice-check.mjs accepts: also a link to .bob/truth.json or the page it names (truth.mjs pointerLinks).
const LINKS = pointerLinks(root, truthRead);
// The start of a bold label that ends in a colon, the next section a paragraph label runs up to.
const LABEL_START = /^\s*(\*\*|__)[^*_\n]+?(?::\1|\1:)/;
const OPT_OUT = /^<!--\s*fact-twice:\s*ok\b\s*(.*?)\s*-->$/i;
const HEAD = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s/;

// → [{ line, label, what, why }] for each section in the text that states a Blueprint fact and is neither a generated
// block, a pointer to the Blueprint (the same test status-twice-check.mjs uses) nor opted out.
function shapeFindings(text, inside) {
  const lines = text.split(/\r?\n/);
  const kind = [];
  let fence = null, frozen = false;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) { if (fence === null) fence = f[1][0]; else if (f[1][0] === fence) fence = null; kind.push('code'); continue; }
    if (fence !== null) { kind.push('code'); continue; }
    if (/<!--\s*frozen\s*-->/i.test(line)) frozen = true;
    if (/<!--\s*\/frozen\s*-->/i.test(line)) { frozen = false; kind.push('frozen'); continue; }
    kind.push(frozen ? 'frozen' : inside.has(i) ? 'block' : 'live');
  }
  // Judge a section's body: the lines that are not inside a generated block, trimmed and non-empty.
  const judge = (from, to, optLine) => {
    const opt = optLine !== null ? OPT_OUT.exec(optLine) : null;
    if (opt) return opt[1] ? null : 'its fact-twice opt-out gives no reason; write one after "ok"';
    let hasBlock = false;
    const body = [];
    for (let j = from; j < to; j++) {
      if (kind[j] === 'block') { hasBlock = true; continue; }
      const t = lines[j].trim();
      if (t && !(j === from && OPT_OUT.test(t))) body.push(t);
    }
    if (hasBlock && body.length <= POINTER_MAX_LINES && wordCount(body) <= POINTER_MAX_WORDS) return null;
    return pointerProblem(body, LINKS);
  };
  const found = [];
  const covered = []; // [start, end) of sections already judged, so a label inside one is not reported twice
  const heads = [];
  lines.forEach((raw, i) => { const h = kind[i] === 'live' && HEAD.exec(raw); if (h) heads.push({ i, level: h[1].length, text: h[2] }); });
  heads.forEach((h, k) => {
    if (covered.some(([a, b]) => h.i > a && h.i < b)) return;
    const sh = shapeOf(h.text);
    if (!sh) return;
    const next = heads.slice(k + 1).find((n) => n.level <= h.level);
    const end = next ? next.i : lines.length;
    let first = h.i + 1;
    while (first < end && !lines[first].trim()) first++;
    const optLine = first < end && OPT_OUT.test(lines[first].trim()) ? lines[first].trim() : null;
    // An opt-out covers the whole section, subsections included (true history). A neutral grouping heading ("Phases") is
    // judged by its own text, up to its first subheading; with none it states nothing, and each subsection is judged
    // alone. Every other shape is judged over its whole section (isNeutralGroup).
    const sub = heads.slice(k + 1).find((n) => n.i < end && n.level > h.level);
    const neutral = isNeutralGroup(h.text);
    const own = optLine || !sub || !neutral ? end : sub.i;
    if (!optLine && sub && !lines.slice(h.i + 1, own).some((l) => l.trim())) return;
    covered.push([h.i, own]);
    const why = judge(h.i + 1, own, optLine);
    if (why) found.push({ line: h.i + 1, label: h.text, what: sh.what, why });
  });
  lines.forEach((raw, i) => {
    if (kind[i] !== 'live' || HEAD.test(raw) || covered.some(([a, b]) => i > a && i < b)) return;
    const above = i > 0 ? lines[i - 1].trim() : '';
    const optLine = OPT_OUT.test(above) ? above : null;
    // A paragraph's first line (after a blank line, a heading or an opt-out) or a list item, opening with a bold label
    // that ends in a colon (**Goal:** or **Goal**:); a bold word in running text ("**Success metrics** (one north-star
    // metric...)") names a topic, not a section that states the fact.
    const bm = (!above || optLine || HEAD.test(lines[i - 1]) || LIST.test(raw)) && /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(\*\*|__)(.+?)\1(:?)/.exec(raw);
    const b = bm && (bm[3] || /:\s*$/.test(bm[2])) ? [bm[0], bm[1], bm[2].replace(/:\s*$/, '')] : null;
    // A table whose header names a phase or milestone column: a phase table.
    const table = /^\s*\|/.test(raw) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])
      && !/^\s*\|/.test(above) && phaseStatusTable(raw);
    // "Status as of" opening the line (after list, quote or bold marks), never mid-sentence; in a heading or a label it is
    // read through shapeOf.
    const statusAsOf = STATUS_AS_OF_LINE.test(raw);
    if (!b && !table && !statusAsOf) return;
    // "Phases" is the neutral grouping word: as a label ("**S-complexity phases:** ~1 session") it names no plan.
    const sh = b && !isNeutralGroup(b[2]) ? shapeOf(b[2]) : null;
    if (b && !sh && !table && !statusAsOf) return;
    let end = i + 1;
    // A bold label in a list item ends at the next item. A bold label opening a paragraph runs to the next heading or the
    // next bold label, blank lines included, so a label, a blank line, then a pointer or a generated block is judged as
    // one section. A table or a "Status as of" line is its own paragraph.
    const inList = LIST.test(raw);
    // A label with text of its own after the colon ("**Roadmap:** see the Blueprint") is a one-line paragraph: it ends at
    // the first blank line. Only a bare label ("**Roadmap:**" alone) takes what follows, up to the next heading or label.
    const ownText = b && raw.slice(raw.indexOf(b[1], raw.indexOf(b[1]) + b[1].length) + b[1].length).replace(/^\s*:?\s*/, '').trim() !== '';
    while (end < lines.length && lines[end].trim() && !HEAD.test(lines[end]) && !(b && inList && LIST.test(lines[end]) && !table)) end++;
    if (b && !inList && !table) {
      // A paragraph label's section is its own paragraph, then what continues it, even after a blank line: for a bare
      // label ("**Goal:**" alone) the next paragraph, whatever it is; then any list, table or generated block that
      // follows. It stops at a heading, another label, or an ordinary paragraph after that.
      const nextLine = (j) => { while (j < lines.length && !lines[j].trim()) j++; return j; };
      const runFrom = (j) => {
        if (kind[j] === 'block') { while (j < lines.length && kind[j] === 'block') j++; return j; }
        while (j < lines.length && lines[j].trim() && !HEAD.test(lines[j])) j++;
        return j;
      };
      const stops = (j) => j >= lines.length || HEAD.test(lines[j]) || LABEL_START.test(lines[j]);
      if (!ownText) { const k = nextLine(end); if (!stops(k)) end = runFrom(k); }
      for (let k = nextLine(end); !stops(k) && (kind[k] === 'block' || LIST.test(lines[k]) || /^\s*\|/.test(lines[k])); k = nextLine(end)) end = runFrom(k);
    }
    const why = judge(i, end, optLine);
    covered.push([i - 1, end]);
    const what = table ? 'a roadmap or phase table' : sh ? sh.what : STATUS_AS_OF.what;
    const label = table ? raw.trim() : b ? b[2] : raw.trim();
    if (why) found.push({ line: i + 1, label: label.length > 80 ? `${label.slice(0, 77).trimEnd()}...` : label, what, why });
  });
  return found.sort((a, b) => a.line - b.line);
}

const shapes = [];
for (const file of [...shapeTargets].sort()) {
  const rel = path.relative(root, file);
  for (const f of shapeFindings(fs.readFileSync(file, 'utf8'), blockLines.get(file))) shapes.push({ rel, ...f });
}
// Strict where the project has said the Blueprint is its one truth (.bob/truth.json); a warning elsewhere, so a project
// that just took this check is shown its copies before it is blocked by them. --warn-shape keeps it a warning.
const truthFile = path.join(root, '.bob', 'truth.json');
const strictShape = fs.existsSync(truthFile) && !flags.warnShape;

// ── the scan ─────────────────────────────────────────────────────────────────────────────────────────────────
const findings = [...blockFindings];
for (const file of [...targets].sort()) {
  const rel = path.relative(root, file);
  const inside = blockLines.get(file) || new Set();
  let frozen = false;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((raw, i) => {
    if (inside.has(i)) return;                              // a generated block: judged above against a fresh fill
    const line = raw.trim();
    if (/<!--\s*frozen\s*-->/i.test(line)) { frozen = true; return; }
    if (/<!--\s*\/frozen\s*-->/i.test(line)) { frozen = false; return; }
    if (/<!--\s*generated\s*-->/i.test(line)) {
      findings.push(`${rel}:${i + 1}: a "generated" block in a hand-written file — nothing fills it, so it is hand-typed; use a <!-- blueprint:<kind> --> block, or link to the Blueprint page instead`);
      return;
    }
    if (/<!--\s*\/generated\s*-->/i.test(line)) return;
    if (frozen) return;
    if (line.startsWith('>')) return;                       // quotation
    if (/chapter of the blueprint/i.test(line)) return;     // the chapter banner
    const live = raw
      .replace(/https?:\/\/\S+/g, ' ')                     // web links
      .replace(/\]\([^)]*\)/g, '] ')                       // markdown link targets
      .replace(/<[^>\n]*>/g, (t) => (/^<[A-Za-z!/]/.test(t) ? ' ' : t)) // html tags and <placeholders>
      .replace(/“[^”]*”|"[^"\n]*"/g, ' ');                 // inline quotations
    const at = `${rel}:${i + 1}`;
    if (oldest) {
      for (const d of datesIn(live)) {
        if (d.iso >= oldest) findings.push(`${at}: date "${d.shown}" (${d.iso}) — dates live in docs/blueprint/ (the fact files); link to the milestone or row instead of re-typing its date`);
      }
    }
    const n = norm(live);
    checkGoalLine(raw, at);
    for (const s of owned) {
      if (n.includes(s.n)) findings.push(`${at}: ${s.kind} re-typed — "${s.text}" lives in docs/blueprint/; link to it instead`);
    }
    if (line.startsWith('|')) {
      const cells = line.split('|').map((c) => normOwned(c)).filter(Boolean);
      for (const c of capNames) {
        if (cells.includes(c.n)) findings.push(`${at}: capability ${c.id} re-typed as a table row — the capability index is generated from docs/blueprint/blueprint.yaml`);
      }
    }
  });
}

const notes = [];
if (unread.length) notes.push(`${unread.length} path(s) listed in docs/blueprint/blueprint.yaml gave nothing to check: ${unread.join(', ')}. Point each at a real .md file or a folder of them, or remove it.`);
if (targets.size === 0) notes.push('no hand-written file was read, so this check proves nothing yet. List the project\'s real documents under chapters or handwritten in docs/blueprint/blueprint.yaml.');
for (const note of notes) {
  console.log(`fact-twice-check: warning (does not block) — ${note}`);
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning title=Blueprint documents not checked::${escapeNote(note)}`);
}
// The status pages the status-twice check reads at the root are read for a second overall goal too (only that).
for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md']) {
  const file = path.join(root, name);
  if (targets.has(file) || !fs.existsSync(file)) continue;
  const inside = blockLines.get(file) || new Set();
  let frozenS = false;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((raw, i) => {
    if (inside.has(i)) return;
    const line = raw.trim();
    if (/<!--\s*frozen\s*-->/i.test(line)) { frozenS = true; return; }
    if (/<!--\s*\/frozen\s*-->/i.test(line)) { frozenS = false; return; }
    if (frozenS || line.startsWith('>')) return;
    checkGoalLine(raw, `${name}:${i + 1}`);
  });
}
for (const g of goalNotes) {
  console.log(`fact-twice-check: warning (does not block) — ${g}`);
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning title=A second overall goal::${escapeNote(g)}`);
}
const shapeMsg = (s) => `${s.rel}:${s.line}: "${s.label}" states ${s.what} outside the Blueprint (${s.why}). Show it with a <!-- blueprint:<kind> --> block the page builder fills, or leave a pointer (at most ${POINTER_MAX_LINES} lines and ${POINTER_MAX_WORDS} words) linking to docs/blueprint/BLUEPRINT.md; for true history, put <!-- fact-twice: ok <reason> --> right under the heading (for a bold label or table, on the line above).`;
if (shapes.length && !strictShape) {
  const why = fs.existsSync(truthFile) ? '--warn-shape' : 'no .bob/truth.json yet, so this warns; it fails once the project has one';
  console.log(`fact-twice-check: warning (does not block; ${why}) — ${shapes.length} section(s) restate a Blueprint fact:`);
  for (const s of shapes) {
    console.log(`  ${shapeMsg(s)}`);
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning title=A Blueprint fact restated::${escapeNote(shapeMsg(s))}`);
  }
}
if (strictShape) for (const s of shapes) findings.push(shapeMsg(s));
if (findings.length) {
  console.log(`fact-twice-check: ${findings.length} owned fact(s) typed twice in ${blockTargets.size} hand-written file(s):`);
  for (const f of findings) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`fact-twice-check: no owned fact typed twice (${targets.size} hand-written file(s); ${dates.length} owned date(s) from ${oldest ?? '—'}; ${owned.length} owned sentence(s); ${capNames.length} capability name(s); ${shapeTargets.size} file(s) read for restated sections${strictShape ? ', strict' : ''})`);
