// The /idea front door: card → AO request, permission always named and safe, the read-back's words, Go, and "where are we?".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEAD_WORDING } from '../../modules/M3-lead/lead-wording.mjs';
import { READBACK_OPTIONS } from '../../modules/M1-front-door/sort.mjs';
import { parseYaml } from '../../../scripts/blueprint/yaml-lite.mjs';
import { DEFAULT_PORT, readConfig, SAFE_PERMISSIONS } from './config.mjs';
import { aoClient } from './ao-client.mjs';
import { ideaPath } from './cards-store.mjs';
import { PLAN_EXAMPLE, PLANNER_WORDING, checkIdeaPlan, planCode, readBackPlan, spawnRequest } from './idea-plan.mjs';
import { goIdea } from './go.mjs';
import { runIdea } from './idea.mjs';
import { whereAreWe } from './status.mjs';
import { HOME, ROOT, RULES, fakeAo, landHere, memFs, plan, productFs } from './fakes.test-helper.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = '2026-11-30T10:00:00.000Z';
const cfgOf = (fs) => { const r = readConfig(ROOT, { fs, home: HOME }); assert.ok(r.ok, r.reason); return r.config; };
const okRun = () => ({ status: 0, stdout: '', stderr: '' });
const rowOf = (fs, id) => parseYaml(fs.read(`${ROOT}/docs/blueprint/rows/${id}.yaml`), id);
const stateOf = (fs) => JSON.parse(fs.read(ideaPath('/h/state', 'acme/shop', 'csv-export')));

test('config: port defaults to 47100; permission is always named and only auto or accept-edits', () => {
  const fs = memFs(productFs());
  const c = cfgOf(fs);
  assert.equal(c.aoPort, DEFAULT_PORT);
  assert.equal(c.aoUrl, 'http://127.0.0.1:47100/api/v1');
  assert.deepEqual(c.permission, { 'claude-code': 'auto', codex: 'auto', gemini: 'auto' });
  assert.equal(c.workerRulesFile, `${ROOT}/.bob/worker-rules.md`);
  for (const bad of ['default', 'bypass-permissions', '', 'yolo']) {
    const r = readConfig(ROOT, { fs: memFs(productFs({ config: { permission: { codex: bad } } })), home: HOME });
    assert.equal(r.ok, false, bad);
    assert.match(r.reason, /only auto or accept-edits/);
  }
  assert.equal(readConfig('/nowhere', { fs, home: HOME }).ok, false);
  assert.equal(cfgOf(memFs(productFs({ config: { aoPort: 47123 } }))).aoUrl, 'http://127.0.0.1:47123/api/v1');
});

test('card → AO request: every field explicit, permission from config, rules file attached, start replayable', () => {
  const config = cfgOf(memFs(productFs({ config: { permission: { codex: 'accept-edits' } } })));
  const p = plan();
  const req = spawnRequest({ idea: p.idea, card: p.cards[0], config, rulesText: RULES });
  assert.deepEqual(Object.keys(req).sort(), ['approvalMode', 'async', 'attachments', 'clientRequestId', 'displayName', 'displayNameExplicit', 'effort', 'harness', 'kind', 'model', 'projectId', 'prompt', 'terminateOnPrMerge'].sort());
  assert.equal(req.projectId, 'proj-1');
  assert.equal(req.kind, 'worker');
  assert.equal(req.harness, 'claude-code');
  assert.equal(req.model, 'opus');
  assert.equal(req.effort, 'high');
  assert.equal(req.approvalMode, 'auto');
  assert.equal(req.clientRequestId, 'bob-csv-export-C-1');
  assert.equal(req.terminateOnPrMerge, true);
  assert.equal(req.displayName, 'C-1 Export button on the report page');
  assert.equal(Buffer.from(req.attachments[0].data, 'base64').toString('utf8'), RULES);
  assert.equal(req.attachments[0].mimeType, 'text/plain');
  assert.match(req.prompt, /Never merge anything, never push to the default branch/);
  assert.match(req.prompt, /## Done when\nClicking Export downloads report\.csv\./);
  assert.match(req.prompt, /Card: csv-export\/C-1 \(roadmap row R-M1-csv-export-C-1\)/);
  const codex = spawnRequest({ idea: p.idea, card: p.cards[1], config, rulesText: RULES });
  assert.equal(codex.approvalMode, 'accept-edits');
  // An AI with no permission in the config is never sent, with or without one.
  const noPerm = { ...config, permission: { 'claude-code': 'auto' } };
  assert.throws(() => spawnRequest({ idea: p.idea, card: p.cards[1], config: noPerm, rulesText: RULES }), /no safe permission/);
  assert.throws(() => spawnRequest({ idea: p.idea, card: p.cards[1], config: { ...config, permission: { codex: 'default' } }, rulesText: RULES }), /no safe permission/);
  // A long title is cut to AO's 100-character name limit (controllers/sessions.go:53, 392).
  const long = spawnRequest({ idea: p.idea, card: { ...p.cards[0], id: 'C-'.padEnd(64, 'x'), title: 't'.repeat(80) }, config, rulesText: RULES });
  assert.ok(long.displayName.length <= 100);
});

test('plan check: the example passes; permission, wait, unknown AI, module and date-shaped ids are refused', () => {
  const permission = { 'claude-code': 'auto', codex: 'auto' };
  assert.deepEqual(checkIdeaPlan(PLAN_EXAMPLE, { permission, modules: ['M1'] }), []);
  assert.deepEqual(checkIdeaPlan(plan(), { permission, modules: ['M1', 'M2'] }), []);
  const p = plan();
  p.cards[0].permission = 'bypass-permissions';
  p.cards[1].ai.harness = 'gemini';
  p.cards[1].brief.wait = { who: 'joe' };
  const out = checkIdeaPlan(p, { permission, modules: ['M1'] }).join('\n');
  assert.match(out, /C-1: a card never names a permission/);
  assert.match(out, /C-2: gemini has no safe permission/);
  assert.match(out, /C-2: no card waits on anyone/);
  assert.match(out, /module "M2" isn't a module/);
  assert.match(checkIdeaPlan(plan({ idea: '2026-11-30-x' }), { permission }).join(), /no date in it/);
  assert.match(checkIdeaPlan(plan({ said: '' }), { permission }).join(), /owner's words/);
  const noAi = plan(); delete noAi.cards[0].ai;
  assert.match(checkIdeaPlan(noAi, { permission }).join(), /C-1: it needs "ai"/);
});

test('planner wording carries the Lead\'s own Plan, Brief and Waves lines', () => {
  for (const head of ['Plan. ', 'Brief. ', 'Waves. ']) assert.ok(PLANNER_WORDING.includes(LEAD_WORDING.find((l) => l.startsWith(head))), head);
  assert.match(PLANNER_WORDING.join('\n'), /Never write a permission/);
});

test('read-back: plain words per card, the plan code, rows, Tier 1 note, Go/Change/Not now, keys masked', () => {
  const fakeKey = ['ghp', 'dummy0dummy0dummy0dummy0dummy0dummy0'].join('_');
  const p = plan({ said: `Export the report. My token is ${fakeKey} ok` });
  const text = readBackPlan(p, { code: 'abc123abc123', permission: { 'claude-code': 'auto', codex: 'auto' }, rowExists: (id) => id === 'R-M1-csv-export-C-1' });
  assert.match(text, /^The plan for: Export the report\./);
  assert.match(text, /2 cards in 2 waves\. Plan code abc123abc123\./);
  assert.match(text, /1\. Export button on the report page \(card C-1, wave 1, Tier 2\)/);
  assert.match(text, /Done when: Clicking Export downloads report\.csv\./);
  assert.match(text, /Files: src\/report\.js/);
  assert.match(text, /Built by: claude-code, model opus, effort high, permission auto/);
  assert.match(text, /Roadmap: existing row R-M1-csv-export-C-1/);
  assert.match(text, /Roadmap: new row R-M2-csv-export-C-2/);
  assert.match(text, /Starts: after C-1 merges/);
  assert.match(text, /Number work \(Tier 1\)/);
  assert.ok(text.trimEnd().endsWith(`${READBACK_OPTIONS.join(', ')}?`));
  assert.ok(!text.includes(fakeKey));
  assert.match(readBackPlan(p, { code: 'x', permission: { 'claude-code': 'auto', codex: 'auto' } }), /no Blueprint in this product/);
});

test('go: only the read-back plan starts; wave 1 starts with explicit settings, rows written, then again is safe', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  const wrong = await goIdea({ planText: text, code: '000000000000', config, fs, ao, now: NOW, run: okRun, land: landHere() });
  assert.equal(wrong.ok, false);
  assert.match(wrong.text, /changed after it was read back/);
  assert.equal(ao.calls.length, 0);

  const runs = [];
  const r = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: (n, a) => { runs.push([n, ...a]); return okRun(); }, land: landHere() });
  assert.equal(r.ok, true, r.text);
  assert.equal(ao.calls.length, 1, 'only wave 1 starts');
  for (const c of ao.calls) assert.ok(SAFE_PERMISSIONS.includes(c.body.approvalMode));
  assert.equal(ao.calls[0].body.harness, 'claude-code');
  assert.match(r.text, /Started 1:\n- C-1 \(Export button on the report page\) on claude-code: AO session ao-1/);
  assert.match(r.text, /C-2 waits for C-1 to merge/);
  assert.equal(rowOf(fs, 'R-M1-csv-export-C-1').status, 'building');
  const r2 = rowOf(fs, 'R-M2-csv-export-C-2');
  assert.equal(r2.status, 'planned');
  assert.equal(r2.done_when, 'A test compares each CSV cell with the table.');
  assert.equal(r2.trigger, 'started from the idea csv-export');
  assert.equal(r2.owner, 'Owner');
  assert.deepEqual(runs.map((x) => x[0]), ['render-blueprint.mjs', 'fact-twice-check.mjs']);
  const st = stateOf(fs);
  assert.equal(st.cards['C-1'].doc.state, 'started');
  assert.equal(st.cards['C-1'].doc.session, 'ao-1');
  assert.equal(st.cards['C-2'].doc.state, 'draft');

  const again = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  assert.equal(again.ok, true, again.text);
  assert.equal(ao.calls.length, 1, 'a started card is never started twice');

  // A changed brief on a started card refuses the whole plan.
  const changed = plan(); changed.cards[0].brief.goal = 'Something else.';
  const ct = JSON.stringify(changed);
  const refused = await goIdea({ planText: ct, code: planCode(ct), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /card C-1 has started, so its plan can't change/);
});

test('go: a start AO refuses is kept and tried again; no rules file or project means nothing starts', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo({ spawnFails: new Set(['C-1']) });
  const r = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  assert.equal(r.ok, false);
  assert.match(r.text, /Couldn't start 1 \(say Go again to retry\):\n- C-1: AO refused: harness not ready/);
  assert.equal(rowOf(fs, 'R-M1-csv-export-C-1').status, 'planned');
  ao.calls.length = 0;
  const ok = fakeAo();
  const retry = await goIdea({ planText: text, code: planCode(text), config, fs, ao: ok, now: NOW, run: okRun, land: landHere() });
  assert.equal(retry.ok, true, retry.text);
  assert.equal(ok.calls[0].body.clientRequestId, 'bob-csv-export-C-1');

  const fs2 = memFs(productFs());
  fs2.remove(`${ROOT}/.bob/worker-rules.md`);
  const ao2 = fakeAo();
  const none = await goIdea({ planText: text, code: planCode(text), config: cfgOf(fs2), fs: fs2, ao: ao2, now: NOW, run: okRun, land: landHere() });
  assert.match(none.text, /worker rules file .* isn't there/);
  const fs3 = memFs(productFs({ config: { aoProjectId: '' } }));
  const none3 = await goIdea({ planText: text, code: planCode(text), config: cfgOf(fs3), fs: fs3, ao: ao2, now: NOW, run: okRun, land: landHere() });
  assert.match(none3.text, /no "aoProjectId"/);
  assert.equal(ao2.calls.length, 0);
});

test('go lands the rows on the base branch, never in the working copy; a landing that fails is redone by Go again', async () => {
  const fs = memFs(productFs({ config: { base: 'trunk' } }));
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  const failing = landHere(ROOT, { fail: 'trunk kept moving: the push was refused 4 times (stale info)' });
  const r = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: failing });
  assert.equal(r.ok, false);
  assert.match(r.text, /Started 1:/);
  assert.match(r.text, /The roadmap rows couldn't be put on trunk: trunk kept moving: the push was refused 4 times \(stale info\)\. The cards are recorded; say Go again on the same plan to try again\./);
  assert.deepEqual({ repo: failing.calls[0].repo, base: failing.calls[0].base, message: failing.calls[0].message }, { repo: 'acme/shop', base: 'trunk', message: 'Roadmap: add rows for csv-export' });
  assert.equal(fs.exists(`${ROOT}/docs/blueprint/rows`), false, 'nothing is written into the working copy');

  // Go again: nothing new starts, and the rows land as they should be by now (C-1 building, C-2 planned).
  const land = landHere();
  const again = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land });
  assert.equal(again.ok, true, again.text);
  assert.equal(ao.calls.length, 1);
  assert.equal(rowOf(fs, 'R-M1-csv-export-C-1').status, 'building');
  assert.equal(rowOf(fs, 'R-M2-csv-export-C-2').status, 'planned');
  assert.match(again.text, /Roadmap rows are on trunk \(commit ccccccc: docs\/blueprint\/rows\/R-M1-csv-export-C-1\.yaml, docs\/blueprint\/rows\/R-M2-csv-export-C-2\.yaml, docs\/blueprint\/BLUEPRINT\.md\)\. Pull trunk to see them here\./);
  // And once more: the rows are already so, nothing to land.
  const third = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: () => assert.fail('no rebuild when nothing changed'), land });
  assert.equal(third.ok, true, third.text);
  assert.equal(third.landed.already, true);
  assert.doesNotMatch(third.text, /Roadmap rows are on/);
});

test('go without a Blueprint still starts cards and says no rows were added', async () => {
  const fs = memFs(productFs({ blueprint: false }));
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  const r = await goIdea({ planText: text, code: planCode(text), config: cfgOf(fs), fs, ao, now: NOW, run: () => assert.fail('no render without a Blueprint'), land: () => assert.fail('nothing to land without a Blueprint') });
  assert.equal(r.ok, true);
  assert.match(r.text, /no Blueprint \(docs\/blueprint\/\), so no roadmap rows were added/);
});

test('where are we: AO status, pull request, stamp, waiting and AO down, in plain words', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  ao.sessions['ao-1'] = { displayStatus: 'CI failing', prs: [{ number: 12, repo: 'acme/shop', state: 'open', headSha: 'abc1234def', ci: { state: 'failing' } }] };
  const asked = [];
  let saved = null;
  const r = await whereAreWe({ config, fs, ao, stampOf: (x) => { asked.push(x); return 'none'; }, save: (s) => { saved = s; } });
  assert.match(r.text, /csv-export: 0 of 2 cards merged\./);
  assert.match(r.text, /- C-1 Export button on the report page: CI failing; pull request #12 open, checks failing, no review stamp on this version yet/);
  assert.match(r.text, /- C-2 Export matches the table: waiting for C-1 to merge/);
  assert.deepEqual(asked, [{ repo: 'acme/shop', sha: 'abc1234def' }]);
  assert.deepEqual(saved.cards['C-1'].doc.prs, [12], 'the pull request number is kept for tick-row');
  const stamped = await whereAreWe({ config, fs, ao, stampOf: () => 'stamped' });
  assert.match(stamped.text, /review stamp: 0 problems on this exact version/);
  const down = await whereAreWe({ config, fs, ao: fakeAo({ down: true }), stampOf: () => 'none' });
  assert.match(down.text, /C-1 Export button on the report page: AO session ao-1; live status unknown \(AO isn't answering\)/);
  const nothing = await whereAreWe({ config: { ...config, repo: 'acme/other' }, fs, ao, stampOf: () => 'none' });
  assert.match(nothing.text, /Nothing has been started from \/idea for acme\/other yet\./);
});

test('the command: check, readback and go through runIdea, with the code the read-back printed', async () => {
  const fs = memFs(productFs());
  fs.write(`${ROOT}/plan-csv-export.json`, JSON.stringify(plan(), null, 2));
  const ao = fakeAo();
  const io = { fs, makeAo: () => ao, now: () => NOW };
  const check = await runIdea(['check', 'plan-csv-export.json', '--root', ROOT], io);
  assert.equal(check.code, 0);
  const code = /Plan code ([0-9a-f]{12})/.exec(check.text)[1];
  const rb = await runIdea(['readback', 'plan-csv-export.json', '--root', ROOT], io);
  assert.match(rb.text, new RegExp(`Plan code ${code}`));
  assert.equal((await runIdea(['go', 'plan-csv-export.json', '--root', ROOT], io)).code, 2);
  assert.equal((await runIdea(['nope'], io)).code, 2);
  assert.match((await runIdea(['wording'], io)).text, /Plan file\./);
  fs.write(`${ROOT}/bad.json`, JSON.stringify(plan({ said: '' })));
  const bad = await runIdea(['readback', 'bad.json', '--root', ROOT], io);
  assert.equal(bad.code, 1);
  assert.match(bad.text, /problem\(s\) to fix before it is read back/);
});

test('ao-client: posts JSON to /api/v1/sessions on the configured port and turns AO errors into plain words', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, init });
    if (init.method === 'POST') return { status: 201, json: async () => ({ session: { id: 's1' } }) };
    return { status: 404, json: async () => ({ error: 'not_found', code: 'SESSION_NOT_FOUND', message: 'session not found' }) };
  };
  const ao = aoClient({ baseUrl: 'http://127.0.0.1:47100/api/v1', fetchFn });
  const r = await ao.spawn({ approvalMode: 'auto' });
  assert.equal(r.ok, true);
  assert.equal(seen[0].url, 'http://127.0.0.1:47100/api/v1/sessions');
  assert.equal(seen[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0].init.body), { approvalMode: 'auto' });
  const g = await ao.session('a/b');
  assert.equal(seen[1].url, 'http://127.0.0.1:47100/api/v1/sessions/a%2Fb');
  assert.match(g.reason, /session not found \(SESSION_NOT_FOUND\)/);
  const down = await aoClient({ baseUrl: 'http://127.0.0.1:47100/api/v1', fetchFn: async () => { throw new Error('ECONNREFUSED'); } }).sessionPRs('x');
  assert.match(down.reason, /AO isn't answering at http:\/\/127\.0\.0\.1:47100\/api\/v1/);
});

test('the skill names the command it runs and every step of the flow', () => {
  const skill = readFileSync(join(HERE, 'skill', 'idea', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: idea\n/);
  for (const w of ['idea.mjs wording', 'idea.mjs check', 'idea.mjs readback', 'idea.mjs go', '--code', 'idea.mjs status', 'Go, Change, Not now']) assert.ok(skill.includes(w), w);
});
