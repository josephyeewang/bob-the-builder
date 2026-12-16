#!/usr/bin/env node
// deck-check.mjs — warn when the saved slide deck (docs/blueprint/BLUEPRINT-deck.html) no longer matches the fact
// files it was built from, or was edited by hand.
//
// WHY. The deck is the page the owner opens. It is built by render-blueprint.mjs (which writes it with the phone view)
// and saved in the repo, but nothing stops someone editing blueprint.yaml or a row by hand and not rebuilding. The deck
// would then go on showing last week's roadmap while looking current. The builder lives in Bob, not in the project,
// so the project cannot rebuild the deck to compare; instead the deck carries a fingerprint of the fact files it was
// drawn from (every docs/blueprint/*.yaml and docs/blueprint/rows/*.yaml) and of its own text, and this check
// recomputes both. It needs nothing but Node, so a project runs it as a plain copy, like the other Blueprint checks.
//
// WARN, NOT FAIL, BY DEFAULT, like as-of-check.mjs: a stale deck is a reminder to rebuild, never a reason to hold back
// an urgent fix. It prints a warning (and a GitHub warning note in CI) and exits 0; --strict makes it exit 1.
// It cannot tell that a newer Bob would draw the same facts differently; only that the facts or the page changed.
//
// SKIPPED, SAYING SO: no docs/blueprint/, or no saved deck yet.
//
// Usage:  node scripts/blueprint/deck-check.mjs [product-root] [--strict]
// Exit:   0 = in step, skipped, or stale with a warning · 1 = stale with --strict · 2 = setup error

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const DECK_FILE = 'BLUEPRINT-deck.html';
// The deck's fingerprint line; render-deck.mjs writes it in the page's <head>, with the two hashes filled in.
export const MARK = (facts, page) => `<meta name="bob-deck" content="facts=${facts} page=${page}">`;
const MARK_RE = /<meta name="bob-deck" content="facts=([0-9a-f]{64}) page=([0-9a-f]{64})">/;
// Line endings are made plain first, so a checkout that turns them into CRLF still matches.
const sha = (text) => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

/** The fact files the deck is drawn from: docs/blueprint/*.yaml then rows/*.yaml, sorted by code point (no locale). */
export function factFiles(root) {
  const bp = path.join(root, 'docs', 'blueprint');
  const yamls = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.yaml')).sort() : []);
  return [...yamls(bp), ...yamls(path.join(bp, 'rows')).map((n) => `rows/${n}`)];
}

/** A hash of every fact file's name and text. → 64 hex characters. */
export function factsHash(root) {
  const bp = path.join(root, 'docs', 'blueprint');
  return sha(factFiles(root).map((rel) => `${rel}\n${fs.readFileSync(path.join(bp, rel), 'utf8').replace(/\r\n/g, '\n')}\n\0`).join(''));
}

/** Puts the fingerprint into a deck whose <head> holds MARK('', '') as a placeholder. → the finished page. */
export function stampDeck(html, root) {
  const blank = MARK('', '');
  if (!html.includes(blank)) throw new Error('deck-check: the deck has no fingerprint placeholder');
  return html.replace(blank, MARK(factsHash(root), sha(html)));
}

/** → { state: 'skipped' | 'fresh' | 'stale', message } */
export function checkDeck(root) {
  const bp = path.join(root, 'docs', 'blueprint');
  if (!fs.existsSync(bp)) return { state: 'skipped', message: 'no docs/blueprint/ — skipped' };
  const file = path.join(bp, DECK_FILE);
  if (!fs.existsSync(file)) return { state: 'skipped', message: `no docs/blueprint/${DECK_FILE} yet — skipped (render-blueprint.mjs writes it)` };
  const html = fs.readFileSync(file, 'utf8');
  const m = html.match(MARK_RE);
  const rebuild = 'Rebuild it with Bob: node <bob>/scripts/blueprint/render-blueprint.mjs .';
  if (!m) return { state: 'stale', message: `docs/blueprint/${DECK_FILE} has no fingerprint (an older Bob drew it, or it was edited by hand). ${rebuild}` };
  if (sha(html.replace(m[0], MARK('', ''))) !== m[2]) return { state: 'stale', message: `docs/blueprint/${DECK_FILE} was edited by hand; it is generated, never edited. ${rebuild}` };
  if (factsHash(root) !== m[1]) return { state: 'stale', message: `the fact files in docs/blueprint/ changed since docs/blueprint/${DECK_FILE} was built, so the deck shows an older roadmap. ${rebuild}` };
  return { state: 'fresh', message: `docs/blueprint/${DECK_FILE} matches the fact files it was built from` };
}

function main() {
  let root = null;
  let strict = false;
  for (const a of process.argv.slice(2)) {
    if (a === '--strict') strict = true;
    else if (a.startsWith('--')) { console.error(`deck-check: unknown option ${a}`); process.exit(2); }
    else if (root === null) root = a;
    else { console.error(`deck-check: unexpected argument ${a}`); process.exit(2); }
  }
  const r = checkDeck(path.resolve(root || '.'));
  if (r.state !== 'stale') { console.log(`deck-check: ${r.message}`); return; }
  if (strict) { console.log(`deck-check: STALE — ${r.message}`); process.exit(1); }
  console.log(`deck-check: warning (does not block) — ${r.message}`);
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning title=Blueprint deck is out of date::${r.message}`);
}

// Compared as real paths: run through a linked folder, the two differ otherwise, and the check would do nothing.
if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) main();
