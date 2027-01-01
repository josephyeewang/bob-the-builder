#!/usr/bin/env node
// Stuck work: pull requests that are going nowhere and that nobody would notice by hand. The review timer
// (review-pr.mjs --open) records what it sees on every run in ~/.bob/review/stuck.json, and this file says it in plain
// English, so a session can show it at start.
//
//   node orchestrate/native/review/stuck.mjs [--json]
//     Prints each stuck pull request (repository, number, title, why, since when), or "nothing stuck". --json prints
//     the list as JSON: [{ repo, pr, title, reason, since }]. Exit 0 either way (1 only when the file can't be read).
//
// What counts as stuck, each timed from the first run of the timer that saw it (a new commit starts the clock again):
//   - open more than UNREVIEWED_HOURS hours with no bob/review result on its head (checks still running included);
//   - no checks at all for more than NO_CHECKS_MIN minutes (not counted for a timer run with --allow-no-checks);
//   - green checks and a counting review pass, but not merged within READY_MIN minutes.
// Only what Claude Code's own agent view does not show: sessions waiting, failed or stopped, and pull requests with
// failing checks, are left to it.
// A repository the timer could not read keeps what it had; a pull request that is no longer in one of these states
// drops out on the next run. When the timer has not run for STALE_HOURS hours, that is said too: the list may be old.

import { readFileSync, realpathSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stuckFile } from './config.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';

export const UNREVIEWED_HOURS = 1;
export const NO_CHECKS_MIN = 10;
// 30 minutes is the owner's number (1 Jan 2027, down from 4 hours), not a measurement: ready work should merge at once.
export const READY_MIN = 30;
export const STALE_HOURS = 2;
const MINUTE_MS = 60_000;

/** How long each kind may last before it is stuck (ms), and how it is said. */
export const KINDS = Object.freeze({
  unreviewed: { after: UNREVIEWED_HOURS * 60 * MINUTE_MS, reason: `open more than ${UNREVIEWED_HOURS} hour${UNREVIEWED_HOURS === 1 ? '' : 's'} with no bob/review result` },
  'no-checks': { after: NO_CHECKS_MIN * MINUTE_MS, reason: 'no checks have run on it at all' },
  ready: { after: READY_MIN * MINUTE_MS, reason: `green and reviewed, but not merged within ${READY_MIN} minutes` },
});

const keyOf = (i) => `${i.repo}#${i.pr}@${i.head}:${i.kind}`;

/** The file's contents → { updated, items }; a missing file is an empty list. Throws when it can't be read. */
export function readStuck(file, readFile = (f) => readFileSync(f, 'utf8')) {
  let text;
  try { text = readFile(file); } catch (e) { if (e?.code === 'ENOENT') return { updated: null, items: [] }; throw new Error(`${file} can't be read (${e?.code ?? e?.message})`); }
  let o;
  try { o = JSON.parse(text); } catch { throw new Error(`${file} is not JSON`); }
  return { updated: typeof o?.updated === 'string' ? o.updated : null, items: Array.isArray(o?.items) ? o.items.filter((i) => i && KINDS[i.kind]) : [] };
}

/**
 * One timer run's record. before: the file as it was; seen: this run's observations [{ repo, pr, title, head, kind }];
 * failed: the repositories this run tried and could not read, so what the file had for them is kept (a repository no
 * longer watched, such as one taken out of repos.txt, is dropped); keep: [{ repo, pr, head }] whose state this run could not read, so
 * what the file had for them is kept as it was; now: a Date. → { updated, items } where each item keeps the `since`
 * of the same repo, pull request, head and kind, and says whether it is `stuck` now (with its `reason`).
 */
export function nextStuck({ before, seen, failed = new Set(), now, keep = [] }) {
  const was = new Map((before?.items ?? []).map((i) => [keyOf(i), i]));
  const t = now.getTime();
  const items = [];
  for (const s of seen) {
    // A first sighting that can't be read, or lies ahead, starts the clock again now.
    const kept = was.get(keyOf(s))?.since;
    const from = pastTime(kept, t);
    const since = from === null ? now.toISOString() : kept;
    const stuck = t - (from ?? t) >= KINDS[s.kind].after;
    items.push({ repo: s.repo, pr: s.pr, title: String(s.title ?? '').slice(0, 200), head: s.head, kind: s.kind, since, stuck, reason: KINDS[s.kind].reason });
  }
  // A repository this run tried and could not read keeps what it had; so does a pull request whose review could not be
  // read. Anything else not seen this run (merged, closed, reviewed, or a repository no longer watched) is dropped.
  const kept = (i) => keep.some((k) => k.repo === i.repo && k.pr === i.pr && k.head === i.head);
  for (const i of before?.items ?? []) if (failed.has(i.repo) || kept(i)) items.push(i);
  return { updated: now.toISOString(), items };
}

/** The items stuck in `next` that were not stuck in `before`: the ones to print on this run. */
export function newlyStuck(before, next) {
  const was = new Set((before?.items ?? []).filter((i) => i.stuck).map(keyOf));
  return next.items.filter((i) => i.stuck && !was.has(keyOf(i)));
}

export function writeStuck(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

/** How long ago, in plain words. */
export function ago(since, now) {
  const m = Math.max(0, Math.round((now.getTime() - (pastTime(since, now.getTime()) ?? now.getTime())) / MINUTE_MS));
  if (m < 120) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;
}

/** One line per stuck pull request, or "nothing stuck"; a timer that has not run lately is said first. */
export function describe({ updated, items }, now) {
  const stuck = items.filter((i) => i.stuck);
  const lines = [];
  if (!updated) lines.push('The review timer has not recorded anything yet (no ~/.bob/review/stuck.json): is it switched on? See orchestrate/native/README.md.');
  else if (now.getTime() - (pastTime(updated, now.getTime()) ?? now.getTime()) >= STALE_HOURS * 60 * MINUTE_MS) lines.push(`The review timer last ran ${ago(updated, now)} ago, so this list may be old: is it still switched on?`);
  if (!stuck.length) { lines.push('Nothing stuck.'); return lines; }
  lines.push(`${stuck.length} pull request(s) stuck:`);
  const at = (i) => pastTime(i.since, now.getTime()) ?? now.getTime();
  for (const i of [...stuck].sort((a, b) => at(a) - at(b))) {
    lines.push(`- ${i.repo}#${i.pr} "${i.title}": ${i.reason} (for ${ago(i.since, now)}). https://github.com/${i.repo}/pull/${i.pr}`);
  }
  return lines;
}

/** The --json shape: only the stuck ones. */
export const asJson = ({ items }) => items.filter((i) => i.stuck).map(({ repo, pr, title, reason, since }) => ({ repo, pr, title, reason, since }));

export function main(argv = process.argv.slice(2), { file = stuckFile(homedir()), readFile, now = new Date(), print = (l) => console.log(l) } = {}) {
  const bad = argv.find((a) => a !== '--json');
  if (bad) { print(`unknown argument "${bad}"\nusage: stuck.mjs [--json]`); return 1; }
  let data;
  try { data = readStuck(file, readFile); } catch (e) { print(`stuck: ${e.message}`); return 1; }
  if (argv.includes('--json')) print(JSON.stringify(asJson(data), null, 2));
  else for (const l of describe(data, now)) print(l);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main();
}
