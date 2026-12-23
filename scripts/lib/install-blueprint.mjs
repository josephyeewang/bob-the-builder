#!/usr/bin/env node
// install-blueprint.mjs — copy Bob's Blueprint & Roadmap template into a project as docs/blueprint/ (D-029, D-043).
//
// The one place that does this: bob-init.sh calls it for a new project, and bob-upgrade.mjs calls it for a project
// that has none. It copies templates/blueprint-roadmap/ as it is (the format is the template's, never a new one) and
// fills in one field of blueprint.yaml: the product name. It never touches an existing docs/blueprint/, whatever is
// in it, and it never moves content from a project's older roadmap documents: filling the Blueprint from those is
// the owner's session's job.
//
// WHY THE AS-OF DATE STAYS A PLACEHOLDER. as_of says when the owner last reviewed the Blueprint's judgment fields,
// and a fresh copy has not been reviewed. A real date there also becomes the fact-twice check's "oldest owned date",
// so in an existing project every dated line in its chapters (a "Feb 3", a launch date) would fail the check the
// moment UPGRADE adds the folder, before the owner has written a single fact. The owner's first fill sets it.
//
// The copy is filled in a temporary folder next to the target and moved into place in one step, so a failure
// leaves no half-filled docs/blueprint/.
//
// THE PAGE IS BUILT ONCE, RIGHT AWAY. The project's README and AGENTS.md point at docs/blueprint/BLUEPRINT.md as the
// one status page, so a fresh copy runs Bob's page builder (render-blueprint.mjs) once. Otherwise that link would
// lead nowhere on day one. The rich pages go to a temporary folder and are thrown away; only BLUEPRINT.md stays. A
// build that fails never undoes the copy: it is reported, and the owner's first rebuild makes the page.
//
// ADOPT BEFORE CREATE (D-059). A project often already has its Blueprint or spec under another name: an overview
// page, a PRD, a PROJECT-STATE note, a build manifest, or a page in the owner's shared notes folder. Making a blank
// docs/blueprint/ beside it creates a second truth that drifts. So, before copying the template, this looks for those
// originals (findOriginals below): in the repo, and in the shared notes folder's blueprints/ and handoffs/ (files
// whose name holds the product's name). When it finds any, it writes NOTHING and prints a read-back: "Found: <list>.
// Which is THE Blueprint, and which is THE spec?" The owner's answer comes back as flags:
//   --original <path>   adopt that page, PRD or design as the ORIGINAL: recorded in .bob/truth.json; THE Blueprint is
//                       the facts folder docs/blueprint/ (made from the template if missing), and the owner's session
//                       fills the facts from the original. The original never becomes THE Blueprint and is never
//                       copied into a second narrative. A file given to --blueprint is treated the same way.
//   --blueprint <dir>   docs/blueprint (already holding the facts); any other folder, or a private: one, is refused,
//                       because every Bob tool reads docs/blueprint
//   --spec <path|none>  THE product spec (none = the Blueprint is the spec)
//   --page <path>       the rendered page, when it is not docs/blueprint/BLUEPRINT.md (a project's own page builder
//                       is fine as long as it reads the facts)
//   --new               the owner says: make a new Blueprint from the template anyway
// Either way .bob/truth.json is written, naming THE Blueprint, page and spec (scripts/lib/truth.mjs). A fresh empty
// project has no originals, so it gets the template, as before. Once .bob/truth.json exists, this never copies the
// template again, whatever folder it names, and never rewrites the pointer.
// The shared notes folder is read only from the BOB_NOTES_DIR setting (no default: Bob is public); unset or missing,
// it is skipped. A file found there is named "private:<its path in that folder>", which is also how truth.json
// records it, so no private folder name reaches a committed file.
// When docs/blueprint/ is already here beside other originals, --new (or --blueprint docs/blueprint) means: keep
// docs/blueprint/ as THE Blueprint; the pointer is written and nothing else changes.
//
// Usage:  node scripts/lib/install-blueprint.mjs <project-root> --product <name> [--blueprint <path>] [--spec <path|none>]
//           [--page <path>] [--original <path>] [--new]
// Exit:   0 = created, adopted, or already there (left alone; says so) · 2 = setup error
//         · 3 = originals found: the read-back was printed and nothing was written
//         · 4 = docs/blueprint/ is here beside other originals: the read-back was printed and no pointer was written

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectFiles } from './capability-matrix.mjs';
import { FACTS_MARK, isBlueprintValue, notesDir, PRIVATE, readTruth, resolveTruthPath, writeTruth } from './truth.mjs';

const BOB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TEMPLATE = join(BOB_ROOT, 'templates', 'blueprint-roadmap');
const RENDER = join(BOB_ROOT, 'scripts', 'blueprint', 'render-blueprint.mjs');

// → { rendered: true } or { rendered: false, why } — builds docs/blueprint/BLUEPRINT.md once for a fresh copy.
export function renderOnce(root, now = new Date().toISOString()) {
  const out = mkdtempSync(join(tmpdir(), 'blueprint-pages-'));
  try {
    const r = spawnSync(process.execPath, [RENDER, resolve(root), '--now', now, '--out', out], { encoding: 'utf8' });
    if (r.status === 0 && existsSync(join(resolve(root), 'docs', 'blueprint', 'BLUEPRINT.md'))) return { rendered: true };
    return { rendered: false, why: (r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0] };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// The product name goes inside double quotes in YAML; the small reader Bob uses has no escapes, so a quote or a
// backslash in a folder name is dropped rather than half-read.
const quoted = (s) => `"${String(s).replace(/["\\\n\r]/g, '').trim()}"`;

// ── Adopt before create (D-059) ──────────────────────────────────────────────────────────────────────────────
// The names an original Blueprint, roadmap or spec goes by. bob-upgrade.mjs names a project's older documents with
// the same pattern, so the two never disagree.
// "spec" counts only as its own word in the name (spec.md, product-spec.md, tech_spec_v2.md, specs.md), never
// inside another word (retrospective.md, inspection.md, respect.md).
export const ORIGINAL_NAME = /blueprint|roadmap|overview.*\.html$|product-spec|^prd|(?:^|[-_.\s])specs?(?:[-_.\s][^/]*)?\.md$|^project-state|^build-manifest/i;
// An HTML page under docs/ that holds a goal or a roadmap is a Blueprint by another name, whatever it is called.
const GOAL_PAGE = /\b(goal|roadmap|objectives?)\b/i;
export { notesDir };
// Where NEW Step 1 writes the Product Spec; a fresh project's pointer names it before it exists.
export const FRESH_SPEC = 'docs/product-spec.md';
// The spec a pointer names when the owner gave none. Setup of a new project (setup: true) names FRESH_SPEC, because NEW
// Step 1 writes it. Anywhere else (UPGRADE on an existing project) the pointer never names a path nothing will write:
// the one spec file already in the repo when there is exactly one, otherwise null (the Blueprint is the spec), and
// truth-check asks for the spec to be named as soon as docs/product-spec.md appears.
const SPEC_NAME = /(?:^|[-_.\s])(?:product-)?specs?(?:[-_.\s][^/]*)?\.md$|^prd\b.*\.md$|^product-spec\.md$/i;
export function defaultSpec(root, { product, notes, setup = false } = {}) {
  if (setup) return FRESH_SPEC;
  const specs = findOriginals(root, { product, notes }).filter((f) => f.where === 'repo' && SPEC_NAME.test(basename(f.path)));
  return specs.length === 1 ? specs[0].path : null;
}
// "my-app" matches "my-app-handoff.md" and "2031-01-02 My App.html", never "my-appetite.md".
const slug = (s) => `-${String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-`;

// → sorted list of { path, where: 'repo' | 'notes' }: every file that could already be THE Blueprint or THE spec.
// Paths in the repo are relative to it; shared-notes paths are "private:<path in the notes folder>". docs/blueprint/
// itself counts as one entry.
export function findOriginals(root, { product, notes = notesDir() } = {}) {
  const r = resolve(root);
  const found = [];
  if (existsSync(join(r, 'docs', 'blueprint'))) found.push({ path: 'docs/blueprint', where: 'repo' });
  for (const abs of projectFiles(r, ['.md', '.txt', '.html'], { maxDepth: 5 })) {
    const rel = relative(r, abs).split('\\').join('/');
    if (rel.startsWith('docs/blueprint/') || rel.startsWith('scripts/') || rel.startsWith('templates/')) continue;
    let hit = ORIGINAL_NAME.test(basename(rel));
    if (!hit && rel.startsWith('docs/') && rel.endsWith('.html')) {
      try { hit = GOAL_PAGE.test(readFileSync(abs, 'utf8')); } catch { /* unreadable: not a candidate */ }
    }
    if (hit) found.push({ path: rel, where: 'repo' });
  }
  if (product && notes && existsSync(notes)) {
    const want = slug(product);
    for (const sub of ['blueprints', 'handoffs']) {
      for (const abs of projectFiles(join(notes, sub), ['.md', '.txt', '.html'], { maxDepth: 2 })) {
        if (slug(basename(abs).replace(/\.[a-z]+$/i, '')).includes(want)) found.push({ path: PRIVATE + relative(notes, abs).split('\\').join('/'), where: 'notes' });
      }
    }
  }
  // Plain code-point order, the same order bob-upgrade.mjs lists older documents in.
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// The read-back the owner answers. Printed, never asked in a prompt: the session relays it and passes the answer back.
// With docs/blueprint/ among the originals, the second answer keeps it as THE Blueprint instead of making a new one.
export function readBack(found, cmd) {
  const hasDir = found.some((f) => f.path === 'docs/blueprint');
  return [
    `Found: ${found.map((f) => f.path).join(', ')}.`,
    'Which is THE Blueprint, and which is THE spec?',
    'THE Blueprint is always a facts folder (decided.yaml, blueprint.yaml, rows/), where the goal, milestones, rows and',
    'status live. An overview page, a PRD or a design is an ORIGINAL: Bob records it, makes the facts folder, and the',
    'facts are filled from it with the owner; it never becomes a second Blueprint. Nothing was written. Run again with the answer:',
    `  ${cmd} --original <path> --spec <path|none>      (adopt that original; the facts folder is docs/blueprint/)`,
    hasDir
      ? `  ${cmd} --new [--spec <path|none>]               (keep docs/blueprint/ as THE Blueprint)`
      : `  ${cmd} --new [--spec <path|none>]               (only if the owner says to start a new Blueprint with no original)`,
  ].join('\n');
}

// A project that already has docs/blueprint/ but no .bob/truth.json: when docs/blueprint/ is the only original found,
// there is nothing to choose, so the pointer names it. When other originals sit beside it, the owner picks.
// → { status: 'present' } | { status: 'written', truth } | { status: 'needs-answer', found } | { status: 'none' }
// --new (isNew) is the owner saying docs/blueprint/ is THE Blueprint, whatever else sits beside it.
// With no spec given and the Blueprint still unfilled (set up before NEW Step 1), the spec is where Step 1 writes it,
// as for a fresh project; a filled Blueprint with no spec named keeps the Blueprint as the spec.
export function ensureTruth(root, { product, spec, notes, isNew = false, setup = false } = {}) {
  if (readTruth(root).exists) return { status: 'present' };
  const found = findOriginals(root, { product, notes });
  if ((isNew && existsSync(join(resolve(root), 'docs', 'blueprint'))) || (found.length === 1 && found[0].path === 'docs/blueprint')) {
    const bpYaml = join(resolve(root), 'docs', 'blueprint', 'blueprint.yaml');
    const unfilled = existsSync(bpYaml) && /^as_of:\s*"?</m.test(readFileSync(bpYaml, 'utf8'));
    if (spec === undefined) spec = setup && unfilled ? FRESH_SPEC : defaultSpec(root, { product, notes });
    writeTruth(root, { blueprint: 'docs/blueprint', page: 'docs/blueprint/BLUEPRINT.md', spec });
    return { status: 'written', truth: readTruth(root).truth };
  }
  return found.length ? { status: 'needs-answer', found } : { status: 'none' };
}

// The template copied into docs/blueprint/, in one step (a failure leaves no half-filled folder).
// → { created: true, render } | { created: false } when the folder appeared meanwhile (theirs stays).
function copyTemplate(root, product) {
  const docs = join(resolve(root), 'docs');
  const dir = join(docs, 'blueprint');
  mkdirSync(docs, { recursive: true });
  const box = mkdtempSync(join(docs, '.blueprint-install-'));
  try {
    const staged = join(box, 'blueprint');
    cpSync(TEMPLATE, staged, { recursive: true, errorOnExist: true, force: false });
    const file = join(staged, 'blueprint.yaml');
    const text = readFileSync(file, 'utf8');
    const filled = text.replace(/^product: .*$/m, () => `product: ${quoted(product)}`);
    if (filled === text || !/^product: "/m.test(filled)) {
      throw new Error('installBlueprint: the template has no "product:" line to fill in (Bob\'s template changed?)');
    }
    writeFileSync(file, filled);
    if (existsSync(dir)) return { created: false };
    renameSync(staged, dir);
    return { created: true, render: renderOnce(root) };
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

// → { created: true|false, dir, render, pointer } | { adopted: true, truth, originals, created, render }
//   | { needsAnswer: true, found } | { created: false, truth: 'present' }
// THE Blueprint is always the facts folder docs/blueprint (decided.yaml, blueprint.yaml, rows/), which every Bob tool
// reads; --blueprint takes only that. An original page, PRD or design (--original, or a repo file given to --blueprint;
// a private one as private:<label>)
// is ADOPTED: recorded in .bob/truth.json as "original", with the facts folder made from the template if there is
// none; the owner's session then fills the facts from it. Adopting never makes a page THE Blueprint and never writes a
// second narrative. Once .bob/truth.json exists, this never copies the template again, whatever folder it names.
export function installBlueprint(root, { product, blueprint, spec, page, original, isNew = false, notes, setup = false } = {}) {
  if (!product || !String(product).trim()) throw new Error('installBlueprint: a product name is needed');
  const dir = join(resolve(root), 'docs', 'blueprint');
  const truth = readTruth(root);
  if (truth.exists) return { created: false, dir, truth: 'present' };
  const specValue = spec === undefined || spec === null || spec === 'none' ? null : spec;
  const abs = (p) => resolveTruthPath(root, p).abs;
  const there = (p) => { const a = abs(p); return !!a && existsSync(a); };
  const missing = (flag, p) => new Error(`installBlueprint: ${flag} ${p} does not exist${p.startsWith(PRIVATE) && !notesDir() ? ' (set BOB_NOTES_DIR to the shared notes folder to read a private: path)' : ''}`);
  if (specValue && !there(specValue)) throw missing('--spec', specValue);
  const origs = [].concat(original || []);
  if (blueprint) {
    if (blueprint.startsWith(PRIVATE)) throw new Error(`installBlueprint: --blueprint ${blueprint} is refused: THE Blueprint is always docs/blueprint, the facts folder every Bob tool reads. Record a private design with --original ${blueprint}, or a private page built from the facts with --page`);
    if (!there(blueprint)) throw missing('--blueprint', blueprint);
    if (statSync(abs(blueprint)).isDirectory()) {
      if (!isBlueprintValue(blueprint)) throw new Error(`installBlueprint: --blueprint ${blueprint} is refused: THE Blueprint facts folder is always docs/blueprint (every Bob tool reads it there). Give a page, PRD or design with --original instead`);
      if (!existsSync(join(abs(blueprint), FACTS_MARK))) throw new Error(`installBlueprint: --blueprint ${blueprint} is a folder with no ${FACTS_MARK}, so it is not a Blueprint facts folder. Name a facts folder, or give the pages in it with --original`);
      writeTruth(root, { blueprint, page, spec: specValue });
      return { adopted: true, truth: readTruth(root).truth, originals: [] };
    }
    origs.push(blueprint); // a page, a PRD or a design: an original, adopted below
  }
  for (const o of origs) if (!there(o)) throw missing('--original', o);
  if (origs.length) {
    const made = existsSync(dir) ? { created: false } : copyTemplate(root, product);
    writeTruth(root, { blueprint: 'docs/blueprint', page: page || 'docs/blueprint/BLUEPRINT.md', spec: specValue, original: origs });
    return { adopted: true, truth: readTruth(root).truth, originals: origs, created: made.created, render: made.render };
  }
  if (existsSync(dir)) return { created: false, dir, pointer: ensureTruth(root, { product, spec: spec === undefined ? undefined : specValue, notes, isNew, setup }) };
  if (!isNew) {
    const found = findOriginals(root, { product, notes });
    if (found.length) return { needsAnswer: true, found };
  }
  const made = copyTemplate(root, product);
  if (!made.created) return { created: false, dir };
  // A fresh Blueprint's spec is docs/product-spec.md from the start: NEW Step 1 writes it there (from the Product
  // chapter template), and the template's blueprint.yaml names the same path. --spec none keeps the Blueprint as spec.
  writeTruth(root, { blueprint: 'docs/blueprint', page: 'docs/blueprint/BLUEPRINT.md', spec: spec === undefined ? defaultSpec(root, { product, notes, setup }) : specValue });
  return { created: true, dir, render: made.render };
}

// What the owner's session does next with an adopted original (printed by setup and UPGRADE).
export const ADOPT_NEXT = 'Next, in the owner\'s session: fill the facts folder from the original (the goal quoted as the owner\'s words, objectives, milestones and rows), read the result back to the owner, and link the original from the page as a chapter. The original is not copied into a second narrative, and the page never replaces the facts.';

function main() {
  const argv = process.argv.slice(2);
  const root = argv[0];
  const get = (flag) => { const i = argv.indexOf(flag); return i > 0 ? argv[i + 1] : undefined; };
  if (!root || root.startsWith('--')) {
    console.error('Usage: node install-blueprint.mjs <project-root> --product <name> [--blueprint <path>] [--spec <path|none>] [--page <path>] [--original <path>] [--new]');
    process.exit(2);
  }
  try {
    const r = installBlueprint(root, { product: get('--product'), blueprint: get('--blueprint'), spec: get('--spec'), page: get('--page'), original: get('--original'), isNew: argv.includes('--new'), setup: argv.includes('--setup') });
    if (r.needsAnswer) {
      console.log(readBack(r.found, `node <bob>/scripts/lib/install-blueprint.mjs ${root} --product ${get('--product')}`));
      process.exit(3);
    }
    if (r.adopted) {
      if (r.originals.length) {
        console.log(`🧭 Adopted ${r.originals.join(', ')} as the original: recorded in .bob/truth.json, with THE Blueprint the facts folder docs/blueprint/${r.created ? ' (made from Bob\'s template)' : ''}; spec ${r.truth.spec ?? 'the Blueprint itself'}.`);
        console.log(`   ${ADOPT_NEXT}`);
      } else {
        console.log(`🧭 Adopted ${r.truth.blueprint} as THE Blueprint (page ${r.truth.page}; spec ${r.truth.spec ?? 'the Blueprint itself'}): wrote .bob/truth.json. No new Blueprint was made.`);
      }
      return;
    }
    if (r.truth === 'present') { console.log('✓ .bob/truth.json already names THE Blueprint — leaving it alone.'); return; }
    console.log(r.created
      ? '🧭 Wrote docs/blueprint/ (the Blueprint & Roadmap fact files, from Bob\'s template, with the product name filled in; the as-of date is set when they are first filled), and .bob/truth.json naming it.'
      : '✓ docs/blueprint/ already exists — leaving it alone.');
    if (r.pointer?.status === 'written') console.log('🧭 Wrote .bob/truth.json: docs/blueprint/ is the only Blueprint found, so it is THE Blueprint.');
    if (r.pointer?.status === 'needs-answer') {
      console.log(readBack(r.pointer.found, `node <bob>/scripts/lib/install-blueprint.mjs ${root} --product ${get('--product')}`));
      process.exit(4);
    }
    if (r.created) {
      console.log(r.render.rendered
        ? '🧭 Built docs/blueprint/BLUEPRINT.md, the status page the README points to.'
        : `   ⚠ Could not build docs/blueprint/BLUEPRINT.md yet (${r.render.why}); run node <bob>/scripts/blueprint/render-blueprint.mjs . to make it.`);
    }
  } catch (e) {
    console.error(`install-blueprint: ${e.message}`);
    process.exit(2);
  }
}

// Compared as real paths: run from a folder reached through a link (macOS temp folders are), the two differ otherwise.
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))) main();
