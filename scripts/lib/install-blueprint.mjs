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
// Usage:  node scripts/lib/install-blueprint.mjs <project-root> --product <name>
// Exit:   0 = created, or already there (left alone; says so) · 2 = setup error

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BOB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TEMPLATE = join(BOB_ROOT, 'templates', 'blueprint-roadmap');

// The product name goes inside double quotes in YAML; the small reader Bob uses has no escapes, so a quote or a
// backslash in a folder name is dropped rather than half-read.
const quoted = (s) => `"${String(s).replace(/["\\\n\r]/g, '').trim()}"`;

// → { created: true|false, dir } — created false means docs/blueprint/ was already there and nothing was written.
export function installBlueprint(root, { product } = {}) {
  if (!product || !String(product).trim()) throw new Error('installBlueprint: a product name is needed');
  const docs = join(resolve(root), 'docs');
  const dir = join(docs, 'blueprint');
  if (existsSync(dir)) return { created: false, dir };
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
    if (existsSync(dir)) return { created: false, dir }; // made by someone else meanwhile: theirs stays
    renameSync(staged, dir);
    return { created: true, dir };
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

function main() {
  const argv = process.argv.slice(2);
  const root = argv[0];
  const get = (flag) => { const i = argv.indexOf(flag); return i > 0 ? argv[i + 1] : undefined; };
  if (!root || root.startsWith('--')) {
    console.error('Usage: node install-blueprint.mjs <project-root> --product <name>');
    process.exit(2);
  }
  try {
    const r = installBlueprint(root, { product: get('--product') });
    console.log(r.created
      ? '🧭 Wrote docs/blueprint/ (the Blueprint & Roadmap fact files, from Bob\'s template, with the product name filled in; the as-of date is set when they are first filled).'
      : '✓ docs/blueprint/ already exists — leaving it alone.');
  } catch (e) {
    console.error(`install-blueprint: ${e.message}`);
    process.exit(2);
  }
}

// Compared as real paths: run from a folder reached through a link (macOS temp folders are), the two differ otherwise.
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))) main();
