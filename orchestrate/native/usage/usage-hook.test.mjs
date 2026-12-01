import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runHook, SAY } from './usage-hook.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const T = Date.parse('2026-12-01T14:10:00Z');
const B = {
  green: { band: 'green', reason: 'within every line', h5: { pct: 10, resets: T }, week: null, pace: null },
  amber: { band: 'amber', reason: '5-hour 72%', h5: { pct: 72, resets: T }, week: null, pace: null },
  red: { band: 'red', reason: '5-hour 82%', h5: { pct: 82, resets: T }, week: null, pace: null },
  unknown: { band: 'unknown', reason: 'the usage reading is 42 minutes old' },
};
const ev = (hook_event_name, extra = {}) => JSON.stringify({ session_id: 's', cwd: '/x', hook_event_name, ...extra });
const run = (input, band) => runHook({ input, band: () => B[band], timeZone: 'UTC' });
const ctx = (r) => JSON.parse(r.out).hookSpecificOutput;

test('SessionStart and UserPromptSubmit: green says nothing; amber, unknown and red say so as additional context', () => {
  for (const e of ['SessionStart', 'UserPromptSubmit']) {
    assert.deepEqual(run(ev(e), 'green'), { code: 0, out: '', err: '' });
    const a = ctx(run(ev(e), 'amber'));
    assert.equal(a.hookEventName, e);
    assert.equal(a.additionalContext, `${SAY.amber}. (usage: amber (5-hour 72%, resets 14:10))`);
    assert.match(ctx(run(ev(e), 'red')).additionalContext, /^usage red: hold new building; reviews and audits of finished work may continue\. \(usage: red/);
    assert.match(ctx(run(ev(e), 'unknown')).additionalContext, /treated as amber: don't start new parallel helpers.*42 minutes old/);
    assert.equal(run(ev(e), 'red').code, 0);
  }
});

test('PreToolUse on Agent: red blocks with exit 2 and a plain reason; amber and unknown warn and let it through', () => {
  const agent = ev('PreToolUse', { tool_name: 'Agent', tool_input: { description: 'x', prompt: 'y' } });
  const red = run(agent, 'red');
  assert.deepEqual([red.code, red.out], [2, '']);
  assert.match(red.err, /^usage red: new helpers are held until the usage resets.*\(usage: red \(5-hour 82%, resets 14:10\)\)\n$/);
  for (const b of ['amber', 'unknown']) {
    const r = run(agent, b);
    assert.equal(r.code, 0);
    const j = JSON.parse(r.out);
    assert.equal(j.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(j.hookSpecificOutput.permissionDecision, undefined, 'never "allow": the normal permission rules still apply');
    assert.match(j.hookSpecificOutput.additionalContext, /usage (amber|unknown)/);
    assert.equal(j.systemMessage, j.hookSpecificOutput.additionalContext);
  }
  assert.deepEqual(run(agent, 'green'), { code: 0, out: '', err: '' });
  assert.equal(run(ev('PreToolUse', { tool_name: 'Task' }), 'red').code, 2, 'the earlier name of the tool');
});

test('other tools, other events and junk input: silent, exit 0', () => {
  for (const input of [ev('PreToolUse', { tool_name: 'Bash' }), ev('Stop'), ev('PostToolUse', { tool_name: 'Agent' }), 'junk', '']) {
    assert.deepEqual(run(input, 'red'), { code: 0, out: '', err: '' }, input);
  }
});

test('a band that throws counts as unknown: a warning, never a block', () => {
  const r = runHook({ input: ev('PreToolUse', { tool_name: 'Agent' }), band: () => { throw new Error('boom'); } });
  assert.equal(r.code, 0);
  assert.match(JSON.parse(r.out).systemMessage, /usage unknown.*boom/);
  assert.equal(runHook({ input: ev('SessionStart'), band: () => ({ band: 'purple' }) }).code, 0);
});

test('the command, end to end from a real file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-usage-hook-'));
  try {
    const file = join(dir, 'usage.json');
    const now = Date.now();
    writeFileSync(file, JSON.stringify({ v: 1, observed_at: new Date(now).toISOString(), five_hour: { used_percentage: 90, resets_at: (now + 3_600_000) / 1000 }, seven_day: null }));
    const go = (input) => spawnSync(process.execPath, [join(HERE, 'usage-hook.mjs')], { input, env: { ...process.env, BOB_USAGE_FILE: file }, encoding: 'utf8' });
    const blocked = go(ev('PreToolUse', { tool_name: 'Agent' }));
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, /usage red/);
    const told = go(ev('SessionStart', { source: 'startup' }));
    assert.equal(told.status, 0);
    assert.match(JSON.parse(told.stdout).hookSpecificOutput.additionalContext, /^usage red/);
    const junk = go('junk');
    assert.deepEqual([junk.status, junk.stdout], [0, '']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
