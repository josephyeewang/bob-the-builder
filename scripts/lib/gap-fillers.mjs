// gap-fillers.mjs — the shared reader and writer for gap-fillers.yaml, the record behind the default watch.
//
// WHY. Bob exists to fill the gap between what an AI tool does unasked and what should be done. A gap filled today
// can become the tool's default tomorrow, and a rule nobody needs any more is weight every session carries. The
// record lists each Bob capability once, says which are gap fillers, and says how we would notice the gap closing.
// Three scripts share this file: scripts/gap-seed.mjs (adds rows), scripts/gap-record-check.mjs (keeps the record
// honest) and scripts/default-watch.mjs (proposes changes; it never edits a rule or an instruction file).
//
// The record is read with the Blueprint's strict YAML reader (scripts/blueprint/yaml-lite.mjs), so it must stay inside
// that reader's subset; write() below only produces that subset.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseYaml } from '../blueprint/yaml-lite.mjs';
import { readIndex, ruleBodies } from '../../orchestrate/native/measures/rule-tags.mjs';

export const FILE = 'gap-fillers.yaml';
export const KINDS = Object.freeze(['rule', 'principle', 'step', 'hook', 'script', 'lens-band', 'coordination']);
export const CLASSES = Object.freeze(['gap', 'owner-choice', 'plumbing']);
export const VERDICTS = Object.freeze(['keep', 'edit', 'merge', 'drop', 'none']);
export const STATUSES = Object.freeze(['active', 'retired']);
/** A judgement with no probe is re-read at least this often. */
export const MAX_RECHECK_DAYS = 90;
/** The order a row's fields are written in. Fields a person adds beyond these are kept, after them. */
export const FIELD_ORDER = Object.freeze(['id', 'kind', 'where', 'title', 'class', 'gap', 'default_signal', 'probe', 'judged_on',
  'recheck_by', 'checked', 'probe_results', 'last_verdict', 'backstop', 'status', 'retired', 'note']);
const CHECKED_ORDER = Object.freeze(['claude_code', 'model', 'codex', 'date']);

/**
 * Was this file started as a command? The started path is resolved through any link first, as Node resolves the
 * file it runs: compared unresolved, a script started through a linked path would do nothing and exit 0.
 */
export function isMain(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return metaUrl === pathToFileURL(realpathSync(argv1)).href; } catch { return false; }
}

export const emptyChecked = () => ({ claude_code: '', model: '', codex: '', date: '' });

/** A skeleton row: what the seed writes before a person judges it. */
export function skeleton({ id, kind, where, title, backstop = false, recheck_by = '' }) {
  return { id, kind, where, title, class: '', gap: '', default_signal: '', probe: 'none', judged_on: '', recheck_by,
    checked: emptyChecked(), last_verdict: 'none', backstop: backstop ? 'yes' : 'no', status: 'active' };
}

const str = (v) => (v === null || v === undefined ? '' : String(v));

/** The record, read. → { baseline, rows, header } (header: the comment lines above the data, kept on write). */
export function read(text, name = FILE) {
  const data = parseYaml(text, name) ?? {};
  const lines = String(text).split('\n');
  const first = lines.findIndex((l) => l.trim() !== '' && !l.startsWith('#'));
  const header = lines.slice(0, first === -1 ? lines.length : first).join('\n').trimEnd();
  const rows = Array.isArray(data.rows) ? data.rows.map(normalize) : [];
  const b = data.baseline && typeof data.baseline === 'object' ? data.baseline : {};
  return { header, baseline: { claude_code: str(b.claude_code), model: str(b.model), codex: str(b.codex), date: str(b.date) }, rows };
}

function normalize(row) {
  const out = {};
  for (const [k, v] of Object.entries(row ?? {})) {
    if (k === 'checked') {
      const c = v && typeof v === 'object' ? v : {};
      out.checked = Object.fromEntries(CHECKED_ORDER.map((f) => [f, str(c[f])]));
    } else if (Array.isArray(v)) out[k] = v.map((x) => (x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([a, b]) => [a, str(b)])) : str(x)));
    else if (v && typeof v === 'object') out[k] = Object.fromEntries(Object.entries(v).map(([a, b]) => [a, str(b)]));
    else out[k] = str(v);
  }
  return out;
}

export function load(root) {
  const file = join(root, FILE);
  if (!existsSync(file)) return { header: '', baseline: emptyChecked(), rows: [], missing: true };
  return read(readFileSync(file, 'utf8'), FILE);
}

// ── Writing ──────────────────────────────────────────────────────────────────────────────────────────────────────
const BARE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
function scalar(v) {
  const s = str(v);
  if (BARE.test(s) && !['null', 'true', 'false', 'yes', 'no'].includes(s.toLowerCase())) return s;
  if (s === 'yes' || s === 'no') return s;
  // Control characters other than a new line or a tab are outside the reader's subset; they are dropped.
  const clean = s.replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
  return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;
}

function emitMap(obj, indent, order) {
  const keys = [...order.filter((k) => k in obj), ...Object.keys(obj).filter((k) => !order.includes(k))];
  const pad = ' '.repeat(indent);
  const out = [];
  for (const k of keys) {
    const v = obj[k];
    if (Array.isArray(v)) {
      if (!v.length) { out.push(`${pad}${k}: []`); continue; }
      out.push(`${pad}${k}:`);
      for (const item of v) {
        if (item && typeof item === 'object') {
          const inner = emitMap(item, indent + 4, []);
          out.push(`${pad}  - ${inner[0].trimStart()}`, ...inner.slice(1));
        } else out.push(`${pad}  - ${scalar(item)}`);
      }
    } else if (v && typeof v === 'object') out.push(`${pad}${k}:`, ...emitMap(v, indent + 2, k === 'checked' ? CHECKED_ORDER : []));
    else out.push(`${pad}${k}: ${scalar(v)}`);
  }
  return out;
}

/** The record as text. Reading what this writes gives back the same rows (the tests hold it to that). */
export function write({ header = '', baseline = emptyChecked(), rows = [] }) {
  const out = [];
  if (header) out.push(header, '');
  out.push('baseline:', ...emitMap(baseline, 2, CHECKED_ORDER), '', 'rows:');
  for (const row of rows) {
    const lines = emitMap(row, 4, FIELD_ORDER);
    out.push(`  - ${lines[0].trimStart()}`, ...lines.slice(1), '');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

// ── Versions and dates ───────────────────────────────────────────────────────────────────────────────────────────
/** The first a.b.c in a tool's --version output ("2.1.358 (Claude Code)", "codex-cli 0.179.0"), or ''. */
export const versionIn = (text) => /\d+\.\d+\.\d+/.exec(str(text))?.[0] ?? '';
/**
 * <0 when a is older than b, 0 when equal, >0 when newer. A value that is not a version sorts as oldest.
 * Its own small copy on purpose: the other version comparers in this repo live in the parked engine
 * (orchestrate/modules/), which live scripts do not import from.
 */
export function compareVersions(a, b) {
  const p = (v) => (versionIn(v) || '0.0.0').split('.').map(Number);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
// The local calendar day: one definition, the weekly lessons job's.
export { localDay } from '../../orchestrate/native/lessons/config.mjs';
export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ── What a row points at ─────────────────────────────────────────────────────────────────────────────────────────
const rd = (root, p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return ''; } };

/** The core's rule index with each rule's title: Map(number → { title, tag }). The tags come from the shared reader. */
export function ruleIndex(root) {
  const core = rd(root, 'build-protocol-core.md');
  const tags = readIndex(core);
  const out = new Map();
  for (const l of core.split('\n')) {
    const m = l.match(/^\| (\d+) \|([^|]*)\|/);
    if (m && tags.has(Number(m[1]))) out.set(Number(m[1]), { title: plain(m[2]), tag: tags.get(Number(m[1])) });
  }
  return out;
}
export const ruleTexts = (root) => ruleBodies(rd(root, 'rules.md'));

/** Markdown emphasis and a trailing "(v2.27)" or full stop removed: a title a person can read in a list. */
export function plain(s) {
  return str(s).replace(/\*+|`/g, '').replace(/\s+/g, ' ').trim().replace(/\s*\(v[\d.]+\)\.?$/, '').replace(/[.:]$/, '');
}

/** Engineering Principles in the core: Map(number → title). */
export function principles(root) {
  const core = rd(root, 'build-protocol-core.md');
  const start = core.search(/^## ENGINEERING PRINCIPLES/m);
  const out = new Map();
  if (start === -1) return out;
  const section = core.slice(start).split(/^## /m)[1] ?? '';
  for (const m of section.matchAll(/^(\d+)\. \*\*(.+?)\*\*/gm)) out.set(Number(m[1]), plain(m[2].split(/(?<=[a-z)])\. /)[0]));
  return out;
}

/** The lens bands in audit-lenses/README.md: Map(number → name). */
export function lensBands(root) {
  const out = new Map();
  for (const m of rd(root, 'audit-lenses/README.md').matchAll(/^\| \*\*(\d+)\. ([^*|]+)\*\* \|/gm)) out.set(Number(m[1]), m[2].trim());
  return out;
}

/** Guard hooks in scripts/hooks/ (tests and the lib folder left out): file names, sorted. */
export function hookFiles(root, readdir) {
  let names = [];
  try { names = readdir(join(root, 'scripts', 'hooks')); } catch { return []; }
  return names.filter((n) => /\.(?:mjs|js|sh|py)$/.test(n) && !/\.test\.m?js$/.test(n)).sort();
}

/** Words that mark a line as being about what an AI tool itself can do. */
export const AI_TOOL = /Claude Code|Claude's|\bCodex\b|time-horizon|native tools/;

/** Decisions whose revisit line names an AI tool's capability: [{ id, title, trigger }]. */
export function decisionTriggers(root) {
  const out = [];
  const parts = rd(root, 'decision-log.md').split(/^### (D-\d+): (.*)$/m);
  for (let i = 1; i < parts.length; i += 3) {
    // The trigger is the line that holds the label, plus the indented bullets under it (some decisions list their
    // triggers one per bullet, with nothing on the label's own line).
    const lines = parts[i + 2].split('\n');
    const at = lines.findIndex((l) => /^(?:- )?\*\*(?:Revisit trigger|What would change it):\*\*/.test(l.trim()));
    if (at < 0) continue;
    const own = lines[at].trim().replace(/^(?:- )?\*\*[^*]+\*\*\s*/, '').trim();
    const under = [];
    for (let j = at + 1; j < lines.length && /^\s+\S/.test(lines[j]); j += 1) under.push(lines[j].trim().replace(/^[-*]\s+/, ''));
    const trigger = [own, ...under].filter(Boolean).join(' ');
    if (AI_TOOL.test(trigger)) out.push({ id: parts[i], title: plain(parts[i + 1]), trigger });
  }
  return out;
}
export const decisionIds = (root) => new Set([...rd(root, 'decision-log.md').matchAll(/^### (D-\d+):/gm)].map((m) => m[1]));

/** The Blueprint's not-doing notes: [{ what, revisit_if }] (docs/blueprint/decided.yaml). */
export function notDoing(root) {
  const text = rd(root, 'docs/blueprint/decided.yaml');
  if (!text) return [];
  let data;
  try { data = parseYaml(text, 'docs/blueprint/decided.yaml'); } catch { return []; }
  return (Array.isArray(data?.not_doing) ? data.not_doing : []).map((n) => ({ what: str(n?.what), revisit_if: str(n?.revisit_if) }));
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** "re-check by 20 Jan 2027" → "2027-01-20"; '' when the text names no such date. */
export function recheckDateIn(text) {
  const m = /re-?check by (\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/i.exec(str(text));
  const month = m && MONTHS[m[2].toLowerCase()];
  return month ? `${m[3]}-${String(month).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}` : '';
}
export const slug = (s) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
