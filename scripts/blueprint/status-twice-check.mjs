#!/usr/bin/env node
// status-twice-check.mjs — the Blueprint is the project's ONLY status home: warn when a hand-written document keeps
// its own status section ("Where we are", "Current status", "Next steps", "What's next", "Open items", "Current
// continuation") instead of pointing at the Blueprint page.
//
// WHY. A status section outside the Blueprint is a second copy of the plan. Work moves the Blueprint's fact files;
// nobody re-reads the copy in AGENTS.md or a handoff note, and the two start to disagree. The reader can't tell which
// one is true. The cure is the same as for a re-typed date (fact-twice-check.mjs): one home, and a pointer everywhere
// else. This check finds the copies by their headings.
//
// WHAT IT READS: AGENTS.md, CLAUDE.md and README.md at the product root; every .md file under docs/, except
//   docs/blueprint/ (the page builder's output and history); every path listed under `handwritten:` in
//   docs/blueprint/blueprint.yaml (a file, or every .md under a folder); and every path given with --also.
// WHAT IT LOOKS FOR: a heading (# to ######) whose text holds one of the phrases above, any case; and a paragraph or
//   list item that opens with one in bold (**Next steps:** ...). Headings inside ``` or ~~~ code blocks are examples,
//   not sections, and are skipped, as is frozen history (between <!-- frozen --> and <!-- /frozen -->). A label that
//   starts with the bare word "Status" (a heading, or **Status:** …) counts only when its text runs past a short
//   field (more than 12 words, or more than one sentence), so a decision record's "Status: accepted" passes. A
//   lead-in inside a status heading's own section is judged with that section, not again. Linked folders are not
//   followed.
// WHAT PASSES:
//   • a POINTER: the section's body (under a heading, the lines up to the next heading of the same or a higher level;
//     for a bold lead-in, its paragraph) has at most 3 non-empty lines and 60 words, and links to the Blueprint page
//     (its text holds "blueprint/BLUEPRINT.md");
//   • an ESCAPE: <!-- status-twice: ok <reason> --> as the first non-empty line under the heading (for a bold lead-in,
//     the line right above its paragraph), for a section that is not project status (a template's example, a how-to
//     that only uses the words). The reason is required.
// WITH .bob/truth.json (D-059): a pointer may also link to .bob/truth.json, or to the page truth.json names; and
//   docs/build-manifest.md is held strictly: a status section there FAILS (exit 1) even without --strict, because the
//   manifest keeps build notes only and its phase status lives on the Blueprint.
// WHAT IT REPORTS: every other such section, as path:line and its heading.
// ALSO WARNS (never fails, even with --strict) when a file it read links to docs/blueprint/BLUEPRINT.md and that page
//   does not exist: the pointer would be a broken link.
// WARNS BY DEFAULT (exit 0; on GitHub Actions also a warning note per section), so a project that just took the check
//   is shown its copies without being blocked. --strict exits 1 on any finding, for a project that has cleaned up.
// Needs yaml-lite.mjs (to read the handwritten: list) and rules.mjs (the note escape) beside it, and ../lib/truth.mjs. With no blueprint.yaml it still reads
//   the fixed files above.
// LIMIT, said plainly: it finds status sections by their labels. Status written under another heading, or in plain
//   prose, is not caught; the review checks for that.
//
// Usage:  node scripts/blueprint/status-twice-check.mjs [product-root] [--also <path>]... [--strict]
// Exit:   0 = no status section outside the Blueprint, or findings without --strict · 1 = findings with --strict
//         · 2 = setup error

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml, YamlLiteError } from './yaml-lite.mjs';
import { escapeNote } from './rules.mjs';
import { readTruth, resolveTruthPath, truthPaths } from '../lib/truth.mjs';

// "What's next" with a straight or curly apostrophe, or none.
const STATUS_RE = /\b(where we are|current status|next steps|what['’]?s next|open items|current continuation)\b/i;
const ESCAPE_RE = /^<!--\s*status-twice:\s*ok\b\s*(.*?)\s*-->$/i;
const POINTER_LINK = 'blueprint/BLUEPRINT.md';
// Set from .bob/truth.json when it exists: the other texts a pointer may link to (D-059).
const EXTRA_LINKS = [];
const STRICT_FILE = 'docs/build-manifest.md';
const NAMED = new Set(); // repo paths .bob/truth.json names (spec, originals, page)
// In the build manifest, the labels its old status sections used count too ("Current phase", "Progress", "Phase
// status"), so the manifest's own copy of the phase status is caught.
const MANIFEST_RE = /\b(current phase|progress(?: tracker)?|phase status)\b/i;
const POINTER_MAX_LINES = 3;
// One long line can restate as much as a page, so a pointer is also short: at most this many words.
const POINTER_MAX_WORDS = 60;

function setupError(msg) {
  console.error(`status-twice-check: ${msg}`);
  process.exit(2);
}

function parseArgs(argv) {
  const o = { root: null, also: [], strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') o.strict = true;
    else if (a === '--also') {
      if (i + 1 >= argv.length) setupError('--also needs a path');
      o.also.push(argv[++i]);
    } else if (a.startsWith('--')) setupError(`unknown option ${a}`);
    else if (o.root === null) o.root = a;
    else setupError(`unexpected argument ${a}`);
  }
  o.root = path.resolve(o.root || '.');
  return o;
}

// A status label holds one of the phrases.
let extraLabel = null; // MANIFEST_RE while the build manifest is read
const isStatusLabel = (t) => STATUS_RE.test(t.replace(/[*_`]/g, '')) || (extraLabel !== null && extraLabel.test(t.replace(/[*_`]/g, '')));
// A label that starts with the bare word "Status" ("Status:", "Project status (…)"). Decision records and specs use it
// for a short field ("Status: accepted"), which is not project status, so it counts only when its text runs past one:
// more than FIELD_MAX_WORDS words, or more than one sentence.
// The word alone, or followed by ":", "(" or a dash; never "Status codes", "Status values" or "status=behind".
const isBareStatusLabel = (t) => /^(project\s+)?status\s*($|[:(—–-])/i.test(t.replace(/[*_`]/g, '').trim());
const FIELD_MAX_WORDS = 12;
// A section's text as read: its lines joined, link targets and *_` marks dropped. Both word limits count with it.
const plainText = (body) => body.join(' ').replace(/\]\([^)]*\)/g, ']').replace(/[*_`]/g, '');
const wordCount = (body) => plainText(body).split(/\s+/).filter(Boolean).length;
function runsPastField(body) {
  // A sentence end inside the text: . ! or ? followed by a space and more text. An abbreviation ("e.g. ") counts as
  // one too; a short field rarely holds one.
  const sentences = (plainText(body).trim().match(/[.!?](?=\s+\S)/g) || []).length + 1;
  return wordCount(body) > FIELD_MAX_WORDS || sentences > 1;
}

// → null when the section passes, else why it doesn't. `body` is its non-empty lines, trimmed, without the escape.
function judgeSection(body, escapeLine) {
  const esc = escapeLine ? ESCAPE_RE.exec(escapeLine) : null;
  if (esc) return esc[1] ? null : 'its status-twice escape gives no reason; write one after "ok"';
  const links = body.some((l) => l.includes(POINTER_LINK) || EXTRA_LINKS.some((x) => l.includes(x)));
  const words = wordCount(body);
  if (!links) return `it does not link to ${POINTER_LINK}`;
  if (body.length > POINTER_MAX_LINES) return `it links to ${POINTER_LINK} but has ${body.length} lines (a pointer has at most ${POINTER_MAX_LINES})`;
  if (words > POINTER_MAX_WORDS) return `it links to ${POINTER_LINK} but runs to ${words} words (a pointer has at most ${POINTER_MAX_WORDS})`;
  return null;
}

// A long bold lead-in is shown cut, so the report stays one readable line.
const short = (s) => (s.length > 80 ? `${s.slice(0, 77).trimEnd()}...` : s);

// → [{ line, heading, why }] for each status section in the text that is neither a pointer nor escaped. A section is
// a heading with its lines up to the next heading of the same or a higher level, or a paragraph that opens with a
// bold status label (**Status:** …, **Next steps** …). The escape sits right under the heading, or right above the
// paragraph.
export function findStatusSections(text, { manifest = false } = {}) {
  extraLabel = manifest ? MANIFEST_RE : null;
  try { return findSections(text); } finally { extraLabel = null; }
}
function findSections(text) {
  const lines = text.split(/\r?\n/);
  const kind = []; // per line: 'code', 'frozen' or 'live'
  let fence = null;
  let frozen = false;
  for (const raw of lines) {
    const line = raw.trim();
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      kind.push('code');
    } else if (fence !== null) kind.push('code');
    else {
      if (/<!--\s*frozen\s*-->/i.test(line)) frozen = true;
      if (/<!--\s*\/frozen\s*-->/i.test(line)) { frozen = false; kind.push('frozen'); continue; }
      kind.push(frozen ? 'frozen' : 'live');
    }
  }
  const HEAD = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const heads = [];
  lines.forEach((raw, i) => {
    const h = kind[i] !== 'code' && HEAD.exec(raw);
    if (h) heads.push({ i, level: h[1].length, text: h[2], frozen: kind[i] === 'frozen' });
  });
  const found = [];
  const sections = []; // [start, end) line ranges of status headings' sections, so a lead-in inside one is not reported again
  heads.forEach((h, k) => {
    if (h.frozen) return;
    const next = heads.slice(k + 1).find((n) => n.level <= h.level);
    const end = next ? next.i : lines.length;
    const body = lines.slice(h.i + 1, end).map((l) => l.trim()).filter(Boolean);
    const escape = body.length && ESCAPE_RE.test(body[0]) ? body[0] : null;
    const text = escape ? body.slice(1) : body;
    if (!isStatusLabel(h.text) && !(isBareStatusLabel(h.text) && runsPastField(text))) return;
    sections.push([h.i, end]);
    const why = judgeSection(text, escape);
    if (why) found.push({ line: h.i + 1, heading: h.text, why });
  });
  // Bold lead-ins: the first line of a paragraph (or list item) opens with **label** or __label__.
  const LIST = /^\s*[-*+]\s/;
  lines.forEach((raw, i) => {
    if (kind[i] !== 'live' || HEAD.test(raw)) return;
    if (sections.some(([a, b]) => i > a && i < b)) return; // already judged as part of its status heading's section
    const above = i > 0 ? lines[i - 1].trim() : '';
    const escaped = ESCAPE_RE.test(above);
    // A paragraph's first line: after a blank line, a heading or the escape; a list item starts anew anywhere.
    if (above && !escaped && !HEAD.test(lines[i - 1]) && !LIST.test(raw)) return;
    const b = /^\s*(?:[-*+]\s+)?(\*\*|__)(.+?)\1/.exec(raw);
    if (!b) return;
    const body = [raw.trim()];
    for (let j = i + 1; j < lines.length && lines[j].trim() && !LIST.test(lines[j]) && !HEAD.test(lines[j]); j++) body.push(lines[j].trim());
    if (!isStatusLabel(b[2]) && !(isBareStatusLabel(b[2]) && runsPastField(body))) return;
    const why = judgeSection(body, escaped ? above : null);
    if (why) found.push({ line: i + 1, heading: short(b[2].replace(/\]\([^)]*\)/g, "]").replace(/[:.\s]+$/, "")), why });
  });
  return found.sort((a, b) => a.line - b.line);
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const root = o.root;
  const bpDir = path.join(root, 'docs', 'blueprint');
  const truth = readTruth(root);
  if (truth.truth) {
    for (const p of truthPaths(root, truth.truth)) if (p.inRepo) NAMED.add(p.rel);
    EXTRA_LINKS.push('.bob/truth.json');
    const page = resolveTruthPath(root, truth.truth.page);
    if (page.inRepo) EXTRA_LINKS.push(page.rel);
  }
  let handwritten = [];
  const yamlFile = path.join(bpDir, 'blueprint.yaml');
  if (fs.existsSync(yamlFile)) {
    try {
      const bp = parseYaml(fs.readFileSync(yamlFile, 'utf8'), 'docs/blueprint/blueprint.yaml');
      handwritten = (Array.isArray(bp?.handwritten) ? bp.handwritten : []).filter((h) => typeof h === 'string');
    } catch (e) {
      if (e instanceof YamlLiteError) setupError(e.message);
      throw e;
    }
  }

  const targets = new Set();
  const unread = [];
  // → how many .md files the path gave, or null when it doesn't exist
  function addPath(rel) {
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) setupError(`path outside the product: ${rel}`);
    if (!fs.existsSync(abs)) return null;
    if (abs === bpDir || abs.startsWith(bpDir + path.sep)) return 0;
    // A linked folder is not followed: it can point outside the product, or back into itself.
    if (fs.lstatSync(abs).isSymbolicLink() && fs.statSync(abs).isDirectory()) return 0;
    if (fs.statSync(abs).isDirectory()) {
      return fs.readdirSync(abs).sort().reduce((n, name) => n + (addPath(path.join(rel, name)) ?? 0), 0);
    }
    if (!abs.endsWith('.md')) return 0;
    targets.add(abs);
    return 1;
  }
  for (const f of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'docs']) addPath(f);
  for (const [list, field] of [[handwritten, 'handwritten'], [o.also, '--also']]) {
    for (const rel of list) {
      const n = addPath(rel);
      if (!n) unread.push(`${rel} (${field}: ${n === null ? 'not found' : 'no .md file to read'})`);
    }
  }

  const findings = [];
  const linking = []; // files that point at the Blueprint page, so a missing page is named once, with them
  for (const file of [...targets].sort()) {
    const rel = path.relative(root, file);
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(POINTER_LINK)) linking.push(rel);
    const isManifest = truth.exists && rel.split(path.sep).join('/') === STRICT_FILE && !NAMED.has(STRICT_FILE);
    for (const s of findStatusSections(text, { manifest: isManifest })) findings.push({ rel, ...s });
  }

  // A note property (file=…) also reads , and : as its own codes, so they are escaped there too.
  const escapeProp = (s) => escapeNote(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  const onGitHub = process.env.GITHUB_ACTIONS === 'true';
  const notes = [];
  if (unread.length) notes.push(`${unread.length} path(s) gave nothing to check: ${unread.join(', ')}.`);
  if (targets.size === 0) notes.push('no hand-written file was read (no AGENTS.md, CLAUDE.md, README.md or docs/*.md), so this check proves nothing yet.');
  for (const note of notes) {
    console.log(`status-twice-check: warning (does not block) — ${note}`);
    if (onGitHub) console.log(`::warning title=Status documents not checked::${escapeNote(note)}`);
  }
  // A pointer is only as good as its target: a page that was never built is a broken link on every pointer.
  if (linking.length && !fs.existsSync(path.join(bpDir, 'BLUEPRINT.md'))) {
    const note = `${linking.join(', ')} link${linking.length === 1 ? 's' : ''} to docs/blueprint/BLUEPRINT.md, which does not exist yet. Build it with node <bob>/scripts/blueprint/render-blueprint.mjs . and commit it.`;
    console.log(`status-twice-check: warning (does not block) — ${note}`);
    if (onGitHub) console.log(`::warning title=Blueprint page missing::${escapeNote(note)}`);
  }
  if (!findings.length) {
    console.log(`status-twice-check: no status section outside the Blueprint (${targets.size} hand-written file(s) read)`);
    return;
  }
  const head = `${findings.length} status section(s) outside the Blueprint in ${targets.size} hand-written file(s)`;
  console.log(o.strict ? `status-twice-check: ${head}:` : `status-twice-check: warning (does not block) — ${head}:`);
  for (const f of findings) {
    const msg = `"${f.heading}" restates status outside the Blueprint (${f.why}). Move what is still true into docs/blueprint/ and leave a pointer (at most ${POINTER_MAX_LINES} lines and ${POINTER_MAX_WORDS} words) linking to docs/blueprint/BLUEPRINT.md, or, if it is not project status, put <!-- status-twice: ok <reason> --> right under the heading (for a bold lead-in, on the line above its paragraph).`;
    console.log(`  ${f.rel}:${f.line}: ${msg}`);
    if (onGitHub) console.log(`::warning file=${escapeProp(f.rel)},line=${f.line},title=Status written outside the Blueprint::${escapeNote(msg)}`);
  }
  if (o.strict) process.exit(1);
  // With .bob/truth.json, the build manifest keeps build notes only: its status sections fail even without --strict.
  // A manifest the pointer itself names (as the spec or an original) is not held strictly here: truth-check owns it.
  const manifest = NAMED.has(STRICT_FILE) ? [] : findings.filter((f) => f.rel.split(path.sep).join('/') === STRICT_FILE);
  if (truth.exists && manifest.length) {
    console.log(`status-twice-check: FAILS — ${STRICT_FILE} keeps ${manifest.length} status section(s) in a project with .bob/truth.json. The build manifest keeps build notes only; phase status lives on the Blueprint (.bob/truth.json names it). Replace each with a pointer.`);
    process.exit(1);
  }
}

// Compared as real paths: run through a linked folder, the two differ otherwise, and the check would do nothing.
if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) main();
