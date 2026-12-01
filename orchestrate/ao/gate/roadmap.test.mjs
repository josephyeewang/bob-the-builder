// After a merge the gate marks the card's roadmap row done and lands it on main as the owner (L1375): once, without
// alert spam for a pull request no card is linked to, and with one alert per pull request when it can't.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeStamp } from '../review/stamp.mjs';
import { ideaPath, loadIdea, saveIdea } from '../front-door/cards-store.mjs';
import { nodeFs } from '../front-door/config.mjs';
import { fakeAo } from '../front-door/fakes.test-helper.mjs';
import { rowYaml } from '../blueprint/rows.mjs';
import { bareRemote } from '../blueprint/land-scenarios.test-helper.mjs';
import { FakeGitHub, OWNER, REPO, ALERTS, fakeIo, makeCfg, tempRoot } from './fake-world.test-helper.mjs';
import { askGateRerun, gateOnce, gatePass, rerunFile } from './gate.mjs';
import { MAX_TRIES, intakeMerges, pendingTicks, queueTick, tickKey, tickPending } from './roadmap.mjs';

const T0 = Date.parse('2026-11-30T12:00:00Z');
const MERGE = 'd'.repeat(40);
const ROW_ID = 'R-M1-csv-export-C-1';
const ROW = `docs/blueprint/rows/${ROW_ID}.yaml`;
const okRun = (name, args) => {
  if (name === 'render-blueprint.mjs') writeFileSync(join(args[0], 'docs', 'blueprint', 'BLUEPRINT.md'), `page built from ${args[args.indexOf('--commit') + 1]}\n`);
  return { status: 0, stdout: '', stderr: '' };
};
const row = (over = {}) => ({ id: ROW_ID, what: 'Export button', module: 'M1', milestone: null, capability: null, owner: 'Owner', date: null, trigger: 'started from the idea csv-export', done_when: 'Clicking Export downloads report.csv.', status: 'building', receipts: [], ...over });

/** A product repo with card C-1's row on main, the card linked to pull request #1, and #1 green and stamped. */
async function world({ withRow = true, linked = true, mergeCommit = MERGE, card = {} } = {}) {
  const t = tempRoot();
  const remote = await bareRemote(t.root, REPO);
  if (withRow) await remote.put(ROW, rowYaml(row()), 'add row');
  const cfg = makeCfg(t.root, { gitUrl: remote.gitUrl });
  if (linked) {
    const file = ideaPath(cfg.frontDoor.stateDir, REPO, 'csv-export');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ idea: 'csv-export', repo: REPO, said: 'x', plan_sha256: 'x', milestone: null, cards: { 'C-1': { rev: 2, doc: { state: 'started', module: 'M1', depends_on: [], row: ROW_ID, session: 'ao-1', prs: [1], title: 'Export button', ...card } } } }));
  }
  const clock = { t: T0 };
  const github = new FakeGitHub({ now: () => new Date(clock.t) });
  github.mergeCommitFor = () => mergeCommit;
  const p = github.addPr(REPO, { number: 1 });
  writeStamp(cfg.stampDir, { repo: REPO, pr: 1, sha: p.head, time: new Date(T0 - 60_000).toISOString(), reviewerModel: 'opus', role: 'reviewer', ask: [] });
  const io = fakeIo({ github, clock });
  const ao = fakeAo();
  const deps = { run: okRun, makeAo: () => ao };
  return { t, remote, cfg, github, io, deps, clock };
}
const alerts = (github) => github.issues.filter((i) => i.repo === ALERTS && i.title.includes('roadmap-tick'));

test('a merge marks the card\'s row done and lands it on main as the owner, even when main moved meanwhile', async () => {
  const w = await world();
  try {
    // Someone lands on main between the tick's fetch and its push: the lease refuses, it starts again.
    const real = w.io.git;
    let raced = false;
    w.io.git = async (args, o) => { if (args.includes('push') && !raced) { raced = true; await w.remote.other(); } return real(args, o); };
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.equal(w.github.merges.length, 1);
    assert.ok(said.some((l) => /^acme\/app#1: roadmap row done, landed on main at [0-9a-f]{7}$/.test(l)), said.join('\n'));
    const text = await w.remote.show(ROW);
    assert.match(text, /status: "done"/);
    assert.match(text, /date: "2026-11-30"/);
    assert.match(text, /merged acme\/app#1 at dddddddddddd/);
    assert.equal(await w.remote.show('docs/blueprint/BLUEPRINT.md'), 'page built from dddddddddddd');
    assert.equal(await w.remote.show('other-1.txt'), "someone else's change 1", 'the commit that won the race is kept');
    const [top] = await w.remote.log('%s|%an <%ae>');
    assert.equal(top, `Roadmap: ${ROW_ID} done (merged acme/app#1)|Owner Person <4242+${OWNER}@users.noreply.github.com>`);
    assert.equal(alerts(w.github).length, 0);
    assert.deepEqual(pendingTicks(w.cfg), []);

    // Again for the same pull request: nothing changes.
    const head = await w.remote.head();
    queueTick(w.cfg, { repo: REPO, pr: 1, base: 'main' });
    const again = await tickPending({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.deepEqual(again, ['acme/app#1: roadmap row already done on main']);
    assert.equal(await w.remote.head(), head);
  } finally { w.t.done(); }
});

test('a pull request no /idea card is linked to: a plain NOTE, no alert, no push', async () => {
  const w = await world({ linked: false });
  try {
    const head = await w.remote.head();
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.equal(w.github.merges.length, 1);
    assert.ok(said.some((l) => /^NOTE acme\/app#1: no roadmap row to mark: acme\/app#1 isn't linked to any card started from \/idea/.test(l)), said.join('\n'));
    assert.equal(w.github.issues.length, 0);
    assert.equal(await w.remote.head(), head);
    assert.deepEqual(pendingTicks(w.cfg), []);
  } finally { w.t.done(); }
});

test('a card whose row file isn\'t on main: a plain NOTE, no alert, no push', async () => {
  const w = await world({ withRow: false });
  try {
    const head = await w.remote.head();
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.ok(said.some((l) => l.startsWith('NOTE acme/app#1: card csv-export/C-1 is marked merged, but the roadmap row R-M1-csv-export-C-1 isn\'t in')), said.join('\n'));
    assert.equal(w.github.issues.length, 0);
    assert.equal(await w.remote.head(), head);
  } finally { w.t.done(); }
});

test('a tick that fails alerts once for that pull request, is tried again on later passes, then given up', async () => {
  const w = await world({ mergeCommit: null });
  try {
    const first = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.ok(first.some((l) => l.includes(`roadmap row not marked done yet (try 1 of ${MAX_TRIES}): GitHub didn't give acme/app#1's merge commit`)), first.join('\n'));
    assert.equal(alerts(w.github).length, 1);
    assert.equal(alerts(w.github)[0].title, `Bob alert: ${tickKey(REPO, 1)}`);
    let last = [];
    for (let i = 2; i <= MAX_TRIES; i += 1) {
      w.clock.t += 24 * 3600_000; // a new day: the daily limit would let a second alert through; the entry doesn't
      last = await tickPending({ cfg: w.cfg, io: w.io, deps: w.deps });
    }
    assert.equal(alerts(w.github).length, 1);
    assert.equal(alerts(w.github)[0].comments.length, 0, 'one alert per pull request, not one a day');
    assert.match(last[0], new RegExp(`roadmap row not marked done after ${MAX_TRIES} tries; gave up`));
    assert.deepEqual(pendingTicks(w.cfg), []);
  } finally { w.t.done(); }
});

test('merges are taken from the gate\'s merge log once each; on the first pass, older merges are left alone', async () => {
  const t = tempRoot();
  try {
    const cfg = makeCfg(t.root);
    const log = join(cfg.stateDir, 'merged.jsonl');
    const line = (pr, time) => `${JSON.stringify({ repo: REPO, pr, sha: 'a'.repeat(40), time, ask: false })}\n`;
    writeFileSync(log, line(7, '2026-11-01T12:00:00Z') + line(8, '2026-11-30T11:55:00Z') + line(9, '2026-11-30T11:58:00Z').slice(0, 20));
    intakeMerges(cfg, T0);
    assert.deepEqual(pendingTicks(cfg).map((e) => e.pr), [8], 'a month-old merge isn\'t ticked; a line still being written waits');
    rmSync(join(cfg.stateDir, 'roadmap-ticks', `${REPO.replace('/', '__')}__8.json`));
    writeFileSync(log, line(7, '2026-11-01T12:00:00Z') + line(8, '2026-11-30T11:55:00Z') + line(9, '2026-11-30T11:58:00Z') + line(10, '2026-11-01T00:00:00Z'));
    intakeMerges(cfg, T0);
    assert.deepEqual(pendingTicks(cfg).map((e) => e.pr), [10, 9], 'past the cursor, every merge is taken, whatever its time');
    assert.deepEqual(pendingTicks(cfg).map((e) => e.base), ['main', 'main']);
  } finally { t.done(); }
});

test('a passing failure heals on the next pass', async () => {
  const w = await world();
  try {
    w.github.mergeCommitFor = () => null;
    await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.equal(pendingTicks(w.cfg).length, 1);
    w.github.pr(REPO, 1).mergeCommit = MERGE;
    const lines = await tickPending({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.match(lines[0], /^acme\/app#1: roadmap row done, landed on main at/);
    assert.match(await w.remote.show(ROW), /status: "done"/);
    assert.deepEqual(pendingTicks(w.cfg), []);
  } finally { w.t.done(); }
});

// The owner's one Go covers the whole plan (1 Dec timed test: wave 2 waited until the owner said Go again).
const C2 = {
  state: 'draft', module: 'M1', depends_on: ['C-1'], row: 'R-M1-csv-export-C-2', title: 'Export matches the table', wave: 2, tier: 2,
  ai: { harness: 'claude-code', model: 'opus', effort: 'high' },
  brief: { goal: 'Make every exported figure equal the table.', done_when: 'A test compares each CSV cell with the table.', files: ['src/export.js'], not_in_scope: 'Number formats on screen.' },
};
/** world(), plus card C-2 waiting on C-1 and, unless `recorded` is false, the settings Go recorded. */
async function twoWaves({ recorded = true, spawnFails, card } = {}) {
  const w = await world({ card });
  const product = join(w.t.root, 'product');
  mkdirSync(join(product, '.bob'), { recursive: true });
  writeFileSync(join(product, '.bob', 'ao.json'), JSON.stringify({ repo: REPO, aoProjectId: 'proj-1', workerRulesFile: '.bob/worker-rules.md' }));
  writeFileSync(join(product, '.bob', 'worker-rules.md'), 'Open a pull request and stop.\n');
  const file = ideaPath(w.cfg.frontDoor.stateDir, REPO, 'csv-export');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.cards['C-2'] = { rev: 1, doc: C2 };
  if (recorded) state.go = { root: product, configFile: null };
  writeFileSync(file, JSON.stringify(state));
  const ao = fakeAo({ spawnFails });
  w.deps.makeAo = () => ao;
  return { ...w, ao, file };
}
const cardFile = (w) => JSON.parse(readFileSync(w.file, 'utf8'));

test('after a merge, the gate starts each card whose earlier cards have all merged, once', async () => {
  const w = await twoWaves();
  try {
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    const spawns = w.ao.calls.filter((c) => c.method === 'POST' && c.path === '/sessions');
    assert.equal(spawns.length, 1, said.join('\n'));
    assert.equal(spawns[0].body.displayName, 'C-2 Export matches the table');
    assert.equal(spawns[0].body.projectId, 'proj-1');
    assert.equal(Buffer.from(spawns[0].body.attachments[0].data, 'base64').toString(), 'Open a pull request and stop.\n', 'the worker rules go with it, as Go sends them');
    assert.equal(cardFile(w).cards['C-1'].doc.state, 'merged');
    assert.equal(cardFile(w).cards['C-2'].doc.state, 'started');
    assert.ok(said.some((l) => l.startsWith('acme/app idea csv-export: started C-2 (Export matches the table)')), said.join('\n'));
    // The same merge ticked again, and another gate pass: C-2 is not started twice.
    queueTick(w.cfg, { repo: REPO, pr: 1, base: 'main' });
    await tickPending({ cfg: w.cfg, io: w.io, deps: w.deps });
    await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.equal(w.ao.calls.filter((c) => c.method === 'POST' && c.path === '/sessions').length, 1);
  } finally { w.t.done(); }
});

test('a next card that can\'t start alerts the owner; an idea from before Go recorded its settings is a NOTE', async () => {
  const w = await twoWaves({ spawnFails: new Set(['C-2']) });
  try {
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.ok(said.some((l) => l.startsWith("acme/app idea csv-export: couldn't start C-2: AO refused")), said.join('\n'));
    assert.equal(w.github.issues.filter((i) => i.title.includes('next-wave acme/app csv-export')).length, 1);
    assert.equal(cardFile(w).cards['C-2'].doc.state, 'draft');
  } finally { w.t.done(); }
  const old = await twoWaves({ recorded: false });
  try {
    const said = await gatePass({ cfg: old.cfg, io: old.io, roadmap: old.deps });
    assert.ok(said.includes('NOTE acme/app idea csv-export: its next cards can start; it was started before Go recorded its settings, so say Go again'), said.join('\n'));
    assert.equal(old.ao.calls.filter((c) => c.path === '/sessions').length, 0);
  } finally { old.t.done(); }
});

// 1 Dec run: C-02's worker ended with no pull request; the gate's after-merge start skipped it, so C-10 waited forever.
test('after a merge, the gate also re-runs a card whose worker ended with no pull request open or merged', async () => {
  const w = await twoWaves();
  try {
    const state = cardFile(w);
    state.cards['C-3'] = { rev: 2, doc: { ...C2, id: undefined, state: 'started', depends_on: [], row: 'R-M1-csv-export-C-3', title: 'Third', session: 'ao-gone', prs: [] } };
    writeFileSync(w.file, JSON.stringify(state));
    w.ao.sessions['ao-gone'] = { displayStatus: 'Terminated', status: 'terminated', isTerminated: true, prs: [] };
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    const spawns = w.ao.calls.filter((c) => c.method === 'POST' && c.path === '/sessions');
    assert.deepEqual(spawns.map((s) => s.body.clientRequestId).sort(), ['bob-csv-export-C-2', 'bob-csv-export-C-3-r1'], said.join('\n'));
    assert.deepEqual(cardFile(w).cards['C-3'].doc.ended_sessions, ['ao-gone']);
  } finally { w.t.done(); }
});

/** `n` stamped pull requests, each its own card with a row on main, added to GitHub in `order`. */
async function manyMerges(n, order) {
  const t = tempRoot();
  const remote = await bareRemote(t.root, REPO);
  const cfg = makeCfg(t.root, { gitUrl: remote.gitUrl });
  const cards = {};
  for (let i = 1; i <= n; i += 1) {
    await remote.put(`docs/blueprint/rows/R-M1-csv-export-C-${i}.yaml`, rowYaml(row({ id: `R-M1-csv-export-C-${i}` })));
    cards[`C-${i}`] = { rev: 1, doc: { state: 'started', module: 'M1', depends_on: [], row: `R-M1-csv-export-C-${i}`, session: `ao-${i}`, prs: [i], title: `Card ${i}` } };
  }
  const file = ideaPath(cfg.frontDoor.stateDir, REPO, 'csv-export');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ idea: 'csv-export', repo: REPO, said: 'x', plan_sha256: 'x', milestone: null, cards }));
  const clock = { t: T0 };
  const github = new FakeGitHub({ now: () => new Date(clock.t) });
  github.mergeCommitFor = () => MERGE;
  for (const i of order) {
    const p = github.addPr(REPO, { number: i, head: String.fromCharCode(96 + i).repeat(40) });
    writeStamp(cfg.stampDir, { repo: REPO, pr: i, sha: p.head, time: new Date(T0 - 60_000).toISOString(), reviewerModel: 'opus', role: 'reviewer', ask: [] });
  }
  const io = fakeIo({ github, clock });
  const fetches = [];
  const real = io.git;
  io.git = (args, o) => { if (args.includes('fetch')) fetches.push(args); return real(args, o); };
  const ao = fakeAo({ sessions: Object.fromEntries(Object.keys(cards).map((_, i) => [`ao-${i + 1}`, { displayStatus: 'Working', prs: [] }])) });
  return { t, remote, cfg, github, io, fetches, deps: { run: okRun, makeAo: () => ao } };
}

test('the gate merges the oldest pull request first, though gh lists the newest first', async () => {
  const w = await manyMerges(3, [1, 2, 3]);
  try {
    assert.deepEqual(JSON.parse((await w.github.gh(['pr', 'list', '--repo', REPO])).stdout).map((p) => p.number), [3, 2, 1], 'the fake lists as gh does');
    await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.deepEqual(w.github.merges.map((m) => m.number), [1, 2, 3]);
  } finally { w.t.done(); }
});

test('several merges in one pass land their roadmap rows in one copy and one push', async () => {
  const w = await manyMerges(3, [1, 2, 3]);
  try {
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.equal(w.github.merges.length, 3);
    assert.equal(w.fetches.length, 1, 'one clone of main for the three rows');
    const top = await w.remote.log('%s');
    assert.equal(top[0], 'Roadmap: R-M1-csv-export-C-1, R-M1-csv-export-C-2, R-M1-csv-export-C-3 done (merged acme/app#1, acme/app#2, acme/app#3)');
    assert.equal(top.filter((l) => l.startsWith('Roadmap')).length, 1);
    for (let i = 1; i <= 3; i += 1) {
      assert.match(await w.remote.show(`docs/blueprint/rows/R-M1-csv-export-C-${i}.yaml`), new RegExp(`status: "done"[\\s\\S]*merged acme/app#${i} at dddddddddddd`));
      assert.ok(said.some((l) => new RegExp(`^acme/app#${i}: roadmap row done, landed on main at [0-9a-f]{7}$`).test(l)), said.join('\n'));
    }
    assert.deepEqual(pendingTicks(w.cfg), []);
  } finally { w.t.done(); }
});

test('in a batch, a tick that can\'t be done fails alone; the others land', async () => {
  const w = await manyMerges(2, [1, 2]);
  try {
    w.github.mergeCommitFor = (p) => (p.number === 2 ? null : MERGE);
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.ok(said.some((l) => /^acme\/app#1: roadmap row done, landed on main/.test(l)), said.join('\n'));
    assert.ok(said.some((l) => l.includes('acme/app#2: roadmap row not marked done yet (try 1 of')), said.join('\n'));
    assert.deepEqual(pendingTicks(w.cfg).map((e) => e.pr), [2]);
  } finally { w.t.done(); }
});

test('a stamp asked for during a gate run gets one more pass in the same run', async () => {
  const w = await manyMerges(1, [1]);
  try {
    const real = w.github.gh;
    let logins = 0;
    let ask = true;
    w.io.gh = async (args, o) => {
      if (args[0] === 'api' && args[1] === 'user' && args.includes('--jq')) { logins += 1; if (ask) { ask = false; askGateRerun(w.cfg); } }
      return real(args, o);
    };
    const said = await gateOnce({ cfg: w.cfg, io: w.io });
    assert.equal(logins, 2, said.join('\n'));
    assert.ok(said.includes('a stamp came in during this pass: one more pass'));
    assert.equal(existsSync(rerunFile(w.cfg)), false);
    logins = 0;
    await gateOnce({ cfg: w.cfg, io: w.io });
    assert.equal(logins, 1, 'no rerun asked: one pass');
  } finally { w.t.done(); }
});

// 1 Dec run 3: wave 2 started only at the end of the gate pass. A merge that was the last thing a card waited for now
// ticks its row and starts that card right away, before the pass goes on to the next pull request.
test('a merge that unblocks a card starts it before the pass merges the next pull request', async () => {
  const w = await twoWaves();
  try {
    w.github.pr(REPO, 1).branch = 'idea/csv-export/C-1';
    const p2 = w.github.addPr(REPO, { number: 2, head: 'b'.repeat(40), branch: 'other' });
    writeStamp(w.cfg.stampDir, { repo: REPO, pr: 2, sha: p2.head, time: new Date(T0 - 60_000).toISOString(), reviewerModel: 'opus', role: 'reviewer', ask: [] });
    const order = [];
    const gh = w.io.gh;
    w.io.gh = async (args, o) => { if (args[0] === 'pr' && args[1] === 'merge') order.push(`merge #${args[2]}`); return gh(args, o); };
    const spawn = w.ao.spawn;
    w.ao.spawn = async (req) => { order.push(`start ${req.clientRequestId}`); return spawn(req); };
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.deepEqual(order, ['merge #1', 'start bob-csv-export-C-2', 'merge #2'], said.join('\n'));
    assert.equal(cardFile(w).cards['C-2'].doc.state, 'started');
  } finally { w.t.done(); }
});

// 1 Dec run 3/4: #129 merged, gh then failed to delete its branch (HTTP 500), and the gate of the day called that refused,
// so no merge was logged and card C-09 stayed "started" for good (the gate reads only open pull requests).
test('a started card whose pull request merged without the gate logging it: the first pass ticks its row and starts the next card', async () => {
  const w = await twoWaves({ card: { prs: [] } }); // the card file never learned the number; its branch names the card
  try {
    w.github.prs.clear();
    w.github.addPr(REPO, { number: 129, state: 'MERGED', branch: 'idea/csv-export/C-1', mergeCommit: MERGE });
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.ok(said.includes('acme/app#129: merged, but card csv-export/C-1 was still started; its row is ticked now'), said.join('\n'));
    assert.ok(said.some((l) => /^acme\/app#129: roadmap row done, landed on main at [0-9a-f]{7}$/.test(l)), said.join('\n'));
    assert.match(await w.remote.show(ROW), /merged acme\/app#129 at dddddddddddd/);
    assert.equal(cardFile(w).cards['C-1'].doc.state, 'merged');
    assert.equal(cardFile(w).cards['C-2'].doc.state, 'started', 'the card that waited for it starts');
    assert.equal(alerts(w.github).length, 0);
    // Nothing is merged twice or ticked twice on later passes.
    const again = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.ok(!again.some((l) => l.includes('#129')), again.join('\n'));
    assert.equal(w.github.merges.length, 0);
  } finally { w.t.done(); }
});

// 1 Dec run 5: C-01 merged mid-pass and C-21 started seconds later, from AO's copy of main without C-01 (AO can't be
// given a base commit, and it refetches main at most every 10 min without waiting). Meanwhile "where are we?" read the
// card file, then saved its whole copy over the gate's writes: C-01 back to "started", C-21 back to "draft".
test('run 5: a dependency merges mid-pass; the card file says merged before its dependent starts, the spawn names the merge commit, and a slow reader saving later loses neither', async () => {
  const w = await twoWaves();
  try {
    w.github.pr(REPO, 1).branch = 'idea/csv-export/C-1';
    const p2 = w.github.addPr(REPO, { number: 2, head: 'b'.repeat(40), branch: 'other' });
    writeStamp(w.cfg.stampDir, { repo: REPO, pr: 2, sha: p2.head, time: new Date(T0 - 60_000).toISOString(), reviewerModel: 'opus', role: 'reviewer', ask: [] });
    const reader = loadIdea({ stateDir: w.cfg.frontDoor.stateDir, repo: REPO, idea: 'csv-export', fs: nodeFs }).state; // "where are we?" reads first
    const atSpawn = [];
    const spawn = w.ao.spawn;
    w.ao.spawn = async (req) => { atSpawn.push({ req, file: cardFile(w) }); return spawn(req); };
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.equal(atSpawn.length, 1, said.join('\n'));
    const [{ req, file }] = atSpawn;
    assert.equal(file.cards['C-1'].doc.state, 'merged', 'C-1 is saved as merged before C-2 starts');
    assert.equal(file.cards['C-1'].doc.merged.sha, MERGE);
    assert.ok(req.prompt.includes(`C-1 (merge commit ${MERGE})`), req.prompt);
    assert.match(req.prompt, /`git fetch origin main` and `git rebase origin\/main`/);
    assert.ok(req.prompt.indexOf('merge commit') < req.prompt.indexOf('## Done when'), 'the first step comes before the brief');
    // The reader saves what it learned (a pull request number) only after the gate's writes.
    reader.cards['C-1'].doc.prs = [1];
    saveIdea({ stateDir: w.cfg.frontDoor.stateDir, state: reader, fs: nodeFs });
    const after = cardFile(w);
    assert.equal(after.cards['C-1'].doc.state, 'merged');
    assert.equal(after.cards['C-2'].doc.state, 'started');
    assert.ok(after.cards['C-2'].doc.session, 'C-2 keeps its AO session');
  } finally { w.t.done(); }
});
