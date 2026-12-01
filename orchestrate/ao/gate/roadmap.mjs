// After the gate merges a pull request: mark its card's roadmap row done and land that on the base branch (L1375).
//
// Every pass (tickPending, called at the end of gatePass) first queues each merge the gate logged since the last pass
// (gate.mjs writes one line per merge to <stateDir>/merged.jsonl; a cursor beside the queue says how far it was read),
// then works the queue, so a tick that failed for a passing reason (AO or GitHub not answering) is tried again on the
// next pass. The first pass ever reads only the last INTAKE_FIRST_MS of the log, so merges from before this existed
// aren't ticked. One tick:
//   1. the card the pull request belongs to, from /idea's card links (cfg.frontDoor.stateDir, as tick-row finds it);
//      no card → a plain NOTE line in the log, no alert, done;
//   2. the merge commit, from GitHub;
//   3. land-roadmap.mjs: a fresh copy of the base branch at its current head, tick-row's tickRow run in it (row done,
//      date, receipt, Blueprint page rebuilt and checked), and those files pushed straight to the base branch as the
//      owner, leased on that head. A row file that isn't there → NOTE, done. Already done → nothing pushed, done.
// Every pending tick of one repository lands in one copy and one push (tickMany). A tick that fails alerts the owner
// once for that pull request (key `roadmap-tick <repo>#<n>`), and is tried again on
// later passes, MAX_TRIES in all; then it is dropped from the queue with a log line.
// sweepMerged (each pass, before tickPending) finds a started card whose pull request merged without a line in
// merged.jsonl (merged by hand, or by a gate that called a merge refused when only the branch delete failed: 1 Dec run 3,
// #129) and writes that line, so the tick above handles it like any other merge.
// After a card merges, startNext starts the idea's draft cards whose depends_on have all merged, through Go's own
// startReady and the settings Go recorded (state.go), so the owner's one Go covers the whole plan.

import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join, relative } from 'node:path';
import { aoClient } from '../front-door/ao-client.mjs';
import { nodeFs, readConfig } from '../front-door/config.mjs';
import { cardList, loadAll, loadIdea, saveIdea, waitingOn } from '../front-door/cards-store.mjs';
import { cardBranch } from '../front-door/idea-plan.mjs';
import { startReady } from '../front-door/go.mjs';
import { ghPrOf } from '../front-door/status.mjs';
import { findCard, tickRow } from '../blueprint/tick-row.mjs';
import { runScript } from '../blueprint/rows.mjs';
import { landRoadmap } from '../blueprint/land-roadmap.mjs';
import { alert } from './alert.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';

export const MAX_TRIES = 5;
export const INTAKE_FIRST_MS = 15 * 60_000;
const queueDir = (cfg) => join(cfg.stateDir, 'roadmap-ticks');
const fileOf = (cfg, repo, n) => join(queueDir(cfg), `${repo.replace('/', '__')}__${n}.json`);
export const tickKey = (repo, n) => `roadmap-tick ${repo}#${n}`;

function save(cfg, entry) {
  mkdirSync(queueDir(cfg), { recursive: true, mode: 0o700 });
  const file = fileOf(cfg, entry.repo, entry.pr);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** After a merge: remember to tick this pull request's row. Queuing it twice keeps one entry. */
export function queueTick(cfg, { repo, pr, base }) {
  try { readFileSync(fileOf(cfg, repo, pr), 'utf8'); return; } catch { /* not queued yet */ }
  save(cfg, { repo, pr, base, tries: 0, alerted: false });
}

export function pendingTicks(cfg) {
  let names;
  try { names = readdirSync(queueDir(cfg)).filter((f) => f.endsWith('.json') && f !== 'cursor.json').sort(); } catch { return []; }
  const out = [];
  for (const f of names) {
    try {
      const e = JSON.parse(readFileSync(join(queueDir(cfg), f), 'utf8'));
      if (typeof e?.repo === 'string' && Number.isInteger(e?.pr)) out.push(e);
    } catch { /* a broken entry is skipped; the merge itself stands */ }
  }
  return out;
}

/** Queues the merges logged in merged.jsonl since the cursor. A line not yet ended (being written) waits. */
export function intakeMerges(cfg, now) {
  const log = join(cfg.stateDir, 'merged.jsonl');
  const cursorFile = join(queueDir(cfg), 'cursor.json');
  let text;
  try { text = readFileSync(log, 'utf8'); } catch { return; }
  let from = null;
  try { from = JSON.parse(readFileSync(cursorFile, 'utf8')).offset; } catch { /* the first pass */ }
  const buf = Buffer.from(text, 'utf8');
  if (!Number.isInteger(from) || from < 0 || from > buf.length) from = null;
  const end = buf.lastIndexOf(0x0a) + 1;
  const fresh = buf.subarray(from ?? 0, Math.max(end, from ?? 0)).toString('utf8');
  for (const line of fresh.split('\n').filter(Boolean)) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (typeof m?.repo !== 'string' || !Number.isInteger(m?.pr)) continue;
    if (from === null && !(now - (pastTime(m.time, now) ?? -Infinity) <= INTAKE_FIRST_MS)) continue;
    const rc = cfg.repos.find((r) => r.repo === m.repo);
    if (rc) queueTick(cfg, { repo: m.repo, pr: m.pr, base: rc.base });
  }
  mkdirSync(queueDir(cfg), { recursive: true, mode: 0o700 });
  writeFileSync(cursorFile, `${JSON.stringify({ offset: Math.max(end, from ?? 0) })}\n`, { mode: 0o600 });
}

/**
 * Started cards whose pull request merged but never reached merged.jsonl: their merge is logged now (`swept: true`), so
 * this pass's tickPending ticks the row and starts the next cards. A card is matched by its branch (idea/<idea>/<card>)
 * or the pull request numbers its file keeps; the number is added to the card file, so tick-row finds the card without
 * AO. One gh call per repository, and only while a card of it is started. → log lines.
 */
export async function sweepMerged({ cfg, io, fs = nodeFs }) {
  const lines = [];
  const logPath = join(cfg.stateDir, 'merged.jsonl');
  const logged = new Set();
  try {
    for (const l of readFileSync(logPath, 'utf8').split('\n')) {
      try { const m = JSON.parse(l); if (Number.isInteger(m?.pr)) logged.add(`${m.repo}#${m.pr}`); } catch { /* a partial line */ }
    }
  } catch { /* nothing merged yet */ }
  for (const rc of cfg.repos) {
    const started = [];
    for (const state of loadAll({ stateDir: cfg.frontDoor.stateDir, repo: rc.repo, fs }).ideas) {
      for (const c of cardList(state)) if (c.doc.state === 'started') started.push({ state, id: c.id, branch: cardBranch(state.idea, c.id) });
    }
    if (!started.length) continue;
    const r = await io.gh(['pr', 'list', '--repo', rc.repo, '--state', 'merged', '--base', rc.base, '--limit', '100', '--json', 'number,headRefName,headRefOid']);
    let merged;
    try { if (r.code !== 0) throw new Error(String(r.stderr).trim().slice(0, 200)); merged = JSON.parse(r.stdout); } catch (e) { lines.push(`${rc.repo}: merged pull requests not read: ${e.message}`); continue; }
    for (const { state, id, branch } of started) {
      const card = state.cards[id];
      const hit = merged.find((p) => p.headRefName === branch || (card.doc.prs ?? []).includes(p.number));
      if (!hit || logged.has(`${rc.repo}#${hit.number}`)) continue;
      if (!(card.doc.prs ?? []).includes(hit.number)) {
        card.doc = { ...card.doc, prs: [...new Set([...(card.doc.prs ?? []), hit.number])].sort((a, b) => a - b) };
        card.rev = (card.rev ?? 0) + 1;
        saveIdea({ stateDir: cfg.frontDoor.stateDir, state, fs });
      }
      appendFileSync(logPath, `${JSON.stringify({ repo: rc.repo, pr: hit.number, sha: hit.headRefOid ?? null, time: io.now().toISOString(), swept: true })}\n`, { mode: 0o600 });
      logged.add(`${rc.repo}#${hit.number}`);
      lines.push(`${rc.repo}#${hit.number}: merged, but card ${state.idea}/${id} was still started; its row is ticked now`);
    }
  }
  return lines;
}

/** The merge commit of a merged pull request, or null. */
async function mergeCommit(io, repo, n) {
  const r = await io.gh(['pr', 'view', String(n), '--repo', repo, '--json', 'state,mergeCommit']);
  if (r.code !== 0) return null;
  try {
    const p = JSON.parse(r.stdout);
    const oid = p?.mergeCommit?.oid;
    return p?.state === 'MERGED' && /^[0-9a-f]{40}$/.test(String(oid)) ? oid : null;
  } catch { return null; }
}

/**
 * The ticks of several merged pull requests of one repository, landed together: one fresh copy of the base branch, each
 * card's row marked done in it (tick-row's tickRow, one after another), one commit, one push leased on that head
 * (land-roadmap.mjs). A batch of merges costs one clone and one push, not one each. A tick that can't be done there
 * fails alone; the others still land. → Map(pr → { done: true, idea?, line } | { done: false, idea?, reason })
 * `deps` lets tests swap the pieces: fs, makeAo, run (the Blueprint scripts), land, tick.
 */
export async function tickMany({ cfg, io, repo, prs, base = 'main', deps = {} }) {
  const fs = deps.fs ?? nodeFs;
  const ao = (deps.makeAo ?? ((port) => aoClient({ baseUrl: `http://127.0.0.1:${port}/api/v1` })))(cfg.frontDoor.aoPort);
  const run = deps.run ?? runScript;
  const land = deps.land ?? landRoadmap;
  const tick = deps.tick ?? tickRow;
  const stateDir = cfg.frontDoor.stateDir;
  const out = new Map();
  const ready = [];
  for (const n of prs) {
    const card = await findCard({ repo, number: n, stateDir, fs, ao });
    if (card.unlinked) { out.set(n, { done: true, line: `NOTE ${repo}#${n}: no roadmap row to mark: ${card.reason}` }); continue; }
    if (card.reason) { out.set(n, { done: false, reason: card.reason }); continue; }
    const idea = card.state.idea;
    const sha = await mergeCommit(io, repo, n);
    if (!sha) { out.set(n, { done: false, idea, reason: `GitHub didn't give ${repo}#${n}'s merge commit` }); continue; }
    ready.push({ n, idea, sha, row: card.card.doc.row ?? 'row' });
  }
  if (!ready.length) return out;
  const each = new Map();
  const message = ready.length === 1 ? `Roadmap: ${ready[0].row} done (merged ${repo}#${ready[0].n})`
    : `Roadmap: ${ready.map((x) => x.row).join(', ')} done (merged ${ready.map((x) => `${repo}#${x.n}`).join(', ')})`;
  const r = await land({
    repo, base, io, gitUrl: cfg.gitUrl, ghPath: cfg.ghPath, ownerLogin: cfg.ownerLogin, message,
    files: async (dir) => {
      each.clear(); // worked out afresh against each head it is pushed onto
      const paths = [];
      for (const x of ready) {
        const t = await tick({ repo, number: x.n, sha: x.sha, root: dir, stateDir, fs, ao, now: io.now().toISOString(), run });
        if (t.missing || t.unlinked) each.set(x.n, { note: t.reason });
        else if (!t.ok) each.set(x.n, { fail: t.reason });
        else { each.set(x.n, { already: t.already === true }); paths.push(...t.changed.map((p) => relative(dir, p))); }
      }
      return { ok: true, paths };
    },
  });
  for (const { n, idea } of ready) {
    const e = each.get(n);
    if (!r.ok) out.set(n, { done: false, idea, reason: r.reason });
    else if (e?.note) out.set(n, { done: true, idea, line: `NOTE ${repo}#${n}: ${e.note}` });
    else if (e?.fail) out.set(n, { done: false, idea, reason: e.fail });
    else if (r.already || e?.already) out.set(n, { done: true, idea, line: `${repo}#${n}: roadmap row already done on ${base}` });
    else out.set(n, { done: true, idea, line: `${repo}#${n}: roadmap row done, landed on ${base} at ${r.commit.slice(0, 7)}` });
  }
  return out;
}

/** One tick (tickMany for one pull request). → { done: true, idea?, line } | { done: false, idea?, reason } */
export async function tickOne({ cfg, io, repo, n, base = 'main', deps = {} }) {
  return (await tickMany({ cfg, io, repo, prs: [n], base, deps })).get(n);
}

/**
 * After a card merged: start every card of its idea whose depends_on have all merged, through Go's own startReady with
 * the settings Go recorded (state.go), so the owner's one Go covers every wave. A card that has started is never started
 * again. A start that fails alerts the owner (once a day per idea). Their roadmap rows stay "planned" until they merge.
 * → log lines (none when nothing was ready).
 */
export async function startNext({ cfg, io, repo, idea, deps = {} }) {
  const fs = deps.fs ?? nodeFs;
  const stateDir = cfg.frontDoor.stateDir;
  const loaded = loadIdea({ stateDir, repo, idea, fs });
  if (!loaded.ok) return [`${repo} idea ${idea}: next cards not started: ${loaded.reason}`];
  const state = loaded.state;
  const ready = cardList(state).some((c) => c.doc.state === 'draft' && !waitingOn(state, c).length);
  // A started card may be one whose worker ended with no pull request (startReady starts it again); AO is asked there.
  const building = cardList(state).some((c) => c.doc.state === 'started');
  if (!ready && !building) return [];
  if (!state.go?.root) return ready ? [`NOTE ${repo} idea ${idea}: its next cards can start; it was started before Go recorded its settings, so say Go again`] : [];
  const read = readConfig(state.go.root, { fs, file: state.go.configFile ?? null });
  const config = read.ok ? { ...read.config, stateDir } : null;
  let r;
  if (!ready && (!config || !config.workerRulesFile || !fs.exists(config.workerRulesFile))) return [];
  if (!config) r = { started: [], failed: [`settings: ${read.reason}`] };
  else if (!config.workerRulesFile || !fs.exists(config.workerRulesFile)) r = { started: [], failed: [`the worker rules file ${config.workerRulesFile ?? '(none set)'} isn't there`] };
  else {
    const ao = (deps.makeAo ?? ((port) => aoClient({ baseUrl: `http://127.0.0.1:${port}/api/v1` })))(config.aoPort);
    r = await startReady({ state, config, fs, ao, now: io.now().toISOString(), rulesText: fs.read(config.workerRulesFile), prOf: deps.prOf ?? ghPrOf(io), ...(deps.sleep ? { sleep: deps.sleep } : {}) });
  }
  const lines = r.started.map((s) => `${repo} idea ${idea}: started ${s}`);
  if (r.failed.length) {
    await alert(`The next cards of ${repo} idea ${idea} couldn't start after a merge: ${r.failed.join('; ')}. The gate tries again after the next merge; saying Go again on the same plan also retries.`, `next-wave ${repo} ${idea}`, { cfg, io });
    lines.push(...r.failed.map((f) => `${repo} idea ${idea}: couldn't start ${f}`));
  }
  return lines;
}

/** Works the queue: each repository's pending ticks land together (tickMany), then each idea's next cards start. → log lines. */
export async function tickPending({ cfg, io, deps = {} }) {
  const lines = [];
  intakeMerges(cfg, io.now().getTime());
  const queue = pendingTicks(cfg);
  const groups = new Map();
  for (const e of queue) {
    const k = `${e.repo} ${e.base ?? 'main'}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const results = new Map();
  for (const list of groups.values()) {
    const { repo, base = 'main' } = list[0];
    let got;
    try { got = await tickMany({ cfg, io, repo, prs: list.map((e) => e.pr), base, deps }); } catch (err) { got = new Map(list.map((e) => [e.pr, { done: false, reason: err.message }])); }
    for (const e of list) results.set(e, got.get(e.pr) ?? { done: false, reason: 'not ticked' });
  }
  const ideas = new Set();
  for (const e of queue) {
    const r = results.get(e);
    if (r.idea && !ideas.has(`${e.repo} ${r.idea}`)) {
      ideas.add(`${e.repo} ${r.idea}`);
      try { lines.push(...await startNext({ cfg, io, repo: e.repo, idea: r.idea, deps })); } catch (err) { lines.push(`${e.repo} idea ${r.idea}: next cards not started: ${err.message}`); }
    }
    if (r.done) { rmSync(fileOf(cfg, e.repo, e.pr), { force: true }); lines.push(r.line); continue; }
    const next = { ...e, tries: (e.tries ?? 0) + 1, last: String(r.reason).slice(0, 500) };
    if (!next.alerted) {
      const a = await alert(`${e.repo}#${e.pr} merged, but its roadmap row couldn't be marked done: ${r.reason}. The gate tries again on its next passes (${MAX_TRIES} in all). To do it by hand: node orchestrate/ao/blueprint/tick-row.mjs --repo ${e.repo} --pr ${e.pr} --sha <merge commit> --root <a checkout of ${e.base ?? 'main'}>, then commit and push the files it names.`, tickKey(e.repo, e.pr), { cfg, io });
      next.alerted = a.sent === true || a.deduped === true;
    }
    if (next.tries >= MAX_TRIES) {
      rmSync(fileOf(cfg, e.repo, e.pr), { force: true });
      lines.push(`${e.repo}#${e.pr}: roadmap row not marked done after ${next.tries} tries; gave up: ${next.last}`);
    } else {
      save(cfg, next);
      lines.push(`${e.repo}#${e.pr}: roadmap row not marked done yet (try ${next.tries} of ${MAX_TRIES}): ${next.last}`);
    }
  }
  return lines;
}
