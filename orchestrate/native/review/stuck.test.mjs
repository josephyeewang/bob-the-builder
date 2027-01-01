// Stuck work (R-RT-1): what the review timer records, and how stuck.mjs says it. Only what Claude Code's agent view
// does not show: a pull request with no review result, one with no checks, and a reviewed green one left unmerged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { KINDS, NO_CHECKS_MIN, UNREVIEWED_HOURS, READY_MIN, ago, asJson, describe, main, newlyStuck, nextStuck, readStuck, writeStuck } from './stuck.mjs';
import { nativeConfig, parseRepos, readRepos, stuckFile } from './config.mjs';

const T0 = new Date('2026-12-16T10:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60_000);
const see = (kind, o = {}) => ({ repo: 'acme/app', pr: 4, title: 'Adds export', head: 'a'.repeat(40), kind, ...o });

test('the clock starts on the first run that sees it, and a pull request is stuck only past its kind\'s limit', () => {
  assert.deepEqual([UNREVIEWED_HOURS, NO_CHECKS_MIN, READY_MIN], [1, 10, 30]);
  assert.deepEqual(Object.keys(KINDS).sort(), ['no-checks', 'ready', 'unreviewed'], 'nothing about sessions or failing checks');
  const r1 = nextStuck({ before: { items: [] }, seen: [see('unreviewed')], now: T0 });
  assert.equal(r1.items[0].since, T0.toISOString());
  assert.equal(r1.items[0].stuck, false);
  const r2 = nextStuck({ before: r1, seen: [see('unreviewed')], now: at(59) });
  assert.equal(r2.items[0].stuck, false);
  const r3 = nextStuck({ before: r2, seen: [see('unreviewed')], now: at(60) });
  assert.equal(r3.items[0].stuck, true);
  assert.equal(r3.items[0].since, T0.toISOString(), 'the first sighting is kept');
  assert.equal(r3.items[0].reason, 'open more than 1 hour with no bob/review result');
  assert.deepEqual(newlyStuck(r2, r3).map((i) => i.pr), [4]);
  assert.deepEqual(newlyStuck(r3, nextStuck({ before: r3, seen: [see('unreviewed')], now: at(70) })), [], 'said once');
  // A new commit starts the clock again; so does a change of kind.
  const moved = nextStuck({ before: r3, seen: [see('unreviewed', { head: 'b'.repeat(40) })], now: at(70) });
  assert.equal(moved.items[0].stuck, false);
  // Gone from the list once it is no longer in that state; a repository not read keeps what it had.
  assert.deepEqual(nextStuck({ before: r3, seen: [], now: at(70) }).items, []);
  // A repository this run tried and could not read keeps its items; one no longer watched (taken out of repos.txt,
  // so not tried at all) is dropped.
  assert.equal(nextStuck({ before: r3, seen: [], failed: new Set(['acme/app']), now: at(70) }).items.length, 1);
  assert.deepEqual(nextStuck({ before: r3, seen: [], failed: new Set(['acme/other']), now: at(70) }).items, []);
  // The other two kinds.
  // Ready to merge is stuck after 30 minutes (the owner's number, 1 Jan 2027), not before.
  const readyFirst = nextStuck({ before: { items: [] }, seen: [see('ready')], now: T0 });
  assert.equal(nextStuck({ before: readyFirst, seen: [see('ready')], now: at(29) }).items[0].stuck, false);
  const ready = nextStuck({ before: readyFirst, seen: [see('ready')], now: at(30) });
  assert.equal(ready.items[0].stuck, true);
  assert.match(ready.items[0].reason, /green and reviewed, but not merged within 30 minutes/);
  const none = nextStuck({ before: nextStuck({ before: { items: [] }, seen: [see('no-checks')], now: T0 }), seen: [see('no-checks')], now: at(10) });
  assert.equal(none.items[0].stuck, true);
  // A pull request whose state this run could not read keeps its clock (it is not dropped and started again).
  const keptOne = nextStuck({ before: r3, seen: [], now: at(70), keep: [{ repo: 'acme/app', pr: 4, head: 'a'.repeat(40) }] });
  assert.deepEqual(keptOne.items, r3.items);
  // A kind from an older file is dropped on reading.
  assert.deepEqual(readStuck('/f', () => JSON.stringify({ updated: T0.toISOString(), items: [see('pending')] })).items, []);
});

test('stuck.mjs says it in plain English, or "Nothing stuck.", and warns when the timer has not run lately', () => {
  const d = tempDir('orch-stuck-');
  const file = join(d, 'stuck.json');
  const lines = [];
  assert.equal(main([], { file, now: T0, print: (l) => lines.push(l) }), 0);
  assert.match(lines[0], /has not recorded anything yet/);
  assert.equal(lines[1], 'Nothing stuck.');
  const first = nextStuck({ before: { items: [] }, seen: [see('unreviewed'), see('ready', { pr: 5, title: 'Fix' })], now: T0 });
  // #5 became ready on a new commit only now, so its clock has just started: not stuck yet, and not printed.
  writeStuck(file, nextStuck({ before: first, seen: [see('unreviewed'), see('ready', { pr: 5, title: 'Fix', head: 'b'.repeat(40) })], now: at(150) }));
  const out = [];
  main([], { file, now: at(160), print: (l) => out.push(l) });
  assert.deepEqual(out, ['1 pull request(s) stuck:', '- acme/app#4 "Adds export": open more than 1 hour with no bob/review result (for 3 hours). https://github.com/acme/app/pull/4']);
  const js = [];
  main(['--json'], { file, now: at(160), print: (l) => js.push(l) });
  assert.deepEqual(JSON.parse(js[0]), [{ repo: 'acme/app', pr: 4, title: 'Adds export', reason: KINDS.unreviewed.reason, since: T0.toISOString() }]);
  const old = [];
  main([], { file, now: at(150 + 3 * 60), print: (l) => old.push(l) });
  assert.match(old[0], /^The review timer last ran 3 hours ago, so this list may be old/);
  assert.equal(main(['--nope'], { file, print: () => {} }), 1);
  assert.deepEqual(asJson({ items: [] }), []);
  assert.equal(ago(T0.toISOString(), at(60 * 50)), '2 days');
  assert.equal(ago(T0.toISOString(), at(95)), '95 minutes');
  assert.deepEqual(describe({ updated: T0.toISOString(), items: [] }, T0), ['Nothing stuck.']);
  // An updated time ahead of this Mac's clock (skew) is not called old.
  assert.deepEqual(describe({ updated: at(30).toISOString(), items: [] }, T0), ['Nothing stuck.']);
  assert.deepEqual(readStuck(join(d, 'missing.json')), { updated: null, items: [] });
});

test('repos.txt: one owner/repo per line, # comments; a bad line or an empty list is refused in plain words', () => {
  assert.deepEqual(parseRepos('# list\nacme/app  # ~/Desktop/app\n\nacme/site\nacme/app\n'), { repos: ['acme/app', 'acme/site'], bad: [] });
  assert.deepEqual(parseRepos('acme app\n').bad, [{ line: 1, text: 'acme app' }]);
  const enoent = () => { const e = new Error('x'); e.code = 'ENOENT'; throw e; };
  assert.throws(() => readRepos('/h/.bob/review/repos.txt', enoent), /does not exist: print one with "node orchestrate\/native\/review\/launchd\.mjs --discover"/);
  assert.throws(() => readRepos('/f', () => '# nothing\n'), /names no repository/);
  assert.throws(() => readRepos('/f', () => 'ok/one\nnot a repo\n'), /line 2 is not owner\/repo/);
  assert.deepEqual(readRepos('/f', () => 'acme/app\n'), ['acme/app']);
  assert.equal(stuckFile('/h'), '/h/.bob/review/stuck.json');
  assert.equal(nativeConfig({ home: '/h', readFile: enoent }).stuckFile, '/h/.bob/review/stuck.json');
});
