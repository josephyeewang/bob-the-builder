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
import { ideaPath, saveIdea } from './cards-store.mjs';
import { PLAN_EXAMPLE, PLANNER_WORDING, cardBranch, checkIdeaPlan, planCode, readBackPlan, spawnRequest } from './idea-plan.mjs';
import { spawnSync } from 'node:child_process';
import { SPAWN_GAP_MS, goIdea } from './go.mjs';
import { runIdea } from './idea.mjs';
import { checksWords, ghPrOf, whereAreWe } from './status.mjs';
import { HOME, ROOT, RULES, fakeAo, landHere, memFs, plan, productFs } from './fakes.test-helper.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = '2026-11-30T10:00:00.000Z';
const cfgOf = (fs) => { const r = readConfig(ROOT, { fs, home: HOME }); assert.ok(r.ok, r.reason); return r.config; };
const okRun = () => ({ status: 0, stdout: '', stderr: '' });
const rowOf = (fs, id) => parseYaml(fs.read(`${ROOT}/docs/blueprint/rows/${id}.yaml`), id);
const stateOf = (fs) => JSON.parse(fs.read(ideaPath('/h/state', 'acme/shop', 'csv-export')));
const spawnsOf = (ao) => ao.calls.filter((c) => c.method === 'POST' && c.path === '/sessions');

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
  assert.deepEqual(Object.keys(req).sort(), ['approvalMode', 'async', 'attachments', 'branch', 'clientRequestId', 'displayName', 'displayNameExplicit', 'effort', 'harness', 'kind', 'model', 'projectId', 'prompt', 'terminateOnPrMerge'].sort());
  assert.equal(req.projectId, 'proj-1');
  assert.equal(req.kind, 'worker');
  assert.equal(req.harness, 'claude-code');
  assert.equal(req.model, 'opus');
  assert.equal(req.effort, 'high');
  assert.equal(req.approvalMode, 'auto');
  assert.equal(req.clientRequestId, 'bob-csv-export-C-1');
  assert.equal(req.branch, 'idea/csv-export/C-1', 'named for the card, not from the prompt\'s first words (ao/you-are-a/...)');
  assert.equal(req.terminateOnPrMerge, true);
  assert.equal(req.displayName, 'C-1 Export button on the report page');
  assert.equal(Buffer.from(req.attachments[0].data, 'base64').toString('utf8'), RULES);
  assert.equal(req.attachments[0].mimeType, 'text/plain');
  assert.match(req.prompt, /Never merge a pull request .*, never force-push, never push to the default branch/);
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

test('card branch: idea/<idea>/<card>, git-ref-safe whatever comes in; cards whose branches would clash are refused', () => {
  assert.equal(cardBranch('readme-hello', 'C-1'), 'idea/readme-hello/C-1');
  const odd = [['a', '..x..'], ['a', '-C.lock'], ['a', 'x y/z~^:?*[\\'], ['a', ''], ['a', 'a'.repeat(80)], ['a', '.hidden'], ['a', 'x@{1}'], ['-bad', 'C-1']];
  for (const [idea, id] of odd) {
    const b = cardBranch(idea, id);
    assert.match(b, /^idea\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/, b);
    assert.ok(!/\.\.|\.lock(\/|$)|\/[.-]|[.-]$/.test(b), b);
    const git = spawnSync('git', ['check-ref-format', '--branch', b], { encoding: 'utf8' });
    if (!git.error) assert.equal(git.status, 0, `git refuses ${b}: ${git.stderr}`);
  }
  const p = plan();
  p.cards[1].id = 'c-1';
  p.cards[1].depends_on = [];
  p.cards[1].wave = 1;
  assert.match(checkIdeaPlan(p, { permission: { 'claude-code': 'auto', codex: 'auto' }, modules: ['M1', 'M2'] }).join('\n'), /cards C-1 and c-1 would get the same branch \(idea\/csv-export\/c-1\)/);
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
  assert.deepEqual(runs.map((x) => x[0]), ['fact-twice-check.mjs', 'render-blueprint.mjs', 'fact-twice-check.mjs'], 'the check before Go\'s rows, then the rebuild and the check after');
  const st = stateOf(fs);
  assert.equal(st.cards['C-1'].doc.state, 'started');
  assert.equal(st.cards['C-1'].doc.session, 'ao-1');
  assert.equal(st.cards['C-2'].doc.state, 'draft');
  assert.deepEqual(st.go, { root: ROOT, configFile: null }, 'Go records where its settings are, so the gate can start wave 2 the same way');

  const again =await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  assert.equal(again.ok, true, again.text);
  assert.equal(spawnsOf(ao).length, 1, 'a started card is never started twice');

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
  assert.equal(spawnsOf(ao).length, 1);
  assert.equal(rowOf(fs, 'R-M1-csv-export-C-1').status, 'building');
  assert.equal(rowOf(fs, 'R-M2-csv-export-C-2').status, 'planned');
  assert.match(again.text, /Roadmap rows are on trunk \(commit ccccccc: docs\/blueprint\/rows\/R-M1-csv-export-C-1\.yaml, docs\/blueprint\/rows\/R-M2-csv-export-C-2\.yaml, docs\/blueprint\/BLUEPRINT\.md, docs\/blueprint\/BLUEPRINT-deck\.html\)\. Pull trunk to see them here\./);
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
  ao.sessions['ao-1'] = { displayStatus: 'CI failing', prs: [{ number: 12, repo: 'acme/shop', state: 'open', headSha: 'abc1234def', ci: { state: 'failing' }, observedAt: '2026-11-30T09:15:02.123Z' }] };
  const asked = [];
  let saved = null;
  const noGitHub = async () => ({ ok: false });
  const r = await whereAreWe({ config, fs, ao, stampOf: (x) => { asked.push(x); return 'none'; }, prOf: noGitHub, save: (s) => { saved = s; } });
  assert.match(r.text, /csv-export: 0 of 2 cards merged\./);
  assert.match(r.text, /- C-1 Export button on the report page: CI failing; pull request #12 open, checks failing, no review stamp on this version yet \(GitHub didn't answer; AO's view from 2026-11-30 09:15:02 UTC\)/);
  assert.match(r.text, /- C-2 Export matches the table: waiting for C-1 to merge/);
  assert.deepEqual(asked, [{ repo: 'acme/shop', sha: 'abc1234def' }]);
  assert.deepEqual(saved.cards['C-1'].doc.prs, [12], 'the pull request number is kept for tick-row');
  const stamped = await whereAreWe({ config, fs, ao, stampOf: () => 'stamped', prOf: noGitHub });
  assert.match(stamped.text, /review stamp: 0 problems on this exact version/);
  const down = await whereAreWe({ config, fs, ao: fakeAo({ down: true }), stampOf: () => 'none', prOf: noGitHub });
  assert.match(down.text, /C-1 Export button on the report page: AO session ao-1; live status unknown \(AO isn't answering\)/);
  const nothing = await whereAreWe({ config: { ...config, repo: 'acme/other' }, fs, ao, stampOf: () => 'none', prOf: noGitHub });
  assert.match(nothing.text, /Nothing has been started from \/idea for acme\/other yet\./);
});

test('where are we: a worker that stopped with no pull request shows its own last words', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  const long = `I'm blocked: git push failed (HTTP 500 from github.com) three times, so I stopped. ${'More detail. '.repeat(30)}`;
  ao.sessions['ao-1'] = { displayStatus: 'Idle', activity: { state: 'idle' }, prs: [], turns: [{ userRequest: '', agentResponse: '' }, { userRequest: 'x', agentResponse: `  ${long}\n` }] };
  const r = await whereAreWe({ config, fs, ao, stampOf: () => 'none', prOf: async () => ({ ok: false }) });
  assert.match(r.text, /- C-1 Export button on the report page: Idle; no pull request yet; it last said: "I'm blocked: git push failed \(HTTP 500 from github\.com\) three times, so I stopped\. More detail\.[^"]*…"/);
  assert.ok(/it last said: "([^"]*)"/.exec(r.text)[1].length <= 200, 'kept short');
  // A worker still working is not asked for its words.
  ao.sessions['ao-1'] = { displayStatus: 'Working', activity: { state: 'active' }, prs: [], turns: [{ agentResponse: 'thinking' }] };
  const busy = await whereAreWe({ config, fs, ao, stampOf: () => 'none', prOf: async () => ({ ok: false }) });
  assert.match(busy.text, /C-1 Export button on the report page: Working; no pull request yet\n/);
});

test('where are we: the pull request\'s state and checks come from GitHub, not AO\'s stale snapshot', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  // The first live card: AO still said open / unknown after GitHub merged it (orchestrate-test #66).
  ao.sessions['ao-1'] = { displayStatus: 'PR open', prs: [{ number: 66, repo: 'acme/shop', state: 'open', headSha: 'old1234', ci: { state: 'unknown' }, observedAt: '2026-11-30T21:00:00Z' }] };
  const asked = [];
  const stampAsked = [];
  const merged = await whereAreWe({ config, fs, ao, stampOf: (x) => { stampAsked.push(x); return 'none'; }, prOf: async (x) => { asked.push(x); return { ok: true, state: 'merged', headSha: 'new5678', checks: 'checks passing' }; } });
  assert.deepEqual(asked, [{ repo: 'acme/shop', number: 66 }]);
  assert.match(merged.text, /pull request #66 merged(;|$)/m);
  assert.doesNotMatch(merged.text, /unknown|#66 open|AO's view/);
  assert.deepEqual(stampAsked, [], 'no stamp line for a merged pull request');
  // Open on GitHub: GitHub's checks and GitHub's head (newer than AO's) are the ones read.
  const open = await whereAreWe({ config, fs, ao, stampOf: (x) => { stampAsked.push(x); return 'stamped'; }, prOf: async () => ({ ok: true, state: 'open', headSha: 'new5678', checks: 'checks running' }) });
  assert.match(open.text, /pull request #66 open, checks running, review stamp: 0 problems on this exact version$/m);
  assert.deepEqual(stampAsked, [{ repo: 'acme/shop', sha: 'new5678' }]);
  // AO's copy with no time on it says so.
  ao.sessions['ao-1'].prs[0].observedAt = '0001-01-01T00:00:00Z';
  const old = await whereAreWe({ config, fs, ao, stampOf: () => 'none', prOf: async () => ({ ok: false }) });
  assert.match(old.text, /#66 open, checks unknown, no review stamp on this version yet \(GitHub didn't answer; AO's view from an unknown time\)/);
});

test('ghPrOf reads GitHub through gh the gate\'s way; checksWords leaves the stamp mirror out', async () => {
  const seen = [];
  const roll = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }, { __typename: 'StatusContext', context: 'bob/review', state: 'PENDING' }];
  const io = (body, code = 0) => ({ gh: async (args) => { seen.push(args); return { code, stdout: JSON.stringify(body), stderr: code ? 'boom' : '' }; } });
  const merged = await ghPrOf(io({ number: 66, state: 'MERGED', headRefOid: 'abc', isDraft: false, statusCheckRollup: roll }))({ repo: 'acme/shop', number: 66 });
  assert.deepEqual(merged, { ok: true, state: 'merged', headSha: 'abc', checks: 'checks passing' });
  assert.deepEqual(seen[0].slice(0, 5), ['pr', 'view', '66', '--repo', 'acme/shop']);
  assert.equal((await ghPrOf(io({ state: 'OPEN', isDraft: true, headRefOid: 'abc', statusCheckRollup: [] }))({ repo: 'acme/shop', number: 1 })).state, 'draft');
  assert.deepEqual(await ghPrOf(io({}, 1))({ repo: 'acme/shop', number: 1 }), { ok: false });
  assert.deepEqual(await ghPrOf(io({ state: 'WEIRD' }))({ repo: 'acme/shop', number: 1 }), { ok: false });
  assert.deepEqual(await ghPrOf(io({}))({ repo: 'not a repo', number: 1 }), { ok: false });
  assert.equal(checksWords([]), 'no checks yet');
  assert.equal(checksWords([roll[1]]), 'no checks yet', 'the stamp mirror alone is not a check');
  assert.equal(checksWords([roll[0], { __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS' }]), 'checks running');
  assert.equal(checksWords([{ __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS' }, { __typename: 'StatusContext', context: 'ci', state: 'FAILURE' }, roll[0]]), 'checks failing (1 of 3)');
  assert.equal(checksWords([roll[0], { __typename: 'CheckRun', name: 'x', status: 'COMPLETED', conclusion: 'SKIPPED' }]), 'checks passing');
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
  // The worker's history and the one restart, at AO v0.15.8's own routes (conversations.go:172, sessions.go:285-286).
  await ao.history('s1');
  await ao.exitAgent('s1');
  await ao.resumeAgent('s1');
  assert.deepEqual(seen.slice(2).map((x) => `${x.init.method} ${x.url}`), [
    'GET http://127.0.0.1:47100/api/v1/sessions/s1/history?limit=5',
    'POST http://127.0.0.1:47100/api/v1/sessions/s1/exit-agent',
    'POST http://127.0.0.1:47100/api/v1/sessions/s1/resume-agent',
  ]);
  const down =await aoClient({ baseUrl: 'http://127.0.0.1:47100/api/v1', fetchFn: async () => { throw new Error('ECONNREFUSED'); } }).sessionPRs('x');
  assert.match(down.reason, /AO isn't answering at http:\/\/127\.0\.0\.1:47100\/api\/v1/);
});

test('the skill names the command it runs and every step of the flow', () => {
  const skill = readFileSync(join(HERE, 'skill', 'idea', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: idea\n/);
  for (const w of ['idea.mjs wording', 'idea.mjs check', 'idea.mjs readback', 'idea.mjs go', '--code', 'idea.mjs status', 'Go, Change, Not now']) assert.ok(skill.includes(w), w);
});

// 1 Dec run: C-02's worker was Terminated with no pull request, so Go skipped it ("started") and C-10 waited forever.
test('go re-runs a started card whose worker ended with no pull request open or merged; never one that may be alive', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  const prs = {};
  const prOf = async ({ number }) => prs[number] ?? { ok: false };
  const go = () => goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere(), prOf });
  assert.equal((await go()).ok, true);
  assert.equal(stateOf(fs).cards['C-1'].doc.session, 'ao-1');

  // Alive (Working): never a second session.
  await go();
  assert.equal(spawnsOf(ao).length, 1);
  // Ended, but its pull request is open or merged on GitHub, or GitHub doesn't answer: not re-run.
  Object.assign(ao.sessions['ao-1'], { displayStatus: 'Terminated', status: 'terminated', isTerminated: true, prs: [{ number: 5, repo: 'acme/shop', state: 'open' }] });
  for (const p of [{ ok: true, state: 'open' }, { ok: true, state: 'merged' }, { ok: false }]) {
    prs[5] = p;
    await go();
    assert.equal(spawnsOf(ao).length, 1, JSON.stringify(p));
  }
  // Ended, and its only pull request was closed unmerged: started again, with a new start id, once.
  prs[5] = { ok: true, state: 'closed' };
  const r = await go();
  assert.equal(spawnsOf(ao).length, 2, r.text);
  assert.equal(spawnsOf(ao)[1].body.clientRequestId, 'bob-csv-export-C-1-r1', 'not AO\'s replay of the ended start');
  assert.equal(spawnsOf(ao)[1].body.branch, cardBranch('csv-export', 'C-1'));
  assert.match(r.text, /C-1 \(Export button on the report page\) on claude-code: AO session ao-2 \(a re-run: its worker in AO session ao-1 had ended with no pull request open or merged\)/);
  const d = stateOf(fs).cards['C-1'].doc;
  assert.deepEqual([d.state, d.session, d.restarts, d.ended_sessions], ['started', 'ao-2', 1, ['ao-1']]);
  await go();
  assert.equal(spawnsOf(ao).length, 2, 'the new worker is alive: no third start');
  assert.equal(stateOf(fs).cards['C-2'].doc.state, 'draft', 'its dependent still waits for it to merge');

  // AO doesn't know the session at all (404), with no pull request: re-run too. AO not answering: never.
  const down = fakeAo({ down: true });
  await goIdea({ planText: text, code: planCode(text), config, fs, ao: down, now: NOW, run: okRun, land: landHere(), prOf });
  assert.equal(spawnsOf(down).length, 0);
  delete ao.sessions['ao-2'];
  await go();
  assert.equal(spawnsOf(ao).length, 3);
  assert.equal(spawnsOf(ao)[2].body.clientRequestId, 'bob-csv-export-C-1-r2');
});

// 1 Dec runs 2 and 3: 20 starts ~0.3 s apart, and 2 then 5 workers never sent AO a hook call. Starts are spaced out.
test('go: the cards of one wave start SPAWN_GAP_MS apart, the first at once', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const p = plan();
  p.cards.push({ ...p.cards[0], id: 'C-3', title: 'Third', brief: { ...p.cards[0].brief, files: ['src/third.js'] } });
  p.cards[1] = { ...p.cards[1], wave: 1, depends_on: [] };
  const text = JSON.stringify(p);
  const ao = fakeAo();
  const at = [];
  const spawn = ao.spawn;
  ao.spawn = async (req) => { at.push(`start ${req.clientRequestId}`); return spawn(req); };
  const r = await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere(), sleep: async (ms) => { at.push(`wait ${ms}`); } });
  assert.equal(r.ok, true, r.text);
  assert.equal(SPAWN_GAP_MS, 1_000);
  assert.deepEqual(at, ['start bob-csv-export-C-1', 'wait 1000', 'start bob-csv-export-C-2', 'wait 1000', 'start bob-csv-export-C-3']);
});

// 1 Dec run 5: "where are we?" read the card file, spent ~2 min asking AO and GitHub, and saved its whole copy over what
// the merge gate wrote meanwhile (C-1 merged, C-2 started), so C-1 read "started" and C-2 "waiting" for good.
test('where are we: saving what it learned keeps what the gate wrote while it was reading', async () => {
  const fs = memFs(productFs());
  const config = cfgOf(fs);
  const text = JSON.stringify(plan());
  const ao = fakeAo();
  await goIdea({ planText: text, code: planCode(text), config, fs, ao, now: NOW, run: okRun, land: landHere() });
  ao.sessions['ao-1'] = { displayStatus: 'PR open', prs: [{ number: 12, repo: 'acme/shop', state: 'open', headSha: 'abc1234' }] };
  const gateWrites = () => { // the gate, mid-read: C-1 merged and C-2 started, on its own fresh read of the file
    const s = stateOf(fs);
    s.cards['C-1'].doc = { ...s.cards['C-1'].doc, state: 'merged', merged: { number: 12, sha: 'd'.repeat(40), on: '2026-11-30' }, prs: [12] };
    s.cards['C-2'].doc = { ...s.cards['C-2'].doc, state: 'started', session: 'ao-9', started_at: NOW };
    fs.write(ideaPath('/h/state', 'acme/shop', 'csv-export'), JSON.stringify(s));
  };
  const session = ao.session;
  let once = true;
  ao.session = async (id) => { if (once) { once = false; gateWrites(); } return session(id); };
  const save = (s) => saveIdea({ stateDir: config.stateDir, state: s, fs });
  await whereAreWe({ config, fs, ao, stampOf: () => 'none', prOf: async () => ({ ok: false }), save });
  const s = stateOf(fs);
  assert.equal(s.cards['C-1'].doc.state, 'merged');
  assert.equal(s.cards['C-1'].doc.merged.number, 12);
  assert.deepEqual(s.cards['C-1'].doc.prs, [12]);
  assert.equal(s.cards['C-2'].doc.state, 'started');
  assert.equal(s.cards['C-2'].doc.session, 'ao-9');
  // What only the reader changed still lands: a pull request number the file didn't have.
  ao.sessions['ao-9'] = { displayStatus: 'PR open', prs: [{ number: 13, repo: 'acme/shop', state: 'open', headSha: 'abc5678' }] };
  await whereAreWe({ config, fs, ao, stampOf: () => 'none', prOf: async () => ({ ok: false }), save });
  assert.deepEqual(stateOf(fs).cards['C-2'].doc.prs, [13]);
  assert.equal(stateOf(fs).cards['C-2'].doc.state, 'started');
});

test('card → AO request: a card after merged cards first brings its branch up to their merge commits', () => {
  const config = cfgOf(memFs(productFs()));
  const p = plan();
  const req = spawnRequest({ idea: p.idea, card: p.cards[1], config: { ...config, permission: { codex: 'auto' } }, rulesText: RULES, after: [{ id: 'C-1', sha: 'd'.repeat(40) }] });
  assert.ok(req.prompt.includes(`This card builds on cards that have merged: C-1 (merge commit ${'d'.repeat(40)}).`), req.prompt);
  assert.ok(req.prompt.includes('`git fetch origin main` and `git merge origin/main`'));
  assert.ok(req.prompt.includes('`git merge-base --is-ancestor <merge commit> HEAD`'));
  assert.equal(Object.hasOwn(req, 'baseBranch'), false, 'never baseBranch: AO would have the pull request opened against it');
  const first = spawnRequest({ idea: p.idea, card: p.cards[0], config, rulesText: RULES });
  assert.ok(!first.prompt.includes('builds on cards that have merged'));
});

// D-060: the page builder's refilled Blueprint blocks (a spec's roadmap block) land with Go's rows, or go stale on main.
test('go: the files the page builder refilled land with the rows', async () => {
  const fs = memFs(productFs());
  const text = JSON.stringify(plan());
  const run = (n) => ({ status: 0, stdout: n === 'render-blueprint.mjs' ? 'render-blueprint: refilled Blueprint blocks in: docs/product-spec.md\n' : '', stderr: '' });
  const land = landHere();
  const r = await goIdea({ planText: text, code: planCode(text), config: cfgOf(fs), fs, ao: fakeAo(), now: NOW, run, land });
  assert.equal(r.ok, true, r.text);
  assert.ok(r.changed.includes('docs/product-spec.md'), r.changed.join(', '));
});

// A fact-twice check that was failing before Go is reported as a note, not blamed on Go's rows (as the tick and add-row).
test('go: a fact-twice check already failing before Go is a note, and the rows still land', async () => {
  const fs = memFs(productFs());
  const text = JSON.stringify(plan());
  const run = (n) => ({ status: n === 'fact-twice-check.mjs' ? 1 : 0, stdout: n === 'fact-twice-check.mjs' ? 'fact-twice-check: 1 owned fact(s) typed twice' : '', stderr: '' });
  const r = await goIdea({ planText: text, code: planCode(text), config: cfgOf(fs), fs, ao: fakeAo(), now: NOW, run, land: landHere() });
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /already failing before this change/);
});
