// The lock: taken without waiting, given back only by its taker, taken over once it is a dead pass's; withLock is the same pair.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { START_ISO } from '../../modules/M9-record/lock.mjs';
import { takeLock, releaseLock, lockHeld, withLock } from './lock.mjs';

const STALE = 60_000;
const holder = (dir) => JSON.parse(readFileSync(join(dir, 'holder.json'), 'utf8'));

test('takeLock: one holder at a time; releaseLock gives it back', () => {
  const dir = tempDir('orch-lock-');
  const mine = takeLock(dir, 'job', STALE);
  assert.equal(mine.dir, join(dir, 'job.lock'));
  assert.equal(lockHeld(dir, 'job', STALE), true);
  assert.equal(takeLock(dir, 'job', STALE), null, 'held: a second taker gets nothing, and does not wait');
  assert.ok(takeLock(dir, 'other', STALE), 'another name is another lock');
  assert.equal(releaseLock(mine), true);
  assert.deepEqual([existsSync(mine.dir), lockHeld(dir, 'job', STALE)], [false, false]);
  assert.ok(takeLock(dir, 'job', STALE));
});

test('a lock older than staleMs is a dead pass\'s: it is not held, and is taken over', () => {
  const dir = tempDir('orch-lock-');
  const dead = takeLock(dir, 'job', STALE);
  const old = new Date(Date.now() - 2 * STALE);
  utimesSync(dead.dir, old, old);
  assert.equal(lockHeld(dir, 'job', STALE), false);
  assert.equal(takeLock(dir, 'job', STALE).dir, dead.dir);
  assert.equal(lockHeld(dir, 'job', STALE), true, 'the new holder\'s lock is fresh');
});

test('releaseLock removes only a lock that is still its taker\'s: one taken over meanwhile is left', () => {
  const dir = tempDir('orch-lock-');
  // A pass ran past staleMs; a second pass took its lock over.
  const first = takeLock(dir, 'job', STALE);
  const second = takeLock(dir, 'job', STALE, Date.now() + 2 * STALE);
  assert.ok(second);
  assert.notEqual(first.nonce, second.nonce);
  // The first pass ends and gives "its" lock back: the lock is the second's now, and stays.
  assert.equal(releaseLock(first), false);
  assert.equal(lockHeld(dir, 'job', STALE), true, 'the second pass still holds it');
  assert.equal(holder(second.dir).nonce, second.nonce);
  assert.equal(takeLock(dir, 'job', STALE), null);
  // Its own taker gives it back. A second release, and a release of nothing, do nothing.
  assert.equal(releaseLock(second), true);
  assert.equal(existsSync(second.dir), false);
  assert.deepEqual([releaseLock(second), releaseLock(null), releaseLock(join(dir, 'job.lock'))], [false, false, false]);
  // A lock whose record can't be read is not removed by anyone's handle; one with no record at all is the taker's, as before.
  const third = takeLock(dir, 'job', STALE);
  writeFileSync(join(third.dir, 'holder.json'), 'not json');
  assert.equal(releaseLock(third), false);
  rmSync(join(third.dir, 'holder.json'));
  assert.equal(releaseLock(third), true);
});

// A made-up set of processes: { pid: start time } for the ones running; `me` takes locks.
const as = (me, alive, more = {}) => ({
  probe: { kill: (p) => { if (!(p in alive)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' }); }, pidStart: (p) => alive[p] ?? null },
  self: { pid: me, start: () => alive[me] ?? null },
  ...more,
});

test('a lock names its holder: the process id, when that process started (UTC, one shape) and this taking\'s own word', () => {
  const dir = tempDir('orch-lock-');
  const mine = takeLock(dir, 'job', STALE);
  const h = holder(mine.dir);
  assert.equal(h.pid, process.pid);
  assert.match(h.pid_start, START_ISO, 'the record module\'s start time, never ps\'s local words');
  assert.equal(h.nonce, mine.nonce);
  assert.equal(lockHeld(dir, 'job', STALE), true, 'its holder, this process, is running');
});

test('a running holder stays the holder under another time zone and language', () => {
  const dir = tempDir('orch-lock-');
  const mine = takeLock(dir, 'job', STALE);
  const before = { TZ: process.env.TZ, LC_ALL: process.env.LC_ALL, LANG: process.env.LANG };
  try {
    // Whoever looks at the lock next runs in another time zone and language (a login shell, launchd, a trip).
    for (const [tz, lang] of [['Asia/Tokyo', 'ja_JP.UTF-8'], ['America/Los_Angeles', 'fr_FR.UTF-8'], ['Pacific/Kiritimati', 'de_DE.UTF-8']]) {
      Object.assign(process.env, { TZ: tz, LC_ALL: lang, LANG: lang });
      assert.equal(lockHeld(dir, 'job', STALE), true, `${tz} ${lang}: this process still holds it`);
      assert.equal(takeLock(dir, 'job', STALE), null, `${tz} ${lang}: it is not taken over`);
    }
  } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(holder(mine.dir).nonce, mine.nonce);
  // A start time recorded in any other shape (ps's local words) can't be compared, so it never says "another process".
  writeFileSync(join(mine.dir, 'holder.json'), JSON.stringify({ pid: process.pid, pid_start: 'Mon Dec 28 09:00:00 2026', nonce: mine.nonce }));
  assert.equal(lockHeld(dir, 'job', STALE), true);
  writeFileSync(join(mine.dir, 'holder.json'), JSON.stringify({ pid: process.pid, pid_start: null, nonce: mine.nonce }));
  assert.equal(lockHeld(dir, 'job', STALE), true);
});

test('a holder that is no longer running frees its lock at once; one that is running holds it', () => {
  const dir = tempDir('orch-lock-');
  const alive = { 100: '2026-12-28T09:00:00Z', 200: '2026-12-28T10:00:00Z' };
  const first = takeLock(dir, 'job', STALE, Date.now(), as(100, alive));
  assert.deepEqual(holder(first.dir), { pid: 100, pid_start: alive[100], nonce: first.nonce });
  // Process 100 is running: 200 can't take it.
  const why = [];
  const as200 = as(200, alive, { onTakeover: (w) => why.push(w) });
  assert.equal(takeLock(dir, 'job', STALE, Date.now(), as200), null);
  assert.equal(lockHeld(dir, 'job', STALE, Date.now(), as200), true);
  // Process 100 dies. The lock is seconds old, far from staleMs, and is free at once.
  delete alive[100];
  assert.equal(lockHeld(dir, 'job', STALE, Date.now(), as200), false);
  const second = takeLock(dir, 'job', STALE, Date.now(), as200);
  assert.equal(second.dir, first.dir);
  assert.deepEqual(why, ['dead'], 'the taker is told it took over a dead holder\'s lock');
  assert.deepEqual(holder(second.dir), { pid: 200, pid_start: alive[200], nonce: second.nonce });
});

test('the same process id with another start time is another process: the holder is gone', () => {
  const dir = tempDir('orch-lock-');
  const alive = { 100: '2026-12-28T09:00:00Z', 200: '2026-12-28T10:00:00Z' };
  takeLock(dir, 'job', STALE, Date.now(), as(100, alive));
  alive[100] = '2026-12-29T08:00:00Z'; // the Mac restarted; id 100 is some other program now
  assert.equal(lockHeld(dir, 'job', STALE, Date.now(), as(200, alive)), false);
  assert.ok(takeLock(dir, 'job', STALE, Date.now(), as(200, alive)));
  // A running holder whose start time can't be read now is taken to be the holder still.
  const blind = as(300, { 200: null, 300: '2026-12-30T08:00:00Z' });
  assert.equal(takeLock(dir, 'job', STALE, Date.now(), blind), null);
});

test('a record that can\'t be read falls back to the lock\'s age; a lock past staleMs is taken over whoever holds it', () => {
  const dir = tempDir('orch-lock-');
  const nobody = as(200, { 200: '2026-12-28T10:00:00Z' });
  for (const text of [null, 'not json', '{"pid":"x"}', '{"nonce":"abc"}']) {
    const lock = join(dir, 'job.lock');
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock);
    if (text !== null) writeFileSync(join(lock, 'holder.json'), text);
    assert.equal(takeLock(dir, 'job', STALE, Date.now(), nobody), null, `fresh, holder unread (${text}): held`);
    const why = [];
    assert.equal(takeLock(dir, 'job', STALE, Date.now() + 2 * STALE, { ...nobody, onTakeover: (w) => why.push(w) }).dir, lock, 'old: taken over');
    assert.deepEqual(why, ['old']);
  }
  // A running holder's lock past staleMs is taken over too, as before.
  const alive = { 100: '2026-12-28T09:00:00Z', 200: '2026-12-28T10:00:00Z' };
  const other = takeLock(dir, 'other', STALE, Date.now(), as(100, alive));
  assert.equal(takeLock(dir, 'other', STALE, Date.now() + 2 * STALE, as(200, alive)).dir, other.dir);
});

test('for real: a lock left by a process that has ended is free at once', () => {
  const dir = tempDir('orch-lock-');
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  const lock = join(dir, 'job.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'holder.json'), JSON.stringify({ pid: ended, pid_start: '2026-12-28T09:00:00Z', nonce: 'abc' }));
  assert.equal(lockHeld(dir, 'job', STALE), false);
  assert.equal(takeLock(dir, 'job', STALE).dir, lock);
  assert.equal(holder(lock).pid, process.pid);
});

test('withLock runs under the lock and gives it back, also when the work throws; held, it does not run', async () => {
  const dir = tempDir('orch-lock-');
  const r = await withLock(dir, 'job', STALE, async () => {
    assert.equal(lockHeld(dir, 'job', STALE), true);
    assert.deepEqual(await withLock(dir, 'job', STALE, () => 'never'), { ran: false, why: 'another job pass is running' });
    return 7;
  });
  assert.deepEqual(r, { ran: true, result: 7 });
  assert.equal(lockHeld(dir, 'job', STALE), false);
  await assert.rejects(withLock(dir, 'job', STALE, () => { throw new Error('broke'); }), /broke/);
  assert.equal(lockHeld(dir, 'job', STALE), false);
});

test('a holder record whose write fails leaves no half record: the lock is held, and its taker can give it back', () => {
  const dir = tempDir('orch-lock-');
  // Just before the record is written, half a record is there and can not be written over: the write fails.
  const half = join(dir, 'job.lock', 'holder.json');
  const self = { pid: process.pid, start: () => { writeFileSync(half, '{"pid":', { mode: 0o400 }); return null; } };
  const mine = takeLock(dir, 'job', STALE, Date.now(), { self });
  assert.ok(mine);
  assert.equal(existsSync(half), false, 'what was written of it is removed');
  assert.equal(takeLock(dir, 'job', STALE), null, 'held, to its age');
  assert.equal(releaseLock(mine), true, 'half a record would carry no word, and the lock could never be given back');
  assert.equal(existsSync(mine.dir), false);
});

test('a lock that went away between the two looks is not removed: a third taker may hold it by then', () => {
  const dir = tempDir('orch-lock-');
  const alive = { 10: '2027-01-01T00:00:00Z', 11: '2027-01-01T00:00:01Z', 12: '2027-01-01T00:00:02Z' };
  const first = takeLock(dir, 'job', STALE, Date.now(), as(10, alive));
  let third = null;
  // Between this taker's two looks: the first holder gives the lock back and a third pass takes it.
  const look = () => {
    assert.equal(releaseLock(first), true);
    third = takeLock(dir, 'job', STALE, Date.now(), as(12, alive));
    throw Object.assign(new Error('no such folder'), { code: 'ENOENT' });
  };
  assert.equal(takeLock(dir, 'job', STALE, Date.now(), as(11, alive, { look })), null);
  assert.equal(holder(third.dir).nonce, third.nonce, 'the third pass still holds its lock');
  assert.equal(releaseLock(third), true);
});

test('a link that leads nowhere at the lock\'s path does not block the lock for good: the link is removed, nothing else', () => {
  const dir = tempDir('orch-lock-');
  const path = join(dir, 'job.lock');
  symlinkSync(join(dir, 'nowhere'), path);
  assert.equal(lockHeld(dir, 'job', STALE), false);
  const heard = [];
  const mine = takeLock(dir, 'job', STALE, Date.now(), { onTakeover: (why) => heard.push(why) });
  assert.ok(mine);
  assert.equal(lstatSync(path).isDirectory(), true, 'the lock is a real folder now');
  assert.equal(holder(path).nonce, mine.nonce);
  assert.deepEqual(heard, [], 'no pass was taken over');
  assert.equal(releaseLock(mine), true);
});
