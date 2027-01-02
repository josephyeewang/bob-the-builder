#!/usr/bin/env node
// The tests of what runs today, for everyday use. Most test files under orchestrate/ belong to the parked engine
// (modules/, wiring/, setup/, most of ao/): they are kept and CI still runs every one, but a change to the native
// tools does not need them all on each run. This lists only the tests of the code the native tools reach.
//
//   node orchestrate/native/live-tests.mjs                     print the live test files, one per line (the count
//                                                              goes to the error output, so the list stays clean)
//   node --test $(node orchestrate/native/live-tests.mjs)      run them, from Bob's top folder
// It only lists: it starts no process, so the command that runs the tests is the one you typed.
//
// The list is worked out from the imports each time, never kept by hand, so it can't fall behind the code:
//   - live code: every non-test .mjs under orchestrate/native, and every file those import, directly or through
//     another file (the reviewer, the roadmap row writer and the GitHub readers in ao/, and the few engine files they
//     still use in modules/ and shared/);
//   - live tests: every *.test.mjs under orchestrate/native; the tests in orchestrate/ao/rules (the helper rules every
//     helper reads first, and their generator); and every *.test.mjs elsewhere under orchestrate/ that imports live
//     code sitting in its own folder (a test beside the code it tests).
// A test of the parked engine that only uses a live file from another folder (most of wiring/ and test/) is left out.
// The rules generator's own imports are not followed: it takes its wording from two engine files whose imports reach
// most of the parked engine.
// This is the everyday check, not the gate: CI runs every test file (find orchestrate -name '*.test.mjs'), and so
// does a full local run, which goes through the test turn (next/test-turn.mjs).

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ORCHESTRATE = join(dirname(fileURLToPath(import.meta.url)), '..');
const isTest = (p) => /\.test(-helper)?\.mjs$/.test(p);

/** Every file under a folder, node_modules left out. */
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(dir, e.name))) : [join(dir, e.name)]));

/** The files a module imports by a relative path (static and dynamic imports), when they exist. */
export function importsOf(file) {
  const out = [];
  for (const m of readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const p = resolve(dirname(file), m[1]);
    if (existsSync(p)) out.push(p);
  }
  return out;
}

/** The code that runs today: the native tools and everything they import. → Set of paths */
export function liveCode(orchestrate = ORCHESTRATE) {
  const seeds = walk(join(orchestrate, 'native')).filter((p) => p.endsWith('.mjs') && !isTest(p));
  const seen = new Set(seeds);
  const queue = [...seeds];
  while (queue.length) for (const i of importsOf(queue.pop())) if (!seen.has(i)) { seen.add(i); queue.push(i); }
  return seen;
}

/** The live test files, sorted, as paths from the repository's top folder. → { live: [path], all: number } */
export function liveTests(orchestrate = ORCHESTRATE) {
  const code = liveCode(orchestrate);
  const native = join(orchestrate, 'native');
  const rules = join(orchestrate, 'ao', 'rules');
  const tests = walk(orchestrate).filter((p) => p.endsWith('.test.mjs'));
  const live = tests.filter((t) => t.startsWith(`${native}/`) || dirname(t) === rules || importsOf(t).some((i) => code.has(i) && dirname(i) === dirname(t)));
  return { live: live.map((p) => relative(join(orchestrate, '..'), p)).sort(), all: tests.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv.length > 2) { console.error(`live-tests: unknown option ${process.argv[2]}\nusage: node orchestrate/native/live-tests.mjs`); process.exit(2); }
  const { live, all } = liveTests();
  for (const f of live) console.log(f);
  console.error(`${live.length} of the ${all} test files under orchestrate/ test what runs today; the rest test the parked engine (CI runs them all)`);
}
