import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { tempDir } from '../../shared/test-tmp.mjs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { saveUsage, windowFrom, mergeWindow } from './save-usage.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const T0 = Date.parse('2026-12-01T12:00:00Z');
const S = (ms) => Math.floor(ms / 1000);
const line = (rl) => JSON.stringify({ session_id: 's', model: { display_name: 'M' }, ...(rl === undefined ? {} : { rate_limits: rl }) });
// tempDir's after() hook removes the folder when this file ends, even on failure.
const place = () => { const dir = tempDir('orch-usage-save-'); return { dir, file: join(dir, 'sub', 'usage.json'), done: () => {} }; };
const H5 = { used_percentage: 42.5, resets_at: S(T0 + 3_600_000) };
const WEEK = { used_percentage: 61, resets_at: S(T0 + 3 * 86_400_000) };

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

test('no rate_limits yet (before the first API answer), or neither window usable: nothing is written', () => {
  const p = place();
  try {
    for (const input of [line(undefined), line(null), line({}), line({ five_hour: { used_percentage: 'x', resets_at: 1 } })]) {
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

test('an idle tab cannot lower a busier tab\'s figure in the same window; a new window replaces it', () => {
  assert.deepEqual(mergeWindow({ used_percentage: 80, resets_at: 1000 }, { used_percentage: 50, resets_at: 1030 }), { used_percentage: 80, resets_at: 1030 });
  assert.deepEqual(mergeWindow({ used_percentage: 80, resets_at: 1000 }, { used_percentage: 90, resets_at: 1000 }), { used_percentage: 90, resets_at: 1000 });
  assert.deepEqual(mergeWindow({ used_percentage: 80, resets_at: 1000 }, { used_percentage: 5, resets_at: 1000 + 18_000 }), { used_percentage: 5, resets_at: 19_000 });
  assert.equal(mergeWindow(null, null), null);
  assert.equal(windowFrom({ used_percentage: 3 }), null);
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
  const p = place();
  try {
    for (const input of [line({ five_hour: H5, seven_day: WEEK }), 'junk', '']) {
      const r = spawnSync(process.execPath, [join(HERE, 'save-usage.mjs')], { input, env: { ...process.env, BOB_USAGE_FILE: p.file }, encoding: 'utf8' });
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], input);
    }
    assert.equal(JSON.parse(readFileSync(p.file, 'utf8')).seven_day.used_percentage, 61);
  } finally { p.done(); }
});
