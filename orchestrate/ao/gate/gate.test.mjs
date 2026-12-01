import test from 'node:test';
import assert from 'node:assert/strict';
import * as gate from './gate.mjs';
import { checksGreen } from './github.mjs';
import { GATE_SCENARIOS } from './scenarios.test-helper.mjs';

for (const [name, run] of GATE_SCENARIOS) test(name, () => run(gate));

test('globMatch: * stays in one folder, ** crosses folders', () => {
  assert.ok(gate.globMatch('**/migrations/**', 'db/migrations/1.sql'));
  assert.ok(gate.globMatch('**/migrations/**', 'migrations/1.sql'));
  assert.ok(gate.globMatch('vercel.json', 'vercel.json'));
  assert.ok(!gate.globMatch('vercel.json', 'apps/vercel.json'));
  assert.ok(gate.globMatch('public/*.html', 'public/index.html'));
  assert.ok(!gate.globMatch('public/*.html', 'public/a/index.html'));
});

test('checksGreen: cancelled, timed out and action-required are not green', () => {
  for (const conclusion of ['CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']) {
    assert.equal(checksGreen([{ __typename: 'CheckRun', name: 'x', status: 'COMPLETED', conclusion }]).green, false, conclusion);
  }
  assert.equal(checksGreen([{ __typename: 'CheckRun', name: 'x', status: 'COMPLETED', conclusion: 'SKIPPED' }, { __typename: 'StatusContext', context: 'ci', state: 'SUCCESS' }]).green, true);
});

test('ownerSaidMerge: only the owner, only after the stamp, only a /merge line', () => {
  const t = '2026-11-30T12:00:00Z';
  const now = Date.parse('2026-11-30T12:05:00Z');
  const c = (author, body, at) => ({ author, body, at });
  assert.ok(gate.ownerSaidMerge([c('o', '/merge', '2026-11-30T12:01:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('o', '/merge', '2026-11-30T11:59:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('x', '/merge', '2026-11-30T12:01:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('o', 'please do not /merge', '2026-11-30T12:01:00Z')], 'o', t, now));
  assert.ok(!gate.ownerSaidMerge([c('o', '/merged already?', '2026-11-30T12:01:00Z')], 'o', t, now));
});
