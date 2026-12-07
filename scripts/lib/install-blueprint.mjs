#!/usr/bin/env node
// install-blueprint.mjs — copy Bob's Blueprint & Roadmap template into a project as docs/blueprint/ (D-029, D-043).
//
// The one place that does this: bob-init.sh calls it for a new project, and bob-upgrade.mjs calls it for a project
// that has none. It copies templates/blueprint-roadmap/ as it is (the format is the template's, never a new one) and
// fills in only two fields of blueprint.yaml: the product name and the as-of date. It never touches an existing
// docs/blueprint/, whatever is in it, and it never moves content from a project's older roadmap documents: filling
// the Blueprint from those is the owner's session's job.
//
// Usage:  node scripts/lib/install-blueprint.mjs <project-root> --product <name> [--today YYYY-MM-DD]
// Exit:   0 = created, or already there (left alone; says so) · 2 = setup error

import { cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BOB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TEMPLATE = join(BOB_ROOT, 'templates', 'blueprint-roadmap');

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// The product name goes inside double quotes in YAML; the small reader Bob uses has no escapes, so a quote or a
// backslash in a folder name is dropped rather than half-read.
const quoted = (s) => `"${String(s).replace(/["\\\n\r]/g, '').trim()}"`;

// → { created: true|false, dir } — created false means docs/blueprint/ was already there and nothing was written.
export function installBlueprint(root, { product, today = localToday() } = {}) {
  if (!product || !String(product).trim()) throw new Error('installBlueprint: a product name is needed');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`installBlueprint: the date must be YYYY-MM-DD, not "${today}"`);
  const dir = join(resolve(root), 'docs', 'blueprint');
  if (existsSync(dir)) return { created: false, dir };
  cpSync(TEMPLATE, dir, { recursive: true, errorOnExist: true, force: false });
  const file = join(dir, 'blueprint.yaml');
  const text = readFileSync(file, 'utf8');
  const filled = text
    .replace(/^product: .*$/m, () => `product: ${quoted(product)}`)
    .replace(/^as_of: .*$/m, () => `as_of: "${today}"   # when the judgment fields were last reviewed`);
  if (filled === text || !/^product: "/m.test(filled) || !filled.includes(`as_of: "${today}"`)) {
    throw new Error('installBlueprint: the template has no "product:" or "as_of:" line to fill in (Bob\'s template changed?)');
  }
  writeFileSync(file, filled);
  return { created: true, dir };
}

function main() {
  const argv = process.argv.slice(2);
  const root = argv[0];
  const get = (flag) => { const i = argv.indexOf(flag); return i > 0 ? argv[i + 1] : undefined; };
  if (!root || root.startsWith('--')) {
    console.error('Usage: node install-blueprint.mjs <project-root> --product <name> [--today YYYY-MM-DD]');
    process.exit(2);
  }
  try {
    const r = installBlueprint(root, { product: get('--product'), today: get('--today') || localToday() });
    console.log(r.created
      ? '🧭 Wrote docs/blueprint/ (the Blueprint & Roadmap fact files, from Bob\'s template; product name and as-of date filled in).'
      : '✓ docs/blueprint/ already exists — leaving it alone.');
  } catch (e) {
    console.error(`install-blueprint: ${e.message}`);
    process.exit(2);
  }
}

// Compared as real paths: run from a folder reached through a link (macOS temp folders are), the two differ otherwise.
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))) main();
