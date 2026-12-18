#!/usr/bin/env node
// The minimizer's measures (objective O11; design pillar P7.3 and P7.4): how big each model call's conversation was,
// which model and effort it ran on, which helpers ran past 300k tokens without compacting, and which runs' usage
// could not be read. Counted from the local Claude Code and Codex chat records, for the scorecard's window (a month
// with its ISO weeks, or one week). It measures; it does not pace or hold anything (usage limits pace nothing, D-050).
//
//   node orchestrate/native/measures/usage.mjs [--weeks 1] [--json]     (the scorecard shows the same numbers)
//
// It reads ONLY usage fields: token counts, model names, effort, timestamps, the folder a run ran in and what kind of
// run it was (the owner's tab or a helper; a helper's type, and whether its short task label says review, audit or
// verify, tested in memory and never kept or printed). It never prints, saves or sends any message text, nothing
// leaves this Mac, and it never reads .env, credentials or any file outside the two record folders.
//
// Sources:
//   Claude Code  ~/.claude/projects/<folder>/*.jsonl: one file per tab. A tab started headless (its entrypoint begins
//                "sdk", as `claude -p` runs are) is an orchestrated session and counts with the helpers; every other
//                tab is the owner's own. <folder>/<tab>/subagents/agent-*.jsonl are helpers, with agent-*.meta.json
//                beside each naming its type. One model call is one assistant reply (message.id; its content blocks
//                are separate records carrying the same usage); a reply copied into a resumed tab counts once.
//                Conversation size = input_tokens + cache_creation_input_tokens + cache_read_input_tokens. Replies
//                marked <synthetic> are made locally, not by a model, and are not calls. A compaction is a
//                compact_boundary record.
//   Codex        ~/.codex/sessions/**/*.jsonl: one file per session. Its first record says the kind: an interactive
//                session the owner started (source not "exec", thread_source "user") is the owner's tab; exec runs,
//                sub-agents and Codex's own approval reviewer are helpers. One call is one token_count event with
//                last_token_usage (a repeated event, same running total, counts once); conversation size =
//                last_token_usage.input_tokens (Codex's input already includes the cached part). The model and effort
//                are the latest turn_context's. A compaction is a "compacted" record.
//
// The measures, for each ISO week and the whole window:
//   Calls over 300k     the share of model calls whose conversation exceeded 300,000 tokens, overall, in the owner's
//                       own tabs, and in helpers and orchestrated sessions (target: under 10%).
//   Model and effort    the share of calls on each model and at each effort, compared with the model-per-job rule:
//                       correctness work (decided by the helper's type: a reviewer, auditor or verifier type, or a
//                       general-purpose helper such as bob-helper whose task label says review or audit; a writer,
//                       scout or lookup never is, whatever its label says) belongs on
//                       the main model (Claude: Opus or Fable; Codex: the model the owner's own Codex tabs used most);
//                       a scout belongs on Haiku and a writer on Sonnet; a page fetch or read-only search on Haiku or
//                       the main model (lookups are never correctness work); every other helper on the main model.
//   Workers past 300k   helper runs with a call over 300k, in two numbers: never compacted afterwards (the target's
//                       number: none), and compacted later in the run.
//   Unknown usage       a run whose usage can't be read counts as a failed attempt: a call with no readable token
//                       counts, or a helper run that started but recorded no readable call.
// Days the window covers that are older than Claude Code's 30-day record cleanup are named: they may be incomplete.
// Files that could not be read are named.

import { createReadStream, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { pastTime } from '../../shared/still-waiting.mjs';
import { addDays, localDay, percent } from './common.mjs';
import { isoWeek, liveHolds, mondayOf, projectOf, weekStart } from './touches.mjs';

/** A call whose conversation is bigger than this is a runaway call (design P7.4). */
export const BIG_CALL = 300_000;
/** The target: under this share of calls over BIG_CALL. */
export const BIG_SHARE_TARGET = 0.10;
/** Claude's main model (the model-per-job rule: Opus or Fable for anything that can be wrong in a way that matters). */
export const CLAUDE_MAIN = /opus|fable/i;
/** A helper TYPE that is correctness work by itself: a reviewer, an auditor or a verifier. */
export const CORRECTNESS = /review|audit|verif/i;
/** The general-purpose types: they do whatever their task is, so for them alone the task label decides (a review or an
 *  audit run). Any other type is decided by its type, never by words in its label, so a writer labelled "fix review
 *  findings" is a writer. */
export const GENERAL_TYPES = new Set(['bob-helper', 'general-purpose', 'fork', 'claude']);
/** A general-purpose helper's label that makes its run correctness work. */
export const CORRECTNESS_LABEL = /review|audit/i;
/** The model a helper type should run on, by the model-per-job rule; any type not listed belongs on the main model. The
 *  lookup types (a scout, a page fetcher, a read-only search) decide nothing, so they are never correctness work, and
 *  Haiku or the main model both fit a page fetch or a search. */
export const EXPECTED = Object.freeze({ scout: /haiku/i, writer: /sonnet/i, 'web-fetch': /haiku|opus|fable/i, Explore: /haiku|opus|fable/i });
export const LOOKUP_TYPES = new Set(['scout', 'web-fetch', 'Explore']);
const HIGH_EFFORT = new Set(['high', 'xhigh', 'max']);
export const NOT_RECORDED = '(not recorded)';

const num = (x) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);

/** Claude usage → conversation size, or null when the token counts can't be read. */
export function claudeSize(u) {
  const i = num(u?.input_tokens);
  if (i === null) return null;
  const w = u.cache_creation_input_tokens === undefined ? 0 : num(u.cache_creation_input_tokens);
  const r = u.cache_read_input_tokens === undefined ? 0 : num(u.cache_read_input_tokens);
  if (w === null || r === null) return null;
  return i + w + r;
}

async function eachLine(file, fn) {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) fn(line);
}

function newRun(name, source, kind) {
  return { name, source, kind, helperType: null, correctness: false, project: null, first: null, compactions: [], calls: [], unknownCalls: 0, started: false };
}

/**
 * Whether a helper is correctness work, decided by its type: a type named for review, audit or verify is; a writer,
 * scout or other lookup never is; a general-purpose type (GENERAL_TYPES) is when its task label says review or audit.
 * The label is tested here and never kept.
 */
export function isCorrectness(type, label) {
  const t = String(type ?? '');
  if (t in EXPECTED || LOOKUP_TYPES.has(t)) return false;
  if (CORRECTNESS.test(t)) return true;
  return GENERAL_TYPES.has(t) && CORRECTNESS_LABEL.test(String(label ?? ''));
}

const seenAt = (run, at) => { if (at !== null && (run.first === null || at < run.first)) run.first = at; };

/** One Claude Code file → a run. `meta` is the helper's meta ({ agentType, description }) or null for a tab. */
export async function readClaudeFile(file, { name, helper, meta, now, seen }) {
  const run = newRun(name, 'claude', helper ? 'helper' : 'owner');
  if (helper) {
    run.helperType = String(meta?.agentType ?? '(type not recorded)');
    run.correctness = isCorrectness(run.helperType, meta?.description);
  }
  const mine = new Set();
  let decided = helper;
  await eachLine(file, (line) => {
    const compact = line.includes('compact_boundary');
    if (!compact && !line.includes('"assistant"')) return;
    let o;
    try { o = JSON.parse(line); } catch { return; }
    const at = pastTime(o?.timestamp, +now);
    if (o?.type === 'system' && o.subtype === 'compact_boundary') { if (at !== null) run.compactions.push(at); return; }
    if (o?.type !== 'assistant') return;
    seenAt(run, at);
    run.started = true;
    if (!decided) { // a tab's kind, from its first reply: headless (sdk) or a sidechain is a helper
      decided = true;
      if (String(o.entrypoint ?? '').startsWith('sdk') || o.isSidechain === true) { run.kind = 'helper'; run.helperType = 'orchestrated session'; }
    }
    if (run.project === null && o.cwd) run.project = projectOf(o.cwd);
    const model = o.message?.model;
    if (model === '<synthetic>') return;
    const id = o.message?.id ?? o.requestId ?? o.uuid ?? null;
    if (id !== null) {
      if (mine.has(id)) return;
      mine.add(id);
      if (seen.has(id)) { run.copies = (run.copies ?? 0) + 1; return; }
      seen.add(id);
    }
    const size = claudeSize(o.message?.usage);
    if (size === null || at === null || typeof model !== 'string') { run.unknownCalls += 1; run.unknownAt ??= at; return; }
    run.calls.push({ at, size, model, effort: typeof o.effort === 'string' ? o.effort : NOT_RECORDED });
  });
  return run;
}

/**
 * Claude Code runs whose files changed since `since`: the owner's tabs (or headless sessions) and their helpers, files
 * read oldest first so a copied reply stays with the run it first appeared in. → { runs, files, unreadable: [name],
 * missing }
 */
export async function readClaudeUsage({ home, since, now = new Date() }) {
  const root = join(home, '.claude', 'projects');
  let dirs;
  try { dirs = readdirSync(root); } catch { return { runs: [], files: 0, unreadable: [], missing: true }; }
  const todo = [];
  const consider = (f, name, helper, metaFile) => {
    try { const st = statSync(f); if (st.mtimeMs >= since.getTime()) todo.push({ f, name, helper, metaFile, born: st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs }); } catch { /* gone */ }
  };
  for (const d of dirs) {
    let entries = [];
    try { entries = readdirSync(join(root, d), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.jsonl')) consider(join(root, d, e.name), `${d}/${e.name}`, false, null);
      else if (e.isDirectory()) {
        const sub = join(root, d, e.name, 'subagents');
        let names = [];
        try { names = readdirSync(sub); } catch { continue; }
        for (const n of names) if (n.endsWith('.jsonl')) consider(join(sub, n), `${d}/${e.name}/subagents/${n}`, true, join(sub, `${n.slice(0, -'.jsonl'.length)}.meta.json`));
      }
    }
  }
  todo.sort((a, b) => a.born - b.born || (a.name < b.name ? -1 : 1));
  const seen = new Set();
  const runs = [];
  const unreadable = [];
  for (const t of todo) {
    let meta = null;
    if (t.helper) { try { meta = JSON.parse(readFileSync(t.metaFile, 'utf8')); } catch { /* type not recorded */ } }
    try { runs.push(await readClaudeFile(t.f, { name: t.name, helper: t.helper, meta, now, seen })); } catch { unreadable.push(t.name); }
  }
  return { runs, files: todo.length, unreadable, missing: false };
}

/** A Codex session's kind from its first record: { kind, helperType, correctness }. */
export function codexKind(meta) {
  const p = meta?.payload ?? {};
  const owner = typeof p.source === 'string' && p.source !== 'exec' && p.thread_source === 'user';
  if (owner) return { kind: 'owner', helperType: null, correctness: false };
  const spawn = p.source?.subagent?.thread_spawn;
  const helperType = p.source === 'exec' ? 'orchestrated session' : spawn ? 'sub-agent' : p.thread_source ? String(p.thread_source) : 'helper';
  return { kind: 'helper', helperType: `Codex ${helperType}`, correctness: CORRECTNESS_LABEL.test(String(spawn?.agent_path ?? '')) };
}

/** One Codex session file → a run. */
export async function readCodexFile(file, { name, now }) {
  const run = newRun(name, 'codex', 'owner');
  let first = true;
  let model = null;
  let effort = NOT_RECORDED;
  let lastTotal = null;
  await eachLine(file, (line) => {
    if (first) {
      first = false;
      try {
        const m = JSON.parse(line);
        if (m?.type === 'session_meta') {
          Object.assign(run, codexKind(m));
          if (m.payload?.cwd) run.project = projectOf(m.payload.cwd);
          return;
        }
      } catch { /* not a session record */ }
    }
    if (!(line.includes('"turn_context"') || line.includes('"token_count"') || line.includes('"compacted"') || line.includes('"task_started"'))) return;
    let o;
    try { o = JSON.parse(line); } catch { return; }
    const at = pastTime(o?.timestamp, +now);
    if (o?.type === 'turn_context') { if (typeof o.payload?.model === 'string') model = o.payload.model; if (typeof o.payload?.effort === 'string') effort = o.payload.effort; return; }
    if (o?.type === 'compacted') { if (at !== null) run.compactions.push(at); return; }
    if (o?.payload?.type === 'task_started') { run.started = true; seenAt(run, at); return; }
    if (o?.payload?.type !== 'token_count') return;
    const info = o.payload.info;
    if (info === null || info === undefined) return; // a rate-limit notice with no usage
    seenAt(run, at);
    run.started = true;
    const total = num(info.total_token_usage?.total_tokens);
    if (total !== null && total === lastTotal) return; // the same event again
    lastTotal = total;
    const size = num(info.last_token_usage?.input_tokens);
    if (size === null || at === null || model === null) { run.unknownCalls += 1; run.unknownAt ??= at; return; }
    run.calls.push({ at, size, model, effort });
  });
  return run;
}

/** Codex runs whose files changed since `since`. → { runs, files, unreadable: [name], missing } */
export async function readCodexUsage({ home, since, now = new Date() }) {
  const root = join(home, '.codex', 'sessions');
  try { statSync(root); } catch { return { runs: [], files: 0, unreadable: [], missing: true }; }
  const todo = [];
  const walk = (d, rel, depth) => {
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && depth < 4) walk(p, r, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) { try { if (statSync(p).mtimeMs >= since.getTime()) todo.push({ p, r }); } catch { /* gone */ } }
    }
  };
  walk(root, '', 0);
  todo.sort((a, b) => (a.r < b.r ? -1 : 1));
  const runs = [];
  const unreadable = [];
  for (const t of todo) { try { runs.push(await readCodexFile(t.p, { name: `codex/${t.r}`, now })); } catch { unreadable.push(`codex/${t.r}`); } }
  return { runs, files: todo.length, unreadable, missing: false };
}

const share = () => ({ part: 0, whole: 0 });
const bump = (s, yes) => { s.whole += 1; if (yes) s.part += 1; };
const tally = (m, k, kind) => { const x = (m[k] ??= { all: 0, owner: 0, helper: 0 }); x.all += 1; x[kind] += 1; };

/** The model a Codex helper should have used: the one the owner's own Codex tabs used most in the window. */
export function codexMain(runs, from, to) {
  const n = {};
  for (const r of runs) if (r.source === 'codex' && r.kind === 'owner') for (const c of r.calls) if (c.at >= from && c.at < to) n[c.model] = (n[c.model] ?? 0) + 1;
  const best = Object.entries(n).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  return best ? best[0] : null;
}

/** Whether a helper's model fits the model-per-job rule. */
export function onExpectedModel(run, model, codexMainModel) {
  if (run.source === 'codex') return codexMainModel === null ? null : model === codexMainModel;
  const want = run.correctness ? CLAUDE_MAIN : EXPECTED[run.helperType] ?? CLAUDE_MAIN;
  return want.test(model);
}

/**
 * Runs → the window's measures, per ISO week and in total. `from`/`to` are Dates (to exclusive). A call counts in the
 * week it was made; a worker past 300k in the week of its first such call; an unknown run in the week of its first
 * unreadable call (or, for a helper with no call, its first record).
 */
export function usageMeasures(runs, { from, to }) {
  const lo = from.getTime();
  const hi = to.getTime();
  const inWin = (t) => t !== null && t >= lo && t < hi;
  const cxMain = codexMain(runs, lo, hi);
  const blank = () => ({ calls: 0, over: { all: share(), owner: share(), helper: share() }, workersNeverCompacted: 0, workersCompactedLater: 0, unknown: 0 });
  const weeks = {};
  const total = blank();
  const byModel = {};
  const byEffort = {};
  const offMain = []; // correctness work not on the main model
  const offExpected = {}; // helper type → runs off the model the rule expects
  const correctness = { runs: 0, calls: 0, highEffort: 0 };
  const week = (t) => (weeks[isoWeek(new Date(t))] ??= blank());
  for (const r of runs) {
    const calls = r.calls.filter((c) => inWin(c.at));
    for (const c of calls) {
      const w = week(c.at);
      for (const x of [w, total]) { x.calls += 1; bump(x.over.all, c.size > BIG_CALL); bump(x.over[r.kind], c.size > BIG_CALL); }
      tally(byModel, `${r.source === 'codex' ? 'Codex: ' : ''}${c.model}`, r.kind);
      tally(byEffort, c.effort, r.kind);
    }
    if (r.kind === 'helper' && calls.length) {
      const big = calls.find((c) => c.size > BIG_CALL);
      if (big) {
        const later = r.compactions.some((t) => t > big.at);
        for (const x of [week(big.at), total]) { if (later) x.workersCompactedLater += 1; else x.workersNeverCompacted += 1; }
      }
      const models = [...new Set(calls.map((c) => c.model))].sort();
      const off = models.filter((m) => onExpectedModel(r, m, cxMain) === false);
      if (r.correctness) {
        correctness.runs += 1;
        correctness.calls += calls.length;
        correctness.highEffort += calls.filter((c) => HIGH_EFFORT.has(c.effort)).length;
        if (off.length) offMain.push({ source: r.source, type: r.helperType, models: off, day: localDay(new Date(calls[0].at)) });
      } else if (off.length) offExpected[r.helperType] = (offExpected[r.helperType] ?? 0) + 1;
    }
    const unknownAt = r.unknownCalls ? r.unknownAt : r.kind === 'helper' && r.started && !r.calls.length && !r.copies ? r.first : null;
    if (inWin(unknownAt)) { week(unknownAt).unknown += 1; total.unknown += 1; }
  }
  return { weeks, total, byModel, byEffort, offMain, offExpected, correctness, codexMain: cxMain };
}

/** Reads both sources from `since` on. → { runs, notes, unreadable: [name], partial } */
export async function countUsage({ home = homedir(), since, now = new Date(), read = { claude: readClaudeUsage, codex: readCodexUsage } } = {}) {
  const notes = [];
  const c = await read.claude({ home, since, now });
  const x = await read.codex({ home, since, now });
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  notes.push(c.missing ? 'Claude Code usage: no records (~/.claude/projects is missing)' : `Claude Code usage: ${n(c.files, 'file')} changed since ${localDay(since)} read for token counts, models and effort only${c.unreadable.length ? `, ${c.unreadable.length} could not be read` : ''}`);
  notes.push(x.missing ? 'Codex usage: no records (~/.codex/sessions is missing)' : `Codex usage: ${n(x.files, 'session file')} read for token counts, models and effort only${x.unreadable.length ? `, ${x.unreadable.length} could not be read` : ''}`);
  const unreadable = [...c.unreadable, ...x.unreadable];
  return { runs: [...c.runs, ...x.runs], notes, unreadable, partial: unreadable.length > 0 };
}

/** The days of [from, to) older than the chat records' keep period at `now`: they may be incomplete. */
export function oldDays(from, to, now) {
  const out = [];
  for (let d = new Date(from); d < to; d = addDays(d, 1)) if (!liveHolds(localDay(d), now)) out.push(localDay(d));
  return out;
}

const pc = (s) => `${percent(s.part, s.whole)} (${s.part} of ${s.whole})`;
const shareOf = (n, all) => percent(n, all);

/** The scorecard's section, as lines. `m` is usageMeasures' result, or null when the records could not be read. */
export function usageSection({ m, win, now, unreadable = [], unit = 'month' }) {
  const out = ['## Minimizer: model calls, conversation size and model per job', ''];
  if (!m) { out.push('Not counted: the usage in the chat records could not be read (see below).', ''); return out; }
  const t = m.total;
  if (!t.calls && !t.unknown) out.push(`No model calls in the chat records for this ${unit}.`, '');
  else {
    const met = t.over.all.whole ? t.over.all.part / t.over.all.whole < BIG_SHARE_TARGET : null;
    out.push(`**${pc(t.over.all)}** of model calls ran with more than 300k tokens of conversation (target: under 10%${met === null ? '' : met ? ', met' : ', not met'}). The owner's own tabs: ${pc(t.over.owner)}; helpers and orchestrated sessions: ${pc(t.over.helper)}.`);
    out.push(`Workers past 300k that never compacted: **${t.workersNeverCompacted}** (target: none); past 300k and compacted later in the run: ${t.workersCompactedLater}. Runs with unknown usage, counted as failed attempts: **${t.unknown}**.`, '');
    out.push(`| Week | Calls | Over 300k, all | Owner's tabs | Helpers | Workers past 300k, never compacted | Past 300k, compacted later | Unknown usage |`, '|---|---|---|---|---|---|---|---|');
    const weeks = [];
    for (let d = weekStart(win.from); d < win.to; d = addDays(d, 7)) weeks.push(isoWeek(d));
    for (const w of weeks) {
      const x = m.weeks[w];
      const part = mondayOf(w) < win.from || addDays(mondayOf(w), 7) > win.to;
      const label = `${w}${addDays(mondayOf(w), 7) > now ? ' (not over)' : part ? ' (part)' : ''}`;
      if (!x) out.push(`| ${label} | 0 | - | - | - | 0 | 0 | 0 |`);
      else out.push(`| ${label} | ${x.calls} | ${pc(x.over.all)} | ${pc(x.over.owner)} | ${pc(x.over.helper)} | ${x.workersNeverCompacted} | ${x.workersCompactedLater} | ${x.unknown} |`);
    }
    out.push('');
    const models = Object.entries(m.byModel).sort((a, b) => b[1].all - a[1].all);
    out.push('Calls by model (share of all calls; of the owner\'s tabs; of helpers):', '');
    for (const [k, v] of models) out.push(`- ${k}: ${shareOf(v.all, t.calls)} · ${shareOf(v.owner, t.over.owner.whole)} · ${shareOf(v.helper, t.over.helper.whole)} (${v.all} calls)`);
    const efforts = Object.entries(m.byEffort).sort((a, b) => b[1].all - a[1].all);
    out.push('', `Calls by effort: ${efforts.map(([k, v]) => `${k} ${shareOf(v.all, t.calls)}`).join(' · ')}.`, '');
    const c = m.correctness;
    out.push(`Correctness work (by helper type: a reviewer, auditor or verifier type, or a general-purpose helper such as bob-helper whose task label says review or audit; never a writer, scout or lookup): ${c.runs} run${c.runs === 1 ? '' : 's'}, ${c.calls} call${c.calls === 1 ? '' : 's'}, ${shareOf(c.highEffort, c.calls)} of them at high effort or above. **${m.offMain.length}** did not run on the main model${m.offMain.length ? `: ${m.offMain.slice(0, 10).map((x) => `${x.type} on ${x.models.join(', ')} (${x.day})`).join('; ')}${m.offMain.length > 10 ? `; and ${m.offMain.length - 10} more` : ''}` : ''}.`);
    const oe = Object.entries(m.offExpected);
    out.push(`Other helpers off the model the rule expects for their type: ${oe.length ? oe.map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}.`, '');
  }
  const old = oldDays(win.from, win.to, now);
  if (old.length) out.push(`**May be incomplete:** ${old.length} day${old.length === 1 ? '' : 's'} (${old[0]}${old.length > 1 ? ` to ${old[old.length - 1]}` : ''}) ${old.length === 1 ? 'is' : 'are'} older than the 30 days Claude Code keeps chat records by default, so a tab deleted since is not counted.`);
  if (unreadable.length) out.push(`**Could not be read** (their calls are left out): ${unreadable.slice(0, 20).join(', ')}${unreadable.length > 20 ? `, and ${unreadable.length - 20} more` : ''}.`);
  out.push(`How it is counted: from the local Claude Code and Codex chat records on this Mac, every project (the allowance is the account's, not one project's), reading token counts, model, effort, time and the kind of run only; no message text. A call's conversation is its input tokens, cached ones included. The owner's tabs are interactive tabs; helpers are sub-agents, headless (\`claude -p\`, \`codex exec\`) runs and Codex's own reviewers. The model-per-job rule: correctness work on the main model (Claude: Opus or Fable; Codex: ${m.codexMain ?? 'the model the owner\'s Codex tabs used most, none this time'}), a scout on Haiku, a writer on Sonnet, a page fetch or read-only search on Haiku or the main model, other helpers on the main model. A worker past 300k is a helper run with a call over 300k tokens; it never compacted when no compaction followed that call in the run. A run whose usage can't be read (a call with no token counts, or a helper with no readable call) counts as a failed attempt. Correctness work run in a headless tab is not told apart from other headless work: only helpers' types (and a general-purpose helper's task label) mark it.`, '');
  return out;
}

/** The numbers kept with a saved page. */
export function usageKept(m) {
  if (!m) return null;
  const t = m.total;
  return { calls: t.calls, over: t.over.all, ownerOver: t.over.owner, helperOver: t.over.helper, workersNeverCompacted: t.workersNeverCompacted, workersCompactedLater: t.workersCompactedLater, unknown: t.unknown, correctnessOffMain: m.offMain.length };
}

export async function run({ argv = [], home = homedir(), now = new Date(), print = console.log, warn = console.error } = {}) {
  let weeks = 1;
  let asJson = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') asJson = true;
    else if (argv[i] === '--weeks' && /^\d{1,2}$/.test(String(argv[i + 1] ?? '')) && Number(argv[i + 1]) >= 1) { weeks = Number(argv[i + 1]); i += 1; } else { warn('usage: usage.mjs [--weeks 1] [--json]'); return 2; }
  }
  const from = addDays(weekStart(now), -7 * (weeks - 1));
  const win = { from, to: now, unit: 'week' };
  const r = await countUsage({ home, since: from, now });
  const m = usageMeasures(r.runs, win);
  if (asJson) print(JSON.stringify({ from: localDay(from), to: localDay(now), kept: usageKept(m), weeks: m.weeks, byModel: m.byModel, byEffort: m.byEffort, offMain: m.offMain, offExpected: m.offExpected, notes: r.notes, unreadable: r.unreadable }, null, 1));
  else { for (const l of usageSection({ m, win, now, unreadable: r.unreadable, unit: 'window' })) print(l); for (const n of r.notes) print(`- ${n}`); }
  return r.partial ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`usage: ${e?.message ?? e}`); process.exitCode = 2; });
}
