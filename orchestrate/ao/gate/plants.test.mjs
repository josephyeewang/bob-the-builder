// Planted bugs: each is the real gate.mjs or review.mjs with one safety line broken. The scenarios that prove the real
// module safe must fail on every planted copy; a plant they all pass is a hole in the tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GATE_SCENARIOS } from './scenarios.test-helper.mjs';
import { REVIEW_SCENARIOS } from '../review/scenarios.test-helper.mjs';

const GATE = new URL('./gate.mjs', import.meta.url);
const REVIEW = new URL('../review/review.mjs', import.meta.url);

export const PLANTS = [
  { name: 'the gate skips the stamp/head match', file: GATE, from: 'mine.find((s) => s.sha === view.head)', to: 'mine.find(() => true)', scenarios: GATE_SCENARIOS },
  { name: 'the gate merges without green checks', file: GATE, from: 'if (!g.green) return', to: 'if (false) return', scenarios: GATE_SCENARIOS },
  { name: 'the gate merges without naming the head', file: GATE, from: "`--${cfg.merge.method}`, '--match-head-commit', stamp.sha]", to: '`--${cfg.merge.method}`]', scenarios: GATE_SCENARIOS },
  { name: 'the gate takes anyone\'s /merge', file: GATE, from: 'c.author === owner && ', to: '', scenarios: GATE_SCENARIOS },
  { name: 'the gate ignores the ask list', file: GATE, from: 'if (ask.length && !ownerSaidMerge', to: 'if (false && !ownerSaidMerge', scenarios: GATE_SCENARIOS },
  { name: 'the reviewer stamps despite Material', file: REVIEW, from: "outcome: ans.passed ? 'pass' : 'blocked'", to: "outcome: 'pass'", scenarios: REVIEW_SCENARIOS },
  { name: 'the reviewer stamps a verdict it could not read', file: REVIEW, from: "if (!ans.ok) return { outcome: 'error', reason: ans.reason };", to: "if (!ans.ok) return { outcome: 'pass', role, material: 0, notes: [], ask: [], modelsUsed: [] };", scenarios: REVIEW_SCENARIOS },
];

/** The module's text with the plant in, its relative imports pointed back at the real folder, loaded from a temp file. */
async function planted(p, dir) {
  const src = readFileSync(p.file, 'utf8');
  assert.ok(src.includes(p.from), `the plant's target text is gone from ${p.file.pathname}: update the plant`);
  const text = src.replace(p.from, p.to).replace(/from '(\.\.?\/[^']+)'/g, (_, rel) => `from '${new URL(rel, p.file).href}'`);
  const file = join(dir, `plant-${PLANTS.indexOf(p)}.mjs`);
  writeFileSync(file, text);
  return import(pathToFileURL(file).href);
}

for (const p of PLANTS) {
  test(`plant caught: ${p.name}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'ao-plant-'));
    try {
      const mod = await planted(p, dir);
      const failed = [];
      for (const [name, run] of p.scenarios) {
        try { await run(mod); } catch { failed.push(name); }
      }
      t.diagnostic(`caught by: ${failed.join(' | ')}`);
      assert.ok(failed.length > 0, `no scenario failed with "${p.name}" planted`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
