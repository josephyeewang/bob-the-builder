import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../shared/test-tmp.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWorktrees, parseTabs, firstHeadingBlock, restart, render, main, HANDOFF_LINES, NATIVE_RESTART } from './restart.mjs';
import { fakeIo, tempCheckout, SHA, RUNNING } from './fake.test-helper.mjs';

const NOW = new Date('2026-12-16T12:00:00Z');
const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('parseWorktrees reads git porcelain output', () => {
  const w = parseWorktrees(`worktree /r\nHEAD ${SHA('1')}\nbranch refs/heads/main\n\nworktree /r/.claude/worktrees/x\nHEAD ${SHA('2')}\ndetached\n\nworktree /r/.claude/worktrees/y\nHEAD ${SHA('3')}\nbranch refs/heads/feat/y\nprunable gitdir file points to non-existent location\n`);
  assert.deepEqual(w.map((x) => [x.path, x.branch, x.prunable]), [['/r', 'main', false], ['/r/.claude/worktrees/x', null, false], ['/r/.claude/worktrees/y', 'feat/y', true]]);
});

test('parseTabs finds the columns by their header words and skips the divider', () => {
  const t = parseTabs([
    '# Tabs', '', '| Name | Role | AI | Folder | Start line |', '|---|---|:-:|---|---|',
    '| main | front door | Claude | `~/Desktop/sample` | `claude -n main` |',
    '| lane 2 | helper | Codex | ~/Desktop/sample/.claude/worktrees/l2 | codex resume l2 |', '',
  ].join('\n'));
  assert.deepEqual(t, [
    { name: 'main', role: 'front door', ai: 'Claude', folder: '~/Desktop/sample', start: 'claude -n main' },
    { name: 'lane 2', role: 'helper', ai: 'Codex', folder: '~/Desktop/sample/.claude/worktrees/l2', start: 'codex resume l2' },
  ]);
  assert.deepEqual(parseTabs('no table here'), []);
});

test('parseTabs reads the template\'s own front door row: code marks come off in pairs, not as one span', () => {
  const template = readFileSync(join(BOB, 'templates', 'bob-tabs.md'), 'utf8');
  const [front] = parseTabs(template);
  assert.equal(front.name, 'front door');
  assert.equal(front.ai, 'Claude Code');
  assert.equal(front.folder, '.');
  assert.equal(front.start, 'claude in the project folder, then /bob');
});

test('tabs.md rows are tabs you may want to reopen, never work in flight', async () => {
  const root = tempCheckout();
  mkdirSync(join(root, '.bob'), { recursive: true });
  writeFileSync(join(root, '.bob', 'tabs.md'), readFileSync(join(BOB, 'templates', 'bob-tabs.md'), 'utf8'));
  const r = await restart({ root, io: fakeIo({ now: NOW }) });
  assert.equal(r.tabs.length, 1);
  assert.equal(r.nothing, true);
  const text = render(r).join('\n');
  assert.match(text, /TABS YOU MAY WANT TO REOPEN \(\.bob\/tabs\.md\).*\n {2}front door \(.*\) in \.: claude in the project folder, then \/bob/);
  assert.equal(render(r).at(-1), 'Nothing in flight.');
});

test('firstHeadingBlock: the first heading to the next, at most 20 lines', () => {
  assert.equal(firstHeadingBlock('preamble\n# Today\nline a\nline b\n## Older\nold'), '# Today\nline a\nline b');
  const long = ['# Big', ...Array.from({ length: 40 }, (_, i) => `l${i}`)].join('\n');
  assert.equal(firstHeadingBlock(long).split('\n').length, HANDOFF_LINES);
  assert.equal(firstHeadingBlock('just text\nmore'), 'just text\nmore');
});

test('restart: pull requests, risky worktrees, the native restart line, tabs and the handoff, all read-only', async () => {
  const root = tempCheckout({
    '.bob/tabs.md': '| name | role | AI | folder | start line |\n|---|---|---|---|---|\n| main | front door | Claude | ~/Desktop/sample | claude -n main |\n',
    'notes/handoff.md': 'intro\n# 16 Dec\nDoing R-A.\n## Before\nold\n',
  });
  const wt = (n) => join(root, '.claude', 'worktrees', n);
  for (const n of ['dirty', 'ahead', 'clean']) mkdirSync(wt(n), { recursive: true });
  const io = fakeIo({
    prs: [
      { number: 3, title: 'mine, running', checks: RUNNING },
      { number: 4, title: 'mine, reviewed', checks: [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }, { __typename: 'StatusContext', context: 'bob/review', state: 'SUCCESS' }] },
      { number: 5, title: 'not mine', author: 'someone-else' },
    ],
    worktrees: [`worktree ${root}`, 'branch refs/heads/main', '', ...['dirty', 'ahead', 'clean', 'gone'].flatMap((n) => [`worktree ${wt(n)}`, `branch refs/heads/${n}`, '']), 'worktree /elsewhere/wt', 'branch refs/heads/z', ''].join('\n'),
    wtState: { [wt('dirty')]: { status: ' M a.mjs\n?? b.mjs\n' }, [wt('ahead')]: { ahead: 2 } },
    now: NOW,
  });
  const r = await restart({ root, io, handoff: join(root, 'notes', 'handoff.md') });
  assert.deepEqual(r.github.prs.map((p) => [p.number, p.review]), [[3, 'not reviewed'], [4, 'passed']]);
  assert.match(r.github.prs[0].checks, /still running/);
  assert.equal(r.github.prs[1].checks, 'green');
  assert.deepEqual(r.worktrees.atRisk.map((w) => [w.branch, w.uncommitted, w.unpushed, w.why ?? null]), [['dirty', 2, 0, null], ['ahead', 0, 2, null], ['gone', 0, 0, 'its folder is gone (git still lists it)']]);
  assert.equal(r.worktrees.safe, 1);
  assert.equal(r.native, NATIVE_RESTART);
  assert.equal(r.tabs[0].start, 'claude -n main');
  assert.equal(r.handoff.text, '# 16 Dec\nDoing R-A.');
  assert.equal(r.nothing, false);
  // Thin: only git and gh, read-only; no record of sessions and nothing of Claude's own is read.
  for (const c of io.calls) {
    assert.ok(c[0] === 'git' || c[0] === 'gh', c.join(' '));
    if (c[0] === 'git') assert.ok(['remote', 'worktree', 'status', 'rev-list'].includes(c[3]), c.join(' '));
    if (c[0] === 'gh') assert.ok(['list', 'user'].includes(c[2]), c.join(' '));
  }
  assert.equal('jobs' in r, false);
  const text = render(r).join('\n');
  assert.match(text, /#3 mine, running · checks: tests is still running · review: not reviewed/);
  assert.match(text, /dirty\): 2 uncommitted change\(s\)/);
  assert.match(text, /ahead\): 2 commit\(s\) on no remote branch/);
  assert.match(text, /CLAUDE SESSIONS\n {2}Claude sessions: run `claude agents`.*`claude respawn <id>`.*`claude attach <id\|name>`/);
  assert.match(text, /TABS YOU MAY WANT TO REOPEN.*\n {2}main \(front door, Claude\) in ~\/Desktop\/sample: claude -n main/);
  assert.match(text, /LAST HANDOFF .*\n {2}# 16 Dec\n {2}Doing R-A\./);
  assert.doesNotMatch(text, /Nothing in flight/);
});

test('restart: nothing at all says "Nothing in flight."; GitHub down says it couldn\'t check everything instead', async () => {
  const root = tempCheckout();
  const empty = await restart({ root, io: fakeIo({ now: NOW }) });
  assert.equal(empty.nothing, true);
  assert.deepEqual(empty.unchecked, []);
  assert.equal(render(empty).at(-1), 'Nothing in flight.');
  const down = await restart({ root, io: fakeIo({ ghDown: true, now: NOW }), handoff: join(root, 'missing.md') });
  const text = render(down).join('\n');
  assert.match(text, /GitHub not reachable \(/);
  assert.match(text, /no file there/);
  assert.match(render(down).at(-1), /^Couldn't check everything: GitHub \(.*error connecting.*\)\.$/);
  assert.doesNotMatch(text, /Nothing in flight/);
});

test('restart: git that cannot list worktrees is said, not thrown, and is never "Nothing in flight."', async () => {
  const root = tempCheckout();
  const r = await restart({ root, io: fakeIo({ worktrees: null, now: NOW }) });
  assert.match(r.worktrees.why, /could not list the worktrees/);
  assert.equal(r.nothing, true);
  const last = render(r).at(-1);
  assert.match(last, /^Couldn't check everything: worktrees \(git could not list the worktrees \(fatal: not a git repository\)\)\.$/);
  // Both unread: both named.
  const both = await restart({ root, io: fakeIo({ worktrees: null, ghDown: true, now: NOW }) });
  assert.match(render(both).at(-1), /^Couldn't check everything: GitHub \(.*\); worktrees \(.*\)\.$/);
});

test('main: --json, and wrong arguments', async () => {
  const root = tempCheckout();
  const out = [];
  assert.equal(await main([root, '--json'], { io: fakeIo({ now: NOW }), print: (l) => out.push(l) }), 0);
  assert.equal(JSON.parse(out.join('\n')).nothing, true);
  const err = [];
  const p = (l) => err.push(l);
  assert.equal(await main([root, '--handoff'], { io: fakeIo(), print: p }), 1);
  assert.equal(await main([root, '--days', '3'], { io: fakeIo(), print: p }), 1);
  assert.equal(await main([root, '--nope'], { io: fakeIo(), print: p }), 1);
  assert.match(err.join('\n'), /usage:/);
});
