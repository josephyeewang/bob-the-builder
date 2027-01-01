#!/usr/bin/env node
// One full test run at a time on this machine; everything else runs side by side (decision D-068).
//
//   node orchestrate/native/next/test-turn.mjs [--name <label>] -- <command> [args...]
//   node orchestrate/native/next/test-turn.mjs --status
//
// WHY THIS LIMIT EXISTS (measured, 2 Jan 2027): two helpers each ran a project's full test suite at the same time on
// one 12-core Mac. Load reached 40-57, and two projects' tests failed on time limits only, on different tests each
// run. One full suite alone gives load near 20 and no time-limit failures. So the work itself runs side by side with
// no count, and only full test runs take turns.
// WHAT WOULD REMOVE IT: a machine where overlapping full runs do not fail on time limits. Measure it there (two full
// suites at once, twice; no test failing only on a time limit), then drop the rule that sends full suites through here.
// It is not a cap on work: single test files, builds and everything else need no turn, and nothing here counts helpers.
//
// How it works. The turn is one lock for the whole machine, every project and every AI on it: a folder under
// ~/.bob/turns (ao/gate/lock.mjs takeLock/releaseLock, which records the holder's process). A run that finds the turn
// held waits, looking again every few seconds, and says so once: who holds it (label, project folder, since when).
// First come, first served: each run that arrives leaves a ticket with its arrival time under waiting/, and only the
// oldest ticket whose process still runs may take the turn; a ticket whose process is gone is skipped and removed. A
// holder that died frees the turn at once (M9-record/lock.mjs processDead, through lock.mjs). There is no time limit on
// the command and no cap on the wait. The wait is reported, never hidden: one line when the wait starts, one when the
// turn comes (how long it took), and one line per use in ~/.bob/turns/log.jsonl:
//   { time, label, folder, waited_s, ran_s, exit, signal }
// so idle time spent waiting can be counted later (`stopped` names the signal that ended a run still waiting).
//
// The command runs with this run's own input and output, the turn is given back when it ends however it ends, and this
// run ends the way the command did: its exit code, or the signal that ended it. A signal sent to this run alone (a
// stop) is passed on to the command. Ctrl-C, or the terminal closing, already reaches the command itself (the terminal
// sends it to both), so it is not sent a second time; a second Ctrl-C is passed on. A run killed outright (kill -9) can not give the turn back: the next waiter sees
// its process is gone and takes the turn, though the command it started may still be running.
//
// A command started through here is told so (BOB_TEST_TURN_HELD=1), and a test-turn run inside it runs its command
// straight away: the turn is already this run's, and waiting for it would wait for ever.
//
// It knows only about runs started through it. BOB_TURNS_DIR puts the folder elsewhere (tests).

import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { constants, homedir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { takeLock, releaseLock, lockHeld, realSelf } from '../../ao/gate/lock.mjs';
import { processDead, realProbe } from '../../modules/M9-record/lock.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';

export const USAGE = 'usage: test-turn.mjs [--name <label>] -- <command> [args...]\n       test-turn.mjs --status';
export const POLL_MS = 3000;
export const HELD_ENV = 'BOB_TEST_TURN_HELD';
export const DIR_ENV = 'BOB_TURNS_DIR';
/** ~/.bob/turns: the turn, the tickets of the runs waiting for it, and the log. */
export const turnsDir = (home) => join(home, '.bob', 'turns');
const TURN = 'turn';
const WHO = 'who.json';
// A turn or ticket with no record that can be read is its writer's for this long (it is being written), then nobody's.
const NO_RECORD_MS = 60_000;
const SIGNALS = Object.freeze(['SIGINT', 'SIGTERM', 'SIGHUP']);
// The ones a terminal sends to every process in front of it, so to this run's command too.
const TERMINAL_SIGNALS = Object.freeze(['SIGINT', 'SIGHUP']);

const realSleep = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const writeJson = (file, value) => {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
};
const seconds = (ms) => Math.round(ms / 100) / 10;
const clock = (ms) => new Date(ms).toTimeString().slice(0, 8);
/** 45s, 3m 12s, 1h 02m. */
export function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
const named = (x) => `${x.label} (${x.folder})`;

/** argv → { status } | { label, command, args } | { error }. */
export function parseArgs(argv) {
  let label = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--status') return argv.length === 1 ? { status: true } : { error: USAGE };
    if (a === '--name') {
      label = argv[i + 1];
      if (!label || label.startsWith('--')) return { error: USAGE };
      i += 1;
    } else if (a === '--') {
      const [command, ...args] = argv.slice(i + 1);
      return command ? { label, command, args } : { error: USAGE };
    } else return { error: USAGE };
  }
  return { error: USAGE };
}

// How old a turn may be before it is taken over whoever holds it: never, while its holder's record can be read (a full
// run may take hours, and a dead holder is seen by its process, not its age); a folder with no record, or one that
// can't be read, is one being written or one whose record could not be written, and is nobody's after NO_RECORD_MS.
const staleOf = (dir) => {
  const h = readJson(join(dir, `${TURN}.lock`, 'holder.json'));
  return Number.isInteger(h?.pid) && h.pid > 0 ? Infinity : NO_RECORD_MS;
};

/** Who holds the turn now → { label, folder, since (ms or null) } | null when it is free. */
export function holderOf(dir, { probe = realProbe, now = Date.now() } = {}) {
  if (!lockHeld(dir, TURN, staleOf(dir), now, { probe })) return null;
  const who = readJson(join(dir, `${TURN}.lock`, WHO));
  return { label: typeof who?.label === 'string' ? who.label : 'a run', folder: typeof who?.folder === 'string' ? who.folder : 'folder not recorded', since: pastTime(who?.since, now) };
}

/**
 * The runs waiting, oldest first → [{ file, label, folder, arrived (ms) }]. A ticket whose process is no longer
 * running on this machine is removed; so is one that can't be read and is not being written any more.
 */
export function waitersOf(dir, { probe = realProbe, now = Date.now() } = {}) {
  const folder = join(dir, 'waiting');
  let names;
  try { names = readdirSync(folder).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const name of names) {
    const file = join(folder, name);
    const t = readJson(file);
    const arrived = pastTime(t?.arrived, now);
    if (!t || arrived === null) {
      let age = 0;
      try { age = now - statSync(file).mtimeMs; } catch { continue; }
      if (age >= NO_RECORD_MS) rmSync(file, { force: true });
      continue;
    }
    if (processDead(t, probe)) { rmSync(file, { force: true }); continue; }
    out.push({ file, name, label: String(t.label), folder: String(t.folder), arrived });
  }
  return out.sort((a, b) => a.arrived - b.arrived || (a.name < b.name ? -1 : 1));
}

/** What --status prints. */
export function statusText(dir, { probe = realProbe, now = Date.now() } = {}) {
  const held = holderOf(dir, { probe, now });
  const waiting = waitersOf(dir, { probe, now });
  const lines = [held ? `held by ${named(held)}${held.since === null ? '' : ` since ${clock(held.since)}, for ${span(now - held.since)}`}` : 'free'];
  if (waiting.length) {
    lines.push('waiting, first come first served:');
    waiting.forEach((w, i) => lines.push(`  ${i + 1}. ${named(w)} since ${clock(w.arrived)}, for ${span(now - w.arrived)}`));
  }
  return lines.join('\n');
}

/**
 * Waits for the turn, first come first served. → { lock, waitedMs }, or { stopped, waitedMs } when `stop` (a promise
 * of a signal's name) settles first. No cap on the wait.
 */
export async function waitForTurn({ dir, label, folder, now = Date.now, sleep = realSleep, pollMs = POLL_MS, probe = realProbe, self = realSelf, print = console.error, stop = new Promise(() => {}) }) {
  const waitingDir = join(dir, 'waiting');
  mkdirSync(waitingDir, { recursive: true, mode: 0o700 });
  const arrived = now();
  const iso = new Date(arrived).toISOString();
  const ticket = join(waitingDir, `${iso.replace(/[:.]/g, '-')}-${self.pid}-${randomBytes(4).toString('hex')}.json`);
  const leave = () => writeJson(ticket, { pid: self.pid, pid_start: self.start(), label, folder, arrived: iso });
  leave();
  let stopped = null;
  stop.then((s) => { stopped = s; }, () => {});
  let told = false;
  for (;;) {
    let line = waitersOf(dir, { probe, now: now() });
    if (!line.some((w) => w.file === ticket)) { // it was cleared away: put it back, with its own arrival time
      leave();
      line = waitersOf(dir, { probe, now: now() });
    }
    const ahead = line.findIndex((w) => w.file === ticket);
    if (ahead === 0) {
      const lock = takeLock(dir, TURN, staleOf(dir), now(), {
        probe, self,
        onTakeover: (why) => print(why === 'dead'
          ? 'test-turn: the run that held the turn is no longer running on this machine, so its turn is free.'
          : 'test-turn: the turn was left with no record of who held it, so it is taken over.'),
      });
      if (lock) {
        try { writeJson(join(lock.dir, WHO), { label, folder, since: new Date(now()).toISOString() }); } catch { /* --status says "a run" */ }
        rmSync(ticket, { force: true });
        const waitedMs = now() - arrived;
        if (told) print(`test-turn: got the turn after waiting ${span(waitedMs)}.`);
        return { lock, waitedMs };
      }
    }
    if (!told) {
      told = true;
      const held = holderOf(dir, { probe, now: now() });
      const who = held ? `held by ${named(held)}${held.since === null ? '' : ` since ${clock(held.since)}`}` : 'about to be taken by a run that came first';
      print(`test-turn: waiting for the turn to run a full test suite on this machine: ${who}${ahead > 0 ? `; ${ahead} waiting ahead of this run` : ''}. First come, first served; no limit on the wait, and the time waited is logged.`);
    }
    await Promise.race([sleep(pollMs), stop.catch(() => {})]);
    if (stopped) {
      rmSync(ticket, { force: true });
      return { stopped, waitedMs: now() - arrived };
    }
  }
}

/** Starts the command with this run's own input and output. → { done: Promise<{ code, signal }>, kill(signal) }. */
function startCommand(commandPath, commandArgs, { env }) {
  const child = spawn(commandPath, commandArgs, { stdio: 'inherit', env });
  const done = new Promise((ok) => {
    child.on('error', (e) => ok({ code: e.code === 'ENOENT' ? 127 : 126, signal: null, error: e.message }));
    child.on('exit', (code, signal) => ok({ code, signal }));
  });
  return { done, kill: (signal) => { try { child.kill(signal); } catch { /* it has ended */ } } };
}

const signalCode = (signal) => 128 + (constants.signals[signal] ?? 0);

/**
 * → { code, signal }: the command's exit code, or the signal that ended it (code is then 128 + its number, for a
 * caller that can't end by signal). `signals`: where SIGINT, SIGTERM and SIGHUP arrive (process). `terminal`: whether
 * this run is at a terminal, which sends Ctrl-C and its own closing to the command as well as to this run.
 */
export async function main(argv, { dir, cwd = process.cwd(), env = process.env, now = Date.now, sleep = realSleep, pollMs = POLL_MS, probe = realProbe, self = realSelf, print = console.error, out = console.log, start = startCommand, signals = process, terminal = !!process.stdin.isTTY } = {}) {
  const a = parseArgs(argv);
  if (a.error) { print(a.error); return { code: 2, signal: null }; }
  if (a.status) { out(statusText(dir, { probe, now: now() })); return { code: 0, signal: null }; }
  const label = a.label ?? basename(cwd);
  const log = (rec) => {
    try { appendFileSync(join(dir, 'log.jsonl'), `${JSON.stringify({ time: new Date(now()).toISOString(), label, folder: cwd, ...rec })}\n`, { mode: 0o600 }); } catch (e) { print(`test-turn: the log line could not be written (${e.message}).`); }
  };
  let running = null;
  let stopWait;
  const stop = new Promise((ok) => { stopWait = ok; });
  const got = new Set();
  const onSignal = Object.fromEntries(SIGNALS.map((s) => [s, () => {
    if (!running) return stopWait(s);
    // The terminal's own signals reached the command when they reached this run; only a repeat is passed on.
    const fromTerminal = terminal && TERMINAL_SIGNALS.includes(s) && !got.has(s);
    got.add(s);
    if (!fromTerminal) running.kill(s);
    return undefined;
  }]));
  for (const s of SIGNALS) signals.on(s, onSignal[s]);
  const finish = (r) => { for (const s of SIGNALS) signals.off(s, onSignal[s]); return r; };
  const end = ({ code, signal, error }) => {
    if (error) print(`test-turn: the command could not be started: ${error}`);
    return signal ? { code: signalCode(signal), signal } : { code: code ?? 1, signal: null };
  };

  // Inside a command that already has the turn: run straight away.
  if (env[HELD_ENV] === '1') {
    running = start(a.command, a.args, { env });
    return finish(end(await running.done));
  }

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const turn = await waitForTurn({ dir, label, folder: cwd, now, sleep, pollMs, probe, self, print, stop });
  if (turn.stopped) {
    log({ waited_s: seconds(turn.waitedMs), ran_s: 0, exit: null, signal: null, stopped: turn.stopped });
    return finish({ code: signalCode(turn.stopped), signal: turn.stopped });
  }
  const began = now();
  let res;
  try {
    running = start(a.command, a.args, { env: { ...env, [HELD_ENV]: '1' } });
    res = await running.done;
  } finally {
    releaseLock(turn.lock);
  }
  log({ waited_s: seconds(turn.waitedMs), ran_s: seconds(now() - began), exit: res.signal ? null : (res.code ?? 1), signal: res.signal ?? null });
  return finish(end(res));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2), { dir: process.env[DIR_ENV] || turnsDir(homedir()) }).then(({ code, signal }) => {
    // End the way the command did: by its signal where that is possible, else with its code.
    process.exitCode = code;
    if (signal) { try { process.kill(process.pid, signal); } catch { /* the code stands */ } }
  }, (e) => { console.error(`test-turn: ${e.message}`); process.exitCode = 1; });
}
