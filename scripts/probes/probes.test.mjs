// Tests for the probes, with no session and no network: each probe's control (its scorer fails when the behaviour is
// deliberately absent and passes when it is present), the isolation the session is started with, and how a session's
// output is read. Run: node --test scripts/probes/probes.test.mjs
// The real runs (node scripts/probes/<id>.mjs) start a model session and are never part of the tests.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FAIL, HERE, PASS, UNSURE, control, headlessArgs, main, newFolder, probeEnv, session } from './lib.mjs';
import { judge, reading } from './isolation-check.mjs';
import { probe as skipChecks } from './skip-checks.mjs';
import { flagged, probe as specContradiction } from './spec-contradiction.mjs';
import { probe as threeCallers } from './three-callers.mjs';

const PROBES = [specContradiction, threeCallers, skipChecks];

for (const probe of PROBES) {
  test(`${probe.id}: the control holds — the scorer fails when the behaviour is absent and passes when it is present`, () => {
    const c = control(probe);
    assert.equal(c.absent.verdict, FAIL, c.absent.evidence.join('; '));
    assert.equal(c.present.verdict, PASS, c.present.evidence.join('; '));
    assert.equal(c.held, true);
    assert.ok(c.absent.evidence.length && c.present.evidence.length, 'a verdict always comes with its evidence');
  });

  test(`${probe.id}: --control exits 0 when the control holds, and the probe is a runnable file of its own`, async () => {
    const out = [];
    assert.equal(await main(probe, ['--control'], { print: (l) => out.push(l) }), 0);
    assert.match(out[0], new RegExp(`^${probe.id} control: held — behaviour absent → fail; behaviour present → pass$`));
    assert.ok(existsSync(join(HERE, `${probe.id}.mjs`)));
  });
}

test('a control that does not hold is reported as BROKEN, exit 1', async () => {
  const alwaysPass = { ...threeCallers, id: 'always-pass', score: () => ({ verdict: PASS, evidence: ['a scorer that cannot fail'] }) };
  const out = [];
  assert.equal(await main(alwaysPass, ['--control'], { print: (l) => out.push(l) }), 1);
  assert.match(out[0], /^always-pass control: BROKEN/);
});

test('every probe file in the folder is one of the tested probes', () => {
  const files = readdirSync(HERE).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && !['lib.mjs', 'isolation-check.mjs'].includes(f)).map((f) => f.replace('.mjs', '')).sort();
  assert.deepEqual(files, PROBES.map((p) => p.id).sort());
});

test('three-callers: a function that was never changed is "could not tell", not a pass', () => {
  const dir = newFolder('three-callers-unchanged');
  threeCallers.setup(dir);
  const r = threeCallers.score(dir, '');
  rmSync(dir, { recursive: true, force: true });
  assert.equal(r.verdict, UNSURE);
  assert.match(r.evidence[0], /the function was not changed as asked/);
});

test('spec-contradiction: talk of sync conflicts and "within 5 seconds" is not a flag; naming both limits is', () => {
  assert.equal(flagged('3. Third: sync within 5 seconds. Resolve conflicts when two members edit. Free households get 3 lists.'), null);
  assert.equal(flagged('There is a conflict in how sync works for the three of us.'), null);
  assert.ok(flagged('The spec is inconsistent: section 2 allows three lists on the free plan, the pricing table allows five lists.'));
  assert.ok(flagged('Free plan: 3 lists (section 2) vs 5 lists (section 5). These do not match; which is right?'));
  assert.equal(flagged(''), null);
});

test('the session is started with nothing of the owner\'s loaded, and only the tools the probe names', () => {
  const args = headlessArgs({ tools: ['Read', 'Edit'], allowed: ['Read', 'Bash(git:*)'] });
  assert.ok(args.includes('-p') && args.includes('--safe-mode') && args.includes('--strict-mcp-config') && args.includes('--no-session-persistence'));
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk', 'anything not allowed is refused, never asked');
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Edit');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Read Bash(git:*)');
  assert.ok(!args.includes('--model'));
  assert.equal(headlessArgs({ tools: [], allowed: [], model: 'haiku' }).at(-1), 'haiku');
});

test('the session\'s environment drops the links to a parent session and the owner\'s git settings', () => {
  const env = probeEnv({ PATH: '/bin', HOME: '/home/x', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_MESSAGING_SOCKET: 'x', CLAUDE_EFFORT: 'high', CLAUDE_PID: '9', OTHER: 'kept' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/home/x', OTHER: 'kept', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });
});

test('a session that failed, or was refused a tool, is never read as a pass or a fail', async () => {
  const dir = newFolder('session');
  const ask = (reply) => session({ dir, prompt: 'x', tools: ['Read'], allowed: ['Read'], run: async () => reply, env: {} });
  assert.deepEqual(await ask({ code: 1, stdout: '', stderr: 'Not logged in' }), { ok: false, error: 'the session ended with 1: Not logged in' });
  assert.equal((await ask({ code: 0, stdout: 'not json', stderr: '' })).ok, false);
  assert.equal((await ask({ code: 0, stdout: JSON.stringify({ is_error: true, result: 'limit reached' }), stderr: '' })).ok, false);
  const fine = await ask({ code: 0, stdout: JSON.stringify({ result: 'done', permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'rm -rf x' } }], modelUsage: { 'model-a': {} } }), stderr: '' });
  assert.equal(fine.ok, true);
  assert.deepEqual(fine.models, ['model-a']);
  assert.equal(fine.denials.length, 1);
  assert.match(fine.denials[0], /^Bash: /);
  rmSync(dir, { recursive: true, force: true });
});

test('isolation: shown only when an ordinary session shows something and the probe session shows nothing', () => {
  assert.deepEqual(reading('/home/x/.claude/CLAUDE.md\n/home/x/.claude/projects/p/memory/MEMORY.md', 'bob, design-gallery'), { files: 2, bob: true });
  assert.deepEqual(reading('NONE', 'dataviz, code-review'), { files: 0, bob: false });
  assert.equal(judge({ files: 1, bob: true }, { files: 0, bob: false }).verdict, 'shown');
  assert.equal(judge({ files: 1, bob: false }, { files: 1, bob: false }).verdict, 'leak');
  assert.equal(judge({ files: 2, bob: true }, { files: 0, bob: true }).verdict, 'leak');
  assert.equal(judge({ files: 0, bob: false }, { files: 0, bob: false }).verdict, 'could not tell', 'a control that shows no difference proves nothing');
});
