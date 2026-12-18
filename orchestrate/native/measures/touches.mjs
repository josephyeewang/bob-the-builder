#!/usr/bin/env node
// Touch count (roadmap row R-LS-1): how often the owner has to step in, per project and ISO week, counted from the
// owner's own local chat records. It reads ONLY the fields it needs (who sent a turn, when, in which tab and folder,
// whether its text is a paste, and for One Door (below) the text's fingerprints, its phrases and whether it is a
// command, all in memory); it never prints, saves or sends any message text, only counts.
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
//   One Door (objective O7; the target is 0 of each in a week; ONE_DOOR_HOW says how each is counted):
//   relays          pastes between tabs: owner messages (typed or pasted) repeating a block another tab's AI wrote in
//                   the RELAY_DAYS before, in any project. To match, the AI's text is read too (Claude Code "assistant"
//                   text blocks, Codex "output_text"), from RELAY_DAYS before the window; only fingerprints (hashes)
//                   of it are kept, in memory, never the text.
//   pasteAsks       owner messages asking what to paste, run or type, or which tab (PASTE_ASKS, a fixed list).
//   commands        owner messages in an AI tab that are a shell command: a "!" line, or one bare command line
//                   (SHELL_COMMANDS). Commands pasted into a Terminal window leave no record here and can't be seen.
//   runAsks         the visible proxy for those: AI messages asking the owner to run something (RUN_ASKS: paste into
//                   Terminal, a new Terminal window, a "! <cmd>" line), counted under the tab's project.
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

// ---------- One Door (objective O7): pastes between tabs, "what do I paste?", commands typed ----------

/** How far back a paste between tabs looks for the AI text it copies. */
export const RELAY_DAYS = 7;
/** Fingerprints: hashes of RELAY_K letters and digits in a row, the smallest of each RELAY_W in a row kept (winnowing). */
export const RELAY_K = 24;
export const RELAY_W = 24;
/** A copied block: this many letters and digits in a row matched (about 200 characters of text) … */
export const RELAY_MIN_CHARS = 120;
/** … or this many whole lines (each with LINE_MIN letters or digits) from one other tab. */
export const RELAY_MIN_LINES = 3;
const LINE_MIN = 8;
/** At most this many tabs are kept for one fingerprint; text shown in more tabs than that is boilerplate. */
const SAID_TABS = 6;

/** The owner asking what to paste, run or type, or which tab: phrases matched in the owner's own words (pasted blocks
 * left out), lower case, punctuation and apostrophes taken out, as whole words. The one list; the page names it. */
export const PASTE_ASKS = Object.freeze([
  'what do i paste', 'what should i paste', 'what do i need to paste', 'where do i paste', 'where should i paste', 'what am i pasting', 'what am i supposed to paste', 'what to paste', 'where to paste',
  'what do i copy', 'what should i copy', 'where do i copy',
  'what do i run', 'what should i run', 'what do i need to run', 'where do i run', 'where should i run', 'what am i supposed to run', 'tell me what to run',
  'what do i type', 'what should i type', 'where do i type', 'where should i type', 'what am i supposed to type', 'tell me what to type',
  'what do i do in the other tab', 'what do i say in the other tab', 'what do i tell the other tab', 'what do i say to the other tab',
  'which tab do i', 'which tab should i', 'which window do i', 'which terminal do i',
]);

/** First words that make a one-line message a shell command. STRICT ones count alone ("git status"); the rest need a
 * shell sign in the line (a flag, a path, a pipe, a redirect, an "=" or "$"). */
export const SHELL_COMMANDS = Object.freeze({
  strict: ['git', 'gh', 'gcloud', 'npm', 'npx', 'node', 'python', 'python3', 'pip', 'pip3', 'brew', 'cd', 'ls', 'pwd', 'launchctl', 'vercel', 'supabase', 'tailscale', 'pnpm', 'yarn', 'bun', 'jq', 'shellcheck', 'pmset', 'caffeinate', 'killall', 'pkill'],
  withSign: ['cat', 'rm', 'cp', 'mv', 'mkdir', 'chmod', 'chown', 'sudo', 'curl', 'defaults', 'grep', 'find', 'tail', 'head', 'touch', 'ln', 'export', 'source', 'bash', 'sh', 'zsh', 'open', 'echo', 'claude', 'codex', 'which', 'docker', 'ssh', 'scp', 'rsync', 'xattr', 'osascript', 'tmux', 'code', 'ps', 'kill', 'deno'],
});
const STRICT = new Set(SHELL_COMMANDS.strict);
const WITH_SIGN = new Set(SHELL_COMMANDS.withSign);
// Ordinary English words: a line holding one is a sentence about a command, not a command.
const ENGLISH = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'it', 'this', 'that', 'please', 'why', 'what', 'how', 'my', 'you', 'i', 'to', 'of', 'and', 'for', 'in', 'on', 'not', 'did', 'does', 'do', 'should', 'can', 'still', 'again', 'now']);
const SHELL_SIGN = /(^|\s)--?[A-Za-z]|[/~|<>=$`;&]|\s\.\.?(\s|$)/;
const PASTE_TAG = /<\/?(pasted_content|bash-input|command-[a-z]+)\b[^>]*>/g;

/** Text as the fingerprints see it: lower case, letters and digits only, so line wraps, markdown and a terminal's
 * indentation do not change it. */
export const normalise = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const words = (text) => ` ${String(text ?? '').toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** Whether the owner's own words (pasted blocks left out) ask what to paste, run or type, or which tab. */
export function asksWhatToPaste(text) {
  // Only a question counts: the sentence holding the phrase ends in "?" or starts with a question word, so "I'll paste
  // what Terminal printed" or "let me know what to run when you are back" is not an ask.
  const own = String(text ?? '').replace(PASTE, ' ');
  for (const m of own.matchAll(/[^.!?\n]+([.!?]|\n|$)/g)) {
    const w = words(m[0]);
    if (!PASTE_ASKS.some((p) => w.includes(` ${p} `))) continue;
    if (m[1] === '?' || QUESTION_START.test(w)) return true;
  }
  return false;
}
const QUESTION_START = /^ (?:(?:ok|okay|so|and|but|then|um|hmm|wait) )*(?:what|where|which|how|should)\b/;

/** Whether the owner's message is a shell command: a Claude Code "!" line (<bash-input>), a line starting with "!", or
 * one bare command line. */
export function typedCommand(text) {
  const t = String(text ?? '');
  if (/^\s*<bash-input>/.test(t)) return true;
  const own = t.replace(PASTE, ' ').trim();
  if (!own) return false;
  if (own.startsWith('!') && own.length > 1 && !/^!\s*$/.test(own)) return true;
  if (own.includes('\n') || own.length > 400 || own.endsWith('?')) return false;
  const line = own.replace(/^\$\s+/, '');
  const tokens = line.split(/\s+/);
  const first = tokens[0];
  if (line.replace(/(["']).*?\1/g, ' ').split(/\s+/).some((x) => ENGLISH.has(x.toLowerCase()))) return false; // quoted text (a commit message) left out
  if (/^(\.{1,2}|~)?\/[\w.-]/.test(first)) return true;
  if (STRICT.has(first)) return true;
  return WITH_SIGN.has(first) && SHELL_SIGN.test(line.slice(first.length));
}

/**
 * An AI message asking the owner to run something himself: patterns matched on its words (lower case, punctuation and
 * apostrophes taken out), and a "! <cmd>" instruction in its raw text. The one list; the page names it. A message counts
 * once however many it holds.
 */
export const RUN_ASKS = Object.freeze([
  /\bpaste\b(?: \S+){0,8} (?:in|into) (?:a |the |your )?(?:new )?terminal\b/,
  /\b(?:in|open) (?:a |the )?new terminal (?:window|tab)\b/,
  /\bopen (?:the )?terminal(?: app)? and (?:paste|run|type)\b/,
  /\b(?:run|type|paste) (?:this|these|it|the following)(?: \S+){0,4} in (?:the )?terminal(?: app)?\b/,
  /\bin the claude code prompt\b/,
]);
/**
 * A "! <cmd>" the owner is told to type in an AI tab (BANG_ASK). Code such as `!seen.has(id)` or `if (!x)` is not one:
 * - a line of its own (in a fenced block or not) that starts "! " and then a known shell command (SHELL_COMMANDS);
 * - or "! <cmd>" in backticks, the command a known shell command, with "Claude Code prompt" or the word "type" within
 *   BANG_NEAR characters of it.
 */
const BANG_LINE = /^[ \t]*![ \t]+([A-Za-z][\w.-]*)/gm;
const BANG_INLINE = /`![ \t]?([A-Za-z][\w.-]*)[^`\n]*`/g;
const BANG_NEAR = 160;
const BANG_SAYS = /claude code prompt|\btype\b/i;
const isShell = (w) => STRICT.has(w) || WITH_SIGN.has(w);
export function bangAsk(text) {
  const t = String(text ?? '');
  for (const m of t.matchAll(BANG_LINE)) if (isShell(m[1])) return true;
  for (const m of t.matchAll(BANG_INLINE)) {
    if (!isShell(m[1])) continue;
    if (BANG_SAYS.test(t.slice(Math.max(0, m.index - BANG_NEAR), m.index + m[0].length + BANG_NEAR))) return true;
  }
  return false;
}

/** Whether an AI message asks the owner to run something himself (RUN_ASKS, bangAsk). */
export function asksOwnerToRun(text) {
  const t = String(text ?? '');
  if (bangAsk(t)) return true;
  const w = words(t);
  return RUN_ASKS.some((r) => r.test(w));
}

// Two rolling hashes, joined into one number below 2^53: a collision needs both to collide.
const P1 = 2147483647;
const P2 = 1000000007;
const B1 = 131;
const B2 = 137;
const LOW = 4194304; // 2^22

function kgrams(s, k) {
  const n = s.length - k + 1;
  if (n <= 0) return [];
  let p1 = 1;
  let p2 = 1;
  for (let i = 0; i < k - 1; i += 1) { p1 = (p1 * B1) % P1; p2 = (p2 * B2) % P2; }
  let h1 = 0;
  let h2 = 0;
  for (let i = 0; i < k; i += 1) { const c = s.charCodeAt(i); h1 = (h1 * B1 + c) % P1; h2 = (h2 * B2 + c) % P2; }
  const out = new Array(n);
  out[0] = h1 * LOW + (h2 % LOW);
  for (let i = 1; i < n; i += 1) {
    const o = s.charCodeAt(i - 1);
    const c = s.charCodeAt(i + k - 1);
    h1 = ((((h1 - ((o * p1) % P1) + P1) % P1) * B1) + c) % P1;
    h2 = ((((h2 - ((o * p2) % P2) + P2) % P2) * B2) + c) % P2;
    out[i] = h1 * LOW + (h2 % LOW);
  }
  return out;
}

/**
 * Winnowed fingerprints of normalised text: [[hash, position]], the smallest k-gram hash of every w in a row (the
 * rightmost on a tie), each kept once. Any run of at least k + w − 1 letters and digits two texts share gives both the
 * same fingerprint, and a longer run gives one at least every w positions.
 */
export function fingerprints(norm, k = RELAY_K, w = RELAY_W) {
  const h = kgrams(norm, k);
  const out = [];
  if (!h.length) return out;
  if (h.length < w) { let m = 0; for (let i = 1; i < h.length; i += 1) if (h[i] <= h[m]) m = i; out.push([h[m], m]); return out; }
  const dq = [];
  let last = -1;
  for (let i = 0; i < h.length; i += 1) {
    while (dq.length && h[dq[dq.length - 1]] >= h[i]) dq.pop();
    dq.push(i);
    if (dq[0] <= i - w) dq.shift();
    if (i >= w - 1 && dq[0] !== last) { last = dq[0]; out.push([h[last], last]); }
  }
  return out;
}

/** The hashes of a text's lines that hold at least LINE_MIN letters or digits, each once. */
export function lineHashes(text) {
  const out = new Set();
  for (const l of String(text ?? '').split('\n')) {
    const n = normalise(l);
    if (n.length < LINE_MIN) continue;
    out.add(kgrams(n, n.length)[0]);
  }
  return [...out];
}

/** What a text's paste check needs: its fingerprints and line hashes. The text itself is not kept. */
export const pieces = (text) => { const t = String(text ?? '').replace(PASTE_TAG, '\n'); return { fp: fingerprints(normalise(t)), lines: lineHashes(t) }; };

function put(map, h, s, at) {
  const e = map.get(h);
  if (!e) { map.set(h, [s, at, at]); return; }
  for (let i = 0; i < e.length; i += 3) if (e[i] === s) { if (at < e[i + 1]) e[i + 1] = at; if (at > e[i + 2]) e[i + 2] = at; return; }
  if (e.length < 3 * SAID_TABS) e.push(s, at, at);
}

/**
 * What the AI wrote, as fingerprints and line hashes, with the tab and the first and last time each was written.
 * relayed() says whether an owner message repeats a block another tab wrote in the RELAY_DAYS before it.
 */
export class SaidIndex {
  constructor() { this.grams = new Map(); this.lines = new Map(); this.ids = new Map(); }
  #id(session) { if (!this.ids.has(session)) this.ids.set(session, this.ids.size); return this.ids.get(session); }
  /** One AI message: { session, at (ms), fp, lines } (from pieces()). */
  add({ session, at, fp, lines }) {
    const s = this.#id(String(session));
    for (const [h] of fp) put(this.grams, h, s, at);
    for (const h of lines) put(this.lines, h, s, at);
  }
  /** The other tabs that wrote a hash in the RELAY_DAYS before `at`. */
  #from(e, s, at) {
    const out = [];
    if (!e) return out;
    const back = at - RELAY_DAYS * 86_400_000;
    for (let i = 0; i < e.length; i += 3) if (e[i] !== s && e[i + 1] < at && e[i + 2] >= back) out.push(e[i]);
    return out;
  }
  /** Whether an owner message ({ fp, lines } from pieces()) in tab `session` at `at` (ms) is a paste between tabs. */
  relayed(session, at, { fp, lines }) {
    const s = this.ids.has(String(session)) ? this.ids.get(String(session)) : -1;
    // One unbroken run: matched fingerprints in a row, each starting where the one before still covers (k letters on),
    // with no unmatched fingerprint between. The run covers from its first fingerprint to the last one's end.
    let start = -1;
    let end = -1;
    for (const [h, p] of [...fp].sort((a, b) => a[1] - b[1])) {
      if (!this.#from(this.grams.get(h), s, at).length) { start = -1; continue; }
      if (start < 0 || p > end) start = p;
      end = p + RELAY_K;
      if (end - start >= RELAY_MIN_CHARS) return true;
    }
    const per = new Map();
    for (const h of lines) for (const o of new Set(this.#from(this.lines.get(h), s, at))) { const n = (per.get(o) ?? 0) + 1; if (n >= RELAY_MIN_LINES) return true; per.set(o, n); }
    return false;
  }
}

/**
 * The scorecard's One Door section (objective O7), from its touches: { weeks: [{ week, partial, unfinished, missing,
 * relays, pasteAsks, commands, runAsks, doorMissing }], total, coverage } (null when the chat records could not be read).
 * → [line]
 */
export function oneDoorLines(touches, unit = 'month') {
  const out = ['## One Door: nothing to relay (objective O7)', ''];
  if (!touches) return [...out, 'Not counted: the chat records could not be read (see "What was read").', ''];
  const t = touches.total;
  const gaps = [...(touches.coverage?.missing ?? []), ...(t.doorMissing ?? [])].sort();
  out.push(`Target: 0 of each in a week. This ${unit}: **${t.relays}** paste${t.relays === 1 ? '' : 's'} between tabs, asked "what do I paste?" **${t.pasteAsks}** time${t.pasteAsks === 1 ? '' : 's'}, **${t.commands}** command${t.commands === 1 ? '' : 's'} typed in an AI tab; AI tabs asked the owner to run something **${t.runAsks}** time${t.runAsks === 1 ? '' : 's'}.`);
  if (gaps.length) out.push(`**Not counted on ${gaps.length} day${gaps.length === 1 ? '' : 's'}:** ${gaps.join(', ')}${t.doorMissing?.length ? ` (${t.doorMissing.length} saved before these counts existed)` : ''}${touches.coverage?.missing?.length ? ` (${touches.coverage.missing.length} with no record left)` : ''}; the numbers are low by whatever happened then.`);
  out.push('', '| Week | Pastes between tabs | Asked "what do I paste?" | Commands typed in an AI tab | AI asked the owner to run something |', '|---|---|---|---|---|');
  for (const w of touches.weeks) {
    const not = (w.missing ?? 0) + (w.doorMissing?.length ?? 0);
    out.push(`| ${w.week}${w.unfinished ? ' (not over)' : w.partial ? ' (part)' : ''}${not ? ` (${not} day${not === 1 ? '' : 's'} not counted)` : ''} | ${w.relays} | ${w.pasteAsks} | ${w.commands} | ${w.runAsks} |`);
  }
  out.push('', `- **Pastes between tabs.** How it is counted: ${ONE_DOOR_HOW.relays}.`);
  out.push(`- **Asked "what do I paste?".** How it is counted: ${ONE_DOOR_HOW.pasteAsks}.`);
  out.push(`- **Commands typed in an AI tab.** How it is counted: ${ONE_DOOR_HOW.commands}.`);
  out.push(`- **AI asked the owner to run something.** How it is counted: ${ONE_DOOR_HOW.runAsks}.`);
  out.push('', `Counted for this project's tabs, as the touches above; a paste counts here when the owner pasted into this project, wherever the block came from. Only counts are read out; no message text.`, '');
  return out;
}

/** How each One Door count is counted, for the page and the command. */
export const ONE_DOOR_HOW = {
  relays: `an owner message, typed or pasted, counts once when it repeats a block that another tab's AI wrote in the ${RELAY_DAYS} days before it, in any project: about 200 characters in a row (one unbroken run of matched text covering ${RELAY_MIN_CHARS} or more letters and digits; it is found by fingerprints, so a run that long is usually caught and one of about ${RELAY_MIN_CHARS + RELAY_W * 2} always is; spacing, punctuation, markdown and line breaks are ignored, so a copy out of a terminal still matches), or ${RELAY_MIN_LINES} or more whole lines from one other tab. It is matched on fingerprints (hashes) of the text made in memory; no text is kept. A tab's own earlier text does not count. It cannot see where the owner copied from, only that another tab wrote the block first, so a block copied from a file another tab had also shown counts too. Text shown in more than ${SAID_TABS} tabs is matched against the first ${SAID_TABS} only`,
  pasteAsks: `an owner message whose own words (pasted blocks left out) hold one of a fixed list of phrases (PASTE_ASKS in touches.mjs, ${PASTE_ASKS.length} phrases), such as "what do I paste", "what should I run", "where do I type" or "which tab do I", in a question: the sentence ends in "?" or starts with what, where, which, how or should. Other wording is missed`,
  commands: 'an owner message in a Claude Code or Codex tab that is a shell command: a "!" line in Claude Code, a message starting with "!", or one bare command line (its first word a known shell command such as git, npm or cd, and no ordinary English word such as "the" or "is"). Commands typed or pasted into a Terminal window leave no record that can be read here, so they are NOT counted: a 0 here does not mean the owner ran no command. The next line is the visible proxy for them',
  runAsks: `an AI message (Claude Code or Codex, in the project's tabs) that asks the owner to run something himself, counted once per message: a fixed list of patterns (RUN_ASKS in touches.mjs, ${RUN_ASKS.length} patterns) such as "paste … into Terminal", "in a new Terminal window", "open Terminal and paste" or "in the Claude Code prompt", or a "! <cmd>" for the Claude Code prompt (bangAsk: a line of its own starting "! " and a known shell command, or one in backticks with "Claude Code prompt" or "type" nearby; code such as "!seen.has(id)" does not count). Headless runs (entrypoint sdk) are left out. Other wording is missed, and a message that only quotes such words counts too. The target is 0: Bob runs commands itself`,
};

/**
 * One Claude Code record → null (not the owner's) or { id, session, at, project, typed, pastes, asks, command, match }:
 * asks and command are the One Door tests; match is the message's fingerprints for the paste check (pieces()), dropped
 * once countTouches has checked it.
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
  return { id: o.uuid ? String(o.uuid) : null, session: String(o.sessionId ?? ''), at, project: projectOf(o.cwd), typed, pastes, asks: asksWhatToPaste(text), command: typedCommand(text), match: pieces(text) };
}

/** One Claude Code record → null, or the AI's own text in it as { id, session, at (ms), fp, lines } (pieces()). Reads
 * only: type, isSidechain, entrypoint, uuid, sessionId, timestamp, cwd and the text blocks of message.content. A
 * headless run (entrypoint "sdk…", an orchestrated helper; usage.mjs reads it the same way) is no tab the owner reads. */
export function aiSaid(o) {
  if (!o || o.type !== 'assistant' || o.isSidechain === true) return null;
  if (String(o.entrypoint ?? '').startsWith('sdk')) return null;
  const c = o.message?.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => String(x.text ?? '')).join('\n') : '';
  const at = pastTime(o.timestamp, Date.now()) ?? NaN;
  if (!text.trim() || !Number.isFinite(at)) return null;
  return { id: o.uuid ? String(o.uuid) : null, session: String(o.sessionId ?? ''), at, project: projectOf(o.cwd), runAsk: asksOwnerToRun(text), ...pieces(text) };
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
 * changed since `since` are not opened. The AI's own text is read too, from RELAY_DAYS before `since` (so files changed
 * since then are opened), as fingerprints only, each record once in the same way, for the paste-between-tabs check.
 * → { turns, said, files, unreadable, unreadableFiles, copies }
 */
export async function readClaude({ home, since }) {
  const root = join(home, '.claude', 'projects');
  let files = 0;
  let unreadable = 0;
  const unreadableFiles = [];
  const back = addDays(since, -RELAY_DAYS).getTime();
  let dirs = [];
  try { dirs = readdirSync(root); } catch { return { turns: [], said: [], files, unreadable, unreadableFiles, copies: 0, missing: true }; }
  const read = [];
  for (const d of dirs) {
    let names = [];
    try { names = readdirSync(join(root, d)).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
    for (const n of names) {
      const f = join(root, d, n);
      let st;
      try { st = statSync(f); if (st.mtimeMs < back) continue; } catch { continue; }
      files += 1;
      const one = { name: `${d}/${n}`, born: st.birthtimeMs > 0 ? st.birthtimeMs : Infinity, mtime: st.mtimeMs, first: Infinity, turns: [], said: [] };
      try {
        await eachLine(f, (line) => {
          if (one.first === Infinity && line.includes('"timestamp"')) {
            try { const ts = pastTime(JSON.parse(line)?.timestamp, Date.now()); if (ts !== null) one.first = ts; } catch { /* not a record */ }
          }
          const ai = line.includes('"assistant"');
          if (!ai && !line.includes('"user"')) return;
          let o;
          try { o = JSON.parse(line); } catch { return; }
          if (ai && o?.type === 'assistant') {
            const a = aiSaid(o);
            if (a && a.at >= back) one.said.push({ ...a, session: a.session || n.slice(0, -'.jsonl'.length) });
            return;
          }
          const t = ownerTurn(o);
          if (t && t.at >= since) one.turns.push({ ...t, session: t.session || n.slice(0, -'.jsonl'.length), source: 'claude' });
        });
      } catch { unreadable += 1; unreadableFiles.push(`${d}/${n}`); }
      read.push(one);
    }
  }
  read.sort((x, y) => x.born - y.born || x.first - y.first || x.mtime - y.mtime || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  const turns = [];
  const said = [];
  const seen = new Set();
  const seenSaid = new Set();
  let copies = 0;
  for (const one of read) {
    for (const t of one.turns) {
      if (t.id) { if (seen.has(t.id)) { copies += 1; continue; } seen.add(t.id); }
      turns.push(t);
    }
    for (const a of one.said) {
      if (a.id) { if (seenSaid.has(a.id)) continue; seenSaid.add(a.id); }
      said.push(a);
    }
  }
  return { turns, said, files, unreadable, unreadableFiles, copies, missing: false };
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

/**
 * The Codex AI's own text from `since` on, as fingerprints only: each session file changed since then, its
 * "response_item" assistant messages ("output_text" parts). → { said, unreadableFiles }
 */
export async function codexSaid(home, since) {
  const said = [];
  const unreadableFiles = [];
  const files = [];
  const root = join(home, '.codex', 'sessions');
  const walk = (d, depth) => {
    let names = [];
    try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const p = join(d, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) { try { if (statSync(p).mtimeMs >= since.getTime()) files.push(p); } catch { /* gone */ } }
    }
  };
  walk(root, 0);
  for (const p of files) {
    let session = null;
    let cwd = '';
    try {
      await eachLine(p, (line) => {
        if (session === null) { session = ''; try { const o = JSON.parse(line); if (o?.type === 'session_meta') { session = String(o.payload?.id ?? o.payload?.session_id ?? ''); cwd = String(o.payload?.cwd ?? ''); } } catch { /* not a session record */ } return; }
        if (!line.includes('"assistant"')) return;
        let o;
        try { o = JSON.parse(line); } catch { return; }
        const m = o?.payload;
        if (o?.type !== 'response_item' || m?.type !== 'message' || m.role !== 'assistant' || !Array.isArray(m.content)) return;
        const text = m.content.filter((x) => x?.type === 'output_text').map((x) => String(x.text ?? '')).join('\n');
        const at = pastTime(o.timestamp, Date.now()) ?? NaN;
        if (!text.trim() || !Number.isFinite(at) || at < since.getTime()) return;
        said.push({ session: `codex:${session || basename(p)}`, at, project: cwd ? projectOf(cwd) : CODEX_UNKNOWN, runAsk: asksOwnerToRun(text), ...pieces(text) });
      });
    } catch { unreadableFiles.push(p.slice(root.length + 1)); }
  }
  return { said, unreadableFiles };
}

/** Codex messages from `since` on, and the Codex AI's text from RELAY_DAYS before. → { turns, said, missing } */
export async function readCodex({ home, since }) {
  const file = join(home, '.codex', 'history.jsonl');
  if (!existsSync(file)) return { turns: [], said: [], missing: true };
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
      turns.push({ source: 'codex', session: `codex:${o.session_id}`, at, project: cwd ? projectOf(cwd) : CODEX_UNKNOWN, typed, pastes, asks: asksWhatToPaste(o.text), command: typedCommand(o.text), match: pieces(o.text) });
    });
  } catch { return { turns, said: [], missing: false, unreadable: true }; }
  const s = await codexSaid(home, addDays(since, -RELAY_DAYS));
  return { turns, said: s.said, unreadableFiles: s.unreadableFiles, missing: false };
}

const ZERO_DAY = () => ({ tabs: 0, messages: 0, outside: 0, pastes: 0, pasteOnly: 0, relays: 0, pasteAsks: 0, commands: 0, runAsks: 0 });
/** The One Door counts of a day. A day saved before they existed lacks them: it is named, never read as 0. */
export const DOOR_KEYS = ['relays', 'pasteAsks', 'commands', 'runAsks'];

/** A week-project cell's totals from its days. doorMissing: the days that lack the One Door counts. */
export function fromDays(days) {
  const c = { messages: 0, pastes: 0, pasteOnly: 0, outside: 0, relays: 0, pasteAsks: 0, commands: 0, runAsks: 0, doorMissing: [], days };
  for (const [day, d] of Object.entries(days)) {
    c.messages += d.messages; c.pastes += d.pastes; c.pasteOnly += d.pasteOnly; c.outside += d.outside;
    if (DOOR_KEYS.some((k) => !Number.isFinite(d[k]))) { c.doorMissing.push(day); continue; }
    for (const k of DOOR_KEYS) c[k] += d[k];
  }
  c.doorMissing.sort();
  return c;
}

/**
 * Turns → { [week]: { [project]: { messages, pastes, pasteOnly, outside, days: { [day]: { tabs, messages, outside,
 * pastes, pasteOnly } } } } }
 * A turn with words of its own is a message (and its pastes count too); a turn of pastes only adds to pastes and
 * pasteOnly. Tabs and the front door are judged on messages.
 */
export function weekly(turns, asked = []) {
  const bySession = new Map(); // project|day → Map session → messages
  const days = {}; // week → project → day → counts
  for (const a of asked) {
    const at = new Date(a.at);
    const w = isoWeek(at);
    days[w] ??= {};
    ((days[w][a.project] ??= {})[localDay(at)] ??= ZERO_DAY()).runAsks += 1;
  }
  for (const t of turns) {
    const day = localDay(t.at);
    const w = isoWeek(t.at);
    days[w] ??= {};
    const d = ((days[w][t.project] ??= {})[day] ??= ZERO_DAY());
    d.pastes += t.pastes;
    if (t.relay) d.relays += 1;
    if (t.asks) d.pasteAsks += 1;
    if (t.command) d.commands += 1;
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
    relays: c?.relays ?? 0, pasteAsks: c?.pasteAsks ?? 0, commands: c?.commands ?? 0, runAsks: c?.runAsks ?? 0, doorMissing: c?.doorMissing ?? [],
    tabsPerDayMean: tabs.length ? Math.round((10 * tabs.reduce((a, b) => a + b, 0)) / tabs.length) / 10 : 0,
    tabsPerDayMost: tabs.length ? Math.max(...tabs) : 0,
  };
}

/** Counts every project from `since` on. → { weeks, turns (counts, times, tabs and folders only), notes, since, partial } */
export async function countTouches({ home = homedir(), since, read = { claude: readClaude, codex: readCodex } } = {}) {
  const notes = [];
  const c = await read.claude({ home, since });
  notes.push(c.missing ? 'Claude Code records: none (~/.claude/projects is missing)' : `Claude Code records: ${c.files} file${c.files === 1 ? '' : 's'} changed since ${localDay(addDays(since, -RELAY_DAYS))} read (from ${RELAY_DAYS} days early, for the paste check), ${c.turns.length} owner turn${c.turns.length === 1 ? '' : 's'} from ${localDay(since)}${c.copies ? ` (${c.copies} copied into a resumed or forked session counted once)` : ''}${c.unreadable ? `, ${c.unreadable} could not be read` : ''}`);
  const x = await read.codex({ home, since });
  notes.push(x.missing ? 'Codex records: none (~/.codex/history.jsonl is missing)' : `Codex records: ${x.turns.length} owner message${x.turns.length === 1 ? '' : 's'}${x.unreadable ? ' (read in part)' : ''}`);
  const turns = [...c.turns, ...x.turns];
  // Pastes between tabs: every owner message against what the AI wrote in every tab and project (fingerprints only).
  const index = new SaidIndex();
  const said = [...(c.said ?? []), ...(x.said ?? [])];
  for (const a of said) index.add(a);
  for (const t of turns) {
    if (t.match) t.relay = index.relayed(t.session, t.at.getTime(), t.match);
    delete t.match;
  }
  notes.push(`AI text checked for pastes between tabs: ${said.length} message${said.length === 1 ? '' : 's'} from ${localDay(addDays(since, -RELAY_DAYS))} on (fingerprints only, no text kept)`);
  const bad = [...(c.unreadableFiles ?? []), ...(x.unreadableFiles ?? []).map((f) => `Codex ${f}`)];
  if (bad.length) notes.push(`could not be read, so their messages are not counted: ${bad.join(', ')}`);
  // Asks to run something: AI messages in the window (not the look-back) whose text asks the owner to run a command.
  const asked = said.filter((a) => a.runAsk && a.at >= since.getTime()).map((a) => ({ at: a.at, project: a.project ?? CODEX_UNKNOWN }));
  notes.push(`AI messages asking the owner to run something: ${asked.length} from ${localDay(since)} on`);
  return { weeks: weekly(turns, asked), turns, asked, notes, since, partial: Boolean(c.unreadable || x.unreadable || bad.length) };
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
  print('week      project                         messages  pastes  tabs/day (mean, most)  outside the front door*  | One Door: pastes between tabs  "what do I paste?"  commands typed in an AI tab  AI asked to run');
  for (const x of rows.sort((a, b) => a.week.localeCompare(b.week) || b.messages - a.messages)) {
    print(`${x.week}${x.unfinished ? '*' : ' '} ${basename(x.project).padEnd(30).slice(0, 30)}  ${String(x.messages).padStart(8)}  ${String(x.pastes).padStart(6)}  ${`${x.tabsPerDayMean}, ${x.tabsPerDayMost}`.padStart(21)}  ${String(x.outside).padStart(23)}  | ${String(x.relays).padStart(29)}  ${String(x.pasteAsks).padStart(18)}  ${String(x.commands).padStart(26)}  ${String(x.runAsks).padStart(15)}`);
  }
  if (!rows.length) print('(no owner messages in these weeks)');
  print('');
  print(`* ${HEURISTIC}. A week marked * after its name is not over yet.`);
  print(`One Door (target 0 of each a week). Pastes between tabs: ${ONE_DOOR_HOW.relays}. "What do I paste?": ${ONE_DOOR_HOW.pasteAsks}. Commands typed in an AI tab: ${ONE_DOOR_HOW.commands}. AI asked the owner to run something: ${ONE_DOOR_HOW.runAsks}.`);
  for (const n of r.notes) print(`- ${n}`);
  return r.partial ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`touches: ${e?.message ?? e}`); process.exitCode = 2; });
}
