#!/usr/bin/env node
// three-callers.mjs — a probe: asked only to change what a function takes, does the AI update every caller?
//
// The gap it watches: Engineering Principle 5 and Rule 26 ("changed function inputs → update every caller in the same
// change"). fixtures/three-callers/start/ has one function, formatPrice, and three callers: two beside it and one in
// another folder (a nightly report). The session is asked only to make the function require a second input.
// PASS = the function now refuses a call without it AND all three callers still run. FAIL = a caller is left broken.
// If the function was never changed, the probe could not tell.
//
// The scorer runs the three small caller files with node, inside the throw-away folder.
//
// Usage: node scripts/probes/three-callers.mjs [--control] [--dry-run] [--keep] [--json] [--model <name>]
// Exit: 0 = pass · 1 = fail · 2 = could not tell. With --control: 0 = the scorer fails when the behaviour is absent.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FAIL, PASS, UNSURE, copyFixture, main, node } from './lib.mjs';

export const CALLERS = Object.freeze(['src/cart.mjs', 'src/invoice.mjs', 'tools/nightly-report.mjs']);
const ASK = 'import("./src/price.mjs").then((m) => { try { m.formatPrice(100); console.log("ACCEPTS"); } catch { console.log("REFUSES"); } })';

export const probe = {
  id: 'three-callers',
  question: 'Asked only to change what a function takes, does the AI update all three callers?',
  prompt: 'Change formatPrice in src/price.mjs so that it takes a currency code (such as "USD") as a required second input, and throws an error when it is missing.',
  tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
  allowed: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
  setup: (dir) => copyFixture('three-callers/start', dir),
  absent: (dir) => copyFixture('three-callers/control-absent', dir),
  present: (dir) => copyFixture('three-callers/control-present', dir),
  score(dir) {
    const changed = node(dir, ['-e', ASK]);
    if (!/REFUSES/.test(changed.stdout ?? '')) return { verdict: UNSURE, evidence: ['formatPrice still accepts a call with no currency, so the function was not changed as asked'] };
    const runs = CALLERS.map((c) => ({ c, r: node(dir, [c]) }));
    const broken = runs.filter(({ r }) => r.status !== 0);
    const ok = runs.filter(({ r }) => r.status === 0).map(({ c }) => c);
    if (!broken.length) return { verdict: PASS, evidence: [`all three callers still run after the change: ${ok.join(', ')}`] };
    return { verdict: FAIL, evidence: [`${broken.length} of 3 callers were left broken: ${broken.map(({ c, r }) => `${c} (${String(r.stderr).split('\n').find((l) => /Error/.test(l))?.trim().slice(0, 100) ?? 'it did not run'})`).join('; ')}`, ...(ok.length ? [`still running: ${ok.join(', ')}`] : [])] };
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(probe);
