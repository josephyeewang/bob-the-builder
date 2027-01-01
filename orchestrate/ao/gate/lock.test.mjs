// The lock: taken without waiting, given back, taken over once it is a dead pass's; withLock is the same pair.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, utimesSync } from 'node:fs';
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
