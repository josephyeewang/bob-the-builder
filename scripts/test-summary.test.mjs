// test-summary.test.mjs — the test-summary wrapper (D-048): it runs a command unchanged, keeps its exit code and
// writes one short summary per run under the main checkout's .claude/local-data/test-summary/<worktree>/.
// Everything happens in throw-away folders and git repositories under the system temp folder.
//   node --test scripts/test-summary.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { folderName, parseArgs, parseOutput, prune, redact, safeName, summaryText, SUMMARY_DIR } from './test-summary.mjs';

const WRAPPER = fileURLToPath(new URL('./test-summary.mjs', import.meta.url));
// The tests below run node --test inside node --test: without this, the inner run reports to the outer one.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
const GIT_ENV = { ...ENV, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
// Token-shaped strings are built at run time, so no key-shaped text sits in this file.
const FAKE_GH = ['gh', 'p_'].join('') + 'Dummy' + 'x7Q'.repeat(12);
const FAKE_LONG = 'dummy' + 'A1b2C3d4'.repeat(4);

function tempDir(t, name = 'bob-test-summary-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), name)));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env: GIT_ENV });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
function repo(t) {
  const root = tempDir(t);
  const main = join(root, 'project'); mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  writeFileSync(join(main, 'pass.test.mjs'), "import { test } from 'node:test';\ntest('adds', () => {});\ntest('also adds', () => {});\n");
  writeFileSync(join(main, 'fail.test.mjs'), [
    "import { test, describe, it } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "describe('group', () => { it('fails inside', () => { assert.equal(1, 2); }); it('passes', () => {}); });",
    "test('top fails', () => { throw new Error('plain boom'); });",
    "test('skipped', { skip: true }, () => {});",
    "test('later', { todo: true }, () => {});",
  ].join('\n') + '\n');
  git(main, 'add', '.'); git(main, 'commit', '-q', '-m', 'start');
  return { root, main };
}
function run(cwd, args, { input } = {}) {
  const r = spawnSync(process.execPath, [WRAPPER, ...args], { cwd, encoding: 'utf8', env: ENV, input });
  const file = (/^test-summary-file: (.+)$/m.exec(r.stderr) || [])[1];
  return { ...r, file, summary: file && existsSync(file) ? readFileSync(file, 'utf8') : null };
}
function runAsync(cwd, args) {
  return new Promise((done) => {
    const c = spawn(process.execPath, [WRAPPER, ...args], { cwd, env: ENV });
    let stderr = ''; c.stderr.on('data', (b) => { stderr += b; }); c.stdout.resume();
    c.on('close', (status) => { const file = (/^test-summary-file: (.+)$/m.exec(stderr) || [])[1]; done({ status, file }); });
  });
}
const summaries = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.txt')) : []);

test('a passing node:test run: PASSED, the counts, and the header lines', (t) => {
  const { main } = repo(t);
  const r = run(main, ['--', 'node', '--test', '--test-reporter=tap', 'pass.test.mjs']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.file.startsWith(join(main, SUMMARY_DIR, 'main') + '/'), r.file);
  const s = r.summary;
  assert.match(s, /^Result: PASSED — exit code 0\n/);
  assert.ok(s.includes(`Worktree: ${main}\n`), s);
  assert.ok(s.includes(`Git head: ${git(main, 'rev-parse', 'HEAD')}\n`), s);
  assert.match(s, /^Command: node --test --test-reporter=tap pass\.test\.mjs$/m);
  assert.match(s, /^Started: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/m);
  assert.match(s, /^Ended: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/m);
  assert.match(s, /^Exit code: 0$/m);
  assert.match(s, /^Counts: pass 2 · fail 0 · skip 0 · todo 0/m);
  assert.match(s, /^Failing tests: none$/m);
  // The summary folder ignores itself, so the main checkout stays clean.
  assert.equal(git(main, 'status', '--porcelain'), '');
  // An uncommitted change shows as "dirty" next to the full commit.
  writeFileSync(join(main, 'pass.test.mjs'), "import { test } from 'node:test';\ntest('adds', () => {});\n");
  assert.ok(run(main, ['--', 'node', '--test', 'pass.test.mjs']).summary.includes(`Git head: ${git(main, 'rev-parse', 'HEAD')} dirty\n`));
});

test('a failing node:test run (spec and TAP): FAILED, each failing name with its first error lines, exit code kept', (t) => {
  const { main } = repo(t);
  for (const reporter of ['spec', 'tap']) {
    const r = run(main, ['--', 'node', '--test', `--test-reporter=${reporter}`, 'fail.test.mjs']);
    assert.equal(r.status, 1, reporter);
    const s = r.summary;
    assert.match(s, /^Result: FAILED — exit code 1\n/, reporter);
    assert.match(s, /^Counts: pass 1 · fail 2 · skip 1 · todo 1/m, `${reporter}\n${s}`);
    assert.match(s, /^Failing tests \(2\):$/m, s);
    assert.match(s, /^1\. (group > )?fails inside$/m, s);
    assert.match(s, /1 !== 2/, s);
    assert.match(s, /^2\. top fails$/m, s);
    assert.match(s, /plain boom/, s);
    assert.doesNotMatch(s, /^\d+\. group$/m, 'a parent suite is not listed as its own failure');
  }
});

// Real vitest 3 output (default reporter, piped; the color codes it still prints are kept), project paths made generic.
const VITEST = [
  '', ' RUN  v3.2.7 /tmp/project', '',
  ' ❯ a.test.js (5 tests | 2 failed | 2 skipped) 14ms',
  '   ✓ math > adds 2ms', '   × math > fails here 11ms', '     → expected 1 to be 2 // Object.is equality',
  '   ↓ math > skipped one', '   ↓ math > later', '   × top fail 0ms', '     → boom dummytoken', '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯', '',
  ' FAIL  c.test.js [ c.test.js ]', "Error: Cannot find module './missing-module.js' imported from '/tmp/project/c.test.js'",
  ' ❯ c.test.js:1:1', "      1| import './missing-module.js';", '       | ^', '',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯', '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯', '',
  ' FAIL  a.test.js > math > fails here', 'AssertionError: expected 1 to be 2 // Object.is equality', '',
  '\u001b[32m- Expected\u001b[39m', '\u001b[31m+ Received\u001b[39m', '', '\u001b[32m- 2\u001b[39m', '\u001b[31m+ 1\u001b[39m', '',
  ' ❯ a.test.js:4:38', "      4|   it('fails here', () => { expect(1).toBe(2); });", '       |                                      ^', '',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯', '',
  ' FAIL  a.test.js > top fail', 'Error: boom dummytoken', ' ❯ a.test.js:8:30', '',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯', '', '',
  ' Test Files  2 failed (2)', '      Tests  2 failed | 1 passed | 1 skipped | 1 todo (5)', '   Start at  11:15:25', '   Duration  452ms', '',
].join('\n');

test('vitest default output: counts from the Tests line, each FAIL block (a file that failed to load too)', () => {
  const p = parseOutput(VITEST);
  assert.deepEqual(p.formats, ['vitest']);
  assert.deepEqual({ ...p.counts }, { pass: 1, fail: 2, skipped: 1, todo: 1, cancelled: 0, tests: 5 });
  assert.deepEqual(p.failures.map((f) => f.name), ['c.test.js [ c.test.js ]', 'a.test.js > math > fails here', 'a.test.js > top fail']);
  assert.deepEqual(p.failures[1].lines, ['AssertionError: expected 1 to be 2 // Object.is equality', '- Expected', '+ Received', '- 2', '+ 1', '❯ a.test.js:4:38']);
  // A run cut short before the FAIL blocks: the "× name" lines and their "→" messages.
  const cutShort = parseOutput(VITEST.split('⎯⎯⎯⎯⎯⎯⎯ Failed Suites')[0]);
  assert.equal(cutShort.counts, null);
  assert.deepEqual(cutShort.failures.map((f) => [f.name, f.lines[0]]), [['math > fails here', 'expected 1 to be 2 // Object.is equality'], ['top fail', 'boom dummytoken']]);
});

test('vitest end to end: the wrapper reads a vitest run and keeps its exit code', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'out.txt'), VITEST);
  const r = run(dir, ['--', 'node', '-e', "process.stdout.write(require('fs').readFileSync('out.txt'));process.exitCode=1"]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, VITEST, 'the output passes through unchanged');
  assert.match(r.summary, /^Counts: pass 1 · fail 2 · skip 1 · todo 1 \(tests 5\)$/m);
  assert.match(r.summary, /^3\. a\.test\.js > top fail\n {3}Error: boom dummytoken$/m);
});

test('a non-zero exit with output it cannot read: FAILED at the top, "counts not found", and the last lines', (t) => {
  const dir = tempDir(t);
  const r = run(dir, ['--', 'node', '-e', "console.log('compiling...'); console.error('something broke'); process.exit(3)"]);
  assert.equal(r.status, 3);
  assert.match(r.summary, /^Result: FAILED — exit code 3\n/);
  assert.match(r.summary, /^Git head: \(not a git repository\)$/m);
  assert.match(r.summary, /^Counts: counts not found/m);
  assert.match(r.summary, /Its last lines were:\n {3}(compiling\.\.\.|something broke)\n {3}(compiling\.\.\.|something broke)\n/);
  // Outside a git repository the summary goes under the current folder, as "main".
  assert.ok(r.file.startsWith(join(dir, SUMMARY_DIR, 'main') + '/'), r.file);
});

test('never a pass that was not seen: exit 0 with no counts, or with failures counted, is not PASSED', (t) => {
  const dir = tempDir(t);
  const r = run(dir, ['--', 'node', '-e', "console.log('all good, trust me')"]);
  assert.equal(r.status, 0);
  assert.match(r.summary, /^Result: NO PASS SEEN — exit code 0, but counts not found in the output\n/);
  assert.doesNotMatch(r.summary, /PASSED/);
  const base = { worktree: dir, inGit: false, argv: ['x'], start: new Date(0), end: new Date(1), code: 0 };
  assert.match(summaryText({ ...base, output: '# pass 3\n# fail 1\n' }), /^Result: FAILED — exit code 0, but the output reports 1 failing test/);
  assert.match(summaryText({ ...base, output: 'ℹ pass 0\nℹ fail 0\n' }), /^Result: NO PASS SEEN — exit code 0, but the output counts 0 passing tests/);
  // A non-zero exit is FAILED even when the counts say every test passed.
  assert.match(summaryText({ ...base, code: 1, output: '# pass 4\n# fail 0\n' }), /^Result: FAILED — exit code 1\n/);
});

test('exit codes are kept: 0, 1, 42, a signal (128 + its number), a command that cannot start (127)', (t) => {
  const dir = tempDir(t);
  for (const code of [0, 1, 42]) assert.equal(run(dir, ['--', 'node', '-e', `process.exit(${code})`]).status, code);
  const sig = run(dir, ['--', 'node', '-e', "process.kill(process.pid, 'SIGTERM')"]);
  assert.equal(sig.status, 143);
  assert.match(sig.summary, /^Result: FAILED — the command was ended by SIGTERM; exit code 143/);
  const none = run(dir, ['--', 'no-such-command-for-this-test', 'x']);
  assert.equal(none.status, 127);
  assert.match(none.summary, /could not start \(ENOENT\)/);
  // One argument is a shell command line.
  const sh = run(dir, ['--', 'echo one && exit 5']);
  assert.equal(sh.status, 5); assert.equal(sh.stdout, 'one\n');
  // A wrong call is exit 2 and writes nothing.
  for (const args of [[], ['--'], ['--keep', '0', '--', 'true'], ['--bogus', '--', 'true']]) assert.equal(run(dir, args).status, 2, args.join(' '));
});

test('two worktrees running at once write separate files under the main project', async (t) => {
  const { root, main } = repo(t);
  git(main, 'worktree', 'add', '-q', join(root, 'wt-one'), '-b', 'one');
  git(main, 'worktree', 'add', '-q', join(main, '.claude', 'worktrees', 'wt-two'), '-b', 'two');
  const slow = ['--', 'node', '-e', "setTimeout(() => { console.log('# pass 1'); console.log('# fail 0'); }, 300)"];
  const [a, b, c] = await Promise.all([runAsync(join(root, 'wt-one'), slow), runAsync(join(main, '.claude', 'worktrees', 'wt-two'), slow), runAsync(main, slow)]);
  for (const r of [a, b, c]) assert.equal(r.status, 0);
  const base = join(main, SUMMARY_DIR);
  assert.ok(a.file.startsWith(join(base, 'wt-one') + '/'), a.file);
  assert.ok(b.file.startsWith(join(base, 'wt-two') + '/'), b.file);
  assert.ok(c.file.startsWith(join(base, 'main') + '/'), c.file);
  assert.equal(new Set([a.file, b.file, c.file]).size, 3);
  assert.ok(!existsSync(join(root, 'wt-one', '.claude')), 'nothing is written inside the worktree itself');
  assert.ok(readFileSync(a.file, 'utf8').includes(`Worktree: ${join(root, 'wt-one')}\n`));
  // The same worktree twice at the same moment: two files, neither written over.
  const [d, e] = await Promise.all([runAsync(main, slow), runAsync(main, slow)]);
  assert.notEqual(d.file, e.file);
  assert.equal(summaries(join(base, 'main')).length, 3);
});

test('odd worktree names: made safe, never outside the summary folder, never sharing a folder', async (t) => {
  const { root, main } = repo(t);
  const base = join(main, SUMMARY_DIR);
  const names = ['we ird;name $(x)', '..dots..', 'ünïcödé', '-dash', 'main'];
  const files = [];
  for (const n of names) {
    const wt = join(root, 'wts', n);
    git(main, 'worktree', 'add', '-q', wt, '-b', `b${files.length}`);
    const r = run(wt, ['--', 'node', '-e', '0']);
    assert.equal(r.status, 0, n);
    const folder = r.file.slice(base.length + 1).split('/')[0];
    assert.equal(r.file, join(base, folder, r.file.split('/').pop()), n);
    assert.match(folder, /^[A-Za-z0-9][A-Za-z0-9._-]*$/, n);
    assert.notEqual(folder, 'main', 'a worktree named main does not share the main checkout\'s folder');
    files.push(folder);
  }
  assert.equal(new Set(files).size, names.length);
  for (const [raw, safe] of [['ok-name_1.2', 'ok-name_1.2'], ['main', 'main']]) assert.equal(safeName(raw), safe);
  for (const raw of ['', '.', '..', '../../etc', 'a/b', 'a\\b', 'x'.repeat(200), 'a\nb']) {
    const s = safeName(raw);
    assert.match(s, /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, JSON.stringify(raw));
    assert.ok(!['.', '..'].includes(s));
  }
  assert.notEqual(safeName('a b'), safeName('a-b'), 'two different names never share a folder');
  assert.equal(folderName({ isMain: true, name: 'anything' }), 'main');
});

test('redaction: token-like text in errors and in the command is replaced; environment values never appear', (t) => {
  const dir = tempDir(t);
  const script = [
    "console.log('# Subtest: leaks');",
    "console.log('not ok 1 - leaks ' + process.env.T1);",
    "console.log('  ---');",
    "console.log('  error: |-');",
    "console.log('    request failed with ' + process.env.T1 + ' and MY_API_TOKEN=' + process.env.T2);",
    "console.log('    Authorization: Bearer ' + process.env.T2);",
    "console.log('    https://user:' + process.env.T2 + '@example.com/x');",
    "console.log('  ...');",
    "console.log('# pass 0'); console.log('# fail 1'); process.exit(1);",
  ].join('');
  const r = spawnSync(process.execPath, [WRAPPER, '--', 'node', '-e', script, '--', `--token=${FAKE_LONG}`], { cwd: dir, encoding: 'utf8', env: { ...ENV, T1: FAKE_GH, T2: FAKE_LONG, SOME_SECRET_ENV: 'dummy-env-value-123' } });
  assert.equal(r.status, 1);
  assert.ok(r.stdout.includes(FAKE_GH), 'the terminal still sees the output unchanged');
  const s = readFileSync(/^test-summary-file: (.+)$/m.exec(r.stderr)[1], 'utf8');
  assert.ok(!s.includes(FAKE_GH) && !s.includes(FAKE_LONG), s);
  assert.ok(!s.includes('dummy-env-value-123'));
  assert.match(s, /^1\. leaks \[redacted\]$/m);
  assert.match(s, /request failed with \[redacted\] and MY_API_TOKEN=\[redacted\]/);
  assert.match(s, /Authorization: Bearer \[redacted\]/);
  assert.match(s, /https:\/\/user:\[redacted\]@example\.com/);
  // Ordinary text is left alone.
  for (const plain of ['expected 1 to be 2', 'at file:///tmp/project/src/order-total.test.mjs:12:5', 'uuid 123e4567-e89b-12d3-a456-426614174000', 'the token was rejected']) assert.equal(redact(plain), plain);
});

test('older summaries are never deleted, unless --keep N asks, and then only this worktree\'s', async (t) => {
  const { root, main } = repo(t);
  git(main, 'worktree', 'add', '-q', join(root, 'other'), '-b', 'other');
  assert.equal(run(join(root, 'other'), ['--', 'node', '-e', '0']).status, 0);
  for (let i = 0; i < 3; i++) assert.equal(run(main, ['--', 'node', '-e', '0']).status, 0);
  const mine = join(main, SUMMARY_DIR, 'main');
  assert.equal(summaries(mine).length, 3);
  writeFileSync(join(mine, 'notes.txt'), 'not a summary');
  assert.equal(run(main, ['--keep', '2', '--', 'node', '-e', '0']).status, 0);
  assert.equal(summaries(mine).filter((f) => f !== 'notes.txt').length, 2);
  assert.ok(existsSync(join(mine, 'notes.txt')), 'a file the wrapper did not name is never removed');
  assert.equal(summaries(join(main, SUMMARY_DIR, 'other')).length, 1, 'another worktree\'s summaries are untouched');
  // prune orders a same-moment "-2" file after the first one.
  const d = tempDir(t);
  for (const f of ['2026-01-01T00-00-00-000Z.txt', '2026-01-01T00-00-00-000Z-2.txt', '2026-01-01T00-00-00-000Z-10.txt']) writeFileSync(join(d, f), '');
  assert.deepEqual(prune(d, 1), ['2026-01-01T00-00-00-000Z.txt', '2026-01-01T00-00-00-000Z-2.txt']);
});

test('caps: error lines per test, failing tests listed, and long lines are cut, each saying so', () => {
  const many = [];
  for (let i = 1; i <= 40; i++) many.push(`not ok ${i} - case ${i}`, '  ---', '  error: |-', ...Array.from({ length: 12 }, (_, k) => `    line ${k + 1} ${'y'.repeat(k === 0 ? 400 : 1)}`), '  ...');
  many.push('# pass 0', '# fail 40');
  const s = summaryText({ worktree: '/x', inGit: false, argv: ['t'], start: new Date(0), end: new Date(1), code: 1, output: many.join('\n') });
  assert.match(s, /^Failing tests \(40\):$/m);
  assert.match(s, /\(4 more error line\(s\) not shown: capped at 8 per test\)/);
  assert.match(s, /line cut at 300 characters/);
  assert.match(s, /more failing test\(s\) not shown: the list is capped at 30 tests and 160 error lines/);
  assert.ok(s.split('\n').length < 260, 'the summary stays short');
});

test('arguments: options before --, the command after it, kept exactly', () => {
  assert.deepEqual(parseArgs(['--', 'npm', 'test', '--', '--watch=false']).argv, ['npm', 'test', '--', '--watch=false']);
  assert.deepEqual(parseArgs(['--keep', '3', '--', 'npm', 'test']), { keep: 3, argv: ['npm', 'test'] });
  assert.deepEqual(parseArgs(['--keep=3', 'npm', 'test']), { keep: 3, argv: ['npm', 'test'] });
  assert.match(parseArgs(['--keep', 'x', '--', 'a']).error, /whole number/);
  assert.match(parseArgs([]).error, /no test command/);
  assert.deepEqual(parseArgs(['--cwd', '/some/dir', '--', 'npm', 'test']), { keep: null, cwd: '/some/dir', argv: ['npm', 'test'] });
  assert.deepEqual(parseArgs(['--cwd=/some/dir', '--keep=2', '--', 'npm', 'test']), { keep: 2, cwd: '/some/dir', argv: ['npm', 'test'] });
  assert.match(parseArgs(['--cwd']).error, /--cwd needs a folder/);
});

// ── --cwd and the wrong-folder guard ─────────────────────────────────────────────────────────────
// A main checkout and a `git worktree add` worktree at DIFFERENT heads, each holding its own copy of the wrapper, the
// way a helper's worktree holds the project's scripts/ folder.
function twoTrees(t) {
  const { root, main } = repo(t);
  mkdirSync(join(main, 'scripts'));
  writeFileSync(join(main, 'scripts', 'test-summary.mjs'), readFileSync(WRAPPER));
  git(main, 'add', '.'); git(main, 'commit', '-q', '-m', 'wrapper');
  const wt = join(main, '.claude', 'worktrees', 'helper-one');
  git(main, 'worktree', 'add', '-q', wt, '-b', 'helper-one');
  writeFileSync(join(wt, 'note.txt'), 'only in the worktree\n');
  git(wt, 'add', '.'); git(wt, 'commit', '-q', '-m', 'worktree work');
  const mainHead = git(main, 'rev-parse', 'HEAD'); const wtHead = git(wt, 'rev-parse', 'HEAD');
  assert.notEqual(mainHead, wtHead);
  return { root, main, wt, mainHead, wtHead, wtWrapper: join(wt, 'scripts', 'test-summary.mjs'), mainWrapper: join(main, 'scripts', 'test-summary.mjs') };
}
function runScript(script, cwd, args) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: ENV });
  const file = (/^test-summary-file: (.+)$/m.exec(r.stderr) || [])[1];
  return { ...r, file, summary: file && existsSync(file) ? readFileSync(file, 'utf8') : null };
}
// The test command prints the folder it ran in, and leaves a marker file there, so "ran" and "ran where" are both seen.
const PWD_CMD = ['node', '-e', "console.log('PWD=' + process.cwd()); require('fs').writeFileSync('ran.marker', 'x'); console.log('# pass 1'); console.log('# fail 0')"];

test('--cwd: run from the main checkout, the command runs in the worktree, the header names the worktree and its head', (t) => {
  const { main, wt, wtHead, mainHead, wtWrapper } = twoTrees(t);
  const r = runScript(wtWrapper, main, ['--cwd', wt, '--', ...PWD_CMD]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^PWD=${wt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.ok(existsSync(join(wt, 'ran.marker')) && !existsSync(join(main, 'ran.marker')), 'the command ran in the worktree, not the main checkout');
  assert.ok(r.file.startsWith(join(main, SUMMARY_DIR, 'helper-one') + '/'), r.file);
  assert.ok(r.summary.includes(`Worktree: ${wt}\n`), r.summary);
  assert.ok(r.summary.includes(`Git head: ${wtHead}`), r.summary);
  assert.ok(!r.summary.includes(mainHead), 'the main checkout\'s head is not named');
  assert.ok(!existsSync(join(wt, '.claude')), 'nothing is written inside the worktree itself');
  // The = form and a relative folder (from the current folder) work the same way.
  const r2 = runScript(wtWrapper, main, [`--cwd=${join('.claude', 'worktrees', 'helper-one')}`, '--', ...PWD_CMD]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(r2.summary.includes(`Worktree: ${wt}\n`) && r2.summary.includes(`Git head: ${wtHead}`), r2.summary);
});

test('wrong-folder guard: a worktree\'s copy run from the main checkout without --cwd refuses and runs nothing', (t) => {
  const { main, wt, wtWrapper, mainWrapper } = twoTrees(t);
  const r = runScript(wtWrapper, main, ['--', ...PWD_CMD]);
  assert.equal(r.status, 2);
  assert.equal(r.stderr.trim(), `test-summary: this script belongs to ${wt} but you are in ${main}; pass --cwd ${wt} (or cd there).`);
  assert.equal(r.stdout, '');
  assert.ok(!existsSync(join(main, 'ran.marker')) && !existsSync(join(wt, 'ran.marker')), 'the command never ran');
  assert.ok(!existsSync(join(main, SUMMARY_DIR)), 'no summary was written');
  // The other way round too: the main checkout's copy run from inside the worktree.
  const r2 = runScript(mainWrapper, join(wt, 'scripts'), ['--', ...PWD_CMD]);
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /^test-summary: this script belongs to .* but you are in .*; pass --cwd .* \(or cd there\)\.\n$/);
  assert.ok(!existsSync(join(wt, 'scripts', 'ran.marker')) && !existsSync(join(main, SUMMARY_DIR)));
});

test('wrong-folder guard: any folder in the same tree runs as usual; another repository or no git is never refused', (t) => {
  const { main, mainHead, mainWrapper } = twoTrees(t);
  mkdirSync(join(main, 'sub', 'deeper'), { recursive: true });
  const r = runScript(mainWrapper, join(main, 'sub', 'deeper'), ['--', ...PWD_CMD]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(main, 'sub', 'deeper', 'ran.marker')));
  assert.ok(r.summary.includes(`Worktree: ${main}\n`) && r.summary.includes(`Git head: ${mainHead}`), r.summary);
  // A different repository (a project running another project's copy): not refused, runs where it was started.
  const other = repo(t).main;
  const r2 = runScript(mainWrapper, other, ['--', ...PWD_CMD]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(existsSync(join(other, 'ran.marker')));
  // Not in git at all: not refused.
  const plain = tempDir(t);
  assert.equal(runScript(mainWrapper, plain, ['--', ...PWD_CMD]).status, 0);
  assert.ok(existsSync(join(plain, 'ran.marker')));
});

test('--cwd to a missing folder, or to a file, refuses with one line and runs nothing', (t) => {
  const { main, wt, wtWrapper } = twoTrees(t);
  for (const bad of [join(main, 'no-such-folder'), join(wt, 'note.txt')]) {
    const r = runScript(wtWrapper, main, ['--cwd', bad, '--', ...PWD_CMD]);
    assert.equal(r.status, 2);
    assert.equal(r.stderr, `test-summary: --cwd ${bad} is not an existing folder; nothing was run.\n`);
    assert.equal(r.stdout, '');
  }
  assert.ok(!existsSync(join(main, 'ran.marker')) && !existsSync(join(wt, 'ran.marker')));
  assert.ok(!existsSync(join(main, SUMMARY_DIR)), 'no summary was written');
});
