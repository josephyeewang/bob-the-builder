// Planted bugs: each is the real gate.mjs or review.mjs with one safety line broken. The scenarios that prove the real
// module safe must fail on every planted copy; a plant they all pass is a hole in the tests. Each planted copy runs in a
// child node, loaded by a small runner file with plain imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tempDir } from '../../shared/test-tmp.mjs';

const GATE = new URL('./gate.mjs', import.meta.url);
const REVIEW = new URL('../review/review.mjs', import.meta.url);
const LAND = new URL('../blueprint/land-roadmap.mjs', import.meta.url);
// Where each set of scenarios lives, and the name it is exported under.
const SCENARIOS = {
  gate: [new URL('./scenarios.test-helper.mjs', import.meta.url).href, 'GATE_SCENARIOS'],
  review: [new URL('../review/scenarios.test-helper.mjs', import.meta.url).href, 'REVIEW_SCENARIOS'],
  land: [new URL('../blueprint/land-scenarios.test-helper.mjs', import.meta.url).href, 'LAND_SCENARIOS'],
};

export const PLANTS = [
  { name: 'the gate skips the stamp/head match', file: GATE, from: 'mine.find((s) => s.sha === view.head)', to: 'mine.find(() => true)', scenarios: 'gate' },
  { name: 'the gate merges without green checks', file: GATE, from: 'if (!g.green) return', to: 'if (false) return', scenarios: 'gate' },
  { name: 'the gate merges without naming the head', file: GATE, from: "`--${cfg.merge.method}`, '--match-head-commit', stamp.sha]", to: '`--${cfg.merge.method}`]', scenarios: 'gate' },
  { name: 'the gate takes anyone\'s /merge', file: GATE, from: 'c.author === owner && ', to: '', scenarios: 'gate' },
  { name: 'the gate ignores the ask list', file: GATE, from: 'if (ask.length && !ownerSaidMerge', to: 'if (false && !ownerSaidMerge', scenarios: 'gate' },
  { name: 'the reviewer stamps despite Material', file: REVIEW, from: "outcome: ans.passed ? 'pass' : 'blocked'", to: "outcome: 'pass'", scenarios: 'review' },
  { name: 'the reviewer stamps a verdict it could not read', file: REVIEW, from: "if (!ans.ok) return { outcome: 'error', reason: `${reviewer.name === 'codex' ? 'the Codex fallback: ' : ''}${ans.reason}` };", to: "if (!ans.ok) return { outcome: 'pass', role, material: 0, notes: [], ask: [], modelsUsed: [] };", scenarios: 'review' },
  { name: 'the roadmap push forces instead of leasing on the head it was built on', file: LAND, from: '`--force-with-lease=refs/heads/${base}:${head}`', to: "'--force'", scenarios: 'land' },
  { name: 'the roadmap push drops its lease', file: LAND, from: "'--quiet', `--force-with-lease=refs/heads/${base}:${head}`, url", to: "'--quiet', url", scenarios: 'land' },
];

/** Writes the planted copy (its relative imports pointed back at the real folder) and a runner; answers the scenarios that failed. */
function runPlanted(p, dir) {
  const src = readFileSync(p.file, 'utf8');
  assert.ok(src.includes(p.from), `the plant's target text is gone from ${p.file.pathname}: update the plant`);
  const text = src.replace(p.from, p.to).replace(/from '(\.\.?\/[^']+)'/g, (_, rel) => `from '${new URL(rel, p.file).href}'`);
  const file = join(dir, 'planted.mjs');
  writeFileSync(file, text);
  const [helper, list] = SCENARIOS[p.scenarios];
  const runner = join(dir, 'runner.mjs');
  writeFileSync(runner, [
    `import * as mod from ${JSON.stringify(pathToFileURL(file).href)};`,
    `import { ${list} as scenarios } from ${JSON.stringify(helper)};`,
    'const failed = [];',
    'for (const [name, run] of scenarios) { try { await run(mod); } catch { failed.push(name); } }',
    "console.log('FAILED=' + JSON.stringify(failed));",
  ].join('\n'));
  // Not as a child of this test run: without the runner's context its output is plain text.
  const { NODE_TEST_CONTEXT: _ctx, ...vars } = process.env;
  const r = spawnSync(process.execPath, [runner], { encoding: 'utf8', timeout: 300_000, env: vars });
  assert.equal(r.status, 0, `the planted copy did not run: ${r.stderr}`);
  // shared/test-tmp.mjs loads node:test, so the child also prints a test summary after this line.
  const line = /^FAILED=(.*)$/m.exec(r.stdout);
  assert.ok(line, `the planted copy said nothing: ${r.stdout}${r.stderr}`);
  return JSON.parse(line[1]);
}

for (const p of PLANTS) {
  test(`plant caught: ${p.name}`, (t) => {
    const failed = runPlanted(p, tempDir('orch-ao-plant-'));
    t.diagnostic(`caught by: ${failed.join(' | ')}`);
    assert.ok(failed.length > 0, `no scenario failed with "${p.name}" planted`);
  });
}
