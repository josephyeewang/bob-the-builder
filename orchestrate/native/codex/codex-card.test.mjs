// codex-card.test.mjs: the Codex card runner, with fakes for git, gh and codex (no network, no real codex).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, slugOf, titleOf, codexArgs, buildPrompt, prBody, runCard, CODEX_SAFETY, FORBIDDEN } from './codex-card.mjs';
import { codexWorkerRules } from '../../ao/rules/generate.mjs';

const REPO = '/work/prod';
const WT = '/work/prod/.claude/worktrees/codex-add-notes';
const CARD = '/cards/add-notes.md';
const CARD_TEXT = '# Add a notes file\n\nAdd notes/hello.md saying hello.\n';
const START = 'a'.repeat(40);

// A fake world. `over` replaces the answer to a git subcommand (keyed by its first word after -C <dir>), to gh or to
// codex. Every call is recorded.
function world(over = {}) {
  const calls = [];
  const out = [];
  const err = [];
  const files = { [CARD]: CARD_TEXT, '/tmp/x/codex-last-message.md': 'I added notes/hello.md. Ran cat: shows hello.' , ...(over.files || {}) };
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const gitAnswers = {
    'rev-parse': (a) => (a.includes('--show-toplevel') ? ok(`${REPO}\n`) : a.includes('--verify') ? { code: 1, stdout: '', stderr: '' } : ok(`${START}\n`)),
    fetch: () => ok(),
    worktree: () => ok(),
    add: () => ok(),
    diff: (a) => (a.includes('--quiet') ? { code: 1, stdout: '', stderr: '' } : ok('notes/hello.md\n')),
    commit: () => ok(),
    'rev-list': () => ok('1\n'),
    'symbolic-ref': () => ok('codex/add-notes\n'),
    push: () => ok(),
    ...(over.git || {}),
  };
  const io = {
    git: async (args) => { calls.push(['git', ...args]); const sub = args[2]; return gitAnswers[sub](args); },
    gh: async (args, o) => { calls.push(['gh', ...args, o]); return over.gh ? over.gh(args, o) : ok('https://github.com/o/r/pull/7\n'); },
    codex: async (args, o) => { calls.push(['codex', ...args, o]); return over.codex ? over.codex(args, o) : ok(); },
    readFile: (p) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]; },
    exists: (p) => (over.exists ? over.exists(p) : false),
    tempDir: () => '/tmp/x',
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  };
  return { io, calls, out, err, gitCalls: () => calls.filter((c) => c[0] === 'git').map((c) => c.slice(1)) };
}
const OPTS = { repo: REPO, card: CARD, base: 'main', timeoutMin: 30, model: null };

test('parseArgs: two paths, --base, --timeout-min, --model; bad input refused', () => {
  assert.deepEqual(parseArgs(['r', 'c.md']), { repo: 'r', card: 'c.md', base: 'main', timeoutMin: 30, model: null });
  assert.deepEqual(parseArgs(['r', 'c.md', '--base', 'dev', '--timeout-min', '5', '--model', 'gpt-x']), { repo: 'r', card: 'c.md', base: 'dev', timeoutMin: 5, model: 'gpt-x' });
  for (const bad of [['r'], ['r', 'c', 'd'], ['r', 'c', '--base'], ['r', 'c', '--timeout-min', 'x'], ['r', 'c', '--timeout-min', '0'], ['r', 'c', '--nope'], ['r', 'c', '--base', '-x'], ['r', 'c', '--base', 'a..b']]) {
    assert.ok(parseArgs(bad).error, bad.join(' '));
  }
});

test('slug and title come from the card', () => {
  assert.equal(slugOf('/x/Add Notes_File!.md'), 'add-notes-file');
  assert.equal(slugOf('/x/---.md'), '');
  assert.equal(slugOf(`/x/${'a'.repeat(80)}.md`).length, 50);
  assert.equal(titleOf('intro\n# Do the thing\nbody', 's'), 'Do the thing');
  assert.equal(titleOf('no heading', 'my-slug'), 'my-slug');
});

test('codex always runs with workspace-write, approvals never and no network, and never with a bypass flag', () => {
  const a = codexArgs({ worktree: WT, lastMessageFile: '/tmp/x/m.md', model: null });
  assert.equal(a[0], 'exec');
  assert.deepEqual(a.slice(1, 1 + CODEX_SAFETY.length), [...CODEX_SAFETY]);
  assert.deepEqual(CODEX_SAFETY, ['--sandbox', 'workspace-write', '-c', 'approval_policy="never"', '-c', 'sandbox_workspace_write.network_access=false']);
  assert.ok(a.includes('--cd') && a[a.indexOf('--cd') + 1] === WT);
  assert.equal(a.at(-1), '-');
  for (const f of FORBIDDEN) assert.ok(!a.includes(f), f);
  assert.ok(!a.some((x) => /dangerously|danger-full-access/.test(x)));
  assert.deepEqual(codexArgs({ worktree: WT, lastMessageFile: '/m', model: 'm1' }).slice(-3), ['--model', 'm1', '-']);
  assert.throws(() => codexArgs({ worktree: WT, lastMessageFile: '/m', model: '--dangerously-bypass-approvals-and-sandbox' }), /refusing/);
});

test('the prompt is the generated Codex worker rules plus the card', () => {
  const p = buildPrompt({ rules: codexWorkerRules(), cardText: CARD_TEXT, branch: 'codex/add-notes', base: 'main' });
  assert.ok(p.startsWith(codexWorkerRules().trimEnd()));
  assert.match(p, /# Your card\n.*branch codex\/add-notes/);
  assert.ok(p.includes(CARD_TEXT.trim()));
});

test('the pull request body says Codex, carries the card and the report, and names the review before merge', () => {
  const b = prBody({ cardText: CARD_TEXT, report: 'did it', base: 'main', commits: 1 });
  assert.match(b, /Built by Codex/);
  assert.match(b, /orchestrate\/native\/review\/review-pr\.mjs/);
  assert.match(b, /Not merged/);
  assert.ok(b.includes(CARD_TEXT.trim()) && b.includes('did it'));
  assert.match(prBody({ cardText: 'x', report: '', base: 'main', commits: 1 }), /left no final message/);
  assert.ok(prBody({ cardText: 'x'.repeat(100_000), report: 'y'.repeat(100_000), base: 'main', commits: 1 }).length < 60_000);
});

test('happy path: fetch, worktree from origin/base, codex in it, commit, push the card branch, open the PR, print the link', async () => {
  const w = world();
  const r = await runCard(OPTS, w.io);
  assert.deepEqual(r, { code: 0, url: 'https://github.com/o/r/pull/7' });
  assert.deepEqual(w.out, ['https://github.com/o/r/pull/7']);
  const g = w.gitCalls();
  assert.deepEqual(g.find((c) => c[2] === 'fetch'), ['-C', REPO, 'fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  assert.deepEqual(g.find((c) => c[2] === 'worktree'), ['-C', REPO, 'worktree', 'add', '-b', 'codex/add-notes', WT, 'refs/remotes/origin/main']);
  const order = w.calls.map((c) => (c[0] === 'git' ? c[3] : c[0]));
  assert.ok(order.indexOf('fetch') < order.indexOf('worktree') && order.indexOf('worktree') < order.indexOf('codex'));
  assert.ok(order.indexOf('codex') < order.indexOf('commit') && order.indexOf('commit') < order.indexOf('push') && order.indexOf('push') < order.indexOf('gh'));
  const cx = w.calls.find((c) => c[0] === 'codex');
  const o = cx.at(-1);
  assert.equal(o.cwd, WT);
  assert.equal(o.timeoutMs, 30 * 60_000);
  assert.ok(o.input.includes('# Worker rules (Codex)') && o.input.includes('Add notes/hello.md saying hello.'));
  assert.ok(cx.includes('/tmp/x/codex-last-message.md'));
  assert.deepEqual(g.find((c) => c[2] === 'push'), ['-C', WT, 'push', '-u', 'origin', 'refs/heads/codex/add-notes:refs/heads/codex/add-notes']);
  const gh = w.calls.find((c) => c[0] === 'gh');
  assert.deepEqual(gh.slice(1, -1), ['pr', 'create', '--base', 'main', '--head', 'codex/add-notes', '--title', '[codex] Add a notes file', '--body-file', '-']);
  assert.match(gh.at(-1).input, /Ran cat: shows hello/);
  assert.match(g.find((c) => c[2] === 'commit')[5], /^codex: Add a notes file/);
});

test('it never merges and never pushes the base', async () => {
  const w = world();
  await runCard(OPTS, w.io);
  const flat = w.calls.map((c) => c.filter((x) => typeof x === 'string').join(' '));
  assert.ok(!flat.some((s) => /\bmerge\b/.test(s)), flat.join('\n'));
  assert.ok(!flat.some((s) => / push .*:refs\/heads\/main\b/.test(s)));
});

test('Codex made commits itself and left nothing staged: no extra commit, still pushed', async () => {
  const w = world({ git: { diff: (a) => (a.includes('--quiet') ? { code: 0, stdout: '', stderr: '' } : { code: 0, stdout: 'a.md\n', stderr: '' }) } });
  const r = await runCard(OPTS, w.io);
  assert.equal(r.code, 0);
  assert.ok(!w.gitCalls().some((c) => c[2] === 'commit'));
});

test('no changes: says why, no commit, no push, no PR, worktree left', async () => {
  const w = world({ git: { diff: () => ({ code: 0, stdout: '', stderr: '' }) } });
  const r = await runCard(OPTS, w.io);
  assert.equal(r.code, 1);
  assert.match(w.err.join('\n'), /Codex made no changes/);
  assert.match(w.err.join('\n'), /worktree is left at .*codex-add-notes/);
  assert.ok(!w.calls.some((c) => c[0] === 'gh' || c[3] === 'push' || c[3] === 'commit' || (c[3] === 'worktree' && c[4] === 'remove')));
});

test('no commits after the run: stops before push', async () => {
  const w = world({ git: { 'rev-list': () => ({ code: 0, stdout: '0\n', stderr: '' }) } });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err.join('\n'), /no commits on codex\/add-notes/);
  assert.ok(!w.calls.some((c) => c[0] === 'gh' || c[3] === 'push'));
});

test('a change under .github/workflows/ is refused: nothing committed or pushed', async () => {
  const w = world({ git: { diff: (a) => (a.includes('--quiet') ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: 'x.md\n.github/workflows/ci.yml\n', stderr: '' }) } });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err.join('\n'), /\.github\/workflows\/ci\.yml/);
  assert.ok(!w.calls.some((c) => c[0] === 'gh' || c[3] === 'push' || c[3] === 'commit'));
});

test('codex fails or times out: the error is shown, nothing committed, worktree left', async () => {
  const w = world({ codex: () => ({ code: 1, stdout: '', stderr: 'Error: not logged in' }) });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err.join('\n'), /exit 1\): Error: not logged in/);
  assert.match(w.err.join('\n'), /left at/);
  assert.ok(!w.calls.some((c) => c[0] === 'gh' || c[3] === 'add' || c[3] === 'commit'));
});

test('refuses before touching anything when the worktree or branch already exists, or the card is missing or empty', async () => {
  let w = world({ exists: (p) => p === WT });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err[0], /already exists/);
  assert.ok(!w.calls.some((c) => c[3] === 'fetch' || c[0] === 'codex'));

  w = world({ git: { 'rev-parse': (a) => ({ code: 0, stdout: a.includes('--show-toplevel') ? `${REPO}\n` : 'x\n', stderr: '' }) } });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err[0], /branch codex\/add-notes already exists/);

  w = world();
  assert.equal((await runCard({ ...OPTS, card: '/nope.md' }, w.io)).code, 1);
  assert.match(w.err[0], /can't read the card/);

  w = world({ files: { [CARD]: '  \n' } });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err[0], /empty/);
  assert.equal(w.calls.length, 0);
});

test('fetch, push or gh failing stops with the reason', async () => {
  let w = world({ git: { fetch: () => ({ code: 128, stdout: '', stderr: 'fatal: no remote' }) } });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err[0], /couldn't fetch main.*no remote/);
  assert.ok(!w.calls.some((c) => c[3] === 'worktree'));

  w = world({ git: { push: () => ({ code: 1, stdout: '', stderr: 'rejected' }) } });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err.join('\n'), /couldn't push codex\/add-notes: rejected/);
  assert.ok(!w.calls.some((c) => c[0] === 'gh'));

  w = world({ gh: () => ({ code: 1, stdout: '', stderr: 'GraphQL: nope' }) });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.match(w.err.join('\n'), /pushed but the pull request didn't open: GraphQL: nope/);
  assert.deepEqual(w.out, []);
});

test('the worktree drifted off the card branch: nothing pushed', async () => {
  const w = world({ git: { 'symbolic-ref': () => ({ code: 0, stdout: 'main\n', stderr: '' }) } });
  assert.equal((await runCard(OPTS, w.io)).code, 1);
  assert.ok(!w.calls.some((c) => c[3] === 'push'));
});
