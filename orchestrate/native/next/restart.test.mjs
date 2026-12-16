import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseWorktrees, parseTabs, firstHeadingBlock, stoppedJobs, restart, render, main, HANDOFF_LINES } from './restart.mjs';
import { fakeIo, tempCheckout, SHA, RUNNING } from './fake.test-helper.mjs';

const NOW = new Date('2026-12-16T12:00:00Z');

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

test('firstHeadingBlock: the first heading to the next, at most 20 lines', () => {
  assert.equal(firstHeadingBlock('preamble\n# Today\nline a\nline b\n## Older\nold'), '# Today\nline a\nline b');
  const long = ['# Big', ...Array.from({ length: 40 }, (_, i) => `l${i}`)].join('\n');
  assert.equal(firstHeadingBlock(long).split('\n').length, HANDOFF_LINES);
  assert.equal(firstHeadingBlock('just text\nmore'), 'just text\nmore');
});

function jobsDir(root, jobs) {
  const dir = join(root, '..', `jobs-${Math.random().toString(36).slice(2)}`);
  for (const [id, s] of Object.entries(jobs)) {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(join(dir, id, 'state.json'), typeof s === 'string' ? s : JSON.stringify(s));
    writeFileSync(join(dir, id, 'timeline.jsonl'), 'never read\n');
  }
  return dir;
}

test('stoppedJobs: blocked, stopped and failed jobs in this checkout, recent only; done and other folders left out', () => {
  const root = tempCheckout();
  const at = '2026-12-15T10:00:00Z';
  const dir = jobsDir(root, {
    aaa: { state: 'blocked', tempo: 'blocked', detail: 'waiting on a yes', name: 'lane 1', cwd: join(root, '.claude', 'worktrees', 'l1'), updatedAt: at, resumeSessionId: 's-1' },
    bbb: { state: 'failed', detail: 'exit 1', name: 'lane 2', cwd: root, updatedAt: at, resumeSessionId: 's-2' },
    ccc: { state: 'working', tempo: 'blocked', name: 'lane 3', cwd: root, updatedAt: at },
    ddd: { state: 'done', name: 'finished', cwd: root, updatedAt: at },
    eee: { state: 'failed', name: 'elsewhere', cwd: '/some/other/project', updatedAt: at },
    fff: { state: 'stopped', name: 'old one', cwd: root, updatedAt: '2026-10-01T00:00:00Z' },
    ggg: '{ not json',
  });
  const j = stoppedJobs(dir, root, { now: NOW, days: 7 });
  assert.deepEqual(j.jobs.map((x) => [x.name, x.blocked, x.resume]), [
    ['lane 1', true, 'claude attach "lane 1"'],
    ['lane 2', false, 'claude --resume s-2'],
    ['lane 3', true, 'claude attach "lane 3"'],
  ]);
  assert.equal(j.older, 1);
  assert.equal(j.unread, 1);
  assert.deepEqual(stoppedJobs(join(root, 'no-such'), root, { now: NOW }), { jobs: [], older: 0, unread: 0 });
});

test('restart: pull requests, risky worktrees, jobs, tabs and the handoff, all read-only', async () => {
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
  const dir = jobsDir(root, { aaa: { state: 'blocked', name: 'lane 1', cwd: root, updatedAt: '2026-12-16T09:00:00Z' } });
  const r = await restart({ root, io, handoff: join(root, 'notes', 'handoff.md'), jobsDir: dir });
  assert.deepEqual(r.github.prs.map((p) => [p.number, p.review]), [[3, 'not reviewed'], [4, 'passed']]);
  assert.match(r.github.prs[0].checks, /still running/);
  assert.equal(r.github.prs[1].checks, 'green');
  assert.deepEqual(r.worktrees.atRisk.map((w) => [w.branch, w.uncommitted, w.unpushed, w.why ?? null]), [['dirty', 2, 0, null], ['ahead', 0, 2, null], ['gone', 0, 0, 'its folder is gone (git still lists it)']]);
  assert.equal(r.worktrees.safe, 1);
  assert.equal(r.jobs.jobs[0].blocked, true);
  assert.equal(r.tabs[0].start, 'claude -n main');
  assert.equal(r.handoff.text, '# 16 Dec\nDoing R-A.');
  assert.equal(r.nothing, false);
  for (const c of io.calls) {
    if (c[0] === 'git') assert.ok(['remote', 'worktree', 'status', 'rev-list'].includes(c[3]), c.join(' '));
    if (c[0] === 'gh') assert.ok(['list', 'user'].includes(c[2]), c.join(' '));
  }
  const text = render(r).join('\n');
  assert.match(text, /#3 mine, running · checks: tests is still running · review: not reviewed/);
  assert.match(text, /dirty\): 2 uncommitted change\(s\)/);
  assert.match(text, /ahead\): 2 commit\(s\) on no remote branch/);
  assert.match(text, /lane 1: blocked on a prompt nobody can see · resume: claude attach "lane 1"/);
  assert.match(text, /main \(front door, Claude\) in ~\/Desktop\/sample: claude -n main/);
  assert.match(text, /LAST HANDOFF .*\n {2}# 16 Dec\n {2}Doing R-A\./);
  assert.doesNotMatch(text, /Nothing in flight/);
});

test('restart: nothing at all says "Nothing in flight."; GitHub down says so instead', async () => {
  const root = tempCheckout();
  const empty = await restart({ root, io: fakeIo({ now: NOW }), jobsDir: join(root, 'none') });
  assert.equal(empty.nothing, true);
  assert.equal(render(empty).at(-1), 'Nothing in flight.');
  const down = await restart({ root, io: fakeIo({ ghDown: true, now: NOW }), jobsDir: join(root, 'none'), handoff: join(root, 'missing.md') });
  const text = render(down).join('\n');
  assert.match(text, /GitHub not reachable \(/);
  assert.match(text, /no file there/);
  assert.match(text, /Nothing in flight on this Mac; GitHub could not be read/);
});

test('restart: git that cannot list worktrees is said, not thrown', async () => {
  const root = tempCheckout();
  const r = await restart({ root, io: fakeIo({ worktrees: null, now: NOW }), jobsDir: join(root, 'none') });
  assert.match(r.worktrees.why, /could not list the worktrees/);
});

test('main: flags, --json, and wrong arguments', async () => {
  const root = tempCheckout();
  const out = [];
  assert.equal(await main([root, '--json', '--jobs', join(root, 'none'), '--days', '3'], { io: fakeIo({ now: NOW }), print: (l) => out.push(l) }), 0);
  assert.equal(JSON.parse(out.join('\n')).nothing, true);
  const err = [];
  const p = (l) => err.push(l);
  assert.equal(await main([root, '--handoff'], { io: fakeIo(), print: p }), 1);
  assert.equal(await main([root, '--days', '-1'], { io: fakeIo(), print: p }), 1);
  assert.equal(await main([root, '--nope'], { io: fakeIo(), print: p }), 1);
  assert.match(err.join('\n'), /usage:/);
});
