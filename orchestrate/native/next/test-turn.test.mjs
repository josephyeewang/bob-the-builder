// The test turn: one full test run at a time on a machine, first come first served, the wait said and logged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../../shared/test-tmp.mjs';
import { takeLock } from '../../ao/gate/lock.mjs';
import { main, parseArgs, statusText, waitersOf, holderOf, span, turnsDir, USAGE, HELD_ENV, DIR_ENV } from './test-turn.mjs';

const SCRIPT = fileURLToPath(new URL('./test-turn.mjs', import.meta.url));
const pause = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
// `ms`: how long at most. Real processes get two minutes: on a loaded machine starting one can take many seconds.
const REAL_MS = 120_000;
const until = async (ok, what, ms = 2000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (ok()) return; await pause(5); }
  if (ok()) return;
  assert.fail(`never happened: ${what}`);
};

// A made-up machine: { pid: start time } for the processes running, one clock, one turns folder. run(pid, label)
// starts a test-turn run as that process; its command runs until end(label) ends it.
function machine() {
  const dir = tempDir('orch-turn-');
  const alive = {};
  const probe = { kill: (p) => { if (!(p in alive)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' }); }, pidStart: (p) => alive[p] ?? null };
  let t = Date.UTC(2027, 0, 2, 3, 0, 0);
  const now = () => t;
  const events = [];
  const ends = {};
  const kills = [];
  const start = (label) => (command, args, { env }) => {
    events.push(`${label} starts`);
    let finish;
    const done = new Promise((ok) => { finish = ok; });
    ends[label] = (res = { code: 0, signal: null }) => { events.push(`${label} ends`); finish(res); };
    return { done, kill: (s) => kills.push([label, s]), command, args, env };
  };
  const run = (pid, label, more = {}) => {
    alive[pid] = `2027-01-02T02:00:${String(pid % 60).padStart(2, '0')}Z`;
    const said = [];
    const signals = new EventEmitter();
    const p = main(['--name', label, '--', 'the-suite'], {
      dir, cwd: `/projects/${label}`, env: {}, now, sleep: () => pause(2), pollMs: 2, probe, self: { pid, start: () => alive[pid] },
      print: (l) => said.push(l), start: start(label), signals, terminal: false, ...more,
    });
    return { p, said, signals };
  };
  return { dir, alive, probe, now, tick: (ms) => { t += ms; }, events, ends, kills, run, opts: () => ({ probe, now: t }) };
}
const logOf = (dir) => readFileSync(join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('parseArgs: a command after --, an optional label, or --status alone', () => {
  assert.deepEqual(parseArgs(['--', 'npm', 'test']), { label: null, command: 'npm', args: ['test'] });
  assert.deepEqual(parseArgs(['--name', 'bob', '--', 'node', '--test', '--', 'x']), { label: 'bob', command: 'node', args: ['--test', '--', 'x'] });
  assert.deepEqual(parseArgs(['--status']), { status: true });
  for (const bad of [[], ['--'], ['npm', 'test'], ['--name'], ['--name', '--', 'x'], ['--status', '--', 'x'], ['--other', '--', 'x']]) assert.deepEqual(parseArgs(bad), { error: USAGE }, bad.join(' '));
  assert.equal(turnsDir('/home/x'), '/home/x/.bob/turns');
  assert.deepEqual([span(45_000), span(192_000), span(3_725_000)], ['45s', '3m 12s', '1h 02m']);
});

test('a free turn: the command runs at once, nothing is said, and the turn is given back', async () => {
  const m = machine();
  const a = m.run(10, 'alpha');
  await until(() => m.ends.alpha, 'alpha starts');
  assert.equal(holderOf(m.dir, m.opts()).label, 'alpha');
  m.ends.alpha();
  assert.deepEqual(await a.p, { code: 0, signal: null });
  assert.deepEqual(a.said, []);
  assert.equal(holderOf(m.dir, m.opts()), null);
  assert.deepEqual(readdirSync(join(m.dir, 'waiting')), []);
});

test('two runs overlap in time only as wait-then-run; the wait is said when it starts and when it ends', async () => {
  const m = machine();
  const a = m.run(10, 'alpha');
  await until(() => m.ends.alpha, 'alpha starts');
  m.tick(1000);
  const b = m.run(11, 'beta');
  await until(() => b.said.length === 1, 'beta says it waits');
  assert.match(b.said[0], /^test-turn: waiting for the turn to run a full test suite on this machine: held by alpha \(\/projects\/alpha\) since \d\d:\d\d:\d\d\. First come, first served; no limit on the wait, and the time waited is logged\.$/);
  await pause(30);
  assert.deepEqual(m.events, ['alpha starts'], 'beta\'s command has not started');
  assert.equal(b.said.length, 1, 'the wait is said once');
  m.tick(191_000);
  m.ends.alpha();
  await until(() => m.ends.beta, 'beta starts');
  assert.equal(b.said[1], 'test-turn: got the turn after waiting 3m 11s.');
  m.tick(5000);
  m.ends.beta();
  await Promise.all([a.p, b.p]);
  assert.deepEqual(m.events, ['alpha starts', 'alpha ends', 'beta starts', 'beta ends']);
});

test('first come, first served: three waiters run in the order they arrived', async () => {
  const m = machine();
  const h = m.run(10, 'holder');
  await until(() => m.ends.holder, 'the holder starts');
  const ws = [];
  for (const [pid, label] of [[23, 'first'], [21, 'second'], [22, 'third']]) { // arrival order, not pid or name order
    m.tick(10);
    const w = m.run(pid, label);
    ws.push(w);
    await until(() => w.said.length === 1, `${label} waits`);
  }
  assert.match(ws[0].said[0], /held by holder \(\/projects\/holder\) since [\d:]+\. First come/);
  assert.match(ws[2].said[0], /held by holder .*; 2 waiting ahead of this run\./);
  assert.deepEqual(waitersOf(m.dir, m.opts()).map((w) => w.label), ['first', 'second', 'third']);
  m.ends.holder();
  for (const label of ['first', 'second', 'third']) {
    await until(() => m.ends[label], `${label} starts`);
    await pause(20); // time for a later waiter to jump the line, if it could
    m.ends[label]();
  }
  await Promise.all([h.p, ...ws.map((w) => w.p)]);
  assert.deepEqual(m.events, ['holder starts', 'holder ends', 'first starts', 'first ends', 'second starts', 'second ends', 'third starts', 'third ends']);
});

test('a holder that died frees the turn at once', async () => {
  const m = machine();
  m.alive[50] = '2027-01-02T01:00:00Z';
  const left = takeLock(m.dir, 'turn', Infinity, m.now(), { probe: m.probe, self: { pid: 50, start: () => m.alive[50] } });
  writeFileSync(join(left.dir, 'who.json'), JSON.stringify({ label: 'gone', folder: '/projects/gone', since: new Date(m.now()).toISOString() }));
  assert.equal(holderOf(m.dir, m.opts()).label, 'gone');
  delete m.alive[50];
  assert.equal(holderOf(m.dir, m.opts()), null, 'no age is waited for');
  let slept = 0;
  const a = m.run(11, 'alpha', { sleep: () => { slept += 1; return pause(2); } });
  await until(() => m.ends.alpha, 'alpha starts');
  assert.equal(slept, 0, 'it never waited');
  assert.deepEqual(a.said, ['test-turn: the run that held the turn is no longer running on this machine, so its turn is free.']);
  assert.equal(holderOf(m.dir, m.opts()).label, 'alpha');
  m.ends.alpha();
  await a.p;
});

test('a holder whose process id now belongs to another process is gone too; one still running is waited for with no limit', async () => {
  const m = machine();
  m.alive[50] = '2027-01-02T01:00:00Z';
  takeLock(m.dir, 'turn', Infinity, m.now(), { probe: m.probe, self: { pid: 50, start: () => m.alive[50] } });
  m.tick(30 * 24 * 3600_000); // a month on
  assert.ok(holderOf(m.dir, m.opts()), 'a month old and its holder runs: still held');
  m.alive[50] = '2027-02-01T00:00:00Z'; // the id was given to a new process
  assert.equal(holderOf(m.dir, m.opts()), null);
});

test('a turn whose record can\'t be read is its writer\'s for a minute, then nobody\'s', async () => {
  const m = machine();
  const lock = join(m.dir, 'turn.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'holder.json'), '{"pid":');
  utimesSync(lock, new Date(m.now()), new Date(m.now()));
  assert.ok(holderOf(m.dir, m.opts()), 'it may be being written');
  m.tick(59_000);
  assert.ok(holderOf(m.dir, m.opts()));
  m.tick(2000);
  assert.equal(holderOf(m.dir, m.opts()), null, 'not held for ever');
  const a = m.run(10, 'alpha');
  await until(() => m.ends.alpha, 'alpha takes it');
  assert.deepEqual(a.said, ['test-turn: the turn was left with no record of who held it, so it is taken over.']);
  m.ends.alpha();
  await a.p;
});

test('at a terminal, Ctrl-C is not sent to the command a second time; a repeat is, and so is a stop sent to the run alone', async () => {
  const m = machine();
  const a = m.run(10, 'alpha', { terminal: true });
  await until(() => m.ends.alpha, 'alpha starts');
  a.signals.emit('SIGINT');
  assert.deepEqual(m.kills, [], 'the terminal sent it to the command itself');
  a.signals.emit('SIGTERM');
  a.signals.emit('SIGINT');
  assert.deepEqual(m.kills, [['alpha', 'SIGTERM'], ['alpha', 'SIGINT']]);
  m.ends.alpha({ code: null, signal: 'SIGINT' });
  assert.deepEqual(await a.p, { code: 130, signal: 'SIGINT' });
});

test('a waiter that died is skipped and its ticket removed; an older waiter still running goes first', async () => {
  const m = machine();
  mkdirSync(join(m.dir, 'waiting'), { recursive: true });
  const ticket = (name, pid, ms) => writeFileSync(join(m.dir, 'waiting', name), JSON.stringify({ pid, pid_start: m.alive[pid] ?? '2027-01-02T00:00:00Z', label: name, folder: '/x', arrived: new Date(m.now() - ms).toISOString() }));
  ticket('dead.json', 60, 5000);
  writeFileSync(join(m.dir, 'waiting', 'torn.json'), '{"pid":');
  utimesSync(join(m.dir, 'waiting', 'torn.json'), new Date(m.now()), new Date(m.now())); // written just now, by this machine's clock
  const a = m.run(11, 'alpha');
  await until(() => m.ends.alpha, 'alpha starts');
  assert.deepEqual(a.said, []);
  assert.deepEqual(readdirSync(join(m.dir, 'waiting')), ['torn.json'], 'the dead ticket is removed; one that can\'t be read is left while it may be being written, and holds nobody up');
  m.ends.alpha();
  await a.p;
  m.tick(61_000);
  assert.deepEqual(waitersOf(m.dir, m.opts()), []);
  assert.deepEqual(readdirSync(join(m.dir, 'waiting')), [], 'a minute on, nobody is writing it: removed');
  // A live, older ticket is waited behind.
  m.alive[61] = '2027-01-02T00:30:00Z';
  ticket('live.json', 61, 5000);
  const b = m.run(12, 'beta');
  await until(() => b.said.length === 1, 'beta waits');
  assert.match(b.said[0], /about to be taken by a run that came first; 1 waiting ahead of this run\./);
  assert.equal(m.ends.beta, undefined);
  delete m.alive[61];
  await until(() => m.ends.beta, 'beta starts once the one ahead is gone');
  m.ends.beta();
  await b.p;
});

test('the command\'s exit code and signal pass through, it is told the turn is held, and the turn is given back either way', async () => {
  const m = machine();
  const a = m.run(10, 'alpha');
  await until(() => m.ends.alpha, 'alpha starts');
  m.ends.alpha({ code: 3, signal: null });
  assert.deepEqual(await a.p, { code: 3, signal: null });
  const b = m.run(11, 'beta');
  await until(() => m.ends.beta, 'beta starts');
  b.signals.emit('SIGTERM'); // a signal sent to the run goes on to its command
  assert.deepEqual(m.kills, [['beta', 'SIGTERM']]);
  assert.ok(holderOf(m.dir, m.opts()), 'held until the command has ended');
  m.ends.beta({ code: null, signal: 'SIGTERM' });
  assert.deepEqual(await b.p, { code: 143, signal: 'SIGTERM' });
  assert.equal(holderOf(m.dir, m.opts()), null);
  assert.equal(b.signals.listenerCount('SIGTERM'), 0, 'its signal handlers are taken off');
  // A command that can't be started: said, 127, and the turn is free.
  const said = [];
  const r = await main(['--', 'nope'], { dir: m.dir, cwd: '/p', env: {}, now: m.now, probe: m.probe, self: { pid: 10, start: () => m.alive[10] }, print: (l) => said.push(l), signals: new EventEmitter(), start: (c, args, { env }) => { assert.equal(env[HELD_ENV], '1'); return { done: Promise.resolve({ code: 127, signal: null, error: 'spawn nope ENOENT' }), kill() {} }; } });
  assert.deepEqual([r, said], [{ code: 127, signal: null }, ['test-turn: the command could not be started: spawn nope ENOENT']]);
  assert.equal(holderOf(m.dir, m.opts()), null);
});

test('one log line per use: label, folder, seconds waited, seconds run, exit code', async () => {
  const m = machine();
  const a = m.run(10, 'alpha');
  await until(() => m.ends.alpha, 'alpha starts');
  m.tick(2000);
  const b = m.run(11, 'beta');
  const c = m.run(12, 'gamma');
  await until(() => b.said.length === 1 && c.said.length === 1, 'both wait');
  m.tick(60_500);
  c.signals.emit('SIGINT'); // gamma is stopped while it waits
  assert.deepEqual(await c.p, { code: 130, signal: 'SIGINT' });
  assert.deepEqual(waitersOf(m.dir, m.opts()).map((w) => w.label), ['beta'], 'a run stopped while waiting leaves no ticket');
  m.ends.alpha({ code: 1, signal: null });
  await until(() => m.ends.beta, 'beta starts');
  m.tick(90_000);
  m.ends.beta({ code: null, signal: 'SIGKILL' });
  await Promise.all([a.p, b.p]);
  const time = new Date(m.now()).toISOString();
  assert.deepEqual(logOf(m.dir), [
    { time: new Date(m.now() - 90_000).toISOString(), label: 'gamma', folder: '/projects/gamma', waited_s: 60.5, ran_s: 0, exit: null, signal: null, stopped: 'SIGINT' },
    { time: new Date(m.now() - 90_000).toISOString(), label: 'alpha', folder: '/projects/alpha', waited_s: 0, ran_s: 62.5, exit: 1, signal: null },
    { time, label: 'beta', folder: '/projects/beta', waited_s: 60.5, ran_s: 90, exit: null, signal: 'SIGKILL' },
  ]);
});

test('--status: free, or who holds the turn and who waits, in order', async () => {
  const m = machine();
  const out = [];
  const status = () => main(['--status'], { dir: m.dir, now: m.now, probe: m.probe, out: (l) => out.push(l) });
  assert.deepEqual(await status(), { code: 0, signal: null });
  assert.deepEqual(out, ['free']);
  const a = m.run(10, 'alpha');
  await until(() => m.ends.alpha, 'alpha starts');
  m.tick(60_000);
  const b = m.run(11, 'beta');
  await until(() => b.said.length === 1, 'beta waits');
  m.tick(5000);
  const c = m.run(12, 'gamma');
  await until(() => c.said.length === 1, 'gamma waits');
  m.tick(125_000);
  const lines = statusText(m.dir, m.opts()).split('\n');
  assert.match(lines[0], /^held by alpha \(\/projects\/alpha\) since \d\d:\d\d:\d\d, for 3m 10s$/);
  assert.equal(lines[1], 'waiting, first come first served:');
  assert.match(lines[2], /^ {2}1\. beta \(\/projects\/beta\) since \d\d:\d\d:\d\d, for 2m 10s$/);
  assert.match(lines[3], /^ {2}2\. gamma \(\/projects\/gamma\) since \d\d:\d\d:\d\d, for 2m 5s$/);
  assert.equal(lines.length, 4);
  for (const l of ['alpha', 'beta', 'gamma']) { await until(() => m.ends[l], `${l} starts`); m.ends[l](); }
  await Promise.all([a.p, b.p, c.p]);
  assert.equal(statusText(m.dir, m.opts()), 'free');
});

test('inside a command that has the turn, a test-turn run starts its command straight away', async () => {
  const m = machine();
  const a = m.run(10, 'alpha');
  await until(() => m.ends.alpha, 'alpha starts');
  const b = m.run(11, 'inner', { env: { [HELD_ENV]: '1' } });
  await until(() => m.ends.inner, 'the inner run starts while the turn is held');
  m.ends.inner({ code: 4, signal: null });
  assert.deepEqual(await b.p, { code: 4, signal: null });
  assert.ok(holderOf(m.dir, m.opts()), 'and it does not give back a turn that is not its own');
  m.ends.alpha();
  await a.p;
  assert.equal(logOf(m.dir).length, 1, 'only the run that took the turn is logged');
});

// The real thing, as real processes: the folder from BOB_TURNS_DIR, the command's own output, its code and its signal.
const real = (dir, args) => ({ args: [SCRIPT, ...args], opts: { encoding: 'utf8', env: { ...process.env, [DIR_ENV]: dir, [HELD_ENV]: '' } } });

test('as a command: the exit code and the output are the command\'s own; a signal that ends the command ends the run', () => {
  const dir = tempDir('orch-turn-');
  const ok = real(dir, ['--name', 'real', '--', process.execPath, '-e', 'console.log(process.env.BOB_TEST_TURN_HELD); process.exit(7)']);
  const r = spawnSync(process.execPath, ok.args, ok.opts);
  assert.deepEqual([r.status, r.stdout, r.stderr], [7, '1\n', '']);
  const killed = real(dir, ['--', process.execPath, '-e', 'process.kill(process.pid, "SIGTERM"); setTimeout(() => {}, 5000)']);
  const k = spawnSync(process.execPath, killed.args, killed.opts);
  assert.deepEqual([k.status, k.signal], [null, 'SIGTERM']);
  const none = real(dir, ['--', join(dir, 'no-such-command')]);
  const n = spawnSync(process.execPath, none.args, none.opts);
  assert.equal(n.status, 127);
  assert.match(n.stderr, /could not be started/);
  const log = logOf(dir);
  assert.deepEqual(log.map((l) => [l.label, l.exit, l.signal]), [['real', 7, null], [log[1].label, null, 'SIGTERM'], [log[2].label, 127, null]]);
  assert.equal(log[0].folder, process.cwd());
  assert.equal(existsSync(join(dir, 'turn.lock')), false);
  const s = real(dir, ['--status']);
  assert.equal(spawnSync(process.execPath, s.args, s.opts).stdout, 'free\n');
  const bad = real(dir, []);
  const b = spawnSync(process.execPath, bad.args, bad.opts);
  assert.deepEqual([b.status, b.stderr], [2, `${USAGE}\n`]);
});

test('as commands: a second real run waits for the first, then runs; a run killed outright frees the turn for the next', async () => {
  const dir = tempDir('orch-turn-');
  const mark = join(dir, 'first-is-running');
  const go = join(dir, 'go');
  const holdScript = `require('fs').writeFileSync(${JSON.stringify(mark)}, ''); const t = setInterval(() => { if (require('fs').existsSync(${JSON.stringify(go)})) { clearInterval(t); } }, 20);`;
  const begin = (args) => {
    const x = real(dir, args);
    const child = spawn(process.execPath, x.args, { env: x.opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const got = { out: '', err: '', code: undefined };
    child.stdout.on('data', (d) => { got.out += d; });
    child.stderr.on('data', (d) => { got.err += d; });
    const ended = new Promise((ok) => { child.on('exit', (code, signal) => { got.code = code; got.signal = signal; ok(); }); });
    return { child, got, ended };
  };
  const first = begin(['--name', 'first', '--', process.execPath, '-e', holdScript]);
  await until(() => existsSync(mark), 'the first run\'s command starts', REAL_MS);
  const second = begin(['--name', 'second', '--', process.execPath, '-e', 'console.log("second ran")']);
  await until(() => /waiting for the turn/.test(second.got.err), 'the second run says it waits', REAL_MS);
  assert.match(second.got.err, /held by first \(/);
  assert.equal(second.got.out, '');
  writeFileSync(go, '');
  await Promise.all([first.ended, second.ended]);
  assert.deepEqual([first.got.code, second.got.code, second.got.out], [0, 0, 'second ran\n']);
  assert.match(second.got.err, /got the turn after waiting \d+s\.\n$/);
  // Killed outright: it can not give the turn back, and the next run takes it at once.
  const third = begin(['--name', 'third', '--', process.execPath, '-e', 'setInterval(() => { if (process.ppid === 1) process.exit(0); }, 20)']); // it ends once its run is gone
  await until(() => existsSync(join(dir, 'turn.lock', 'who.json')), 'the third run holds the turn', REAL_MS);
  third.child.kill('SIGKILL');
  await third.ended;
  const x = real(dir, ['--', process.execPath, '-e', '']);
  const r = spawnSync(process.execPath, x.args, x.opts);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /no longer running on this machine, so its turn is free/);
});
