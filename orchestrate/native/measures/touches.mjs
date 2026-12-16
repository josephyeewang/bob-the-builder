#!/usr/bin/env node
// Touch count (roadmap row R-LS-1): how often the owner has to step in, per project and ISO week, counted from the
// owner's own local chat records. It reads ONLY the fields it needs (who sent a turn, when, in which tab and folder,
// and whether its text is a paste); it never prints, saves or sends any message text, only counts.
//
//   node orchestrate/native/measures/touches.mjs [--weeks 4] [--project <folder>] [--save] [--json]
//
// Sources:
//   Claude Code  ~/.claude/projects/<folder>/*.jsonl (the top level only; helpers' own records are not the owner's).
//                A turn counts when the owner sent it: a "user" record that is not a tool result, not a system,
//                hook or meta line, not a compaction summary and not a message from another session or agent (its
//                origin, when recorded, is "human"), whose text is not a tag-wrapped system text. A slash command
//                or a "!" shell line the owner typed counts.
//   Codex        ~/.codex/history.jsonl when it can be read: one line per message the owner sent; its folder is read
//                from the session's first record in ~/.codex/sessions (session_meta cwd). A session with no such
//                record is counted under "(Codex, folder unknown)".
// A project is the folder the tab ran in, with any .claude/worktrees/<name> part taken off.
//
// Per project and week:
//   messages        turns the owner typed. Pasted blocks (<pasted_content id=…>…</pasted_content id=…>) are not typed: a turn
//                   that is only pastes is counted under pastes, not here.
//   pastes          pasted blocks, counted on their own.
//   tabs per day    distinct tabs (sessions) the owner typed in, each day; the week shows the mean and the most.
//   outside the front door   A HEURISTIC: for each project-day, the tab with the most owner messages is taken as that
//                   day's front door; every message in any other tab of that project that day counts as a touch
//                   outside it. A day with one tab has none.
//
// A record copied into another file (a resumed or forked session) is counted once, by its record id.
//
// --save writes ~/.bob/measures/touches-<YYYY-Www>.json for each week shown: per-DAY counts (messages, pastes, tabs,
// outside the front door) for each project, and the days it covers. Claude Code deletes chat records older than its
// cleanup period (30 days unless changed), so these saves are what a monthly page counts its early days from. A day is
// covered when it is over and still inside the last CHAT_KEEP_DAYS days; a week not yet over, or with any day not
// covered, is marked partial. A later save adds days to a week; it never drops one an earlier save covered. Counts
// only, no text. Never reads .env, credentials or any file outside the two record folders.

import { createReadStream, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { addDays, localDay } from './common.mjs';
import { isBobComment } from '../../ao/review/review.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';

/** Claude Code's default cleanup period: chat records older than this many days may be gone. */
export const CHAT_KEEP_DAYS = 30;
/** The local start of a 'YYYY-MM-DD' day. */
export const dayStart = (day) => { const [y, m, d] = String(day).split('-').map(Number); return new Date(y, m - 1, d); };
/** Whether the chat records can still hold all of `day` at `now` (its start is within CHAT_KEEP_DAYS). */
export const liveHolds = (day, now) => dayStart(day) >= addDays(now, -CHAT_KEEP_DAYS);
/** The Monday of ISO week 'YYYY-Www'. */
export const mondayOf = (w) => { const [y, n] = String(w).split('-W').map(Number); return addDays(weekStart(new Date(y, 0, 4)), 7 * (n - 1)); };

export const HEURISTIC = 'outside the front door is a heuristic: each project-day, the tab with the most owner messages is taken as the front door, and messages in every other tab that day are counted as outside it';
export const measuresDir = (home) => join(home, '.bob', 'measures');
// Claude Code writes a paste as <pasted_content id="…">…</pasted_content id="…"> (the closing tag carries the id too).
const PASTE = /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content\b[^>]*>/g;
// Tag-wrapped text the owner did type: a slash command and a "!" shell line.
const TYPED_TAGS = new Set(['command-name', 'command-message', 'command-args', 'bash-input', 'pasted_content']);
const OWNER_SOURCES = new Set(['typed', 'queued', 'suggestion_accepted']);
const NOT_TYPED_START = /^\[Request interrupted by user/;

/** The ISO week of a local day: 'YYYY-Www'. */
export function isoWeek(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = (d.getDay() + 6) % 7; // Monday 0
  d.setDate(d.getDate() - day + 3); // the Thursday of this week decides the year
  const year = d.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const week = 1 + Math.round(((d - jan4) / 86_400_000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Monday 00:00 (local) of the ISO week holding `date`. */
export const weekStart = (date) => { const d = new Date(date.getFullYear(), date.getMonth(), date.getDate()); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };

/** A worktree folder belongs to its project: <root>/.claude/worktrees/<name>[/…] → <root>. */
const projectCache = new Map();
/**
 * The project a folder belongs to: the repository root holding it. A folder inside .claude/worktrees/<name> belongs to
 * the checkout above it; otherwise the folder and its parents are searched for .git (not above the home folder): a .git
 * folder marks the root, a .git file a linked worktree, whose main checkout is the project. A folder that no longer
 * exists, or holds no repository, is its own project.
 */
export function projectOf(cwd) {
  const s = String(cwd ?? '');
  const i = s.indexOf('/.claude/worktrees/');
  const base = i >= 0 ? s.slice(0, i) : s;
  if (!base.startsWith('/')) return base;
  if (projectCache.has(base)) return projectCache.get(base);
  let found = base;
  const home = homedir();
  for (let d = base; d !== home; d = dirname(d)) {
    let st = null;
    try { st = statSync(join(d, '.git')); } catch { /* none here */ }
    if (st?.isDirectory()) { found = d; break; }
    if (st?.isFile()) {
      found = d;
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(d, '.git'), 'utf8'));
        const gd = m ? resolve(d, m[1].trim()) : '';
        const k = gd.indexOf('/.git/worktrees/');
        if (k >= 0) found = gd.slice(0, k);
      } catch { /* the worktree itself, then */ }
      break;
    }
    if (dirname(d) === d) break;
  }
  projectCache.set(base, found);
  return found;
}

/** Counts in a text: { typed: has words of its own outside pasted blocks, pastes }. The text is never kept. */
export function textCounts(text) {
  const t = String(text ?? '');
  const pastes = (t.match(PASTE) ?? []).length;
  const rest = t.replace(PASTE, '').trim();
  return { typed: rest.length > 0 && !NOT_TYPED_START.test(rest), pastes };
}

/**
 * One Claude Code record → null (not the owner's) or { id, session, at, project, typed, pastes }.
 * Reads only: type, isSidechain, isMeta, isCompactSummary, isVisibleInTranscriptOnly, toolUseResult (present or not),
 * origin.kind, turnOrigin, promptSource, uuid, sessionId, timestamp, cwd and message.content.
 */
export function ownerTurn(o) {
  if (!o || o.type !== 'user' || o.isSidechain === true || o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) return null;
  if (o.toolUseResult !== undefined) return null;
  if (o.origin !== undefined && o.origin?.kind !== 'human') return null;
  if (o.turnOrigin !== undefined && o.turnOrigin !== 'human') return null;
  if (o.promptSource !== undefined && !OWNER_SOURCES.has(o.promptSource)) return null;
  const c = o.message?.content;
  let text;
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c)) {
    if (c.some((x) => x?.type === 'tool_result')) return null;
    text = c.filter((x) => x?.type === 'text').map((x) => String(x.text ?? '')).join('\n');
  } else return null;
  const tag = /^\s*<([A-Za-z_-]+)[\s>]/.exec(text);
  if (tag && !TYPED_TAGS.has(tag[1])) return null; // system reminders, task notices, command output, cross-session text
  const at = new Date(o.timestamp);
  if (Number.isNaN(at.getTime())) return null;
  const { typed, pastes } = textCounts(text);
  if (!typed && !pastes) return null;
  return { id: o.uuid ? String(o.uuid) : null, session: String(o.sessionId ?? ''), at, project: projectOf(o.cwd), typed, pastes };
}

async function eachLine(file, fn) {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) fn(line);
}

/**
 * Claude Code turns from `since` on, each record once. A resumed or forked session copies earlier records into its own
 * file under the same record id; the copy is dropped and the record kept in the file where it first appeared: the file
 * made first (its creation time, then its first record's time, then when it last changed, then its name), so a copy
 * never moves the original tab's messages to the new tab, whatever order the folder lists the files in. Files not
 * changed since `since` are not opened. → { turns, files, unreadable, copies }
 */
export async function readClaude({ home, since }) {
  const root = join(home, '.claude', 'projects');
  let files = 0;
  let unreadable = 0;
  let dirs = [];
  try { dirs = readdirSync(root); } catch { return { turns: [], files, unreadable, copies: 0, missing: true }; }
  const read = [];
  for (const d of dirs) {
    let names = [];
    try { names = readdirSync(join(root, d)).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
    for (const n of names) {
      const f = join(root, d, n);
      let st;
      try { st = statSync(f); if (st.mtimeMs < since.getTime()) continue; } catch { continue; }
      files += 1;
      const one = { name: `${d}/${n}`, born: st.birthtimeMs > 0 ? st.birthtimeMs : Infinity, mtime: st.mtimeMs, first: Infinity, turns: [] };
      try {
        await eachLine(f, (line) => {
          if (one.first === Infinity && line.includes('"timestamp"')) {
            try { const ts = pastTime(JSON.parse(line)?.timestamp, Date.now()); if (ts !== null) one.first = ts; } catch { /* not a record */ }
          }
          if (!line.includes('"user"')) return;
          let o;
          try { o = JSON.parse(line); } catch { return; }
          const t = ownerTurn(o);
          if (t && t.at >= since) one.turns.push({ ...t, session: t.session || n.slice(0, -'.jsonl'.length), source: 'claude' });
        });
      } catch { unreadable += 1; }
      read.push(one);
    }
  }
  read.sort((x, y) => x.born - y.born || x.first - y.first || x.mtime - y.mtime || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  const turns = [];
  const seen = new Set();
  let copies = 0;
  for (const one of read) {
    for (const t of one.turns) {
      if (t.id) { if (seen.has(t.id)) { copies += 1; continue; } seen.add(t.id); }
      turns.push(t);
    }
  }
  return { turns, files, unreadable, copies, missing: false };
}

function firstLine(file) {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(256 * 1024);
    const n = readSync(fd, b, 0, b.length, 0);
    return b.subarray(0, n).toString('utf8').split('\n')[0];
  } finally { closeSync(fd); }
}

/** Codex session id → its folder, from each session file's first record (session_meta). Only that line is read. */
export function codexFolders(home, since) {
  const map = new Map();
  const walk = (d, depth) => {
    let names = [];
    try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const p = join(d, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          if (statSync(p).mtimeMs < since.getTime()) continue;
          const o = JSON.parse(firstLine(p));
          if (o?.type === 'session_meta' && o.payload?.cwd) for (const id of [o.payload.id, o.payload.session_id]) if (id) map.set(String(id), String(o.payload.cwd));
        } catch { /* not a session record */ }
      }
    }
  };
  walk(join(home, '.codex', 'sessions'), 0);
  return map;
}

export const CODEX_UNKNOWN = '(Codex, folder unknown)';

/** Codex messages from `since` on. → { turns, missing } */
export async function readCodex({ home, since }) {
  const file = join(home, '.codex', 'history.jsonl');
  if (!existsSync(file)) return { turns: [], missing: true };
  const folders = codexFolders(home, addDays(since, -2));
  const turns = [];
  try {
    await eachLine(file, (line) => {
      let o;
      try { o = JSON.parse(line); } catch { return; }
      const at = new Date(Number(o?.ts) * 1000);
      if (Number.isNaN(at.getTime()) || at < since) return;
      const { typed, pastes } = textCounts(o.text);
      if (!typed && !pastes) return;
      const cwd = folders.get(String(o.session_id));
      turns.push({ source: 'codex', session: `codex:${o.session_id}`, at, project: cwd ? projectOf(cwd) : CODEX_UNKNOWN, typed, pastes });
    });
  } catch { return { turns, missing: false, unreadable: true }; }
  return { turns, missing: false };
}

const ZERO_DAY = () => ({ tabs: 0, messages: 0, outside: 0, pastes: 0, pasteOnly: 0 });

/** A week-project cell's totals from its days. */
export function fromDays(days) {
  const c = { messages: 0, pastes: 0, pasteOnly: 0, outside: 0, days };
  for (const d of Object.values(days)) { c.messages += d.messages; c.pastes += d.pastes; c.pasteOnly += d.pasteOnly; c.outside += d.outside; }
  return c;
}

/**
 * Turns → { [week]: { [project]: { messages, pastes, pasteOnly, outside, days: { [day]: { tabs, messages, outside,
 * pastes, pasteOnly } } } } }
 * A turn with words of its own is a message (and its pastes count too); a turn of pastes only adds to pastes and
 * pasteOnly. Tabs and the front door are judged on messages.
 */
export function weekly(turns) {
  const bySession = new Map(); // project|day → Map session → messages
  const days = {}; // week → project → day → counts
  for (const t of turns) {
    const day = localDay(t.at);
    const w = isoWeek(t.at);
    days[w] ??= {};
    const d = ((days[w][t.project] ??= {})[day] ??= ZERO_DAY());
    d.pastes += t.pastes;
    if (!t.typed) { d.pasteOnly += 1; continue; }
    d.messages += 1;
    const k = `${t.project}\u0000${day}`;
    if (!bySession.has(k)) bySession.set(k, new Map());
    const m = bySession.get(k);
    const s = m.get(t.session) ?? { n: 0, first: t.at.getTime() };
    s.n += 1; s.first = Math.min(s.first, t.at.getTime());
    m.set(t.session, s);
  }
  for (const [k, m] of bySession) {
    const [project, day] = k.split('\u0000');
    const sessions = [...m.values()];
    // The front door: most messages; a tie goes to the tab used first that day.
    const front = sessions.reduce((a, b) => (b.n > a.n || (b.n === a.n && b.first < a.first) ? b : a));
    const d = days[isoWeek(dayStart(day))][project][day];
    d.tabs = sessions.length;
    d.outside = d.messages - front.n;
  }
  const out = {};
  for (const [w, ps] of Object.entries(days)) { out[w] = {}; for (const [p, ds] of Object.entries(ps)) out[w][p] = fromDays(ds); }
  return out;
}

/** One project-week's (or any set of days') summary numbers. An active day is one with a message. */
export function summary(c) {
  const days = Object.values(c?.days ?? {}).filter((d) => d.messages > 0);
  const tabs = days.map((d) => d.tabs);
  return {
    messages: c?.messages ?? 0, pastes: c?.pastes ?? 0, pasteOnly: c?.pasteOnly ?? 0, outside: c?.outside ?? 0, activeDays: days.length,
    tabsPerDayMean: tabs.length ? Math.round((10 * tabs.reduce((a, b) => a + b, 0)) / tabs.length) / 10 : 0,
    tabsPerDayMost: tabs.length ? Math.max(...tabs) : 0,
  };
}

/** Counts every project from `since` on. → { weeks, turns (counts, times, tabs and folders only), notes, since, partial } */
export async function countTouches({ home = homedir(), since, read = { claude: readClaude, codex: readCodex } } = {}) {
  const notes = [];
  const c = await read.claude({ home, since });
  notes.push(c.missing ? 'Claude Code records: none (~/.claude/projects is missing)' : `Claude Code records: ${c.files} file${c.files === 1 ? '' : 's'} changed since ${localDay(since)} read, ${c.turns.length} owner turn${c.turns.length === 1 ? '' : 's'}${c.copies ? ` (${c.copies} copied into a resumed or forked session counted once)` : ''}${c.unreadable ? `, ${c.unreadable} could not be read` : ''}`);
  const x = await read.codex({ home, since });
  notes.push(x.missing ? 'Codex records: none (~/.codex/history.jsonl is missing)' : `Codex records: ${x.turns.length} owner message${x.turns.length === 1 ? '' : 's'}${x.unreadable ? ' (read in part)' : ''}`);
  const turns = [...c.turns, ...x.turns];
  return { weeks: weekly(turns), turns, notes, since, partial: Boolean(c.unreadable || x.unreadable) };
}

/**
 * The owner's own comments on a repository's pull requests and issues (GitHub's issue-comments list holds both), from
 * `from` to `to`: one gh call for the owner's GitHub name and one for the repository's comments. Bob's own tools post
 * under the owner's name too, so a comment carrying one of their markers (BOB_COMMENT_MARKERS, ao/review/review.mjs) is
 * left out: each comment's text is tested against them in memory and never printed or kept. Comments an AI tab writes
 * by hand under the owner's name carry no marker and are counted. Review comments on a pull request's lines are not in
 * that list. → { login, total, byBob, byWeek: { 'YYYY-Www': n } }; throws a plain reason when gh fails.
 */
export async function githubComments({ io, repo, from, to }) {
  const me = await io.gh(['api', 'user', '--jq', '.login']);
  const login = me.code === 0 ? me.stdout.trim() : '';
  if (!login) throw new Error(`your GitHub login could not be read (gh ${me.code})`);
  const r = await io.gh(['api', '--paginate', `repos/${repo}/issues/comments?since=${from.toISOString()}&per_page=100`, '--jq', '.[] | {who: .user.login, at: .created_at, body: .body}']);
  if (r.code !== 0) throw new Error(`the comments of ${repo} could not be read (gh ${r.code})`);
  const byWeek = {};
  let total = 0;
  let byBob = 0;
  for (const line of r.stdout.split('\n')) {
    let c;
    try { c = JSON.parse(line); } catch { continue; }
    const at = new Date(c?.at);
    if (c?.who !== login || Number.isNaN(at.getTime()) || at < from || at >= to) continue;
    if (isBobComment(c.body)) { byBob += 1; continue; }
    total += 1;
    byWeek[isoWeek(at)] = (byWeek[isoWeek(at)] ?? 0) + 1;
  }
  return { login, total, byBob, byWeek };
}

const weekFile = (home, w) => join(measuresDir(home), `touches-${w}.json`);

/** A saved week, or null when there is none (or it is not in the per-day form). → { week, covered: [day], partial, projects } */
export function readWeek(home, w, readFile = (f) => readFileSync(f, 'utf8')) {
  let o;
  try { o = JSON.parse(readFile(weekFile(home, w))); } catch { return null; }
  if (!Array.isArray(o?.covered) || !o.projects || typeof o.projects !== 'object') return null;
  return o;
}

/**
 * Saves touches-<week>.json for each week from `since`'s to `now`'s: per-day counts of every project, for the days the
 * chat records fully hold (over, on or after `since`, within CHAT_KEEP_DAYS). Days an earlier save covered and this one
 * does not are kept. A week with fewer than 7 covered days is partial; `unfinished` says the week is not over yet.
 * A week with no covered day is not written. → [file]
 */
export function saveWeeks(home, weeks, { now = new Date(), since, only = null, readFile } = {}) {
  const dir = measuresDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = [];
  const today = localDay(now);
  const first = localDay(since);
  for (const w of weeksBetween(since, now)) {
    if (only && !only.includes(w)) continue;
    const covered = [];
    for (let i = 0; i < 7; i += 1) {
      const day = localDay(addDays(mondayOf(w), i));
      if (day >= first && day < today && liveHolds(day, now)) covered.push(day);
    }
    const old = readWeek(home, w, readFile);
    const days = {}; // project → day → counts
    if (old) for (const [p, c] of Object.entries(old.projects)) for (const [day, v] of Object.entries(c?.days ?? {})) if (!covered.includes(day)) (days[p] ??= {})[day] = v;
    for (const [p, c] of Object.entries(weeks[w] ?? {})) for (const [day, v] of Object.entries(c.days)) if (covered.includes(day)) (days[p] ??= {})[day] = v;
    const all = [...new Set([...(old?.covered ?? []), ...covered])].sort();
    if (!all.length) continue;
    const f = weekFile(home, w);
    const body = {
      week: w, made: now.toISOString(), covered: all, partial: all.length < 7, unfinished: addDays(mondayOf(w), 7) > now, heuristic: HEURISTIC,
      projects: Object.fromEntries(Object.entries(days).map(([p, ds]) => [p, { ...summary(fromDays(ds)), days: ds }])),
    };
    writeFileSync(`${f}.tmp`, `${JSON.stringify(body, null, 1)}\n`, { mode: 0o600 });
    renameSync(`${f}.tmp`, f);
    files.push(f);
  }
  return files;
}

/** The weeks from `since`'s week to `now`'s week, oldest first. */
export function weeksBetween(since, now) {
  const out = [];
  for (let d = weekStart(since); d <= now; d = addDays(d, 7)) out.push(isoWeek(d));
  return out;
}

export function parseArgs(argv) {
  const o = { weeks: 4, project: null, save: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--save') o.save = true;
    else if (a === '--json') o.json = true;
    else if (a === '--weeks' && /^\d{1,3}$/.test(String(argv[i + 1] ?? '')) && Number(argv[i + 1]) >= 1) { o.weeks = Number(argv[i + 1]); i += 1; } else if (a === '--project' && argv[i + 1] && !String(argv[i + 1]).startsWith('--')) { o.project = argv[i + 1]; i += 1; } else throw new Error(`unknown or incomplete argument ${JSON.stringify(String(a).slice(0, 40))}\nusage: touches.mjs [--weeks 4] [--project <folder>] [--save] [--json]`);
  }
  return o;
}

export async function run({ argv = [], home = homedir(), now = new Date(), read, print = console.log, warn = console.error } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { warn(`touches: ${e.message}`); return 2; }
  const since = addDays(weekStart(now), -7 * (o.weeks - 1));
  const r = await countTouches({ home, since, ...(read ? { read } : {}) });
  const weeks = weeksBetween(since, now);
  if (o.save) for (const f of saveWeeks(home, r.weeks, { now, since })) warn(`touches: saved ${f}`);
  let project = null;
  if (o.project) { try { project = realpathSync(o.project); } catch { project = o.project; } project = projectOf(project); }
  const rows = [];
  for (const w of weeks) {
    for (const [p, c] of Object.entries(r.weeks[w] ?? {})) {
      if (project && p !== project) continue;
      rows.push({ week: w, project: p, unfinished: addDays(mondayOf(w), 7) > now, ...summary(c) });
    }
  }
  if (o.json) { print(JSON.stringify({ weeks, rows, notes: r.notes, heuristic: HEURISTIC }, null, 1)); return r.partial ? 1 : 0; }
  print(`Owner touches, ${weeks[0]} to ${weeks[weeks.length - 1]} (counts only; no message text is read out)`);
  print('');
  print('week      project                         messages  pastes  tabs/day (mean, most)  outside the front door*');
  for (const x of rows.sort((a, b) => a.week.localeCompare(b.week) || b.messages - a.messages)) {
    print(`${x.week}${x.unfinished ? '*' : ' '} ${basename(x.project).padEnd(30).slice(0, 30)}  ${String(x.messages).padStart(8)}  ${String(x.pastes).padStart(6)}  ${`${x.tabsPerDayMean}, ${x.tabsPerDayMost}`.padStart(21)}  ${String(x.outside).padStart(5)}`);
  }
  if (!rows.length) print('(no owner messages in these weeks)');
  print('');
  print(`* ${HEURISTIC}. A week marked * after its name is not over yet.`);
  for (const n of r.notes) print(`- ${n}`);
  return r.partial ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`touches: ${e?.message ?? e}`); process.exitCode = 2; });
}
