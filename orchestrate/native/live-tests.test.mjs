// live-tests.mjs: the everyday list holds the tests of what runs today, worked out from the imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveCode, liveTests } from './live-tests.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');

test('the live list: every native test, the tests beside the code native imports, and not the parked engine\'s own', () => {
  const { live, all } = liveTests();
  for (const f of live) assert.ok(existsSync(join(REPO, f)), f);
  // Every test file in every native folder is on it.
  const nativeTests = ['.', 'review', 'next', 'lessons', 'measures'].flatMap((d) => readdirSync(join(HERE, d)).filter((n) => n.endsWith('.test.mjs')).map((n) => join('orchestrate', 'native', d, n)));
  assert.ok(nativeTests.length >= 20);
  for (const f of nativeTests) assert.ok(live.includes(f), f);
  // The live pieces outside native/: the helper rules' generator, the reviewer, and the roadmap row writer.
  for (const f of ['orchestrate/ao/rules/generate.test.mjs', 'orchestrate/ao/review/review.test.mjs', 'orchestrate/ao/blueprint/land-roadmap.test.mjs']) assert.ok(live.includes(f), f);
  // The parked engine's own tests are not: AO's setup and upstream build, the engine's wiring and its end-to-end tests.
  for (const dir of ['orchestrate/ao/setup/', 'orchestrate/ao/upstream/', 'orchestrate/ao/main-guard/', 'orchestrate/wiring/', 'orchestrate/setup/', 'orchestrate/test/']) {
    assert.deepEqual(live.filter((f) => f.startsWith(dir)), [], dir);
  }
  assert.ok(live.length < all / 3, `${live.length} of ${all}: the everyday list is the smaller part`);
});

test('live code is what native reaches by import: a file the native tools import is in, a parked one is not', () => {
  const code = liveCode();
  const has = (p) => code.has(join(REPO, p));
  assert.ok(has('orchestrate/native/review/merge-pr.mjs'));
  assert.ok(has('orchestrate/ao/blueprint/rows.mjs'), 'add-row-native and merge-pr import it');
  assert.ok(has('orchestrate/ao/review/io.mjs'), 'reached through a dynamic import too');
  assert.equal(has('orchestrate/ao/front-door/idea.mjs'), false, 'the parked /idea front door');
  assert.equal([...code].some((p) => /\.test(-helper)?\.mjs$/.test(p) && p.includes('/native/')), false, 'no native test file seeds the list');
});
