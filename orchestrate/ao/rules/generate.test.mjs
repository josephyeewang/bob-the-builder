// generate.test.mjs: the rules files are exactly what the generator makes from Bob's own wording, and carry the limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { FILES, stale, workerRules, plannerRules, WORKER_LIMITS, PLANNER_LIMITS, WORKER_TESTS, WORKER_TURN, WORKER_START, HELPER_COMMITS } from './generate.mjs';
import { WORKER_JOB, WORKER_RULES, WORKER_REPORT } from '../../modules/M5-review-audit/worker-prompt.mjs';
import { LEAD_WORDING, PLAN_FORMAT, HANDOFF_WORDING } from '../../modules/M3-lead/lead-wording.mjs';

test('the committed rules files match the generator (run node orchestrate/ao/rules/generate.mjs after a source change)', () => {
  assert.deepEqual(stale(), []);
  for (const [name, make] of Object.entries(FILES)) assert.equal(readFileSync(new URL(name, import.meta.url), 'utf8'), make(), name);
});

test('worker rules: Bob\'s worker wording copied whole, plus never merge, never push main, never touch workflows, PR and stop', () => {
  const t = workerRules();
  for (const s of [WORKER_JOB, ...WORKER_RULES, HELPER_COMMITS, WORKER_REPORT, ...WORKER_LIMITS]) assert.ok(t.includes(s), s);
  for (const re of [/Never merge a pull request/, /Never push to main/, /\.github\/workflows\//, /open one pull request, and stop/]) assert.match(t, re);
});

test('worker rules: run tests through the test-summary wrapper, read its file, and stop on a block (D-048)', () => {
  const t = workerRules();
  assert.ok(t.includes(WORKER_TESTS));
  assert.match(WORKER_TESTS, /node <worktree>\/scripts\/test-summary\.mjs --cwd <worktree> -- <test command>/);
  assert.match(WORKER_TESTS, /never grep raw test logs/);
  assert.ok(WORKER_TESTS.includes('If any check BLOCKS a command: stop and report; never point another tool at the same target; a block is never a wrong-tool slip.'));
  // The wrapper the rule names exists in Bob's scripts/ folder.
  assert.ok(existsSync(new URL('../../../scripts/test-summary.mjs', import.meta.url)));
});

test('worker rules: a full test suite runs through the test turn; a time-limit failure is re-run alone (D-068)', () => {
  assert.ok(workerRules().includes(WORKER_TURN));
  assert.match(WORKER_TURN, /node <bob>\/orchestrate\/native\/next\/test-turn\.mjs --name <your card> -- node <worktree>\/scripts\/test-summary\.mjs --cwd <worktree> -- <the full-suite command>/);
  assert.match(WORKER_TURN, /in the background or with no time limit on the call/);
  assert.match(WORKER_TURN, /Single test files, builds and all other work need no turn/);
  assert.match(WORKER_TURN, /fails only on a time limit is re-run alone before it counts/);
  // The command the rule names exists.
  assert.ok(existsSync(new URL('../../native/next/test-turn.mjs', import.meta.url)));
});

test('worker rules: read the owner\'s grants first and carry the card\'s Row line (Rule 35)', () => {
  const t = workerRules();
  assert.ok(t.includes(WORKER_START));
  assert.match(WORKER_START, /\.bob\/grants\.md/);
  assert.match(WORKER_START, /never widen these hard limits/);
  assert.match(WORKER_START, /`Row: R-…` line, or a `No row: <reason>` line/);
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
