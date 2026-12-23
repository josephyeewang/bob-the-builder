// The roadmap tick with no AO: a named row is marked done on a real copy of the Blueprint template, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../../shared/test-tmp.mjs';
import { nodeFs } from '../../ao/front-door/config.mjs';
import { readRow, receiptFor } from '../../ao/blueprint/rows.mjs';
import { parseArgs, tickRowNative } from './tick-row-native.mjs';
import { copyBlueprintTemplate } from '../../shared/blueprint-template.test-helper.mjs';

const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NOW = '2026-12-01T10:00:00.000Z';
const SHA = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0';

function product() {
  const root = tempDir('orch-native-tick-');
  cpSync(join(BOB, 'templates', 'blueprint-roadmap'), join(root, 'docs', 'blueprint'), { recursive: true });
  return root;
}

test('end to end: the row is done with the merge date and receipt, the page rebuilt, and a second run changes nothing', () => {
  const root = product();
  const r = tickRowNative({ root, rowId: 'R-M1-1', repo: 'acme/shop', number: 12, sha: SHA, now: NOW });
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /^Row R-M1-1 is done: merged acme\/shop#12 at a1b2c3d4e5f6, 2026-12-01/);
  const row = readRow(root, 'R-M1-1', nodeFs).row;
  assert.deepEqual([row.status, row.date, row.receipts], ['done', '2026-12-01', [receiptFor('acme/shop', 12, SHA)]]);
  assert.ok(readFileSync(join(root, 'docs', 'blueprint', 'BLUEPRINT.md'), 'utf8').includes('a1b2c3d4e5f6'));
  const again = tickRowNative({ root, rowId: 'R-M1-1', repo: 'acme/shop', number: 12, sha: SHA, now: NOW, run: () => assert.fail('nothing runs twice') });
  assert.deepEqual([again.ok, again.already], [true, true]);
});

test('refused in plain words: a missing row, no Blueprint, bad input; a broken check puts the row back', () => {
  const root = product();
  const ok = { root, rowId: 'R-M1-1', repo: 'acme/shop', number: 12, sha: SHA, now: NOW };
  assert.match(tickRowNative({ ...ok, rowId: 'R-M9-9' }).text, /^Roadmap not changed: the roadmap row R-M9-9 isn't in/);
  assert.match(tickRowNative({ ...ok, root: tempDir('orch-native-empty-') }).text, /has no Blueprint/);
  for (const bad of [{ rowId: 'nope' }, { repo: 'x' }, { number: 0 }, { sha: 'zz' }, { now: 'today' }]) {
    assert.equal(tickRowNative({ ...ok, ...bad }).ok, false, JSON.stringify(bad));
  }
  const file = join(root, 'docs', 'blueprint', 'rows', 'R-M1-1.yaml');
  const before = readFileSync(file, 'utf8');
  const run = (n) => (n === 'render-blueprint.mjs' && readFileSync(file, 'utf8').includes('done') ? { status: 1, stdout: '', stderr: 'schema-check: no' } : { status: 0, stdout: '', stderr: '' });
  const r = tickRowNative({ ...ok, run });
  assert.match(r.text, /broke a Blueprint check, so the row was put back/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('arguments: the repo path, the row id and --pr owner/repo#number', () => {
  const o = parseArgs(['/p', 'R-M1-1', '--pr', 'acme/shop#12', '--sha', 'abcdef1', '--json']);
  assert.deepEqual([o.root, o.rowId, o.repo, o.number, o.sha, o.json], ['/p', 'R-M1-1', 'acme/shop', 12, 'abcdef1', true]);
  assert.match(parseArgs(['/p', 'R-M1-1']).error, /--pr/);
  assert.match(parseArgs(['/p', 'R-M1-1', '--pr', 'a/b#1']).error, /--sha/);
  assert.match(parseArgs(['/p']).error, /repo path and the row id/);
  assert.match(parseArgs(['/p', 'R-1', '--pr', 'a/b#1', '--what']).error, /unknown/);
});

// D-060: the page builder refills <!-- blueprint:roadmap --> blocks in hand-written files, so the tick commits those
// files too; committing only the row and the pages would leave a stale block that fails the fact-twice check.
test('a spec with a roadmap block: the tick refills it, lists it among the files to commit, and the stale-block check passes', () => {
  const root = copyBlueprintTemplate(tempDir('orch-native-tick-block-'));
  const rowFile = join(root, 'docs', 'blueprint', 'rows', 'R-M1-1.yaml');
  writeFileSync(rowFile, readFileSync(rowFile, 'utf8').replace(/^what: .*$/m, 'what: "Drag a task to another day"').replace(/^date: .*$/m, 'date: "2026-12-10"'));
  const spec = join(root, 'docs', 'product-spec.md');
  writeFileSync(spec, '# Product\n\n<!-- blueprint:roadmap -->\n<!-- /blueprint:roadmap -->\n');
  const render = spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'render-blueprint.mjs'), root, '--now', NOW, '--out', join(root, '.pages')], { encoding: 'utf8' });
  assert.equal(render.status, 0, render.stdout + render.stderr);
  assert.match(readFileSync(spec, 'utf8'), /^\| R-M1-1 \| Drag a task to another day \| planned \|/m, 'the block shows the open row before the tick');
  const r = tickRowNative({ root, rowId: 'R-M1-1', repo: 'acme/shop', number: 12, sha: SHA, now: NOW });
  assert.equal(r.ok, true, r.text);
  assert.ok(r.changed.includes(spec), `the spec is among the files to commit: ${r.changed.join(', ')}`);
  assert.ok(r.changed.includes(rowFile));
  assert.doesNotMatch(readFileSync(spec, 'utf8'), /R-M1-1/, 'the done row has left the open-rows block');
  const check = spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'fact-twice-check.mjs'), root], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.doesNotMatch(check.stdout, /differs from a fresh fill/);
});

// D-060: the spec .bob/truth.json names, whatever its path, is refilled by the page builder and judged by fact-twice
// through the same resolver (truth.mjs truthSpecFile), so a tick keeps it fresh.
test('a spec named docs/PRD.md by .bob/truth.json: render refills its roadmap block, and the tick keeps it passing', () => {
  const root = copyBlueprintTemplate(tempDir('orch-native-tick-prd-'));
  const rowFile = join(root, 'docs', 'blueprint', 'rows', 'R-M1-1.yaml');
  writeFileSync(rowFile, readFileSync(rowFile, 'utf8').replace(/^what: .*$/m, 'what: "Drag a task to another day"'));
  mkdirSync(join(root, '.bob'), { recursive: true });
  writeFileSync(join(root, '.bob', 'truth.json'), JSON.stringify({ blueprint: 'docs/blueprint', page: 'docs/blueprint/BLUEPRINT.md', spec: 'docs/PRD.md', status: 'blueprint' }));
  const prd = join(root, 'docs', 'PRD.md');
  writeFileSync(prd, '# PRD\n\nWhy it exists.\n\n<!-- blueprint:roadmap -->\n<!-- /blueprint:roadmap -->\n');
  const render = spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'render-blueprint.mjs'), root, '--now', NOW, '--out', join(root, '.pages')], { encoding: 'utf8' });
  assert.equal(render.status, 0, render.stdout + render.stderr);
  assert.match(render.stdout, /refilled Blueprint blocks in: docs\/PRD\.md/);
  assert.match(readFileSync(prd, 'utf8'), /^\| R-M1-1 \| Drag a task to another day \| planned \|/m);
  const r = tickRowNative({ root, rowId: 'R-M1-1', repo: 'acme/shop', number: 12, sha: SHA, now: NOW });
  assert.equal(r.ok, true, r.text);
  assert.ok(r.changed.includes(prd), r.changed.join(', '));
  const check = spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'fact-twice-check.mjs'), root], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
});
