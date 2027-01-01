// The lock: taken without waiting, given back, taken over once it is a dead pass's; withLock is the same pair.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { takeLock, releaseLock, lockHeld, withLock } from './lock.mjs';

const STALE = 60_000;

test('takeLock: one holder at a time; releaseLock gives it back', () => {
  const dir = tempDir('orch-lock-');
  const mine = takeLock(dir, 'job', STALE);
  assert.equal(mine, join(dir, 'job.lock'));
  assert.equal(lockHeld(dir, 'job', STALE), true);
  assert.equal(takeLock(dir, 'job', STALE), null, 'held: a second taker gets nothing, and does not wait');
  assert.ok(takeLock(dir, 'other', STALE), 'another name is another lock');
  releaseLock(mine);
  assert.deepEqual([existsSync(mine), lockHeld(dir, 'job', STALE)], [false, false]);
  assert.ok(takeLock(dir, 'job', STALE));
});

test('a lock older than staleMs is a dead pass\'s: it is not held, and is taken over', () => {
  const dir = tempDir('orch-lock-');
  const dead = takeLock(dir, 'job', STALE);
  const old = new Date(Date.now() - 2 * STALE);
  utimesSync(dead, old, old);
  assert.equal(lockHeld(dir, 'job', STALE), false);
  assert.equal(takeLock(dir, 'job', STALE), dead);
  assert.equal(lockHeld(dir, 'job', STALE), true, 'the new holder\'s lock is fresh');
});

// A made-up set of processes: { pid: started } for the ones running; `me` takes locks.
const procsOf = (me, alive) => ({ pid: me, running: (p) => p in alive, startOf: (p) => alive[p] ?? null });
const holder = (dir) => JSON.parse(readFileSync(join(dir, 'holder.json'), 'utf8'));

test('a lock names its holder: the process id and when that process started', () => {
  const dir = tempDir('orch-lock-');
  const mine = takeLock(dir, 'job', STALE);
  const h = holder(mine);
  assert.equal(h.pid, process.pid);
  assert.ok(typeof h.started === 'string' && h.started.length > 0, 'this process\'s own start time, as ps words it');
  assert.equal(lockHeld(dir, 'job', STALE), true, 'its holder, this process, is running');
});

test('a holder that is no longer running frees its lock at once; one that is running holds it', () => {
  const dir = tempDir('orch-lock-');
  const alive = { 100: 'Mon Dec 28 09:00:00 2026', 200: 'Mon Dec 28 10:00:00 2026' };
  const first = takeLock(dir, 'job', STALE, Date.now(), { procs: procsOf(100, alive) });
  assert.deepEqual(holder(first), { pid: 100, started: alive[100] });
  // Process 100 is running: 200 can't take it.
  const why = [];
  const as200 = { procs: procsOf(200, alive), onTakeover: (w) => why.push(w) };
  assert.equal(takeLock(dir, 'job', STALE, Date.now(), as200), null);
  assert.equal(lockHeld(dir, 'job', STALE, Date.now(), as200), true);
  // Process 100 dies. The lock is seconds old, far from staleMs, and is free at once.
  delete alive[100];
  assert.equal(lockHeld(dir, 'job', STALE, Date.now(), as200), false);
  assert.equal(takeLock(dir, 'job', STALE, Date.now(), as200), first);
  assert.deepEqual(why, ['dead'], 'the taker is told it took over a dead holder\'s lock');
  assert.deepEqual(holder(first), { pid: 200, started: alive[200] });
});

test('the same process id with another start time is another process: the holder is gone', () => {
  const dir = tempDir('orch-lock-');
  const alive = { 100: 'Mon Dec 28 09:00:00 2026', 200: 'Mon Dec 28 10:00:00 2026' };
  takeLock(dir, 'job', STALE, Date.now(), { procs: procsOf(100, alive) });
  alive[100] = 'Tue Dec 29 08:00:00 2026'; // the Mac restarted; id 100 is some other program now
  const as200 = { procs: procsOf(200, alive) };
  assert.equal(lockHeld(dir, 'job', STALE, Date.now(), as200), false);
  assert.ok(takeLock(dir, 'job', STALE, Date.now(), as200));
  // A running holder whose start time can't be read now is taken to be the holder still.
  const blind = { pid: 300, running: () => true, startOf: (p) => (p === 300 ? 'Wed Dec 30 08:00:00 2026' : null) };
  assert.equal(takeLock(dir, 'job', STALE, Date.now(), { procs: blind }), null);
});

test('a record that can\'t be read falls back to the lock\'s age; a lock past staleMs is taken over whoever holds it', () => {
  const dir = tempDir('orch-lock-');
  const nobody = { procs: procsOf(200, { 200: 'Mon Dec 28 10:00:00 2026' }) };
  for (const text of [null, 'not json', '{"pid":"x"}', '{"pid":100}']) {
    const lock = join(dir, 'job.lock');
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock);
    if (text !== null) writeFileSync(join(lock, 'holder.json'), text);
    assert.equal(takeLock(dir, 'job', STALE, Date.now(), nobody), null, `fresh, holder unread (${text}): held`);
    const why = [];
    assert.equal(takeLock(dir, 'job', STALE, Date.now() + 2 * STALE, { ...nobody, onTakeover: (w) => why.push(w) }), lock, 'old: taken over');
    assert.deepEqual(why, ['old']);
  }
  // A running holder's lock past staleMs is taken over too, as before.
  const alive = { 100: 'Mon Dec 28 09:00:00 2026', 200: 'Mon Dec 28 10:00:00 2026' };
  const other = takeLock(dir, 'other', STALE, Date.now(), { procs: procsOf(100, alive) });
  assert.equal(takeLock(dir, 'other', STALE, Date.now() + 2 * STALE, { procs: procsOf(200, alive) }), other);
});

test('for real: a lock left by a process that has ended is free at once', () => {
  const dir = tempDir('orch-lock-');
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  const lock = join(dir, 'job.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'holder.json'), JSON.stringify({ pid: ended, started: 'Mon Dec 28 09:00:00 2026' }));
  assert.equal(lockHeld(dir, 'job', STALE), false);
  assert.equal(takeLock(dir, 'job', STALE), lock);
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
