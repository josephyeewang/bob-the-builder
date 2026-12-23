#!/usr/bin/env node
// truth-check.mjs — a project has ONE Blueprint, ONE spec and ONE status home, named in .bob/truth.json (D-059).
//
// WHY. Asked for "the blueprint", sessions sometimes could not find the project's original one and made their own,
// and a product spec kept in another file drifted away from the Blueprint. The cure is one pointer every reader goes
// through (scripts/lib/truth.mjs) and this check, which fails when anything says otherwise.
//
// FAILS (exit 1) when:
//   1. the project has docs/blueprint/ but no .bob/truth.json, or the file has the wrong shape, or its "blueprint"
//      is not docs/blueprint holding decided.yaml (a private folder is refused too: only "original" and "page" may
//      be private:<label>). An
//      original page, PRD or design is recorded as "original", and its path is checked like the others;
//   2. a path truth.json names does not exist, or sits outside the repo without the private: form. A private:<label>
//      path (a file in the shared notes folder) is named as "private, not checked here", because GitHub cannot see
//      it. A fresh project's spec, docs/product-spec.md, is only noted as "not written yet" while the Blueprint is
//      still unfilled, because NEW Step 1 writes it;
//   3. AGENTS.md, CLAUDE.md or README.md (and any --also file) names a DIFFERENT file as the status, the source of
//      truth, the file to read first, the current state or phase, or the product context. "Status: docs/build-manifest.md"
//      fails; so does "Read docs/product-spec.md for full product context" when truth.json names another spec, or
//      none (then the Blueprint is the spec). Files truth.json names, files inside the Blueprint's folder, and
//      .bob/truth.json itself may be named;
//   5. a second spec-like file (named like a spec or PRD) with a goal, mission or vision heading sits beside the spec
//      truth.json names ("two specs: <a> and <b>"); the named original and the Blueprint folder are allowed;
//   4. two documents in the repo each call themselves the source of truth or the one current view ("this document is
//      the source of truth", or a line that opens with "Source of truth"). The Blueprint's folder, its page and the
//      spec truth.json names count as one. A scoped claim ("the source of truth for prices") is not counted.
// SKIPPED: text inside ``` or ~~~ code blocks and frozen history (<!-- frozen --> ... <!-- /frozen -->). A line that
//   only uses the words is let through with <!-- truth-check: ok <reason> --> on it or on the line above; the reason
//   is required.
// A project with neither docs/blueprint/ nor .bob/truth.json has nothing to check, and says so.
// LIMIT, said plainly: it reads labels and file names, not meaning. Status written in plain prose with no label, or
//   a spec that restates the Blueprint without calling itself the truth, is for the review (and fact-twice-check).
//
// Needs scripts/lib/truth.mjs (copied beside it into projects).
// Usage:  node scripts/blueprint/truth-check.mjs [product-root] [--also <path>]...
// Exit:   0 = one truth · 1 = findings · 2 = setup error

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FACTS_MARK, readTruth, resolveTruthPath, truthPaths, TRUTH_FILE } from '../lib/truth.mjs';

// "status" counts only as a label or a status home ("Status: ...", "status page", "current status", "for status"),
// never as part of another term ("HTTP status codes: see docs/api.md").
const CLAIM_RE = /\b(status(?=[*_`\s]*(?::|—|–|\s-\s|\s+(?:page|home|lives|is)\b))|(?:current|project) status|for (?:the )?status|source of truth|read (?:this |it )?first|current state|current phase|where we are|one current view|product context)\b/i;
// "the source of truth for <one narrow thing>" (a catalogue of lenses, a list of prices) is scoped, not a claim to be
// the project's truth, so it is not counted.
const SOT_RE = /\b(?:source of truth|one current view)\b(?!\s+(?:for|of|on|about)\s)/i;
const SELF_RE = /\bthis (?:file|document|doc|page|spec|folder|note|view)\b/i;
const LEAD_SOT_RE = /^[\W_]*(?:the\s+)?(?:single\s+|one\s+|only\s+)?(?:source of truth|current view)\b/i;
const ESCAPE_RE = /<!--\s*truth-check:\s*ok\b\s*(.*?)\s*-->/i;
// A file named in prose: a repo path ending in a document extension. Paths starting with ~, $, / or <...> (another
// tool's folder, Bob's own files) and web links are not the project's.
const REF_RE = /(?:^|[\s`'"(\[])((?:\.\/)?[A-Za-z0-9_][\w.-]*(?:\/[\w.-]+)*\.(?:md|html|yaml|yml|json|txt))(?=$|[\s`'")\],.;:!?#])/g;
// A spec-like file name: a spec, product spec or PRD (not "inspection" or "retrospective").
const SPEC_FILE = /(?:^|[-_.\s])(?:product-)?specs?(?:[-_.\s][^/]*)?\.(?:md|html)$|^prd\b.*\.(?:md|html)$/i;
// A goal, mission or vision section: a heading that names one.
const GOAL_HEAD = /^\s{0,3}#{1,4}\s+[^\n]*\b(?:goals?|mission|vision|north star)\b/im;
const FACT_NAMES = new Set(['blueprint.yaml', 'decided.yaml', 'exit-tests.yaml', 'BLUEPRINT.md', 'BLUEPRINT-deck.html']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor', 'fixtures', 'templates', 'third_party']);

function setupError(msg) {
  console.error(`truth-check: ${msg}`);
  process.exit(2);
}

function parseArgs(argv) {
  const o = { root: null, also: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--also') {
      if (i + 1 >= argv.length) setupError('--also needs a path');
      o.also.push(argv[++i]);
    } else if (a.startsWith('--')) setupError(`unknown option ${a}`);
    else if (o.root === null) o.root = a;
    else setupError(`unexpected argument ${a}`);
  }
  o.root = path.resolve(o.root || '.');
  return o;
}

// → per line: true when it is live text (not in a code block, not frozen).
function liveLines(lines) {
  const live = [];
  let fence = null;
  let frozen = false;
  for (const raw of lines) {
    const line = raw.trim();
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) { if (fence === null) fence = f[1][0]; else if (f[1][0] === fence) fence = null; live.push(false); continue; }
    if (fence !== null) { live.push(false); continue; }
    if (/<!--\s*frozen\s*-->/i.test(line)) frozen = true;
    const wasFrozen = frozen;
    if (/<!--\s*\/frozen\s*-->/i.test(line)) frozen = false;
    live.push(!wasFrozen);
  }
  return live;
}

// → null when the line is not escaped; '' when escaped with no reason; else the reason.
function escapeOf(lines, i) {
  for (const l of [lines[i], i > 0 ? lines[i - 1] : '']) {
    const m = ESCAPE_RE.exec(l || '');
    if (m) return m[1];
  }
  return null;
}

const norm = (p) => p.replace(/^\.\//, '').replace(/\/+$/, '');

// → { ok(ref) } deciding whether a file named in a status line is one of truth.json's files.
function allowedRefs(root, truth) {
  const paths = truthPaths(root, truth).filter((p) => p.inRepo && p.field !== 'original'); // an original is never the status page
  const exact = new Set([norm(TRUTH_FILE.split(path.sep).join('/')), ...paths.map((p) => norm(p.rel))]);
  const folders = paths.filter((p) => fs.existsSync(p.abs) && fs.statSync(p.abs).isDirectory()).map((p) => norm(p.rel));
  return (ref) => {
    const r = norm(ref);
    if (exact.has(r)) return true;
    if (folders.some((f) => r.startsWith(f + '/'))) return true;
    // A bare fact-file name ("see blueprint.yaml") in a project whose Blueprint is a facts folder.
    if (!r.includes('/') && folders.length && FACT_NAMES.has(r)) return true;
    return false;
  };
}

function walk(root, exts, maxDepth = 5) {
  const out = [];
  const go = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < maxDepth) go(p, depth + 1); }
      else if (e.isFile() && exts.some((x) => e.name.endsWith(x))) out.push(p);
    }
  };
  go(root, 0);
  return out.sort();
}

export function checkTruth(root, { also = [] } = {}) {
  const findings = [];
  const notes = [];
  const hasDir = fs.existsSync(path.join(root, 'docs', 'blueprint'));
  const r = readTruth(root);
  if (!r.exists) {
    if (hasDir) findings.push(`${TRUTH_FILE}: missing. This project has docs/blueprint/ but no pointer saying which file is THE Blueprint, THE spec and the status home. Write it (fields: blueprint, page, spec, status), or run /bob UPGRADE, which asks.`);
    else notes.push('no docs/blueprint/ and no .bob/truth.json: nothing to check.');
    return { findings, notes, truth: null };
  }
  if (r.errors.length) {
    findings.push(`${TRUTH_FILE}: ${r.errors.join('; ')}.`);
    return { findings, notes, truth: null };
  }
  const truth = r.truth;

  // 2. Each path it names exists (inside the repo).
  // The Product Spec of a fresh project is named before NEW Step 1 writes it: while the Blueprint is still unfilled
  // (its as_of is the template's placeholder), a missing spec at that path is noted, not failed.
  // The pointer's own Blueprint decides it: its blueprint.yaml when it is a facts folder; a page is never "unfilled".
  const bpAbs = resolveTruthPath(root, truth.blueprint).abs;
  const bpYaml = bpAbs && fs.existsSync(bpAbs) && fs.statSync(bpAbs).isDirectory() ? path.join(bpAbs, 'blueprint.yaml') : null;
  const unfilled = !!bpYaml && fs.existsSync(bpYaml) && /^as_of:\s*"?</m.test(fs.readFileSync(bpYaml, 'utf8'));
  for (const p of truthPaths(root, truth)) {
    if (p.private) notes.push(`"${p.field}": ${p.given} is outside the repo (private, not checked here).`);
    else if (!p.inRepo) findings.push(`${TRUTH_FILE}: "${p.field}" names ${p.given}, which is outside the repo. Write a file in the shared notes folder as private:<its path there>; anything else belongs in the repo.`);
    else if (!fs.existsSync(p.abs)) {
      if (p.field === 'spec' && p.rel === 'docs/product-spec.md' && unfilled) notes.push(`"spec": ${p.given} is not written yet (NEW Step 1 writes it).`);
      else findings.push(`${TRUTH_FILE}: "${p.field}" names ${p.given}, which does not exist.`);
    } else if (p.field === 'blueprint' && !(fs.statSync(p.abs).isDirectory() && fs.existsSync(path.join(p.abs, FACTS_MARK)))) {
      findings.push(`${TRUTH_FILE}: "blueprint" names ${p.given}, which is not a Blueprint facts folder (no ${FACTS_MARK}). THE Blueprint is always a facts folder (in a repo, docs/blueprint/) where the goal, milestones and rows live; record a page, PRD or design as "original" and fill the facts from it.`);
    }
  }

  // A pointer that says "the Blueprint is the spec" while a Product Spec file exists names the wrong spec (UPGRADE leaves
  // spec null when none existed yet; NEW Step 1 may write one later).
  if (truth.spec === null && fs.existsSync(path.join(root, 'docs', 'product-spec.md'))) {
    findings.push(`${TRUTH_FILE}: "spec" is null (the Blueprint is the spec), but docs/product-spec.md exists. Name it: "spec": "docs/product-spec.md".`);
  }

  // 3. The instruction files name no other status, truth, read-first or product-context file.
  const ok = allowedRefs(root, truth);
  const specName = truth.spec ? truth.spec : 'none (the Blueprint is the spec)';
  const files = ['AGENTS.md', 'CLAUDE.md', 'README.md', ...also];
  for (const rel of files) {
    const abs = path.resolve(root, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) { if (also.includes(rel)) notes.push(`--also ${rel}: not found.`); continue; }
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    const live = liveLines(lines);
    lines.forEach((line, i) => {
      if (!live[i]) return;
      const claim = CLAIM_RE.exec(line);
      if (!claim) return;
      const esc = escapeOf(lines, i);
      if (esc !== null) {
        if (!esc) findings.push(`${rel}:${i + 1}: its truth-check escape gives no reason; write one after "ok".`);
        return;
      }
      const text = line.replace(/<!--.*?-->/g, '').replace(/\]\(([^)]*)\)/g, '] $1 ');
      const refs = [...text.matchAll(REF_RE)].map((m) => m[1]).filter((ref) => !/^https?:/i.test(ref));
      for (const ref of [...new Set(refs)]) {
        if (ok(ref)) continue;
        const what = /product context/i.test(claim[1]) ? `the product context, but ${TRUTH_FILE} names the spec as ${specName}`
          : `the ${claim[1].toLowerCase().replace(/^for (the )?/, '')}, but ${TRUTH_FILE} names ${truth.page} as the one status page`;
        findings.push(`${rel}:${i + 1}: names ${ref} as ${what}. Point to ${TRUTH_FILE} instead ("The one Blueprint, spec and status: see .bob/truth.json."), or add <!-- truth-check: ok <reason> --> if it is not a status or truth claim.`);
      }
    });
  }

  // 5. One spec. A second spec-like file (named like a spec or PRD) that states a goal, mission or vision beside the
  // spec the pointer names is a second spec that drifts. The named original is allowed (history the facts were filled
  // from), and so is everything inside the Blueprint folder.
  {
    const named = new Set(truthPaths(root, truth).filter((p) => p.inRepo && (p.field === 'spec' || p.field === 'original')).map((p) => p.abs));
    const bpDir = path.join(root, 'docs', 'blueprint');
    const specLike = walk(root, ['.md', '.html']).filter((abs) => SPEC_FILE.test(path.basename(abs)) && !named.has(abs) && !abs.startsWith(bpDir + path.sep));
    for (const abs of specLike) {
      let text;
      try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
      if (abs.endsWith('.html')) text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<h[1-4][^>]*>/gi, '\n## ').replace(/<[^>]+>/g, '\n');
      if (!GOAL_HEAD.test(text)) continue;
      const rel = path.relative(root, abs).split(path.sep).join('/');
      findings.push(`two specs: ${truth.spec ?? 'the Blueprint (spec: null)'} and ${rel}, which states a goal, mission or vision of its own. Fold it into the spec ${TRUTH_FILE} names, or record it there as "original" if it is history the facts were filled from.`);
    }
  }

  // 4. Only one document calls itself the source of truth.
  const truthAbs = truthPaths(root, truth).filter((p) => p.inRepo).map((p) => p.abs);
  const isTruthDoc = (abs) => truthAbs.some((t) => abs === t || abs.startsWith(t + path.sep));
  const claimants = new Map(); // group → first "path:line"
  for (const abs of walk(root, ['.md', '.html'])) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (abs.endsWith('.html')) text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<(?!!--)[^>]+>/g, '\n');
    const lines = text.split(/\r?\n/);
    const live = liveLines(lines);
    const hit = lines.findIndex((l, i) => live[i] && SOT_RE.test(l) && (SELF_RE.test(l) || LEAD_SOT_RE.test(l.replace(/[*_`#>-]/g, ' ').trim())) && escapeOf(lines, i) === null);
    if (hit < 0) continue;
    const group = isTruthDoc(abs) ? 'the Blueprint and spec named in .bob/truth.json' : rel;
    if (!claimants.has(group)) claimants.set(group, `${rel}:${hit + 1}`);
  }
  if (claimants.size >= 2) {
    findings.push(`${claimants.size} documents each call themselves the source of truth: ${[...claimants.values()].join(', ')}. Keep one (the files ${TRUTH_FILE} names) and make the others point to it.`);
  }
  return { findings, notes, truth };
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(o.root) || !fs.statSync(o.root).isDirectory()) setupError(`${o.root} is not a folder`);
  const { findings, notes, truth } = checkTruth(o.root, { also: o.also });
  for (const n of notes) console.log(`truth-check: note — ${n}`);
  if (findings.length) {
    console.log(`truth-check: ${findings.length} finding(s): the project names more than one truth`);
    for (const f of findings) console.log(`  ${f}`);
    process.exit(1);
  }
  if (truth) console.log(`truth-check: one truth — Blueprint ${truth.blueprint}, page ${truth.page}, spec ${truth.spec ?? 'the Blueprint'}`);
}

if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) main();
