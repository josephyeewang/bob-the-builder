import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, readdirSync, utimesSync } from 'node:fs';
import { tempDir } from '../../shared/test-tmp.mjs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { saveUsage, windowFrom, mergeWindow, MALFORMED } from './save-usage.mjs';
import { readBand } from './band.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const T0 = Date.parse('2026-12-01T12:00:00Z');
const S = (ms) => Math.floor(ms / 1000);
const line = (rl) => JSON.stringify({ session_id: 's', model: { display_name: 'M' }, ...(rl === undefined ? {} : { rate_limits: rl }) });
// tempDir's after() hook removes the folder when this file ends, even on failure.
const place = () => { const dir = tempDir('orch-usage-save-'); return { dir, file: join(dir, 'sub', 'usage.json'), done: () => {} }; };
// The two windows used throughout, as seen at time `at`: the 5-hour one resets an hour later, the week three days later.
const windowsAt = (at) => ({ h5: { used_percentage: 42.5, resets_at: S(at + 3_600_000) }, week: { used_percentage: 61, resets_at: S(at + 3 * 86_400_000) } });
const { h5: H5, week: WEEK } = windowsAt(T0);

test('writes both windows and the time, mode 0600, no temporary file left', () => {
  const p = place();
  try {
    const r = saveUsage({ input: line({ five_hour: H5, seven_day: WEEK }), file: p.file, now: T0 });
    assert.equal(r.written, true);
    const doc = JSON.parse(readFileSync(p.file, 'utf8'));
    assert.deepEqual(doc, { v: 1, source: 'statusline', observed_at: new Date(T0).toISOString(), five_hour: H5, seven_day: WEEK });
    assert.equal(statSync(p.file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(join(p.dir, 'sub')), ['usage.json']);
  } finally { p.done(); }
});

test('no rate_limits yet (before the first API answer), or neither window there: nothing is written', () => {
  const p = place();
  try {
    for (const input of [line(undefined), line(null), line({}), line({ five_hour: null, seven_day: null })]) {
      assert.equal(saveUsage({ input, file: p.file, now: T0 }).written, false, input);
    }
    assert.throws(() => statSync(p.file));
  } finally { p.done(); }
});

test('an absent window is saved as null, or carried over from the file', () => {
  const p = place();
  try {
    saveUsage({ input: line({ seven_day: WEEK }), file: p.file, now: T0 });
    assert.equal(JSON.parse(readFileSync(p.file, 'utf8')).five_hour, null);
    saveUsage({ input: line({ five_hour: H5, seven_day: WEEK }), file: p.file, now: T0 });
    saveUsage({ input: line({ seven_day: WEEK }), file: p.file, now: T0 + 1000 });
    assert.deepEqual(JSON.parse(readFileSync(p.file, 'utf8')).five_hour, H5, 'carried over');
  } finally { p.done(); }
});

test('an idle tab cannot lower a busier tab\'s figure in the same window; a later window replaces it', () => {
  const now = 0;
  assert.deepEqual(mergeWindow({ used_percentage: 80, resets_at: 1000 }, { used_percentage: 50, resets_at: 1030 }, now), { used_percentage: 80, resets_at: 1030 });
  assert.deepEqual(mergeWindow({ used_percentage: 80, resets_at: 1000 }, { used_percentage: 90, resets_at: 1000 }, now), { used_percentage: 90, resets_at: 1000 });
  assert.deepEqual(mergeWindow({ used_percentage: 80, resets_at: 1000 }, { used_percentage: 5, resets_at: 1000 + 18_000 }, now), { used_percentage: 5, resets_at: 19_000 });
  assert.equal(mergeWindow(null, null, now), null);
  assert.equal(windowFrom(undefined), null);
  assert.equal(windowFrom(null), null);
  for (const w of [{ used_percentage: 3 }, { used_percentage: '90', resets_at: 5 }, { used_percentage: null, resets_at: 5 }, { used_percentage: -1, resets_at: 5 }, 'x']) assert.equal(windowFrom(w), MALFORMED, JSON.stringify(w));
  assert.deepEqual(windowFrom({ used_percentage: 130, resets_at: 5 }), { used_percentage: 130, resets_at: 5 }, 'over 100 is kept; band.mjs counts it as 100');
});

test('a window resetting further away than its length is malformed, so it never wins the merge (review minor 2)', () => {
  const H5ms = 5 * 3_600_000;
  assert.equal(windowFrom({ used_percentage: 5, resets_at: S(T0 + H5ms + 10 * 60_000) }, { now: T0, span: H5ms }), MALFORMED);
  assert.deepEqual(windowFrom({ used_percentage: 5, resets_at: S(T0 + H5ms + 60_000) }, { now: T0, span: H5ms }), { used_percentage: 5, resets_at: S(T0 + H5ms + 60_000) }, 'within the slack');
  const p = place();
  const busy = { used_percentage: 85, resets_at: S(T0 + 2 * 3_600_000) };
  saveUsage({ input: line({ five_hour: busy, seven_day: WEEK }), file: p.file, now: T0 });
  saveUsage({ input: line({ five_hour: { used_percentage: 1, resets_at: S(T0 + 30 * 24 * 3_600_000) }, seven_day: WEEK }), file: p.file, now: T0 + 1000 });
  assert.deepEqual(JSON.parse(readFileSync(p.file, 'utf8')).five_hour, busy, 'a far reset never replaces the running window');
  assert.equal(readBand({ file: p.file, now: T0 + 2000 }).band, 'red');
  const q = place();
  saveUsage({ input: line({ five_hour: H5, seven_day: { used_percentage: 1, resets_at: S(T0 + 30 * 24 * 3_600_000) } }), file: q.file, now: T0 });
  assert.deepEqual(JSON.parse(readFileSync(q.file, 'utf8')).seven_day, MALFORMED, 'with nothing saved, it is saved as malformed');
});

test('review M1: an idle tab\'s older or already-reset window never replaces a busy tab\'s running one (both orders)', () => {
  const busy = { used_percentage: 85, resets_at: S(T0 + 2 * 3_600_000) };
  const expired = { used_percentage: 20, resets_at: S(T0 - 3_600_000) };
  const older = { used_percentage: 20, resets_at: S(T0 + 600_000) };
  for (const idle of [expired, older]) {
    const p = place();
    saveUsage({ input: line({ five_hour: busy }), file: p.file, now: T0 });
    saveUsage({ input: line({ five_hour: idle }), file: p.file, now: T0 + 1000 });
    assert.deepEqual(JSON.parse(readFileSync(p.file, 'utf8')).five_hour, busy, JSON.stringify(idle));
    assert.equal(readBand({ file: p.file, now: T0 + 2000 }).band, 'red', 'red stays red');
    // The reverse order: the idle tab first, the busy tab after. The busy tab's later window wins.
    const q = place();
    saveUsage({ input: line({ five_hour: idle }), file: q.file, now: T0 });
    saveUsage({ input: line({ five_hour: busy }), file: q.file, now: T0 + 1000 });
    assert.deepEqual(JSON.parse(readFileSync(q.file, 'utf8')).five_hour, busy);
    assert.equal(readBand({ file: q.file, now: T0 + 2000 }).band, 'red');
  }
  // A window already reset with nothing in the file is dropped: absent, not 0% of a dead window.
  const r = place();
  saveUsage({ input: line({ five_hour: expired, seven_day: WEEK }), file: r.file, now: T0 });
  assert.equal(JSON.parse(readFileSync(r.file, 'utf8')).five_hour, null);
});

test('a malformed window (figure "90" or null, no reset time) reads as unknown end to end, never as 0%', () => {
  for (const bad of [{ used_percentage: '90', resets_at: S(T0 + 3_600_000) }, { used_percentage: null, resets_at: S(T0 + 3_600_000) }, { used_percentage: 90 }]) {
    const p = place();
    assert.equal(saveUsage({ input: line({ five_hour: H5, seven_day: bad }), file: p.file, now: T0 }).written, true);
    assert.deepEqual(JSON.parse(readFileSync(p.file, 'utf8')).seven_day, { malformed: true });
    const b = readBand({ file: p.file, now: T0 + 1000 });
    assert.deepEqual([b.band, b.reason], ['unknown', 'the week figure is not a percent'], JSON.stringify(bad));
  }
  // A malformed reading never replaces a good window still running (an idle tab cannot knock red down to unknown).
  const q = place();
  saveUsage({ input: line({ five_hour: { used_percentage: 85, resets_at: S(T0 + 3_600_000) } }), file: q.file, now: T0 });
  saveUsage({ input: line({ five_hour: { used_percentage: 'x' } }), file: q.file, now: T0 + 1000 });
  assert.equal(readBand({ file: q.file, now: T0 + 2000 }).band, 'red');
});

test('a figure at or above 100 is red end to end, not unknown', () => {
  for (const pct of [100, 104.2]) {
    const p = place();
    saveUsage({ input: line({ five_hour: { used_percentage: pct, resets_at: S(T0 + 3_600_000) } }), file: p.file, now: T0 });
    const b = readBand({ file: p.file, now: T0 + 1000 });
    assert.deepEqual([b.band, b.h5.pct], ['red', 100], String(pct));
  }
});

test('a temporary file left over a minute ago is removed on the next write; a fresh one is not', () => {
  const p = place();
  saveUsage({ input: line({ five_hour: H5 }), file: p.file, now: T0 });
  const sub = join(p.dir, 'sub');
  writeFileSync(join(sub, 'usage.json.1.2.tmp'), 'x');
  writeFileSync(join(sub, 'usage.json.3.4.tmp'), 'x');
  const old = (Date.now() - 120_000) / 1000;
  utimesSync(join(sub, 'usage.json.1.2.tmp'), old, old);
  saveUsage({ input: line({ five_hour: { ...H5, used_percentage: 50 } }), file: p.file, now: T0 });
  assert.deepEqual(readdirSync(sub).sort(), ['usage.json', 'usage.json.3.4.tmp']);
});

test('an unchanged reading is not rewritten within 30 seconds; after that its time is renewed', () => {
  const p = place();
  try {
    const input = line({ five_hour: H5, seven_day: WEEK });
    assert.equal(saveUsage({ input, file: p.file, now: T0 }).written, true);
    assert.equal(saveUsage({ input, file: p.file, now: T0 + 29_000 }).written, false);
    assert.equal(saveUsage({ input: line({ five_hour: { ...H5, used_percentage: 43 } }), file: p.file, now: T0 + 29_000 }).written, true, 'a change is written at once');
    assert.equal(saveUsage({ input: line({ five_hour: { ...H5, used_percentage: 43 } }), file: p.file, now: T0 + 60_000 }).written, true, 'renewed');
    assert.equal(JSON.parse(readFileSync(p.file, 'utf8')).observed_at, new Date(T0 + 60_000).toISOString());
  } finally { p.done(); }
});

test('junk input and a junk file never throw', () => {
  const p = place();
  try {
    assert.equal(saveUsage({ input: 'not json', file: p.file, now: T0 }).written, false);
    saveUsage({ input: line({ five_hour: H5 }), file: p.file, now: T0 });
    writeFileSync(p.file, '{broken');
    assert.equal(saveUsage({ input: line({ five_hour: H5 }), file: p.file, now: T0 }).written, true, 'a broken file is replaced');
    const blocked = join(p.dir, 'afile');
    writeFileSync(blocked, 'x');
    assert.equal(saveUsage({ input: line({ five_hour: H5 }), file: join(blocked, 'usage.json'), now: T0 }).written, false);
  } finally { p.done(); }
});

test('the command prints nothing and exits 0, on good input and on junk', () => {
  // The command reads the real clock (it has no `now` to pass), so its windows are set from the real time; the fixed
  // T0 windows above have reset (H5 at 2026-12-01 13:00 UTC, WEEK at 2026-12-04 12:00 UTC) and would be dropped.
  const { h5, week } = windowsAt(Date.now());
  const p = place();
  try {
    for (const input of [line({ five_hour: h5, seven_day: week }), 'junk', '']) {
      const r = spawnSync(process.execPath, [join(HERE, 'save-usage.mjs')], { input, env: { ...process.env, BOB_USAGE_FILE: p.file }, encoding: 'utf8' });
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], input);
    }
    const doc = JSON.parse(readFileSync(p.file, 'utf8'));
    assert.deepEqual([doc.five_hour, doc.seven_day], [h5, week]);
  } finally { p.done(); }
});
