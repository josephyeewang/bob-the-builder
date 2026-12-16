#!/usr/bin/env node
// as-of-check.mjs — the Blueprint is never stale: warn when blueprint.yaml's as_of date is more than 7 days older
// than the newest change merged on the default branch (Blueprint & Roadmap, §3.5 "The as-of date": "its test fails
// when it is more than 7 days behind the newest merged change").
//
// WHY. The as-of date says when the owner last reviewed the page's judgment fields (the biggest risk, the one-line
// read). Work keeps merging; if nobody re-reads those fields, the page goes on saying what was true a month ago and
// still looks current. This check makes the gap visible on every change.
//
// WARN, NOT FAIL, BY DEFAULT. A stale as-of date is a reminder to review the page, never a reason to hold back an
// urgent fix. So the check prints a warning (and a GitHub warning note in CI) and exits 0. Pass --strict to make it
// fail instead (exit 1), for a project that wants the review enforced.
//
// SKIPPED, SAYING SO: while as_of is still the template's placeholder ("<YYYY-MM-DD…>": the owner has not filled
// the Blueprint yet), outside git, or when the default branch can't be found.
// NOT FILLED IN YET, SAID LOUDLY: while blueprint.yaml is still Bob's blank template (as_of is the placeholder, or the
// only roadmap row is the template's example row), it prints "WARNING … Blueprint not filled in yet: …" and, on
// GitHub Actions, a warning note. A blank Blueprint passes every other check, so this line keeps it from looking
// checked. It never changes the exit code: a new project starts blank on purpose.
//
// "The newest merged change" is the committer date of the newest commit on the default branch: --ref <ref> if
// given; otherwise origin's default branch (origin/HEAD), then origin/main, origin/master, then HEAD.
// A --ref that can't be found is a setup error (exit 2), never a quiet skip.
// Needs rules.mjs and yaml-lite.mjs beside it (the date and placeholder rules live in rules.mjs, once); never another
// check, so a project with an older or no schema-check.mjs still runs it.
//
// Usage:  node scripts/blueprint/as-of-check.mjs [product-root] [--ref <ref>] [--days <n>] [--strict]
// Exit:   0 = fresh, skipped, or stale with a warning · 1 = stale with --strict · 2 = setup error

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml, YamlLiteError } from './yaml-lite.mjs';
import { ISO, isPlaceholder } from './rules.mjs';

const DAY_MS = 86400000;

function setupError(msg) {
  console.error(`as-of-check: ${msg}`);
  process.exit(2);
}

function parseArgs(argv) {
  const o = { root: null, ref: null, days: 7, strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') o.strict = true;
    else if (a === '--ref' || a === '--days') {
      if (i + 1 >= argv.length) setupError(`${a} needs a value`);
      const v = argv[++i];
      if (a === '--ref') o.ref = v;
      else if (/^\d+$/.test(v)) o.days = Number(v);
      else setupError(`--days must be a whole number, not "${v}"`);
    } else if (a.startsWith('--')) setupError(`unknown option ${a}`);
    else if (o.root === null) o.root = a;
    else setupError(`unexpected argument ${a}`);
  }
  o.root = path.resolve(o.root || '.');
  return o;
}

// → the default branch's newest commit date as YYYY-MM-DD and the ref it came from, or null.
function newestMergeDay(root, ref = null) {
  const git = (...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (git('rev-parse', '--git-dir').status !== 0) return null;
  const candidates = [];
  if (ref) candidates.push(ref);
  else {
    const head = git('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD');
    if (head.status === 0 && head.stdout.trim()) candidates.push(head.stdout.trim().replace(/^refs\/remotes\//, ''));
    candidates.push('origin/main', 'origin/master', 'HEAD');
  }
  for (const c of candidates) {
    const r = git('log', '-1', '--format=%cI', c, '--');
    const t = r.status === 0 ? r.stdout.trim() : '';
    if (t && !Number.isNaN(Date.parse(t))) return { day: new Date(Date.parse(t)).toISOString().slice(0, 10), ref: c };
  }
  return null;
}

// → { state: 'skipped' | 'fresh' | 'stale', message }
function checkAsOf(asOf, newest, days) {
  if (typeof asOf !== 'string' || isPlaceholder(asOf) || !asOf.trim()) {
    return { state: 'skipped', message: 'as_of is still the template placeholder (the Blueprint has not been filled in yet) — skipped' };
  }
  if (!ISO.test(asOf.trim())) return { state: 'skipped', message: `as_of "${asOf}" is not a YYYY-MM-DD date (schema-check.mjs reports that) — skipped` };
  if (!newest) return { state: 'skipped', message: 'no git history or default branch found — skipped' };
  const gap = Math.round((Date.parse(`${newest.day}T00:00:00Z`) - Date.parse(`${asOf.trim()}T00:00:00Z`)) / DAY_MS);
  if (gap > days) {
    return { state: 'stale', message: `as_of ${asOf.trim()} is ${gap} day${gap === 1 ? '' : 's'} older than the newest change on ${newest.ref} (${newest.day}), more than ${days}. Re-read the judgment fields in docs/blueprint/blueprint.yaml (summary: risk, read), set as_of to the day you did, and rebuild the page.` };
  }
  return { state: 'fresh', message: `as_of ${asOf.trim()} is within ${days} days of the newest change on ${newest.ref} (${newest.day})` };
}

// → the reasons the Blueprint is still Bob's blank template (empty when it has been filled in). A blank Blueprint
// passes every other check, so without this line a project could sit on the template and look checked.
function templateSigns(root, bp) {
  const signs = [];
  const asOf = bp?.as_of;
  if (typeof asOf !== 'string' || !asOf.trim() || isPlaceholder(asOf)) signs.push('as_of is still the placeholder');
  const rowsDir = path.join(root, 'docs', 'blueprint', 'rows');
  const rows = fs.existsSync(rowsDir) ? fs.readdirSync(rowsDir).filter((n) => n.endsWith('.yaml')) : [];
  if (rows.length === 1) {
    let row = null;
    try { row = parseYaml(fs.readFileSync(path.join(rowsDir, rows[0]), 'utf8'), `docs/blueprint/rows/${rows[0]}`); } catch { /* schema-check reports it */ }
    if (row && isPlaceholder(row.what)) signs.push(`the only roadmap row is the template's example (${row.id ?? rows[0]})`);
  }
  return signs;
}

// GitHub reads %, CR and LF in a note's text as its own codes, so they are escaped there.
export const escapeNote = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

function main() {
  const o = parseArgs(process.argv.slice(2));
  const file = path.join(o.root, 'docs', 'blueprint', 'blueprint.yaml');
  if (!fs.existsSync(file)) setupError(`missing ${path.relative(o.root, file) || file}`);
  let bp;
  try { bp = parseYaml(fs.readFileSync(file, 'utf8'), 'docs/blueprint/blueprint.yaml'); } catch (e) {
    if (e instanceof YamlLiteError) setupError(e.message);
    throw e;
  }
  // Not filled in yet: said loudly, never blocking (a new project starts blank on purpose).
  const signs = templateSigns(o.root, bp);
  if (signs.length) {
    const msg = `Blueprint not filled in yet: ${signs.join('; ')}. Fill in docs/blueprint/ (the summary, milestones, modules and roadmap rows), set as_of to the day you reviewed it, and rebuild the page.`;
    console.log(`as-of-check: WARNING (does not block) — ${msg}`);
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning title=Blueprint not filled in yet::${escapeNote(msg)}`);
  }
  // A --ref the owner named must exist: comparing with nothing would read as "skipped" and hide the typo.
  if (o.ref) {
    const git = (...args) => spawnSync('git', ['-C', o.root, ...args], { encoding: 'utf8' });
    if (git('rev-parse', '--git-dir').status !== 0) setupError(`--ref ${o.ref} was given, but ${o.root} is not in a git repository`);
    if (git('rev-parse', '--verify', '--quiet', `${o.ref}^{commit}`).status !== 0) setupError(`--ref ${o.ref} is not a branch or commit in this repository`);
  }
  const r = checkAsOf(bp?.as_of, newestMergeDay(o.root, o.ref), o.days);
  if (r.state !== 'stale') { console.log(`as-of-check: ${r.message}`); return; }
  if (o.strict) { console.log(`as-of-check: STALE — ${r.message}`); process.exit(1); }
  console.log(`as-of-check: warning (does not block) — ${r.message}`);
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning title=Blueprint as-of date is stale::${escapeNote(r.message)}`);
}

// Compared as real paths: run through a linked folder, the two differ otherwise, and the check would do nothing.
if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) main();
