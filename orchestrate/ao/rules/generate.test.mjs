// generate.test.mjs: the rules files are exactly what the generator makes from Bob's own wording, and carry the limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FILES, stale, workerRules, plannerRules, codexWorkerRules, WORKER_LIMITS, PLANNER_LIMITS, CODEX_LIMITS } from './generate.mjs';
import { WORKER_JOB, WORKER_RULES, WORKER_COMMITS, WORKER_REPORT } from '../../modules/M5-review-audit/worker-prompt.mjs';
import { LEAD_WORDING, PLAN_FORMAT, HANDOFF_WORDING } from '../../modules/M3-lead/lead-wording.mjs';

test('the committed rules files match the generator (run node orchestrate/ao/rules/generate.mjs after a source change)', () => {
  assert.deepEqual(stale(), []);
  for (const [name, make] of Object.entries(FILES)) assert.equal(readFileSync(new URL(name, import.meta.url), 'utf8'), make(), name);
});

test('worker rules: Bob\'s worker wording copied whole, plus never merge, never push main, never touch workflows, PR and stop', () => {
  const t = workerRules();
  for (const s of [WORKER_JOB, ...WORKER_RULES, WORKER_COMMITS, WORKER_REPORT, ...WORKER_LIMITS]) assert.ok(t.includes(s), s);
  for (const re of [/Never merge a pull request/, /Never push to main/, /\.github\/workflows\//, /open one pull request, and stop/]) assert.match(t, re);
});

test('planner rules: cards only from the approved plan, and the Lead\'s wording without the engine\'s file formats', () => {
  const t = plannerRules();
  for (const s of PLANNER_LIMITS) assert.ok(t.includes(s), s);
  assert.match(t, /Cards come only from the approved plan/);
  assert.ok(t.includes(LEAD_WORDING[0]));
  assert.ok(!t.includes(PLAN_FORMAT) && !t.includes(HANDOFF_WORDING));
  assert.doesNotMatch(t, /^- Waiting\./m);
});

test('the rules files hold no machine path, account or key', () => {
  for (const make of Object.values(FILES)) {
    const t = make();
    assert.doesNotMatch(t, /\/Users\/|\/home\/|ghp_|github_pat_|@[a-z0-9-]+\.[a-z]{2,}/i);
  }
});

test('Codex worker rules: the same worker wording and limits, but the runner commits, pushes and opens the pull request', () => {
  const t = codexWorkerRules();
  for (const s of [WORKER_JOB, ...WORKER_RULES, WORKER_REPORT, ...CODEX_LIMITS]) assert.ok(t.includes(s), s);
  for (const s of WORKER_LIMITS.filter((l) => !l.startsWith('When the work is done:'))) assert.ok(t.includes(s), s);
  assert.ok(!t.includes(WORKER_COMMITS), 'Codex is not told to commit: its sandbox keeps git read-only');
  assert.doesNotMatch(t, /push your branch, open one pull request/);
  for (const re of [/Never merge a pull request/, /Never push to main/, /\.github\/workflows\//, /don't commit, push or open a pull request yourself/]) assert.match(t, re);
});
