// main-guard.test.mjs: who may push main, the guard's own restore push, missing settings, and the commands it runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { decide, parseAllowed, issueFor, guard, MAIN_REF, SELF_LOGIN, ZERO, UNCONFIGURED_TITLE } from './main-guard.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const push = (o = {}) => ({ ref: MAIN_REF, actor: 'robot-user', before: A, after: B, allowed: 'owner, gate-bot[bot]', ...o });

test('parseAllowed: commas, spaces and new lines; anything not a login makes the list unusable', () => {
  assert.deepEqual(parseAllowed('owner, other\nthird  fourth').logins, ['owner', 'other', 'third', 'fourth']);
  assert.deepEqual(parseAllowed('some-app[bot]').logins, ['some-app[bot]']);
  for (const bad of [undefined, null, '', '  ,\n ']) assert.match(parseAllowed(bad).reason, /missing or empty/);
  for (const bad of ['owner, @other', 'owner;other', '-dash', 'double--dash', 'x'.repeat(40), 'owner, $(rm -rf)']) assert.equal(parseAllowed(bad).ok, false, bad);
  assert.match(parseAllowed(`owner, ${SELF_LOGIN}`).reason, /may not list/);
});

test('decide: an allowed merger is left alone, case-blind', () => {
  assert.equal(decide(push({ actor: 'owner' })).action, 'allow');
  assert.equal(decide(push({ actor: 'OWNER' })).action, 'allow');
  assert.equal(decide(push({ actor: 'gate-bot[bot]' })).action, 'allow');
});

test('decide: anyone else is put back to the commit before the push, leased on the exact pushed commit', () => {
  assert.deepEqual(decide(push()), { action: 'restore', target: A, lease: B, reason: 'robot-user is not an allowed merger' });
  // A login that only contains an allowed one is not it.
  assert.equal(decide(push({ actor: 'owner2' })).action, 'restore');
  assert.equal(decide(push({ actor: 'gate-bot' })).action, 'restore');
  // A push that deleted main: recreated at the earlier commit, only if main is still absent.
  assert.deepEqual(decide(push({ after: ZERO })), { action: 'restore', target: A, lease: '', reason: 'robot-user is not an allowed merger' });
});

test('decide: the guard\'s own restore push is never acted on, even with no settings', () => {
  for (const actor of [SELF_LOGIN, 'GitHub-Actions[bot]']) {
    assert.equal(decide(push({ actor })).action, 'ignore');
    assert.equal(decide(push({ actor, allowed: '' })).action, 'ignore');
  }
});

test('decide: missing or broken settings undo nothing and say the guard is not set up', () => {
  for (const allowed of [undefined, '', '  ', 'owner;other']) {
    const d = decide(push({ allowed }));
    assert.equal(d.action, 'unconfigured', String(allowed));
    assert.equal(d.target, undefined);
  }
});

test('decide: not main, a created main, or an event without commits is never restored', () => {
  assert.equal(decide(push({ ref: 'refs/heads/feature' })).action, 'ignore');
  assert.equal(decide(push({ ref: 'refs/tags/main' })).action, 'ignore');
  assert.equal(decide(push({ before: ZERO })).action, 'alert');
  assert.equal(decide(push({ before: 'HEAD~1' })).action, 'alert');
  assert.equal(decide(push({ after: undefined })).action, 'alert');
  assert.equal(decide(push({ actor: '' })).action, 'alert');
  assert.equal(decide().action, 'ignore');
});

test('issueFor: names the commit and the pusher, mentions the allowed mergers, and tells a failed restore apart', () => {
  const x = { repo: 'org/product', actor: 'robot-user', before: A, after: B, allowed: 'owner, gate-bot[bot]', runUrl: 'https://example.test/run/1' };
  const ok = issueFor(decide(push()), { ...x, restored: true });
  assert.equal(ok.title, 'main-guard put main back: bbbbbbb pushed by robot-user');
  assert.ok(ok.body.includes(B) && ok.body.includes(A) && ok.body.includes('compare/'));
  assert.ok(ok.body.includes('cc @owner @gate-bot'));
  const bad = issueFor(decide(push()), { ...x, restored: false, error: 'stale info' });
  assert.match(bad.title, /could NOT put main back/);
  assert.ok(bad.body.includes('stale info'));
  assert.equal(issueFor(decide(push({ actor: 'owner' })), x), null);
  assert.equal(issueFor(decide(push({ allowed: '' })), x).title, UNCONFIGURED_TITLE);
});

// The run, with git and gh recorded instead of run.
function harness({ fail = {}, list = '[]' } = {}) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const key = `${cmd} ${args[0]}${cmd === 'gh' ? ` ${args[1]}` : ''}`;
    if (fail[key]) { const e = new Error(fail[key]); e.stderr = fail[key]; throw e; }
    return key === 'gh issue list' ? list : '';
  };
  return { calls, run };
}
const env = (o = {}) => ({ GITHUB_REPOSITORY: 'org/product', GUARD_REF: MAIN_REF, GUARD_ACTOR: 'robot-user', GUARD_BEFORE: A, GUARD_AFTER: B, MAIN_GUARD_ALLOWED: 'owner', ...o });

test('guard: a push by someone not allowed fetches the earlier commit, force-pushes it with the lease, opens an issue', () => {
  const h = harness();
  assert.equal(guard(env(), { run: h.run }), 0);
  assert.deepEqual(h.calls[0], ['git', 'fetch', '--no-tags', 'origin', A]);
  assert.deepEqual(h.calls[1], ['git', 'push', `--force-with-lease=${MAIN_REF}:${B}`, 'origin', `${A}:${MAIN_REF}`]);
  assert.deepEqual(h.calls[2].slice(0, 5), ['gh', 'issue', 'create', '--repo', 'org/product']);
  assert.match(h.calls[2][6], /put main back/);
  assert.equal(h.calls.length, 3);
});

test('guard: an allowed push or its own push runs nothing', () => {
  for (const e of [env({ GUARD_ACTOR: 'owner' }), env({ GUARD_ACTOR: SELF_LOGIN })]) {
    const h = harness();
    assert.equal(guard(e, { run: h.run }), 0);
    assert.deepEqual(h.calls, []);
  }
});

test('guard: no settings opens the "not set up" issue once and never pushes', () => {
  const h = harness();
  assert.equal(guard(env({ MAIN_GUARD_ALLOWED: '' }), { run: h.run }), 0);
  assert.equal(h.calls.some((c) => c[0] === 'git'), false);
  assert.deepEqual(h.calls.map((c) => c.slice(0, 3).join(' ')), ['gh issue list', 'gh issue create']);
  const again = harness({ list: JSON.stringify([{ title: UNCONFIGURED_TITLE }]) });
  assert.equal(guard(env({ MAIN_GUARD_ALLOWED: undefined }), { run: again.run }), 0);
  assert.deepEqual(again.calls.map((c) => c.slice(0, 3).join(' ')), ['gh issue list']);
});

test('guard: a refused restore (main moved on) still opens an issue and turns the run red', () => {
  const h = harness({ fail: { 'git push': 'stale info' } });
  assert.equal(guard(env(), { run: h.run }), 1);
  const create = h.calls.find((c) => c[2] === 'create');
  assert.match(create[6], /could NOT put main back/);
  assert.ok(create[8].includes('stale info'));
});

test('guard: an issue that can\'t be opened turns the run red', () => {
  const h = harness({ fail: { 'gh issue create': 'no permission' } });
  assert.equal(guard(env(), { run: h.run }), 1);
});

test('the workflow template runs this script from .github/workflows/ and passes every value it reads', () => {
  const yml = readFileSync(new URL('./main-guard.yml', import.meta.url), 'utf8');
  const src = readFileSync(new URL('./main-guard.mjs', import.meta.url), 'utf8');
  assert.match(yml, /run: node \.github\/workflows\/main-guard\.mjs/);
  assert.match(yml, /branches: \[main\]/);
  assert.match(yml, /contents: write/);
  assert.match(yml, /issues: write/);
  for (const name of new Set([...src.matchAll(/env\.([A-Z_]+)/g)].map((m) => m[1]))) assert.match(yml, new RegExp(`^\\s+${name}: `, 'm'), `${name} is not set in the workflow`);
  // No value is pasted into the shell line itself.
  for (const line of yml.split('\n').filter((l) => /^\s+run:/.test(l))) assert.doesNotMatch(line, /\$\{\{/);
});

test('guard, with real git: main is put back on the remote; a newer push since is never thrown away', () => {
  const dir = tempDir('orch-ao-guard-');   // removed when this file ends, pass or fail
  {
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const origin = join(dir, 'origin.git');
    const work = join(dir, 'work');
    git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
    git(dir, 'clone', '-q', origin, work);
    const commit = (msg) => { git(work, 'commit', '-q', '--allow-empty', '-m', msg); git(work, 'push', '-q', 'origin', 'HEAD:main'); return git(work, 'rev-parse', 'HEAD'); };
    const good = commit('good');
    const bad = commit('bad');
    // The runner's checkout: a shallow clone of the pushed commit, as actions/checkout makes.
    const runner = join(dir, 'runner');
    git(dir, 'clone', '-q', '--depth', '1', `file://${origin}`, runner);
    const run = (cmd, args) => (cmd === 'git' ? git(runner, ...args) : '');
    assert.equal(guard(env({ GUARD_BEFORE: good, GUARD_AFTER: bad }), { run }), 0);
    assert.equal(git(origin, 'rev-parse', 'main'), good);
    // Main moved on after the bad push: the lease on the bad commit refuses, and the run is red.
    const bad2 = commit('bad again');
    const newer = commit('newer');
    assert.equal(guard(env({ GUARD_BEFORE: good, GUARD_AFTER: bad2 }), { run }), 1);
    assert.equal(git(origin, 'rev-parse', 'main'), newer);
  }
});
