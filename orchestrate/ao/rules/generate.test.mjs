// generate.test.mjs: the rules files are exactly what the generator makes from Bob's own wording, and carry the limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { FILES, stale, workerRules, plannerRules, HELPER_JOB, PARKED_NOTE, WORKER_SOURCE, WORKER_STARTED, WORKER_LIMITS, PLANNER_LIMITS, WORKER_TESTS, WORKER_TURN, WORKER_START, WORKER_TRUTH, HELPER_COMMITS } from './generate.mjs';
import { WORKER_JOB, WORKER_RULES, WORKER_REPORT } from '../../modules/M5-review-audit/worker-prompt.mjs';
import { LEAD_WORDING, PLAN_FORMAT, HANDOFF_WORDING } from '../../modules/M3-lead/lead-wording.mjs';

test('the committed rules files match the generator (run node orchestrate/ao/rules/generate.mjs after a source change)', () => {
  assert.deepEqual(stale(), []);
  for (const [name, make] of Object.entries(FILES)) assert.equal(readFileSync(new URL(name, import.meta.url), 'utf8'), make(), name);
});

test('worker rules: Bob\'s worker wording copied whole, plus never merge, never push main, never touch workflows, PR and stop', () => {
  const t = workerRules();
  for (const s of [HELPER_JOB, ...WORKER_RULES, HELPER_COMMITS, WORKER_REPORT, ...WORKER_LIMITS]) assert.ok(t.includes(s), s);
  // The engine's job sentence whole, but for its one word for the reader: the file is read by helpers, and says so.
  assert.equal(HELPER_JOB, WORKER_JOB.replace('You are a worker.', 'You are a helper.'));
  assert.match(t, /^# Helper rules$/m);
  assert.doesNotMatch(t, /You are a worker|# Worker rules/);
  // The header names where the text really comes from: this generator's own wording and the M5 file.
  assert.ok(t.split('\n')[0].includes(`from ${WORKER_SOURCE}.`), t.split('\n')[0]);
  assert.match(WORKER_SOURCE, /its own wording .* and orchestrate\/modules\/M5-review-audit\/worker-prompt\.mjs/);
  for (const re of [/Never merge a pull request/, /Never push to main/, /\.github\/workflows\//, /open one pull request, and stop/]) assert.match(t, re);
  // Who merges today: the front door (the main tab), not the parked layer's merge gate.
  assert.match(t, /Merging is the front door's job \(the main tab\), after review/);
  assert.doesNotMatch(t, /merge gate/);
  assert.match(t, /Never force-push/);
  assert.match(t, /default branch/);
  // Rule 34: with no auto-fix watching, the helper fixes its own pull request; the test turn stays item 7, the number
  // orchestrate/front-door.md names.
  assert.match(t, /where your brief says no auto-fix watches your pull request, you re-run its checks and answer its review comments yourself/);
  assert.match(t, /^7\. When you run a project's full test suite/m);
  assert.match(readFileSync(new URL('../../front-door.md', import.meta.url), 'utf8'), /"How you work", item 7/);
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
  assert.match(WORKER_START, /the merge ticks that roadmap row from it/);
});

test('worker rules: "the blueprint" is the one file .bob/truth.json names (D-059)', () => {
  assert.ok(workerRules().includes(WORKER_TRUTH));
  assert.match(WORKER_TRUTH, /\.bob\/truth\.json/);
  assert.match(WORKER_TRUTH, /never generate or open another Blueprint/);
  assert.match(WORKER_TRUTH, /never from a build manifest or a handoff note/);
});

test('worker rules: a helper with a row says it has started, naming its own folder; the item is last, so no cited number moves', () => {
  const t = workerRules();
  assert.ok(t.includes(WORKER_STARTED));
  assert.match(WORKER_STARTED, /node <bob>\/orchestrate\/native\/next\/started\.mjs <your working folder> <the row id> --worktree <your working folder>/);
  assert.match(WORKER_STARTED, /^Before your first change, when your brief has a `Row: R-…` line/);
  assert.match(WORKER_STARTED, /If the command fails, go on with the card/);
  assert.match(t, /^9\. Before your first change/m);
  assert.match(t, /^7\. When you run a project's full test suite/m, 'the test turn is still item 7');
  assert.match(t, /^8\. "The blueprint" in your brief/m);
  assert.ok(existsSync(new URL('../../native/next/started.mjs', import.meta.url)));
});

test('agents/bob-helper.md is only a pointer: every helper requirement is in the worker rules', () => {
  const helper = readFileSync(new URL('../../../agents/bob-helper.md', import.meta.url), 'utf8');
  assert.match(helper, /orchestrate\/ao\/rules\/worker-rules\.md/);
  // A requirement retyped there would drift from this file, as it did before.
  for (const re of [/never merge/i, /force-push/i, /grants/i, /truth\.json/, /default branch/i]) assert.doesNotMatch(helper, re);
});

test('planner rules are parked, and their first line says so: nothing reads the file, and the live rules are named', () => {
  const first = plannerRules().split('\n')[0];
  assert.equal(first, PARKED_NOTE);
  assert.match(first, /PARKED — nothing reads this file/);
  assert.match(first, /`worker-rules\.md`/);
  assert.equal(readFileSync(new URL('planner-rules.md', import.meta.url), 'utf8').split('\n')[0], PARKED_NOTE, 'the committed file too');
  // The live file carries no such line.
  assert.doesNotMatch(workerRules(), /PARKED/);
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
