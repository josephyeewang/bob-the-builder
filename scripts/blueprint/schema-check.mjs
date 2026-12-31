#!/usr/bin/env node
// schema-check.mjs — the Blueprint's fact files have the fields their template says, and nothing is half-read
// (Blueprint & Roadmap, the data shape: decided.yaml, exit-tests.yaml, blueprint.yaml, rows/<row-id>.yaml).
//
// WHY. Every other Blueprint check and the page builder read these files. If a row is missing its "done when", or
// a competitor its last-checked date, those checks quietly see nothing and pass. This check makes the shape itself
// fail loudly, so "nothing found" can only mean "nothing there".
//
// The shape lives once, in SCHEMA below; templates/blueprint-roadmap/ is a filled-in copy of it with placeholders.
//
// Usage:  node scripts/blueprint/schema-check.mjs [product-root]
// Exit:   0 = every file has its shape · 1 = findings · 2 = setup error (a file missing or unreadable)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml, YamlLiteError } from './yaml-lite.mjs';
import { ISO, NO_DATE, OBJECTIVE_KINDS, OPEN_STATUS, SERVES_WORDS, SIZE_WEIGHT, VALUE, afterOf, filesOf, goalSourceOf, isDay, isEngineering, isFilledItem, isPlaceholder, isSideQuest, mustServe, numbersCheckFindings, ownerLinesHoldingGoal, sectionOf, servesOf, strictGoal } from './rules.mjs';

// field: 'r' required (may not be empty) · 'o' optional (key may be absent or empty) · 'k' key required, may be empty
// a nested object describes each item of a list; map({...}) describes a nested map (the key is required);
// optional({...}) describes a list whose key may be absent; optional(map({...})) a nested map whose key may be absent.
const IS_MAP = Symbol('map');
const IS_OPTIONAL = Symbol('optional');
const map = (shape) => ({ ...shape, [IS_MAP]: true });
const optional = (shape) => ({ ...shape, [IS_OPTIONAL]: true });
export const SCHEMA = {
  'decided.yaml': {
    goal: 'r', for_whom: 'r',
    // Optional (D-058): where the owner said the goal, "path" or "path#anchor" in the project: the decision entry, or the
    // spec section, holding an owner's-words line whose quote holds the goal as whole sentences. strict_goal: true makes
    // a filled goal with no goal_source a failure, not a warning (the template ships it on).
    goal_source: 'o', strict_goal: 'o',
    // kind: outcome (the default) or engineering; at least one objective must be an outcome (D-058).
    objectives: { id: 'r', name: 'r', promise: 'r', target: 'r', measured_by: 'r', kind: 'o' },
    not_doing: { what: 'r', why: 'r', revisit_if: 'r' },
    rules: { id: 'r', name: 'r', text: 'r' },
    capabilities_adopted: 'k',
    // Optional: true makes an open row (planned or building) with no serves: a failure, not a warning (D-052).
    rows_must_serve: 'o',
    // Optional: the ladder, which wins when two objectives pull against each other (D-057). Its order is the
    // priority, highest first; each id is an objective id or safety, quality (what a row may serve). conflicts: the
    // conflicts already met and how each is settled.
    ladder: optional({ id: 'r', why: 'o' }),
    conflicts: optional({ between: 'r', wins: 'r', how: 'r' }),
  },
  'exit-tests.yaml': {
    exit_tests: { milestone: 'r', test: 'r', passes_when: 'r' },
  },
  'blueprint.yaml': {
    product: 'r',
    as_of: 'r',
    summary: map({ risk: 'r', read: 'r', waiting: 'o' }), // the judgment fields, written by the daily roadmap change; waiting: where the live "waiting on you" list is
    steps: { n: 'r', name: 'r', owner: 'r', supports: 'k' }, // the loop's steps (a pipeline product: its stages)
    chapters: { name: 'r', path: 'r' },
    milestones: { id: 'r', name: 'r', estimate: 'r', condition: 'o', slips: 'k' },
    modules: {
      id: 'r', name: 'r', plane: 'r', role: 'r',
      parts: { name: 'r', light: 'r', line: 'r' }, // the module's light is generated: the colour of its worst part
      stage: map({ usable_on: 'o', green_on: 'o', reads_from: 'k', done_test: 'o' }),
    },
    capabilities: { id: 'r', name: 'r', module: 'r', maturity: 'r', row: 'o' },
    // does / partly: capability IDs the competitor covers fully or in part; the deck's gap matrix reads them.
    competitors: { id: 'r', name: 'r', group: 'r', one_liner: 'r', last_checked: 'r', recheck_by: 'r', does: 'o', partly: 'o' },
    research: 'k',
    handwritten: 'o',
    // Optional (D-066): whether the product shows numbers people act on, and where its live re-check (audit lens L37)
    // saves its reports; the page's summary says whether that check exists, when it last ran and what it found.
    numbers_check: optional(map({ applies: 'r', why: 'o', reports: 'o' })),
  },
  // Optional: a project's scoping, drawn as sheets by render-deck.mjs. Checked only when the file is there.
  'scoping.yaml': {
    ask: 'r',
    journey: { n: 'r', name: 'r', you_do: 'o', leaves: 'o', stops_if: 'o' },
    build_from: { name: 'r', takes: 'r', license: 'r', lacks: 'o' },
    fixes: { what: 'r', kind: 'r', why: 'o' },
    mistakes: { what: 'r', source: 'r', harm: 'o', guard: 'r' },
    structure: { id: 'r', name: 'r', line: 'o', feeds: 'k' },
    questions: { id: 'r', question: 'r', pick: 'o', why: 'o' },
  },
  // value (1-5) and size (S, M, L) are optional: the page ranks the open rows by value for size and lists the rest
  // as "not yet sized". why: the reason a parked row is parked (required when status is parked). after: the row ids
  // this row waits on (a list; it is ready only when all are done). waiting_on_owner: what the owner must give.
  // files: the files (or folders, ending in /) the row's card may touch, a list (rules.mjs filesOf; next/ready.mjs).
  // serves: what the row is for, a list of objective ids from decided.yaml and/or safety, quality (rules.mjs servesOf).
  row: { id: 'r', what: 'r', module: 'r', milestone: 'k', capability: 'o', owner: 'r', date: 'o', trigger: 'o', done_when: 'r', value: 'o', size: 'o', evolution: 'o', serves: 'o', after: 'o', files: 'o', waiting_on_owner: 'o', status: 'r', why: 'o', receipts: 'k' },
};
const STATUS = new Set(['planned', 'building', 'done', 'not done', 'dropped', 'parked']);
// The date, placeholder, "no date", value and size rules live in rules.mjs (shared with the page builder and the
// as-of check).
const SIZES = new Set(Object.keys(SIZE_WEIGHT));
const DATE_FIELDS = new Set(['as_of', 'estimate', 'last_checked', 'recheck_by', 'date', 'usable_on', 'green_on']);
const LIGHT_WORDS = new Set(['green', 'amber', 'red']);

const empty = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

function checkShape(value, shape, where, out) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    out.push(`${where}: expected a map of fields`);
    return;
  }
  for (const [key, rule] of Object.entries(shape)) {
    const has = Object.prototype.hasOwnProperty.call(value, key);
    const v = value[key];
    if (typeof rule === 'object' && rule[IS_MAP]) {
      if (!has) { if (!rule[IS_OPTIONAL]) out.push(`${where}: missing "${key}" (a map of fields)`); continue; }
      checkShape(v, rule, `${where} ${key}`, out);
      continue;
    }
    if (typeof rule === 'object') {
      if (!has) { if (!rule[IS_OPTIONAL]) out.push(`${where}: missing "${key}" (a list)`); continue; }
      if (v === null) continue; // an empty list is allowed; required items are a product decision, not a shape one
      if (!Array.isArray(v)) { out.push(`${where}: "${key}" must be a list`); continue; }
      v.forEach((item, i) => checkShape(item, rule, `${where} ${key}[${i}]${item && item.id ? ` (${item.id})` : ''}`, out));
      continue;
    }
    if (rule === 'r' && (!has || empty(v))) out.push(`${where}: missing "${key}"`);
    if (rule === 'k' && !has) out.push(`${where}: missing "${key}" (may be empty, but the field must be there)`);
    if (has && DATE_FIELDS.has(key) && typeof v === 'string' && !isPlaceholder(v) && v.trim() && !ISO.test(v.trim())
      && !(key === 'estimate' && v.trim() === NO_DATE)) {
      out.push(`${where}: "${key}" must be a date written YYYY-MM-DD, not "${v}"`);
    }
    if (has && key === 'light' && typeof v === 'string' && !isPlaceholder(v) && !LIGHT_WORDS.has(v.trim())) {
      out.push(`${where}: light "${v}" is not one of green, amber, red`);
    }
  }
  for (const key of Object.keys(value)) {
    if (!(key in shape)) out.push(`${where}: unknown field "${key}" (add it to scripts/blueprint/schema-check.mjs first, so every reader knows it)`);
  }
}

// The scoping lists, and what is wrong with one item of one (render-deck.mjs leaves out an item with any problem).
// An item still all placeholders (rules.mjs isFilledItem) is not judged: the template's own items are skipped quietly.
export const SCOPING_LISTS = Object.keys(SCHEMA['scoping.yaml']).filter((k) => typeof SCHEMA['scoping.yaml'][k] === 'object');
export function scopingItemProblems(key, item) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return ['expected a map of fields'];
  if (!isFilledItem(item)) return [];
  const problems = [];
  checkShape(item, SCHEMA['scoping.yaml'][key], '', problems);
  if (key === 'fixes' && typeof item.kind === 'string' && item.kind.trim() && !['fix', 'add'].includes(item.kind.trim())) {
    problems.push(`kind "${item.kind}" is not fix or add`);
  }
  return problems.map((p) => p.replace(/^: /, ''));
}

function main() {
  const root = path.resolve(process.argv[2] || '.');
  const bp = path.join(root, 'docs', 'blueprint');
  const out = [];
  const read = (abs) => {
    const rel = path.relative(root, abs);
    if (!fs.existsSync(abs)) { console.error(`schema-check: missing ${rel}`); process.exit(2); }
    try { return parseYaml(fs.readFileSync(abs, 'utf8'), rel); } catch (e) {
      if (e instanceof YamlLiteError) { console.error(`schema-check: ${e.message}`); process.exit(2); }
      throw e;
    }
  };
  let decided = null;
  for (const name of ['decided.yaml', 'exit-tests.yaml', 'blueprint.yaml']) {
    const data = read(path.join(bp, name));
    if (name === 'decided.yaml') decided = data;
    checkShape(data, SCHEMA[name], `docs/blueprint/${name}`, out);
    if (name === 'blueprint.yaml' && data) out.push(...numbersCheckFindings(data.numbers_check, 'docs/blueprint/blueprint.yaml'));
    if (name === 'blueprint.yaml' && data && Array.isArray(data.milestones)) {
      data.milestones.forEach((ms, i) => {
        if (ms && typeof ms.estimate === 'string' && ms.estimate.trim() === NO_DATE && empty(ms.condition)) {
          out.push(`docs/blueprint/blueprint.yaml milestones[${i}]${ms.id ? ` (${ms.id})` : ''}: "estimate: none" needs a condition saying what would set the date`);
        }
      });
    }
    // A competitor's does / partly: lists of capability IDs this file defines (the deck's gap matrix reads them).
    if (name === 'blueprint.yaml' && data && Array.isArray(data.competitors)) {
      const caps = new Set((Array.isArray(data.capabilities) ? data.capabilities : []).map((c) => String(c?.id ?? '').trim()));
      data.competitors.forEach((c, i) => {
        for (const key of ['does', 'partly']) {
          if (!c || empty(c[key])) continue;
          const where = `docs/blueprint/blueprint.yaml competitors[${i}]${c.id ? ` (${c.id})` : ''}`;
          if (!Array.isArray(c[key])) { out.push(`${where}: "${key}" must be a list of capability IDs`); continue; }
          for (const id of c[key]) if (!caps.has(String(id).trim())) out.push(`${where}: "${key}" names "${id}", which is not a capability ID in this file`);
        }
      });
    }
  }
  const warnings = [];
  const scoping = path.join(bp, 'scoping.yaml');
  if (fs.existsSync(scoping)) {
    // Scoping is drawn only on the deck, so it never blocks the roadmap tools: only a malformed file fails (bad YAML,
    // or the wrong type at the top level). A list item with a problem is warned about, and the deck leaves it out.
    const data = read(scoping);
    const where = 'docs/blueprint/scoping.yaml';
    const shape = SCHEMA['scoping.yaml'];
    if (data === null || typeof data !== 'object' || Array.isArray(data)) out.push(`${where}: expected a map of fields`);
    else {
      for (const key of Object.keys(data)) if (!(key in shape)) out.push(`${where}: unknown field "${key}" (add it to scripts/blueprint/schema-check.mjs first, so every reader knows it)`);
      if (data.ask !== undefined && data.ask !== null && typeof data.ask !== 'string') out.push(`${where}: "ask" must be a line of text`);
      else if (empty(data.ask)) warnings.push(`${where}: missing "ask"; the deck draws no scoping sheets until it is filled in`);
      for (const key of SCOPING_LISTS) {
        const v = data[key];
        if (v === undefined || v === null) continue;
        if (!Array.isArray(v)) { out.push(`${where}: "${key}" must be a list`); continue; }
        v.forEach((item, i) => {
          for (const p of scopingItemProblems(key, item)) warnings.push(`${where} ${key}[${i}]: ${p}; the deck leaves this item out`);
        });
      }
    }
  }
  // What a row may serve: the objective ids decided.yaml defines, and the words for light safety and quality work.
  const servable = new Set([...(Array.isArray(decided?.objectives) ? decided.objectives : []).map((o) => String(o?.id ?? '').trim()).filter(Boolean), ...SERVES_WORDS]);
  const strict = mustServe(decided);
  if (decided && !empty(decided.rows_must_serve) && !['true', 'false'].includes(String(decided.rows_must_serve).trim())) {
    out.push(`docs/blueprint/decided.yaml: "rows_must_serve" must be true or false, not "${decided.rows_must_serve}"`);
  }
  // The ladder names only what a row may serve, each once: a misspelt or repeated rung would rank nothing.
  if (decided && Array.isArray(decided.ladder)) {
    const seen = new Set();
    decided.ladder.forEach((rung, i) => {
      const id = String(rung?.id ?? '').trim();
      if (!id) return; // the shape check already names a missing id
      const where = `docs/blueprint/decided.yaml ladder[${i}]`;
      if (!servable.has(id)) out.push(`${where}: "${id}" is not an objective id in decided.yaml or one of ${SERVES_WORDS.join(', ')}`);
      if (seen.has(id)) out.push(`${where}: "${id}" is on the ladder twice`);
      seen.add(id);
    });
  }
  goalChecks(root, decided, out, warnings);
  const rowsDir = path.join(bp, 'rows');
  const rowFiles = fs.existsSync(rowsDir) ? fs.readdirSync(rowsDir).filter((n) => n.endsWith('.yaml')).sort() : [];
  const rowIds = new Set(rowFiles.map((n) => n.slice(0, -'.yaml'.length)));
  const statusOf = new Map();
  for (const n of rowFiles) {
    const where = `docs/blueprint/rows/${n}`;
    const row = read(path.join(rowsDir, n));
    checkShape(row, SCHEMA.row, where, out);
    if (row && typeof row === 'object') statusOf.set(String(row.id), { where, row });
    if (row && typeof row.id === 'string' && `${row.id}.yaml` !== n) out.push(`${where}: its id "${row.id}" must match its file name`);
    if (row && typeof row.status === 'string' && !STATUS.has(row.status)) out.push(`${where}: status "${row.status}" is not one of ${[...STATUS].join(', ')}`);
    if (row && empty(row.date) && empty(row.trigger)) out.push(`${where}: needs a date or a named trigger`);
    if (row && !empty(row.value) && !isPlaceholder(row.value) && !VALUE.test(String(row.value).trim())) out.push(`${where}: value "${row.value}" is not a whole number from 1 to 5`);
    // evolution: true marks the row an EVOLVE change delivers (E1), so the hardening count reads only those rows.
    if (row && !empty(row.evolution) && !['true', 'false'].includes(String(row.evolution).trim())) out.push(`${where}: "evolution" must be true or false (EVOLVE E1 writes evolution: true on the row an evolution delivers)`);
    if (row && !empty(row.size) && !isPlaceholder(row.size) && !SIZES.has(String(row.size).trim())) out.push(`${where}: size "${row.size}" is not one of S, M, L`);
    // A done row carries the day it was done in "date" (D-059: the merge tick writes it; a hand tick must too). Without
    // it, the evolution count since the last hardening cannot be told, so it is warned about here.
    if (row && row.status === 'done' && !isDay(String(row.date ?? '').trim())) warnings.push(`${where}: a done row with no done date; set date: to the day it was done (YYYY-MM-DD), as the merge tick does`);
    if (row && row.status === 'parked' && (empty(row.why) || isPlaceholder(row.why))) out.push(`${where}: a parked row needs a "why" (the page shows "Parked: <why>")`);
    if (row && !empty(row.after) && !Array.isArray(row.after)) out.push(`${where}: "after" must be a list of row ids, like after: [R-M1-1]`);
    for (const id of afterOf(row)) {
      if (id === row.id) out.push(`${where}: "after" names the row itself`);
      else if (!rowIds.has(id)) out.push(`${where}: "after" names ${id}, which has no row file`);
    }
    if (row && !empty(row.files) && !Array.isArray(row.files)) out.push(`${where}: "files" must be a list of paths, like files: [src/page.mjs, docs/]`);
    for (const f of filesOf(row)) if (/[*?[\]{}]/.test(f)) out.push(`${where}: "files" lists the pattern "${f}"; list plain paths or folders (a folder covers what is inside it)`);
    if (row && !empty(row.waiting_on_owner) && typeof row.waiting_on_owner !== 'string') out.push(`${where}: "waiting_on_owner" must be a short text`);
    if (row && !empty(row.serves) && !Array.isArray(row.serves)) out.push(`${where}: "serves" must be a list, like serves: [O1, safety]`);
    for (const id of servesOf(row)) {
      if (!servable.has(id)) out.push(`${where}: "serves" names "${id}", which is not an objective id in decided.yaml or one of ${SERVES_WORDS.join(', ')}`);
    }
    // A side quest: open, and serves nothing. Warned about everywhere; a failure where decided.yaml asks for it.
    if (row && (empty(row.serves) || Array.isArray(row.serves)) && isSideQuest(row)) {
      const msg = `${where}: a ${row.status} row that serves no objective is a side quest; add serves: [<objective id>, or safety or quality], or get the owner's yes (the page lists it under "Side quests: need your yes")`;
      if (strict) out.push(`${msg} (decided.yaml sets rows_must_serve: true)`);
      else warnings.push(msg);
    }
  }
  // No placeholder goal once work is open (D-058): a real row planned or building, under a goal nobody has written,
  // is work for a goal the owner never stated.
  if (decided && isPlaceholder(decided.goal)) {
    const open = [...statusOf.values()].filter(({ row }) => OPEN_STATUS.includes(String(row.status ?? '').trim()) && typeof row.what === 'string' && !isPlaceholder(row.what));
    if (open.length) out.push(`docs/blueprint/decided.yaml: the goal is still the template's placeholder while ${open.length} row(s) are planned or building (${open.map(({ row }) => row.id).join(', ')}); write the goal in the owner's words, with goal_source naming where they said it`);
  }
  // A warning, not a finding: a row waiting on a row that will never be done is held until the owner decides.
  for (const { where, row } of statusOf.values()) {
    if (['done', 'dropped', 'not done'].includes(row.status)) continue;
    for (const id of afterOf(row)) {
      const st = statusOf.get(id)?.row.status;
      if (['dropped', 'parked', 'not done'].includes(st)) warnings.push(`${where}: "after" names ${id}, which is ${st}; the row waits forever until you decide (the page lists it under Waiting on you)`);
    }
  }
  for (const w of warnings) console.log(`schema-check: warning: ${w}`);
  if (out.length) {
    console.log(`schema-check: ${out.length} problem(s):`);
    for (const f of out) console.log(`  ${f}`);
    process.exit(1);
  }
  console.log(`schema-check: every fact file has its shape (3 files, ${rowFiles.length} row file(s))`);
}

// The goal stays the owner's (D-058). The goal cites where the owner said it (goal_source), and that place holds an
// owner's-words line whose quote holds the goal sentence (rules.mjs ownerLinesHoldingGoal, the one rule); objectives carry a kind, and at least one is an outcome, so the goal is never only how it is built.
function goalChecks(root, decided, out, warnings) {
  if (!decided || typeof decided !== 'object') return;
  const where = 'docs/blueprint/decided.yaml';
  if (!empty(decided.strict_goal) && !['true', 'false'].includes(String(decided.strict_goal).trim())) {
    out.push(`${where}: "strict_goal" must be true or false, not "${decided.strict_goal}"`);
  }
  const objectives = Array.isArray(decided.objectives) ? decided.objectives : [];
  objectives.forEach((o, i) => {
    if (o && !empty(o.kind) && !isPlaceholder(o.kind) && !OBJECTIVE_KINDS.includes(String(o.kind).trim())) {
      out.push(`${where} objectives[${i}]${o.id ? ` (${o.id})` : ''}: kind "${o.kind}" is not one of ${OBJECTIVE_KINDS.join(', ')}`);
    }
  });
  if (objectives.length && objectives.every(isEngineering)) {
    out.push(`${where}: every objective is kind: engineering; at least one must be an outcome, what the product achieves for the people it serves (engineering objectives show under "How we get there", never as the goal)`);
  }
  if (typeof decided.goal !== 'string' || !decided.goal.trim() || isPlaceholder(decided.goal)) return; // nothing to cite yet
  const src = goalSourceOf(decided);
  if (!src) {
    const msg = `${where}: the goal cites no source; add goal_source: "<path>#<anchor>" naming where the owner said it (the decision-log entry whose "Owner's words" line holds the goal, e.g. docs/decision-log.md#D-001, or a spec line that is itself an owner's-words quote), so the goal can't drift from them`;
    if (strictGoal(decided)) out.push(`${msg} (decided.yaml sets strict_goal: true)`);
    else warnings.push(msg);
    return;
  }
  // A goal_source that is written is checked always: a citation that does not hold the goal is worse than none.
  const abs = path.resolve(root, src.path);
  if (!src.path || !abs.startsWith(root + path.sep) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    out.push(`${where}: goal_source "${decided.goal_source}" names no file in the project`);
    return;
  }
  const section = sectionOf(fs.readFileSync(abs, 'utf8'), src.anchor);
  if (section === null) { out.push(`${where}: goal_source "${decided.goal_source}": ${src.path} has no heading "${src.anchor}"`); return; }
  if (!ownerLinesHoldingGoal(section, decided.goal).length) {
    out.push(`${where}: the goal is not in its source, ${decided.goal_source}: no owner's-words line there (Owner's words (date): "...") holds the goal sentence inside its quote marks`);
  }
}

// Compared as real paths: run through a linked folder (macOS temp folders are), the two differ otherwise, and the
// check would silently do nothing.
if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) main();
