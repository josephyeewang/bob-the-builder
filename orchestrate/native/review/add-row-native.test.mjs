// The native add-row: on "go", a building row in the template's shape, a schema-valid Blueprint, and a page rebuilt;
// a row nobody has said go to is asked for as planned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../../shared/test-tmp.mjs';
import { nodeFs } from '../../ao/front-door/config.mjs';
import { OMIT_WHEN_EMPTY, ROW_FIELDS, readRow } from '../../ao/blueprint/rows.mjs';
import { landRoadmap } from '../../ao/blueprint/land-roadmap.mjs';
import { FakeGitHub, fakeIo } from '../../ao/gate/fake-world.test-helper.mjs';
import { sh } from '../../ao/blueprint/land-scenarios.test-helper.mjs';
import { addRowLanded, addRowNative, nextRowId, parseArgs } from './add-row-native.mjs';
import { loadRows, sortRows } from '../next/ready.mjs';
import { goDay } from '../measures/maximizer.mjs';
import { copyBlueprintTemplate } from '../../shared/blueprint-template.test-helper.mjs';

const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NOW = '2026-12-07T10:00:00.000Z';
const ROW = { title: 'Export the weekly list', plan: 'add a download button that writes the list as a file', pass: 'the file opens with every item of the week', module: 'M1', owner: 'the owner' };

// A template copy whose goal the owner has stated (D-058); filled: false keeps the template's placeholder goal.
const product = (opts) => copyBlueprintTemplate(tempDir('orch-native-addrow-'), opts);
const schemaCheck = (root) => spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'schema-check.mjs'), root], { encoding: 'utf8' });

test('a row is added in the template\'s shape with the next id, the page rebuilt, and the schema check passes', () => {
  const root = product();
  assert.equal(schemaCheck(root).status, 0, 'the template itself passes');
  const r = addRowNative({ ...ROW, root, now: NOW });
  assert.equal(r.ok, true, r.text);
  assert.equal(r.id, 'R-M1-2', 'the template already has R-M1-1');
  assert.match(r.text, /^Row R-M1-2 added \(building\): Export the weekly list: add a download button/);
  const { row, text } = readRow(root, 'R-M1-2', nodeFs);
  assert.deepEqual(Object.keys(row), ROW_FIELDS.filter((k) => !OMIT_WHEN_EMPTY.has(k)), 'every template field, in its order (the optional value, size and why are left out when empty)');
  assert.deepEqual([row.status, row.module, row.owner, row.done_when, row.trigger, row.date, row.receipts], ['building', 'M1', 'the owner', ROW.pass, 'the owner said go on 2026-12-07', null, []]);
  assert.match(text, /^id: "R-M1-2"$/m);
  const check = schemaCheck(root);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /2 row file\(s\)/);
  assert.ok(readFileSync(join(root, 'docs', 'blueprint', 'BLUEPRINT.md'), 'utf8').includes('R-M1-2'), 'the page names the new row');
  assert.equal(addRowNative({ ...ROW, root, now: NOW }).id, 'R-M1-3', 'the next one counts on');
  assert.equal(schemaCheck(root).status, 0);
});

// The owner's go moves a row to `building` (templates/blueprint-roadmap/README.md, "What a row's status means"). A row
// written `planned` on a go showed under "Needs your go" and never came back to the start list when its helper died.
test('a row made on the owner\'s go is approved work: ready.mjs lists it as ready to start and the page under "Ready to build", never under "Needs your go"', () => {
  const root = product();
  // It serves an objective: a row that serves nothing is a side quest, which the page lists for the owner's yes.
  const r = addRowNative({ ...ROW, root, now: NOW, serves: ['O1'] });
  assert.equal(r.ok, true, r.text);
  assert.equal(r.status, 'building');
  const sorted = sortRows(loadRows(root).rows, { named: new Map(), today: '2026-12-07' });
  assert.ok(sorted.start.some((x) => x.id === r.id), `ready to start: ${sorted.start.map((x) => x.id).join(', ')}`);
  assert.equal(sorted.needsGo.some((x) => x.id === r.id), false, 'not under "needs your go"');
  // The page's two lists, each from its own heading to the next heading.
  const page = readFileSync(join(root, 'docs', 'blueprint', 'BLUEPRINT.md'), 'utf8');
  const list = (heading) => {
    const at = page.indexOf(`#### ${heading}`);
    assert.ok(at >= 0, `the page has "${heading}"`);
    const end = page.indexOf('\n#', at + 5);
    return page.slice(at, end < 0 ? undefined : end);
  };
  assert.ok(list('Ready to build').includes(r.id), 'the page lists it under "Ready to build"');
  assert.equal(list('Needs your go').includes(r.id), false, 'and not under "Needs your go"');
});

test('a row nobody has said go to is asked for as planned: it needs the owner\'s go, and any other status is refused', () => {
  const root = product();
  const r = addRowNative({ ...ROW, root, now: NOW, status: 'planned' });
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /^Row R-M1-2 added \(planned\): .* It needs the owner's go before anyone builds it\.$/m);
  const { row } = readRow(root, r.id, nodeFs);
  assert.deepEqual([row.status, row.trigger], ['planned', 'needs your go'], 'the trigger claims no go');
  // It names no date either: the scorecard takes the first date in a trigger as the day of the go.
  assert.equal(goDay(row.trigger), null);
  assert.equal(goDay(readRow(root, 'R-M1-1', nodeFs).row.trigger ?? ''), null);
  const onGo = addRowNative({ ...ROW, root, now: NOW });
  assert.equal(goDay(readRow(root, onGo.id, nodeFs).row.trigger), '2026-12-07', 'a row made on the go names its go day');
  const sorted = sortRows(loadRows(root).rows, { named: new Map(), today: '2026-12-07' });
  assert.ok(sorted.needsGo.some((x) => x.id === r.id));
  assert.equal(sorted.start.some((x) => x.id === r.id), false);
  assert.equal(schemaCheck(root).status, 0);
  const bad = addRowNative({ ...ROW, root, now: NOW, status: 'done' });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /a new row is building or planned \(--status\), not "done"/);
  assert.equal(parseArgs(['/p', '--title', 't', '--done-when', 'x', '--module', 'M1', '--status', 'planned']).status, 'planned');
});

test('a template whose goal is still the placeholder refuses a new row, naming the goal (D-058)', () => {
  const root = product({ filled: false });
  const r = addRowNative({ ...ROW, root, now: NOW });
  assert.equal(r.ok, false, 'work may not open under a goal nobody has written');
  assert.match(r.text, /the goal is still the template's placeholder/);
  assert.equal(existsSync(join(root, 'docs', 'blueprint', 'rows', 'R-M1-2.yaml')), false, 'the row is taken out again');
});

test('--serves writes what the row is for; where decided.yaml sets rows_must_serve, a row that serves nothing is refused and taken out (D-052)', () => {
  assert.deepEqual(parseArgs(['/p', '--title', 't', '--done-when', 'x', '--module', 'M1', '--serves', 'O1, safety']).serves, 'O1, safety');
  const root = product();
  const served = addRowNative({ ...ROW, root, now: NOW, serves: 'O1, safety' });
  assert.equal(served.ok, true, served.text);
  assert.deepEqual(readRow(root, served.id, nodeFs).row.serves, ['O1', 'safety']);
  const decided = join(root, 'docs', 'blueprint', 'decided.yaml');
  writeFileSync(decided, readFileSync(decided, 'utf8').replace('rows_must_serve: false', 'rows_must_serve: true'));
  // The template's own example row serves O1, so the strict check passes before the new row.
  assert.equal(schemaCheck(root).status, 0, schemaCheck(root).stdout);
  const bare = addRowNative({ ...ROW, root, now: NOW });
  assert.equal(bare.ok, false);
  assert.match(bare.text, /broke a Blueprint check, so it was taken out again/);
  assert.equal(existsSync(join(root, 'docs', 'blueprint', 'rows', 'R-M1-3.yaml')), false, 'the side quest is not left behind');
  const unknown = addRowNative({ ...ROW, root, now: NOW, serves: ['O9'] });
  assert.equal(unknown.ok, false, 'an objective id decided.yaml does not define is refused too');
  assert.equal(addRowNative({ ...ROW, root, now: NOW, serves: ['quality'] }).ok, true);
  assert.equal(schemaCheck(root).status, 0);
});

test('next id: one past the highest numbered row of that module; other modules and named rows do not count', () => {
  const root = product();
  const rows = join(root, 'docs', 'blueprint', 'rows');
  for (const f of ['R-M1-9.yaml', 'R-M1-x-C-1.yaml', 'R-M2-40.yaml', 'R-M10-3.yaml']) writeFileSync(join(rows, f), '');
  assert.equal(nextRowId(root, 'M1'), 'R-M1-10');
  assert.equal(nextRowId(root, 'M2'), 'R-M2-41');
  assert.equal(nextRowId(root, 'M3'), 'R-M3-1');
});

test('refused in plain words: no Blueprint (run /bob UPGRADE), an unknown module, a missing title or pass test; a broken check takes the row out', () => {
  const none = addRowNative({ ...ROW, root: tempDir('orch-native-addrow-empty-'), now: NOW });
  assert.equal(none.ok, false);
  assert.match(none.text, /has no Blueprint .*Run \/bob UPGRADE in that project first/);
  const root = product();
  assert.match(addRowNative({ ...ROW, root, module: 'M7', now: NOW }).text, /the Blueprint has no module M7 \(it has M1/);
  assert.match(addRowNative({ ...ROW, root, title: ' ', now: NOW }).text, /needs a title/);
  assert.match(addRowNative({ ...ROW, root, pass: '', now: NOW }).text, /needs a pass test/);
  assert.match(addRowNative({ ...ROW, root, module: 'M 1', now: NOW }).text, /needs the module/);
  const run = (n) => (n === 'render-blueprint.mjs' && existsSync(join(root, 'docs', 'blueprint', 'rows', 'R-M1-2.yaml')) ? { status: 1, stdout: '', stderr: 'schema-check: no' } : { status: 0, stdout: '', stderr: '' });
  const broke = addRowNative({ ...ROW, root, now: NOW, run });
  assert.match(broke.text, /broke a Blueprint check, so it was taken out again/);
  assert.equal(existsSync(join(root, 'docs', 'blueprint', 'rows', 'R-M1-2.yaml')), false);
});

test('--land: the row is added on a fresh copy of main and pushed there in one commit of roadmap files only', async () => {
  const t = tempDir('orch-native-addrow-land-');
  const bare = join(t, 'remotes', 'acme', 'app');
  mkdirSync(bare, { recursive: true });
  await sh(['init', '-q', '--bare', '-b', 'main', bare]);
  const seed = join(t, 'seed');
  await sh(['init', '-q', '-b', 'main', seed]);
  copyBlueprintTemplate(seed);
  await sh(['-C', seed, 'add', '.']);
  await sh(['-C', seed, 'commit', '-q', '-m', 'base']);
  await sh(['-C', seed, 'push', '-q', bare, 'main:main']);
  const before = await sh(['-C', bare, 'rev-parse', 'main']);
  const io = { ...fakeIo({ github: new FakeGitHub() }), tmpdir: () => t };
  const r = await addRowLanded({ ...ROW, repo: 'acme/app', base: 'main', io, land: landRoadmap, gitUrl: join(t, 'remotes', '{repo}'), now: NOW });
  assert.equal(r.ok, true, r.text);
  assert.equal(r.id, 'R-M1-2');
  assert.match(r.text, /It is on main \(commit [0-9a-f]{7}\)/);
  assert.match(await sh(['-C', bare, 'show', 'main:docs/blueprint/rows/R-M1-2.yaml']), /status: "building"/);
  const changed = (await sh(['-C', bare, 'diff', '--name-only', before, 'main'])).split('\n').sort();
  assert.deepEqual(changed, ['docs/blueprint/BLUEPRINT-deck.html', 'docs/blueprint/BLUEPRINT.md', 'docs/blueprint/rows/R-M1-2.yaml']);
  assert.equal(await sh(['-C', bare, 'log', '-1', '--format=%s', 'main']), 'Roadmap: add a building row to module M1');
  assert.match((await addRowLanded({ ...ROW, repo: 'nope', io, land: landRoadmap, now: NOW })).text, /names no repository/);
  // A building row that landed is stamped as just started (its helper starts next), so ready.mjs does not offer it
  // again before that helper's first change; a planned row is not, and a stamp that fails never undoes the row.
  const stamps = [];
  const go = await addRowLanded({ ...ROW, repo: 'acme/app', base: 'main', io, land: landRoadmap, gitUrl: join(t, 'remotes', '{repo}'), now: NOW, started: (s) => stamps.push(s) });
  assert.equal(go.ok, true, go.text);
  assert.deepEqual(stamps.map((s) => [s.repo, s.row, s.at.toISOString()]), [['acme/app', go.id, NOW]]);
  const proposed = await addRowLanded({ ...ROW, status: 'planned', repo: 'acme/app', base: 'main', io, land: landRoadmap, gitUrl: join(t, 'remotes', '{repo}'), now: NOW, started: (s) => stamps.push(s) });
  assert.equal(proposed.ok, true, proposed.text);
  assert.equal(stamps.length, 1, 'nobody starts a planned row');
  const unstamped = await addRowLanded({ ...ROW, repo: 'acme/app', base: 'main', io, land: landRoadmap, gitUrl: join(t, 'remotes', '{repo}'), now: NOW, started: () => { throw new Error('disk full'); } });
  assert.equal(unstamped.ok, true);
  assert.match(unstamped.text, /It could not be marked as just started, disk full: ready\.mjs may offer it again/);
});

test('arguments: a repo path or --land, and the title, pass test and module', () => {
  const o = parseArgs(['/p', '--title', 't', '--plan', 'p', '--done-when', 'x', '--module', 'M1', '--json']);
  assert.deepEqual([o.root, o.title, o.plan, o.pass, o.module, o.json], ['/p', 't', 'p', 'x', 'M1', true]);
  assert.equal(parseArgs(['--land', 'a/b', '--title', 't', '--done-when', 'x', '--module', 'M1']).land, 'a/b');
  assert.match(parseArgs(['--land', 'a/b', '/p', '--title', 't', '--done-when', 'x', '--module', 'M1']).error, /name no repo path/);
  assert.match(parseArgs(['/p', '--title', 't', '--module', 'M1']).error, /--done-when is needed/);
  assert.match(parseArgs(['--title', 't']).error, /repo path/);
});

// D-060: a new open row shows in a spec's roadmap block, so add-row commits the refilled spec with the row.
test('a spec with a roadmap block: add-row refills it and lists it among the files to commit', () => {
  const root = product();
  const spec = join(root, 'docs', 'product-spec.md');
  writeFileSync(spec, '# Product\n\n<!-- blueprint:roadmap -->\n<!-- /blueprint:roadmap -->\n');
  const r = addRowNative({ ...ROW, root, now: NOW });
  assert.equal(r.ok, true, r.text);
  assert.ok(r.changed.includes(spec), `the spec is among the files to commit: ${r.changed.join(', ')}`);
  assert.match(readFileSync(spec, 'utf8'), /^\| R-M1-2 \| Export the weekly list/m);
  const check = spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'fact-twice-check.mjs'), root], { encoding: 'utf8' });
  assert.doesNotMatch(check.stdout, /differs from a fresh fill/, check.stdout);
});
