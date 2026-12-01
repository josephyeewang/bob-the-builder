// A worker that stopped with no pull request is not silent (1 Dec timed test): after IDLE_ALERT_MS the gate alerts the
// owner once, with the worker's last words, and tries one restart; the alert goes out even when AO refuses the restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ideaPath } from '../front-door/cards-store.mjs';
import { fakeAo } from '../front-door/fakes.test-helper.mjs';
import { FakeGitHub, REPO, ALERTS, fakeIo, makeCfg, tempRoot } from './fake-world.test-helper.mjs';
import { gatePass } from './gate.mjs';
import { IDLE_ALERT_MS, NO_TURN_MS, watchIdle } from './idle.mjs';

const T0 = Date.parse('2026-12-01T12:00:00Z');
const ago = (ms) => new Date(T0 - ms).toISOString();

function world(session, doc = {}) {
  const t = tempRoot();
  const cfg = makeCfg(t.root);
  const file = ideaPath(cfg.frontDoor.stateDir, REPO, 'speed');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ idea: 'speed', repo: REPO, said: 'x', plan_sha256: 'x', milestone: null, cards: {
    'C-01': { rev: 2, doc: { state: 'started', depends_on: [], session: 'ao-1', started_at: ago(10 * 60_000), title: 'One line', ...doc } },
  } }));
  const github = new FakeGitHub();
  const io = fakeIo({ github, clock: { t: T0 } });
  const ao = fakeAo({ sessions: { 'ao-1': { displayStatus: 'Idle', activity: { state: 'idle', lastActivityAt: ago(5 * 60_000) }, prs: [],
    turns: [{ userRequest: 'go on', agentResponse: 'Blocked: git push failed (HTTP 500), retried twice. Waiting for help.' }], ...session } } });
  const deps = { makeAo: () => ao };
  const alerts = () => github.issues.filter((i) => i.repo === ALERTS && i.title.includes('idle-worker'));
  const posts = () => ao.calls.filter((c) => c.method === 'POST').map((c) => c.path);
  return { t, cfg, io, ao, deps, file, alerts, posts };
}

test('stopped over 3 min with no pull request: one alert with its last words, one restart, then quiet', async () => {
  const w = world();
  try {
    const said = await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.deepEqual(w.posts(), ['/sessions/ao-1/exit-agent', '/sessions/ao-1/resume-agent']);
    assert.equal(w.alerts().length, 1);
    assert.equal(w.alerts()[0].title, 'Bob alert: idle-worker acme/app speed/C-01');
    assert.match(w.alerts()[0].body, /Card speed\/C-01 in acme\/app has stopped for 5 min with no pull request \(AO says "Idle"\)\. It last said: "Blocked: git push failed \(HTTP 500\), retried twice\. Waiting for help\."/);
    assert.match(w.alerts()[0].body, /One automatic restart: stopping it done, starting it again done\./);
    assert.deepEqual(said, ['acme/app card speed/C-01: stopped with no pull request; owner alerted; restart: stopping it done, starting it again done']);
    assert.equal(JSON.parse(readFileSync(w.file, 'utf8')).cards['C-01'].doc.idle_alerted, 'ao-1');
    // Still stopped on the next passes: no second alert, no second restart.
    w.io.clock.t += 24 * 3600_000;
    assert.deepEqual(await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps }), []);
    assert.equal(w.posts().length, 2);
    assert.equal(w.alerts().length, 1);
    assert.equal(w.alerts()[0].comments.length, 0);
  } finally { w.t.done(); }
});

test('AO refuses the restart (SERVICE_UNAVAILABLE, no signal): the alert still goes out and says so', async () => {
  const w = world({ refuse: ['exit', 'resume'], displayStatus: 'No signal', turns: [] }, { noturn_restarted: 'ao-1' });
  try {
    await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.equal(w.alerts().length, 1);
    assert.match(w.alerts()[0].body, /AO says "No signal"\)\. AO gave none of its last words\. One automatic restart: stopping it refused \(AO refused: agent not reachable \(SERVICE_UNAVAILABLE\)\), starting it again refused \(AO refused: no signal \(SERVICE_UNAVAILABLE\)\)/);
    // A restart that throws outright: the alert still goes out.
    const t = world();
    t.ao.exitAgent = async () => { throw new Error('socket hang up'); };
    t.ao.resumeAgent = async () => { throw new Error('socket hang up'); };
    try {
      await watchIdle({ cfg: t.cfg, io: t.io, deps: t.deps });
      assert.equal(t.alerts().length, 1);
      assert.match(t.alerts()[0].body, /stopping it failed \(socket hang up\), starting it again failed \(socket hang up\)/);
    } finally { t.t.done(); }
  } finally { w.t.done(); }
});

test('no alert while it works, has a pull request, or has been stopped under 3 min', async () => {
  for (const s of [
    { displayStatus: 'Working', activity: { state: 'active', lastActivityAt: ago(10 * 60_000) } },
    { prs: [{ number: 4, repo: REPO, state: 'open' }] },
    { activity: { state: 'idle', lastActivityAt: ago(IDLE_ALERT_MS - 1000) } },
  ]) {
    const w = world(s);
    try {
      assert.deepEqual(await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps }), []);
      assert.equal(w.alerts().length, 0);
      assert.deepEqual(w.posts(), []);
    } finally { w.t.done(); }
  }
  // Idle since before the card started (AO's zero time, or an old session): counted from the start, not before it.
  const w = world({ activity: { state: 'idle', lastActivityAt: '0001-01-01T00:00:00Z' } });
  try {
    const raw = JSON.parse(readFileSync(w.file, 'utf8'));
    raw.cards['C-01'].doc.started_at = ago(60_000);
    writeFileSync(w.file, JSON.stringify(raw));
    assert.deepEqual(await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps }), []);
  } finally { w.t.done(); }
});

// 1 Dec run: #93 and #96 were blocked by the review, their workers Terminated; the findings reached no one, no alert.
function goneWorld({ session = {}, pr = {}, reviewed = 'material' } = {}) {
  const w = world({ displayStatus: 'Terminated', status: 'terminated', isTerminated: true, activity: { state: 'exited', lastActivityAt: ago(60_000) }, prs: [{ number: 7, repo: REPO, state: 'open' }], ...session });
  const head = 'e'.repeat(40);
  w.github = new FakeGitHub();
  w.github.addPr(REPO, { number: 7, head, branch: 'idea/speed/C-01', ...pr });
  w.io = fakeIo({ github: w.github, clock: { t: T0 } });
  if (reviewed) {
    const f = join(w.cfg.stateDir, 'reviewed', 'acme', 'app', `${head}.json`);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify({ pr: 7, result: reviewed, material: 2, time: ago(60_000) }));
  }
  w.goneAlerts = () => w.github.issues.filter((i) => i.repo === ALERTS && i.title.includes('worker-gone'));
  return w;
}

test('a pull request blocked by the review whose worker has ended: one alert saying to close it and say Go, then quiet', async () => {
  const w = goneWorld();
  try {
    const said = await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.equal(w.goneAlerts().length, 1, said.join('\n'));
    assert.equal(w.goneAlerts()[0].title, 'Bob alert: worker-gone acme/app speed/C-01 #7');
    assert.match(w.goneAlerts()[0].body, /Card speed\/C-01 in acme\/app: pull request #7 waits on its worker \(the review found 2 Material problem\(s\) at eeeeeee\), but the worker has ended \(AO session ao-1 says "Terminated"\), so nothing will fix it\. To re-run the card: close #7 \(https:\/\/github\.com\/acme\/app\/pull\/7\), then say Go again/);
    assert.deepEqual(w.posts(), [], 'no restart of an ended session');
    assert.equal(JSON.parse(readFileSync(w.file, 'utf8')).cards['C-01'].doc.gone_alerted, 'ao-1');
    w.io.clock.t += 24 * 3600_000;
    await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.equal(w.goneAlerts().length, 1);
    assert.equal(w.goneAlerts()[0].comments.length, 0, 'not every pass, not every day');
  } finally { w.t.done(); }
  // Failing checks, or a conflict, wait on the worker too.
  for (const pr of [{ checks: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] }, { mergeable: 'CONFLICTING' }]) {
    const f = goneWorld({ pr, reviewed: null });
    try {
      await watchIdle({ cfg: f.cfg, io: f.io, deps: f.deps });
      assert.equal(f.goneAlerts().length, 1, JSON.stringify(pr));
    } finally { f.t.done(); }
  }
});

test('no worker-gone alert while the worker is alive, or when the pull request waits on no one', async () => {
  for (const o of [
    { session: { displayStatus: 'Working', status: 'working', isTerminated: false, activity: { state: 'active', lastActivityAt: ago(60_000) } } },
    { reviewed: null }, // green and not reviewed yet: the reviewer takes it
    { reviewed: 'error' },
    { pr: { state: 'MERGED' } },
  ]) {
    const w = goneWorld(o);
    try {
      await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
      assert.equal(w.goneAlerts().length, 0, JSON.stringify(o));
    } finally { w.t.done(); }
  }
});

test('the gate\'s every pass looks for stopped workers', async () => {
  const w = world();
  try {
    const said = await gatePass({ cfg: w.cfg, io: w.io, roadmap: w.deps });
    assert.ok(said.some((l) => l.startsWith('acme/app card speed/C-01: stopped with no pull request; owner alerted')), said.join('\n'));
    assert.equal(w.alerts().length, 1);
  } finally { w.t.done(); }
});

// 1 Dec run 3: 5 of 20 workers never sent AO a hook call until the 3-min restart. The gate restarts one with no first turn
// after NO_TURN_MS, quietly and once per session; the 3-min rule still alerts if it stays stopped.
test('no first turn after 75 s: one quiet restart, then the 3-min rule as before', async () => {
  const made = ago(NO_TURN_MS + 5_000);
  const w = world({ activity: { state: 'idle', lastActivityAt: made }, createdAt: made, turns: [] }, { started_at: made });
  try {
    const said = await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.deepEqual(w.posts(), ['/sessions/ao-1/exit-agent', '/sessions/ao-1/resume-agent']);
    assert.deepEqual(said, ['acme/app card speed/C-01: no first turn 80 s after it started; restart: stopping it done, starting it again done']);
    assert.equal(w.alerts().length, 0);
    assert.equal(JSON.parse(readFileSync(w.file, 'utf8')).cards['C-01'].doc.noturn_restarted, 'ao-1');
    w.io.clock.t += 30_000;
    assert.deepEqual(await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps }), [], 'once per session');
    w.io.clock.t += IDLE_ALERT_MS;
    await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.equal(w.alerts().length, 1, 'still silent past 3 min: the alert and its restart, as before');
    assert.equal(w.posts().length, 4);
  } finally { w.t.done(); }
  // AO's own "No signal" counts too.
  const n = world({ displayStatus: 'No signal', status: 'no_signal', activity: { state: 'idle', lastActivityAt: ago(100_000) }, turns: [] }, { started_at: ago(100_000) });
  try {
    await watchIdle({ cfg: n.cfg, io: n.io, deps: n.deps });
    assert.equal(n.posts().length, 2);
    assert.equal(n.alerts().length, 0);
  } finally { n.t.done(); }
});

test('no quick restart before 75 s, or once a hook has moved its activity, or while it works', async () => {
  const made = ago(NO_TURN_MS + 5_000);
  for (const [s, doc] of [
    [{ activity: { state: 'idle', lastActivityAt: ago(NO_TURN_MS - 5_000) }, createdAt: ago(NO_TURN_MS - 5_000) }, { started_at: ago(NO_TURN_MS - 5_000) }],
    [{ activity: { state: 'idle', lastActivityAt: ago(30_000) }, createdAt: made }, { started_at: made }],
    [{ displayStatus: 'Working', activity: { state: 'active', lastActivityAt: made }, createdAt: made }, { started_at: made }],
  ]) {
    const w = world({ ...s, turns: [] }, doc);
    try {
      assert.deepEqual(await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps }), [], JSON.stringify(s));
      assert.deepEqual(w.posts(), []);
    } finally { w.t.done(); }
  }
});

// 1 Dec run 5: #175 was blocked by the review while AO showed its worker as "CI failing", idle since the PR opened, never
// terminated. The gone check ran only for terminated workers, and the idle check skips a card with a pull request.
test('run 5: a pull request blocked by the review whose worker has stopped (not ended) for 3 min: one alert saying to tell it what to fix', async () => {
  const alive = { displayStatus: 'CI failing', status: 'ci_failed', isTerminated: false, activity: { state: 'idle', lastActivityAt: ago(IDLE_ALERT_MS + 60_000) } };
  const w = goneWorld({ session: alive });
  try {
    const said = await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.equal(w.goneAlerts().length, 1, said.join('\n'));
    assert.match(w.goneAlerts()[0].body, /pull request #7 waits on its worker \(the review found 2 Material problem\(s\) at eeeeeee\), but the worker has stopped \(AO session ao-1 says "CI failing"\), so nothing is fixing it\. Open AO session ao-1 and tell it what to fix/);
    assert.ok(said.some((l) => l.includes('#7 waits on a worker that has stopped; owner alerted')), said.join('\n'));
    w.io.clock.t += 3600_000;
    await watchIdle({ cfg: w.cfg, io: w.io, deps: w.deps });
    assert.equal(w.goneAlerts().length, 1, 'once per session');
  } finally { w.t.done(); }
  const fresh = goneWorld({ session: { ...alive, activity: { state: 'idle', lastActivityAt: ago(60_000) } } });
  try {
    await watchIdle({ cfg: fresh.cfg, io: fresh.io, deps: fresh.deps });
    assert.equal(fresh.goneAlerts().length, 0, 'stopped under 3 min: not yet');
  } finally { fresh.t.done(); }
});
