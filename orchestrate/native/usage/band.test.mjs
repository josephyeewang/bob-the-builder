import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { tempDir } from '../../shared/test-tmp.mjs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bandFrom, readBand, describe, LINES, STALE_AFTER_MIN } from './band.mjs';
import { KEYS } from '../../modules/M11-dispatcher/keys.mjs';
import { parsePolicy } from '../../modules/M10-rules/policy.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const T0 = Date.parse('2026-12-01T12:00:00Z');
const MIN = 60_000; const H = 60 * MIN; const DAY = 24 * H;
const S = (ms) => ms / 1000;
// A week that resets in 6 days and 2 hours: under 1/7 of it gone, below the pace floor (0.143), so pace stays out.
const doc = ({ h5 = 10, week = 10, h5Reset = T0 + 2 * H, weekReset = T0 + 6 * DAY + 2 * H, seen = T0 } = {}) => ({
  v: 1, source: 'statusline', observed_at: new Date(seen).toISOString(),
  five_hour: h5 === null ? null : { used_percentage: h5, resets_at: S(h5Reset) },
  seven_day: week === null ? null : { used_percentage: week, resets_at: S(weekReset) },
});
const at = (d, o) => bandFrom(d, { now: T0, ...o });

test('the lines are the sample rules file\'s usage block (one source; fails on drift)', () => {
  const u = parsePolicy(readFileSync(join(HERE, '../../modules/M10-rules/fixtures/policy.yaml'), 'utf8')).policy.usage;
  assert.deepEqual(
    [LINES[KEYS.amberPace], LINES[KEYS.amberWeek], LINES[KEYS.amberH5], LINES[KEYS.ownBuildingShare], LINES[KEYS.redPace], LINES[KEYS.redWeek], LINES[KEYS.redH5], LINES[KEYS.reservePct], LINES[KEYS.noTier1ProdAbove], STALE_AFTER_MIN],
    [u.bands.amber.pace, u.bands.amber.week, u.bands.amber.h5, u.bands.amber.own_building_share, u.bands.red.pace, u.bands.red.week, u.bands.red.h5, u.reserve_pct.until_phase_2, u.no_tier1_prod_above, u.stale_after_min]);
});

test('the 5-hour and week lines (M11 rules): green, amber at 70, red at 80 / 85', () => {
  assert.equal(at(doc()).band, 'green');
  assert.equal(at(doc({ h5: 69.9 })).band, 'green');
  assert.equal(at(doc({ h5: 70 })).band, 'amber');
  assert.equal(at(doc({ h5: 79 })).band, 'amber');
  assert.equal(at(doc({ h5: 80 })).band, 'red');
  assert.equal(at(doc({ week: 70 })).band, 'amber');
  assert.equal(at(doc({ week: 85 })).band, 'red');
  assert.match(at(doc({ h5: 82 })).reason, /5-hour 82%/);
});

test('the weekly pace counts once a day of the week has gone', () => {
  // Half the week gone: pace = week% / 50.
  const half = (week) => at(doc({ week, weekReset: T0 + 3.5 * DAY }));
  assert.equal(half(42).band, 'green', 'pace 0.84');
  assert.equal(half(43).band, 'amber', 'pace 0.86');
  assert.equal(half(51).band, 'red', 'pace 1.02');
  assert.equal(half(51).pace.toFixed(2), '1.02');
  assert.doesNotMatch(half(51).reason, /own building/, 'ORCHESTRATE\'s own share is not part of the tabs\' band');
});

test('stale: older than the set minutes is unknown; the limit can be set', () => {
  assert.equal(at(doc({ seen: T0 - STALE_AFTER_MIN * MIN })).band, 'green', 'exactly at the limit still counts');
  const old = at(doc({ seen: T0 - 42 * MIN }));
  assert.deepEqual([old.band, old.reason, old.stale], ['unknown', 'the usage reading is 42 minutes old', true]);
  assert.equal(at(doc({ h5: 'x' })).stale, undefined, 'only a stale reading is marked stale');
  assert.equal(at(doc({ seen: T0 - 42 * MIN }), { staleMin: 60 }).band, 'green');
  assert.equal(at(doc({ seen: T0 + 30 * MIN })).band, 'unknown', 'a reading from the future');
});

test('missing or unreadable: unknown', () => {
  assert.match(at(undefined).reason, /no usage reading yet/);
  assert.equal(at(null).band, 'unknown');
  assert.equal(at({ ...doc(), observed_at: 'x' }).band, 'unknown');
  assert.equal(at({ ...doc(), five_hour: { used_percentage: 'high', resets_at: S(T0 + H) } }).band, 'unknown', 'a figure that is not a percent');
  assert.equal(at({ ...doc(), five_hour: { used_percentage: -3, resets_at: S(T0 + H) } }).band, 'unknown');
  assert.equal(at({ ...doc(), five_hour: { malformed: true } }).band, 'unknown', 'marked by save-usage');
  assert.deepEqual([at({ ...doc(), five_hour: { used_percentage: 120, resets_at: S(T0 + H) } }).band, at({ ...doc(), five_hour: { used_percentage: 120, resets_at: S(T0 + H) } }).h5.pct], ['red', 100], 'at or above 100 is 100: red');
  assert.equal(at({ ...doc(), seven_day: { used_percentage: 5 } }).band, 'unknown', 'no reset time');
  assert.equal(at(doc({ h5Reset: T0 + 6 * H })).band, 'unknown', 'a 5-hour reset further than 5 hours away');
});

test('one window unreadable: the worse of the readable band and unknown, so red beats unknown (review minors 1, 2)', () => {
  const h5Bad = at({ ...doc({ week: 95 }), five_hour: { malformed: true } });
  assert.deepEqual([h5Bad.band, h5Bad.week.pct, h5Bad.h5], ['red', 95, null], 'five_hour malformed + week 95%: red');
  assert.match(h5Bad.reason, /week 95%.*; the 5-hour figure is not a percent$/);
  assert.match(describe(h5Bad, { timeZone: 'UTC' }), /^usage: red \(week 95%.*; the 5-hour figure is not a percent\)$/);
  const weekFar = at(doc({ h5: 90, weekReset: T0 + 30 * DAY }));
  assert.deepEqual([weekFar.band, weekFar.h5.pct, weekFar.week], ['red', 90, null], 'five_hour 90% + week resetting in 30 days: red');
  assert.match(weekFar.reason, /the week reset time is beyond the window's length/);
  // Below red, an unreadable window makes it unknown (amber or green could hide a high figure).
  assert.deepEqual([at({ ...doc({ week: 72 }), five_hour: { malformed: true } }).band, at({ ...doc({ h5: 10 }), seven_day: { used_percentage: 5 } }).band], ['unknown', 'unknown']);
  assert.equal(at({ ...doc({ week: 72 }), five_hour: { malformed: true } }).reason, 'the 5-hour figure is not a percent');
  assert.equal(at({ five_hour: { malformed: true }, seven_day: { malformed: true }, observed_at: doc().observed_at }).band, 'unknown');
});

test('an absent window is ignored; the other decides', () => {
  const noH5 = at(doc({ h5: null, week: 72 }));
  assert.deepEqual([noH5.band, noH5.h5, noH5.week.pct], ['amber', null, 72]);
  const noWeek = at(doc({ h5: 81, week: null }));
  assert.deepEqual([noWeek.band, noWeek.week, noWeek.pace], ['red', null, null]);
  assert.equal(at(doc({ h5: 10, week: null })).band, 'green');
  assert.equal(at(doc({ h5: null, week: null })).band, 'unknown', 'both absent');
});

test('a passed reset time: that window is ignored; both passed is unknown', () => {
  const h5Gone = at(doc({ h5: 95, h5Reset: T0 - MIN, week: 20 }));
  assert.equal(h5Gone.band, 'green', 'the 95% was before the 5-hour reset');
  assert.match(h5Gone.skipped.join(), /5-hour window reset after this reading/);
  assert.equal(at(doc({ h5: 20, week: 90, weekReset: T0 - MIN })).band, 'green');
  const both = at(doc({ h5Reset: T0 - MIN, weekReset: T0 - MIN }));
  assert.equal(both.band, 'unknown');
  assert.match(both.reason, /5-hour window reset after this reading.*week window reset after this reading/);
});

test('readBand: files through a fake reader, never throws', () => {
  const read = (text) => () => text;
  assert.equal(readBand({ now: T0, read: read(JSON.stringify(doc({ h5: 75 }))) }).band, 'amber');
  assert.equal(readBand({ now: T0, read: read('{oops') }).band, 'unknown');
  const missing = readBand({ now: T0, read: () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); } });
  assert.match(missing.reason, /no usage reading yet/);
  assert.equal(readBand({ now: T0, read: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); } }).band, 'unknown');
});

test('describe: one plain line', () => {
  assert.equal(describe(at(doc({ h5: 82, h5Reset: Date.parse('2026-12-01T14:10:00Z'), week: null })), { timeZone: 'UTC' }), 'usage: red (5-hour 82%, resets 14:10)');
  assert.equal(describe(at(doc({ h5: 72, week: 40 })), { timeZone: 'UTC' }), 'usage: amber (5-hour 72%, resets 14:00; week 40%, resets Mon 14:00)');
  assert.equal(describe(at(undefined)), 'usage: unknown, treated as amber (no usage reading yet: the status line has not saved one)');
});

test('the command prints one line', () => {
  const dir = tempDir('orch-usage-band-');
  {
    const file = join(dir, 'usage.json');
    const now = Date.now();
    writeFileSync(file, JSON.stringify(doc({ h5: 50, h5Reset: now + H, weekReset: now + 6 * DAY + H, seen: now })));
    const r = spawnSync(process.execPath, [join(HERE, 'band.mjs')], { env: { ...process.env, BOB_USAGE_FILE: file }, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^usage: green \(5-hour 50%, resets \d\d:\d\d; week 10%, resets \w{3} \d\d:\d\d\)\n$/);
    const none = spawnSync(process.execPath, [join(HERE, 'band.mjs')], { env: { ...process.env, BOB_USAGE_FILE: join(dir, 'none.json') }, encoding: 'utf8' });
    assert.match(none.stdout, /^usage: unknown, treated as amber/);
  }
});
