// A ticked lesson becomes a proposed check: fakes for git, gh and add-row-native; no real GitHub, no real repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { rowPath, rowYaml } from '../../ao/blueprint/rows.mjs';
import { findTicked, newlyTicked, proposeTicked, recordFile, rowFields, target } from './propose.mjs';
import { tickedClasses, tickedLines } from './ticks.mjs';
import { run as lessons } from './lessons.mjs';

const NOW = new Date(2026, 11, 14, 8, 0, 0);
const PRIVATE_NAME = 'Acmecorp';
const GROUPS = [
  { class: 'missing-test', problem: `a change shipped without a test for ${PRIVATE_NAME}`, proposal: 'a check that fails a pull request adding code with no test beside it', layer: 'bob', rung: 2, occasions: 3, evidence: [] },
  { class: 'wrong-total', problem: 'a total was off', proposal: 'recompute every shown total a second way', layer: 'project', rung: 3, occasions: 2, evidence: [] },
];

function lessonsHome({ md = '1. [x] a change shipped without a test — seen on 3 occasions `missing-test`\n2. [ ] a total was off `wrong-total`\n', day = '2026-12-07', groups = GROUPS } = {}) {
  const home = tempDir('orch-propose-');
  const dir = join(home, '.bob', 'lessons');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${day}.md`), md);
  writeFileSync(join(dir, `${day}.bundle.json`), JSON.stringify({ items: [], result: { groups } }));
  return home;
}

/** Fake git and gh, and a fake add-row-native: answers like the real ones and records every call. */
/**
 * onOrigin: the lesson's branch is already on origin (a same-day retry); its pushed commit holds the row when
 * originRow. prList: what `gh pr list --head` answers: '' none open, a url, or null when GitHub can't be asked.
 */
function fakeWorld({ visibility = 'PUBLIC', fail = null, ghThrows = false, onAsk = () => {}, onOrigin = false, originRow = true, prList = '' } = {}) {
  const root = tempDir('orch-propose-repo-');
  const calls = [];
  const rows = [];
  const run = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args, cwd: opts.cwd, input: opts.input });
    const a = args.join(' ');
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (fail && a.includes(fail)) return { code: 1, stdout: '', stderr: `${fail} refused` };
    if (cmd === 'git' && a === 'rev-parse --show-toplevel') return ok(`${root}\n`);
    if (cmd === 'git' && a === 'remote get-url origin') return ok('https://github.com/o/demo-app.git\n');
    if (cmd === 'git' && a.startsWith('symbolic-ref')) return ok('origin/main\n');
    if (cmd === 'gh' && args[0] === 'repo') return ok(`${visibility}\n`);
    if (cmd === 'git' && args[0] === 'ls-remote') return onOrigin ? ok(`abc\trefs/heads/${args[4]}\n`) : { code: 2, stdout: '', stderr: '' };
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return prList === null ? { code: 1, stdout: '', stderr: 'offline' } : ok(prList ? `${prList}\n` : '');
    if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const wt = join(opts.cwd, args[4]);
      mkdirSync(wt, { recursive: true });
      if (String(args[5]).startsWith('origin/lesson/') && originRow) {
        // The branch pushed earlier: its commit holds the row, trigger already set.
        mkdirSync(join(wt, 'docs', 'blueprint', 'rows'), { recursive: true });
        writeFileSync(rowPath(wt, 'R-LS-1'), rowYaml({ id: 'R-LS-1', what: 'x', module: 'LS', milestone: null, capability: null, owner: 'owner', date: null, trigger: 'needs your go: proposed from lesson 2026-12-07#1', done_when: 'y', status: 'planned', receipts: [] }));
      }
      return ok();
    }
    if (cmd === 'gh' && args[0] === 'api') { onAsk(); if (ghThrows) throw new Error('the run stopped'); return ok(JSON.stringify({ number: 7, html_url: 'https://github.com/o/demo-app/pull/7' })); }
    return ok();
  };
  // add-row-native's path mode, as addRowNative answers: unless asked for a planned row, it writes a building one,
  // with a go already given.
  const addRow = ({ root: wt, title, pass, module, now, status = 'building' }) => {
    rows.push({ wt, title, pass, module, now, status });
    const id = 'R-LS-1';
    const row = { id, what: title, module, milestone: null, capability: null, owner: 'owner', date: null, trigger: status === 'building' ? 'the owner said go on 2026-12-14' : 'needs your go: added on 2026-12-14', done_when: pass, status, receipts: [] };
    mkdirSync(join(wt, 'docs', 'blueprint', 'rows'), { recursive: true });
    writeFileSync(rowPath(wt, id), rowYaml(row));
    return { ok: true, id, changed: [rowPath(wt, id), join(wt, 'docs', 'blueprint', 'BLUEPRINT.md')] };
  };
  const refreshed = [];
  const refresh = (o) => { refreshed.push(o); return { ok: true, problems: [], notes: [] }; };
  const factTwice = () => ({ status: 1, stdout: 'already failing on main', stderr: '' });
  return { root, calls, rows, run, addRow, refresh, refreshed, factTwice };
}

test('ticks: one reader for the proposer and the scorecard', () => {
  const md = '1. [x] one `a`\n2. [ ] two `b`\n 3. [X] three `c`\n- [x] not numbered `d`\n';
  assert.deepEqual(tickedLines(md), [{ n: 1, class: 'a' }, { n: 3, class: 'c' }]);
  assert.deepEqual([...tickedClasses(md)], ['a', 'c']);
});

test('propose: ticked lines are matched to their bundle; an edited list is skipped, not guessed', () => {
  const home = lessonsHome();
  const dir = join(home, '.bob', 'lessons');
  writeFileSync(join(dir, '2026-11-30.md'), '1. [x] renamed `something-else`\n');
  writeFileSync(join(dir, '2026-11-30.bundle.json'), JSON.stringify({ result: { groups: GROUPS } }));
  writeFileSync(join(dir, '2026-11-23.md'), '1. [x] no bundle `missing-test`\n');
  const r = findTicked(dir);
  assert.deepEqual(r.ticked.map((t) => t.lesson), ['2026-12-07#1']);
  assert.equal(r.skipped.length, 2);
  assert.match(r.skipped.join('\n'), /2026-11-23: its bundle can't be read/);
  assert.match(r.skipped.join('\n'), /line 1 of the bundle is `missing-test`, so the list was edited/);
  // Proposed once: a class in the record, or ticked again in a later list, is not proposed again.
  const again = [...r.ticked, { ...r.ticked[0], lesson: '2026-12-14#1' }];
  assert.equal(newlyTicked(again, { proposed: {} }).length, 1);
  assert.equal(newlyTicked(again, { proposed: { 'missing-test': {} } }).length, 0);
});

test('propose: --dry-run says what it would open and runs nothing', async () => {
  const home = lessonsHome();
  const w = fakeWorld();
  const r = await proposeTicked({ home, to: w.root, dryRun: true, run: w.run, now: NOW });
  assert.equal(r.code, 0);
  assert.equal(w.calls.length, 0);
  assert.match(r.lines.join('\n'), /would propose lesson 2026-12-07#1 \(`missing-test`\) into .*: a check that fails a pull request/);
  assert.equal(existsSync(recordFile(home)), false);
});

test('propose: a ticked lesson opens one pull request adding a planned row that needs your go; it is recorded and not proposed again', async () => {
  const home = lessonsHome();
  const w = fakeWorld({ visibility: 'PUBLIC' });
  const r = await proposeTicked({ home, to: w.root, run: w.run, now: NOW, refresh: w.refresh, addRow: w.addRow, factTwice: w.factTwice, privateWords: [] });
  assert.equal(r.code, 0, r.lines.join('\n'));
  const seq = w.calls.map((c) => `${c.cmd} ${c.args[0]}`);
  assert.deepEqual(seq, ['git rev-parse', 'git remote', 'git symbolic-ref', 'gh repo', 'git fetch', 'git ls-remote', 'git worktree', 'git add', 'git add', 'git commit', 'git push', 'gh api', 'git worktree']);
  // Nothing from the lessons list is on a command line: only fixed words, the worktree's path and the branch.
  for (const c of w.calls) assert.equal(c.args.some((x) => /check|lesson 2026|test beside/.test(x)), false, c.args.join(' '));
  const wt = join(w.root, '.claude', 'worktrees', 'lesson-missing-test-20261214');
  assert.deepEqual(w.rows.map((x) => [x.wt, x.title, x.module]), [[wt, GROUPS[0].proposal, 'LS']]);
  assert.match(w.rows[0].pass, /^the check catches a repeat of the problem of lesson 2026-12-07#1/);
  // The row says it needs the owner's go: it is asked for as planned (add-row-native's default is a go already given).
  assert.equal(w.rows[0].status, 'planned');
  const row = readFileSync(rowPath(wt, 'R-LS-1'), 'utf8');
  assert.match(row, /trigger: "needs your go: proposed from lesson 2026-12-07#1"/);
  assert.match(row, /status: "planned"/);
  const worktreeAdd = w.calls.find((c) => c.args[0] === 'worktree' && c.args[1] === 'add');
  assert.deepEqual(worktreeAdd.args, ['worktree', 'add', '-b', 'lesson/missing-test-20261214', join('.claude', 'worktrees', 'lesson-missing-test-20261214'), 'origin/HEAD']);
  assert.equal(worktreeAdd.cwd, w.root);
  const commit = w.calls.find((c) => c.args[0] === 'commit');
  assert.equal(commit.cwd, wt);
  assert.match(commit.input, /No row: proposed check from lesson 2026-12-07#1/);
  const push = w.calls.find((c) => c.args[0] === 'push');
  assert.deepEqual(push.args, ['push', '-q', '-u', 'origin', 'HEAD']);
  const prCall = w.calls.find((c) => c.cmd === 'gh' && c.args[0] === 'api');
  const pr = JSON.parse(prCall.input);
  assert.equal(pr.head, 'lesson/missing-test-20261214');
  assert.equal(pr.base, 'main');
  assert.ok(pr.body.startsWith('No row: proposed check from lesson 2026-12-07#1\n'), pr.body);
  pr.input = pr.body;
  // Public repository: the problem's own words never leave this Mac.
  assert.equal(pr.input.includes(PRIVATE_NAME), false);
  assert.equal(row.includes(PRIVATE_NAME), false);
  assert.equal(w.calls.some((c) => c.args.join(' ').includes('merge')), false, 'never merges');
  const rec = JSON.parse(readFileSync(recordFile(home), 'utf8'));
  assert.deepEqual(rec.proposed['missing-test'], { state: 'opened', lesson: '2026-12-07#1', repo: 'o/demo-app', branch: 'lesson/missing-test-20261214', row: 'R-LS-1', pr: 'https://github.com/o/demo-app/pull/7', at: NOW.toISOString() });
  // The next run proposes nothing new.
  const again = fakeWorld();
  const r2 = await proposeTicked({ home, to: again.root, run: again.run, now: NOW, refresh: again.refresh, addRow: again.addRow, factTwice: again.factTwice });
  assert.equal(r2.code, 0);
  assert.equal(again.calls.length, 0);
  assert.match(r2.lines.join('\n'), /no newly ticked lesson to propose \(1 ticked, 1 proposed before\)/);
});

test('propose: a private repository gets the problem\'s words; a public one refuses a proposal holding a private word', async () => {
  const priv = fakeWorld({ visibility: 'PRIVATE' });
  const h1 = lessonsHome();
  assert.equal((await proposeTicked({ home: h1, to: priv.root, run: priv.run, now: NOW, refresh: priv.refresh, addRow: priv.addRow, factTwice: priv.factTwice })).code, 0);
  assert.match(JSON.parse(priv.calls.find((c) => c.cmd === 'gh' && c.args[0] === 'api').input).body, /Repeated problem: a change shipped without a test for Acmecorp/);

  const groups = [{ ...GROUPS[0], proposal: `a check for the ${PRIVATE_NAME} importer` }, GROUPS[1]];
  const h2 = lessonsHome({ groups });
  const pub = fakeWorld({ visibility: 'PUBLIC' });
  const r = await proposeTicked({ home: h2, to: pub.root, run: pub.run, now: NOW, refresh: pub.refresh, addRow: pub.addRow, factTwice: pub.factTwice, privateWords: ['acmecorp'] });
  assert.equal(r.code, 1);
  assert.match(r.lines.join('\n'), /names one of your private words \("acmecorp"\) and o\/demo-app is public/);
  assert.equal(pub.calls.some((c) => c.args[0] === 'push'), false);
  assert.equal(existsSync(recordFile(h2)), false);
  const t = { lesson: 'x#1', class: 'k', group: GROUPS[0] };
  assert.equal(rowFields(t, { isPublic: true }).doneWhen.includes(PRIVATE_NAME), false);
  // Visibility that can't be read counts as public.
  const blind = fakeWorld({ fail: 'repo view' });
  const tg = await target(blind.root, blind.run);
  assert.equal(tg.ok, true);
  assert.equal(tg.isPublic, true);
});

test('propose: a failed push is reported, the worktree is removed, and the lesson is tried again next run', async () => {
  const home = lessonsHome();
  const w = fakeWorld({ fail: 'push' });
  const r = await proposeTicked({ home, to: w.root, run: w.run, now: NOW, refresh: w.refresh, addRow: w.addRow, factTwice: w.factTwice });
  assert.equal(r.code, 1);
  assert.match(r.lines.join('\n'), /could not propose lesson 2026-12-07#1 \(`missing-test`\): pushing the branch failed/);
  // The worktree goes, and so does the failed proposal's local branch, so a retry the same day starts clean.
  assert.deepEqual(w.calls.slice(-2).map((c) => c.args.slice(0, 3)), [['worktree', 'remove', '--force'], ['branch', '-D', 'lesson/missing-test-20261214']]);
  assert.equal(existsSync(recordFile(home)), false);
  const retry = fakeWorld();
  assert.equal((await proposeTicked({ home, to: retry.root, run: retry.run, now: NOW, refresh: retry.refresh, addRow: retry.addRow, factTwice: retry.factTwice })).code, 0);
  // A Blueprint check that fails stops it before anything is committed.
  const bad = fakeWorld();
  const r2 = await proposeTicked({ home: lessonsHome(), to: bad.root, run: bad.run, now: NOW, addRow: bad.addRow, factTwice: bad.factTwice, refresh: () => ({ ok: false, problems: ['schema says no'] }) });
  assert.equal(r2.code, 1);
  assert.match(r2.lines.join('\n'), /the Blueprint checks fail with the row: schema says no/);
  assert.equal(bad.calls.some((c) => c.args[0] === 'commit'), false);
});

test('propose: the "fact written once" result from before the row is handed to the page check, as add-row-native does', async () => {
  const w = fakeWorld();
  await proposeTicked({ home: lessonsHome(), to: w.root, run: w.run, now: NOW, refresh: w.refresh, addRow: w.addRow, factTwice: w.factTwice });
  assert.equal(w.refreshed.length, 1);
  assert.deepEqual(w.refreshed[0].factTwiceBefore, { status: 1, stdout: 'already failing on main', stderr: '' });
});

test('propose: proposed.json says "opening" before the pull request is asked for, "opened" after; a run that stops mid-ask is never opened twice', async () => {
  const home = lessonsHome();
  const states = [];
  const w = fakeWorld({ onAsk: () => states.push(JSON.parse(readFileSync(recordFile(home), 'utf8')).proposed['missing-test'].state) });
  assert.equal((await proposeTicked({ home, to: w.root, run: w.run, now: NOW, refresh: w.refresh, addRow: w.addRow, factTwice: w.factTwice })).code, 0);
  assert.deepEqual(states, ['opening']);
  assert.equal(JSON.parse(readFileSync(recordFile(home), 'utf8')).proposed['missing-test'].state, 'opened');

  // The ask itself stops and GitHub can't then be asked either (the outcome is unknown): the entry stays "opening" and
  // the next run asks the owner to check instead of opening a second pull request.
  const h2 = lessonsHome();
  const stop = fakeWorld({ ghThrows: true, prList: null });
  const r = await proposeTicked({ home: h2, to: stop.root, run: stop.run, now: NOW, refresh: stop.refresh, addRow: stop.addRow, factTwice: stop.factTwice });
  assert.equal(r.code, 1);
  assert.match(r.lines.join('\n'), /it stays recorded as "opening": check GitHub before proposing it again/);
  assert.equal(JSON.parse(readFileSync(recordFile(h2), 'utf8')).proposed['missing-test'].state, 'opening');
  const next = fakeWorld();
  const r2 = await proposeTicked({ home: h2, to: next.root, run: next.run, now: NOW, refresh: next.refresh, addRow: next.addRow, factTwice: next.factTwice });
  assert.equal(next.calls.length, 0, 'nothing is opened again');
  assert.match(r2.lines.join('\n'), /check by hand: lesson 2026-12-07#1 \(`missing-test`\) was being opened on .* \(branch lesson\/missing-test-20261214\)/);

  // GitHub answers "no" (nothing was opened): the entry is taken out, so the next run tries again.
  const h3 = lessonsHome();
  const no = fakeWorld({ fail: 'pulls' });
  assert.equal((await proposeTicked({ home: h3, to: no.root, run: no.run, now: NOW, refresh: no.refresh, addRow: no.addRow, factTwice: no.factTwice })).code, 1);
  assert.deepEqual(JSON.parse(readFileSync(recordFile(h3), 'utf8')).proposed, {});
  assert.ok(no.calls.some((c) => c.cmd === 'gh' && c.args[0] === 'pr' && c.args[1] === 'list'), 'GitHub is asked before the entry is cleared');
});

test('propose: GitHub errors but did open the pull request: it is found by its branch and recorded as opened', async () => {
  for (const opts of [{ fail: 'pulls' }, { ghThrows: true }]) {
    const home = lessonsHome();
    const w = fakeWorld({ ...opts, prList: 'https://github.com/o/demo-app/pull/9' });
    const r = await proposeTicked({ home, to: w.root, run: w.run, now: NOW, refresh: w.refresh, addRow: w.addRow, factTwice: w.factTwice });
    assert.equal(r.code, 0, JSON.stringify(opts));
    const e = JSON.parse(readFileSync(recordFile(home), 'utf8')).proposed['missing-test'];
    assert.equal(e.state, 'opened');
    assert.equal(e.pr, 'https://github.com/o/demo-app/pull/9');
  }
});

test('propose: a same-day retry whose branch is already on origin reuses it instead of failing', async () => {
  // Pushed before, no pull request open: the pushed branch and its row are reused; nothing new is committed or pushed.
  const home = lessonsHome();
  const w = fakeWorld({ onOrigin: true });
  const r = await proposeTicked({ home, to: w.root, run: w.run, now: NOW, refresh: w.refresh, addRow: w.addRow, factTwice: w.factTwice });
  assert.equal(r.code, 0, r.lines.join('\n'));
  const add = w.calls.find((c) => c.args[0] === 'worktree' && c.args[1] === 'add');
  assert.deepEqual(add.args, ['worktree', 'add', '-B', 'lesson/missing-test-20261214', join('.claude', 'worktrees', 'lesson-missing-test-20261214'), 'origin/lesson/missing-test-20261214']);
  assert.equal(w.rows.length, 0, 'no second row');
  assert.equal(w.calls.some((c) => c.args[0] === 'push' || c.args[0] === 'commit'), false);
  const e = JSON.parse(readFileSync(recordFile(home), 'utf8')).proposed['missing-test'];
  assert.deepEqual([e.state, e.row], ['opened', 'R-LS-1']);
  // Pushed before without the row (it stopped mid-way): the row is added on top and pushed, a fast-forward.
  const bare = fakeWorld({ onOrigin: true, originRow: false });
  assert.equal((await proposeTicked({ home: lessonsHome(), to: bare.root, run: bare.run, now: NOW, refresh: bare.refresh, addRow: bare.addRow, factTwice: bare.factTwice })).code, 0);
  assert.equal(bare.rows.length, 1);
  assert.ok(bare.calls.some((c) => c.args[0] === 'push'));
  // Pushed and its pull request already open: recorded, nothing else done.
  const h3 = lessonsHome();
  const open = fakeWorld({ onOrigin: true, prList: 'https://github.com/o/demo-app/pull/8' });
  const r3 = await proposeTicked({ home: h3, to: open.root, run: open.run, now: NOW, refresh: open.refresh, addRow: open.addRow, factTwice: open.factTwice });
  assert.match(r3.lines.join('\n'), /pull\/8 \(it was already open\)/);
  assert.equal(open.calls.some((c) => c.args[0] === 'worktree'), false);
  assert.equal(JSON.parse(readFileSync(recordFile(h3), 'utf8')).proposed['missing-test'].state, 'opened');
});

test('lessons run: proposes after writing the list, keeps stdout to the path, and notes the proposals in the list', async () => {
  const home = lessonsHome();
  const seen = [];
  const propose = async (o) => { seen.push(o); return { code: 0, lines: ['proposed lesson 2026-12-07#1 (`missing-test`): row R-LS-1, https://github.com/o/demo-app/pull/7'] }; };
  const io = { gh: async () => ({ code: 0, stdout: '[]', stderr: '' }), git: async () => ({ code: 0, stdout: '', stderr: '' }), claude: async () => ({ code: 0, stdout: JSON.stringify({ result: '{"groups":[]}' }), stderr: '' }) };
  const out = [];
  const warn = [];
  const code = await lessons({ argv: ['--skip', 'memory', '--skip', 'github', '--skip', 'commits', '--skip', 'extra', '--dry-run'], home, io, now: NOW, knownChecks: ['x'], propose, print: (l) => out.push(l), warn: (l) => warn.push(l) });
  assert.equal(code, 0, warn.join('\n'));
  assert.equal(out.length, 1);
  assert.equal(seen[0].dryRun, true);
  assert.equal(seen[0].home, home);
  const list = readFileSync(out[0], 'utf8');
  assert.match(list, /A tick opens a proposed change \(a pull request\) on the next run; nothing merges without your go\./);
  assert.match(list, /## Proposed checks \(dry run: nothing opened\)\n\n- proposed lesson 2026-12-07#1/);
  const skipped = [];
  await lessons({ argv: ['--skip', 'memory', '--skip', 'github', '--skip', 'commits', '--skip', 'extra', '--no-propose'], home, io, now: NOW, knownChecks: ['x'], propose: async () => { skipped.push(1); return { code: 0, lines: [] }; }, print: () => {}, warn: () => {} });
  assert.equal(skipped.length, 0);
});

// D-060: the files the page builder refilled outside docs/blueprint/ are staged with the row, as the tick and add-row do,
// by fixed words (git add -u in the fresh worktree), so no path from a file reaches the command line.
test('propose: the files the page builder refilled are staged with the row, by fixed words', async () => {
  const home = lessonsHome();
  const w = fakeWorld();
  const wt = join(w.root, '.claude', 'worktrees', 'lesson-missing-test-20261214');
  const r = await proposeTicked({ home, to: w.root, run: w.run, now: NOW, refresh: w.refresh, addRow: w.addRow, factTwice: w.factTwice });
  assert.equal(r.code, 0, r.lines.join('\n'));
  const adds = w.calls.filter((c) => c.cmd === 'git' && c.args[0] === 'add');
  assert.deepEqual(adds.map((c) => c.args), [['add', '--', 'docs/blueprint'], ['add', '-u']]);
  assert.ok(adds.every((c) => c.cwd === wt));
});
