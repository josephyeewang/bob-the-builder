// tick-row: marks a merged pull request's roadmap row done, once; refuses an unknown pull request in plain words;
// puts the row back when a Blueprint check breaks; and works end to end on a real copy of the Blueprint template.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from '../../../scripts/blueprint/yaml-lite.mjs';
import { tempDir } from '../../shared/test-tmp.mjs';
import { readConfig, nodeFs } from '../front-door/config.mjs';
import { ideaPath } from '../front-door/cards-store.mjs';
import { goIdea } from '../front-door/go.mjs';
import { planCode } from '../front-door/idea-plan.mjs';
import { HOME, ROOT, fakeAo, landHere, memFs, plan, productFs } from '../front-door/fakes.test-helper.mjs';
import { parseArgs, receiptFor, tickRow } from './tick-row.mjs';
import { ROW_FIELDS, ROW_STATUS, blueprintScripts, readRow, rowProblems, rowYaml } from './rows.mjs';

const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NOW = '2026-11-30T10:00:00.000Z';
const SHA = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0';
const okRun = () => ({ status: 0, stdout: '', stderr: '' });

/** A product whose card C-1 was started (AO session ao-1) and opened pull request #12. */
async function started({ fs = memFs(productFs()), root = ROOT, run = okRun } = {}) {
  const config = readConfig(root, { fs, home: HOME }).config;
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  const r = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run, land: landHere(root) });
  assert.equal(r.ok, true, r.text);
  ao.sessions['ao-1'].prs = [{ number: 12, repo: 'acme/shop', url: 'https://github.com/acme/shop/pull/12', state: 'merged', headSha: 'abc' }];
  return { fs, config, ao };
}

test('tick-row marks the row done with the merge date and receipt, then a second run changes nothing', async () => {
  const { fs, config, ao } = await started();
  const runs = [];
  const run = (n, a) => { runs.push([n, ...a]); return okRun(); };
  const r = await tickRow({ repo: 'acme/shop', number: 12, sha: SHA, root: ROOT, stateDir: config.stateDir, fs, ao, now: NOW, run });
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /Row R-M1-csv-export-C-1 \(card csv-export\/C-1\) is done: merged acme\/shop#12 at a1b2c3d4e5f6, 2026-11-30/);
  assert.deepEqual(r.changed, [`${ROOT}/docs/blueprint/rows/R-M1-csv-export-C-1.yaml`, `${ROOT}/docs/blueprint/BLUEPRINT.md`, `${ROOT}/docs/blueprint/BLUEPRINT-deck.html`]);
  const row = readRow(ROOT, 'R-M1-csv-export-C-1', fs).row;
  assert.equal(row.status, 'done');
  assert.equal(row.date, '2026-11-30');
  assert.deepEqual(row.receipts, [receiptFor('acme/shop', 12, SHA)]);
  assert.deepEqual(runs.map((x) => x[0]), ['fact-twice-check.mjs', 'render-blueprint.mjs', 'fact-twice-check.mjs']);
  assert.ok(runs[1].includes('--commit') && runs[1].includes('a1b2c3d4e5f6'));
  const card = JSON.parse(fs.read(ideaPath(config.stateDir, 'acme/shop', 'csv-export'))).cards['C-1'].doc;
  assert.equal(card.state, 'merged');
  assert.deepEqual(card.merged, { number: 12, sha: SHA, on: '2026-11-30' });

  const before = fs.read(`${ROOT}/docs/blueprint/rows/R-M1-csv-export-C-1.yaml`);
  const again = await tickRow({ repo: 'acme/shop', number: 12, sha: SHA, root: ROOT, stateDir: config.stateDir, fs, ao: null, now: '2026-12-02T09:00:00Z', run: () => assert.fail('nothing runs twice') });
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.deepEqual(again.changed, []);
  assert.equal(fs.read(`${ROOT}/docs/blueprint/rows/R-M1-csv-export-C-1.yaml`), before);
});

test('an unknown pull request is refused in plain words and nothing changes', async () => {
  const { fs, config, ao } = await started();
  const snapshot = new Map(fs.files);
  const r = await tickRow({ repo: 'acme/shop', number: 99, sha: SHA, root: ROOT, stateDir: config.stateDir, fs, ao, now: NOW, run: () => assert.fail('no check runs') });
  assert.equal(r.ok, false);
  assert.equal(r.text, 'Roadmap not changed: acme/shop#99 isn\'t linked to any card started from /idea, so there is no row to mark done.');
  assert.deepEqual(new Map(fs.files), snapshot);
  // The same number in another repo is not this card's pull request either.
  const other = await tickRow({ repo: 'acme/other', number: 12, sha: SHA, root: ROOT, stateDir: config.stateDir, fs, ao, now: NOW, run: okRun });
  assert.equal(other.ok, false);
  for (const bad of [{ repo: 'nope' }, { number: 0 }, { sha: 'zz' }, { now: 'yesterday' }]) {
    const x = await tickRow({ repo: 'acme/shop', number: 12, sha: SHA, root: ROOT, stateDir: config.stateDir, fs, ao, now: NOW, run: okRun, ...bad });
    assert.equal(x.ok, false, JSON.stringify(bad));
    assert.match(x.text, /^Roadmap not changed: /);
  }
});

test('a Blueprint check the change breaks puts the row back and refuses', async () => {
  const { fs, config, ao } = await started();
  const file = `${ROOT}/docs/blueprint/rows/R-M1-csv-export-C-1.yaml`;
  const before = fs.read(file);
  const run = (n) => (n === 'render-blueprint.mjs' && fs.read(file).includes('done') ? { status: 1, stdout: '', stderr: 'schema-check: row date clashes' } : okRun());
  const r = await tickRow({ repo: 'acme/shop', number: 12, sha: SHA, root: ROOT, stateDir: config.stateDir, fs, ao, now: NOW, run });
  assert.equal(r.ok, false);
  assert.match(r.text, /broke a Blueprint check, so the row was put back/);
  assert.equal(fs.read(file), before);
  assert.equal(JSON.parse(fs.read(ideaPath(config.stateDir, 'acme/shop', 'csv-export'))).cards['C-1'].doc.state, 'started');
});

test('the row fields and status words are the schema check\'s own; the scripts are found, or refused in plain words', async () => {
  const { SCHEMA } = await import('../../../scripts/blueprint/schema-check.mjs');
  assert.deepEqual([...ROW_FIELDS], Object.keys(SCHEMA.row));
  const src = readFileSync(join(BOB, 'scripts', 'blueprint', 'schema-check.mjs'), 'utf8');
  assert.match(src, new RegExp(`const STATUS = new Set\\(\\[${ROW_STATUS.map((s) => `'${s}'`).join(', ')}\\]\\)`));
  assert.equal(blueprintScripts(), join(BOB, 'scripts', 'blueprint'));
  assert.equal(blueprintScripts(tempDir('orch-ao-noscripts-')), null);
  assert.deepEqual(rowProblems({ id: 'R-1', what: 'x', module: 'M1', owner: 'o', done_when: 'd', status: 'done', extra: 1 }), ['row R-1: "extra" is not a row field', 'row R-1: needs a date or a named trigger']);
});

test('command-line arguments: every required flag is named', () => {
  assert.match(parseArgs(['--repo', 'a/b']).error, /--pr is needed/);
  const o = parseArgs(['--repo', 'a/b', '--pr', '7', '--sha', 'abcdef1', '--root', '/x', '--no-ao', '--json']);
  assert.equal(o.number, 7);
  assert.equal(o.useAo, false);
  assert.equal(o.json, true);
  assert.match(parseArgs(['--what']).error, /unknown or incomplete argument/);
});

test('end to end on a copy of the Blueprint template: real row file, real render, real checks', async () => {
  const root = tempDir('orch-ao-tick-');
  cpSync(join(BOB, 'templates', 'blueprint-roadmap'), join(root, 'docs', 'blueprint'), { recursive: true });
  const bp = join(root, 'docs', 'blueprint', 'blueprint.yaml');
  const modules = parseYaml(readFileSync(bp, 'utf8'), 'blueprint.yaml').modules.map((m) => m.id);
  mkdirSync(join(root, '.bob'), { recursive: true });
  const stateDir = join(root, '.state');
  writeFileSync(join(root, '.bob', 'ao.json'), JSON.stringify({ repo: 'acme/shop', aoProjectId: 'proj-1', workerRulesFile: '.bob/worker-rules.md', stateDir, owner: 'Owner' }));
  writeFileSync(join(root, '.bob', 'worker-rules.md'), 'Never merge.\n');
  const config = readConfig(root, { fs: nodeFs }).config;
  const p = plan();
  for (const c of p.cards) c.module = modules[0];
  const text = JSON.stringify(p);
  const ao = fakeAo();
  const go = await goIdea({ planText: text, code: planCode(text), config, fs: nodeFs, ao, now: NOW, land: landHere(root) });
  assert.equal(go.ok, true, go.text);
  const rowId = `R-${modules[0]}-csv-export-C-1`;
  assert.equal(readRow(root, rowId, nodeFs).row.status, 'building');
  ao.sessions['ao-1'].prs = [{ number: 12, repo: 'acme/shop', state: 'merged' }];
  const r = await tickRow({ repo: 'acme/shop', number: 12, sha: SHA, root, stateDir, fs: nodeFs, ao, now: NOW });
  assert.equal(r.ok, true, r.text);
  const row = readRow(root, rowId, nodeFs).row;
  assert.equal(row.status, 'done');
  assert.equal(row.date, '2026-11-30');
  const page = readFileSync(join(root, 'docs', 'blueprint', 'BLUEPRINT.md'), 'utf8');
  assert.ok(page.includes('a1b2c3d4e5f6'), 'the page is rebuilt at the merge commit');
  assert.ok(page.includes(p.cards[0].brief.goal) || page.includes(rowId), 'the new row is on the page');
  const again = await tickRow({ repo: 'acme/shop', number: 12, sha: SHA, root, stateDir, fs: nodeFs, ao, now: NOW });
  assert.equal(again.already, true);
  // rowYaml round-trips through the Blueprint's own reader.
  assert.deepEqual(parseYaml(rowYaml(row), `${rowId}.yaml`), row);
});

test('a tick rewrites the row without dropping after: or waiting_on_owner', async () => {
  const { fs, config, ao } = await started();
  const file = `${ROOT}/docs/blueprint/rows/R-M1-csv-export-C-1.yaml`;
  fs.write(file, `${fs.read(file)}after: ["R-M1-other"]\nwaiting_on_owner: "a test login"\nserves: ["O1", "safety"]\n`);
  const r = await tickRow({ repo: 'acme/shop', number: 12, sha: SHA, root: ROOT, stateDir: config.stateDir, fs, ao, now: NOW, run: okRun });
  assert.equal(r.ok, true, r.text);
  const row = readRow(ROOT, 'R-M1-csv-export-C-1', fs).row;
  assert.equal(row.status, 'done');
  assert.deepEqual(row.after, ['R-M1-other']);
  assert.equal(row.waiting_on_owner, 'a test login');
  assert.deepEqual(row.serves, ['O1', 'safety'], 'what the row serves survives the tick (D-052)');
  // And the writer alone: an empty after: or serves: is left out, a full one comes back as the same list.
  assert.doesNotMatch(rowYaml({ ...row, after: [] }), /^after:/m);
  assert.doesNotMatch(rowYaml({ ...row, serves: [] }), /^serves:/m);
  assert.deepEqual(parseYaml(rowYaml(row), 't.yaml').after, ['R-M1-other']);
  assert.deepEqual(parseYaml(rowYaml(row), 't.yaml').serves, ['O1', 'safety']);
  assert.match(rowProblems({ ...row, serves: 'O1' }).join(' '), /serves must be a list/);
});
