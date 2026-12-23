// go.mjs — the owner's Go on a read-back plan: record its cards, start every card that can start, and land their
// roadmap rows on the base branch.
//
// Only the plan the owner read back starts: Go names the plan's code (idea-plan.mjs planCode), and a plan whose bytes
// changed since is refused. The cards are recorded through M9 plan-cards.mjs, the Record's own rule for a plan's cards:
// a later plan may change only cards that haven't started, never a card's module or depends_on, and a card a later
// plan leaves out is dropped (its row, if still planned, is marked dropped). Running Go again is safe: started cards
// are skipped, a card that failed to start is tried again, and AO itself replays a repeated start (clientRequestId).
// A started card whose worker ended with no pull request open or merged is started again (startReady, endedWithNoPr).
// A card starts once every card it depends on has merged (tick-row marks that); the merge gate then starts it on its own
// (startReady, the same path), so the owner's one Go covers the whole plan. "Where are we?" says what is waiting.
//
// Roadmap rows (L1375): Go never writes them into the owner's working copy. It works out each row change (add the
// card's row if it isn't there; planned -> building once the card has started; planned -> dropped for a dropped card)
// and hands them to land-roadmap.mjs, which applies them in a fresh copy of the base branch's current head, rebuilds
// the Blueprint page there, and commits and pushes straight to the base branch as the owner. The changes are worked
// out against each head they are pushed onto, so saying Go again lands anything an earlier Go couldn't.

import { planCards } from '../../modules/M9-record/plan-cards.mjs';
import { relative } from 'node:path';
import { same } from '../../modules/M9-record/guard.mjs';
import { blueprintModules, hasBlueprint, pagePaths, readRow, refreshBlueprint, rowProblems, runScript, writeRow } from '../blueprint/rows.mjs';
import { landRoadmap } from '../blueprint/land-roadmap.mjs';
import { loadConfig } from '../review/config.mjs';
import { realIo } from '../review/io.mjs';
import { alert } from '../gate/alert.mjs';
import { cardList, loadIdea, saveIdea, waitingOn } from './cards-store.mjs';
import { isGone } from './ao-client.mjs';
import { ghPrOf } from './status.mjs';
import { checkIdeaPlan, parsePlan, planCode, rowIdOf, spawnRequest } from './idea-plan.mjs';

/**
 * The real landing: as the owner, with gh and git from PATH. When the AO layer's config is named (AO_LAYER_CONFIG, as
 * the merge gate has it), a landing that fails also alerts the owner's phone; Go's own answer says so either way.
 */
export async function realLand(args, vars = process.env) {
  const io = realIo({ ghPath: 'gh', gitPath: 'git', claudePath: 'claude' });
  const r = await landRoadmap({ ...args, io });
  if (!r.ok && vars.AO_LAYER_CONFIG) {
    try {
      const cfg = loadConfig(vars.AO_LAYER_CONFIG);
      await alert(`/idea's Go started cards in ${args.repo} but couldn't put their roadmap rows on ${args.base}: ${r.reason}. Say Go again on the same plan to try again.`, `roadmap-go ${args.repo} ${args.message}`, { cfg, io });
    } catch { /* Go's answer still says it */ }
  }
  return r;
}

const no = (reason) => ({ ok: false, reason, text: `Nothing was started: ${reason}.` });

/**
 * A started card whose worker is gone for good (AO says its session is terminated, or doesn't know it) and that has no
 * pull request open or merged: it would wait forever, and everything depending on it too (1 Dec test: C-02's worker
 * ended with no pull request). Its pull requests are read from GitHub (`prOf`, status.mjs ghPrOf), since AO's copy can
 * lag; a pull request GitHub doesn't answer for counts as open. → { rerun: true, from } | { rerun: false }
 */
export async function endedWithNoPr({ card, repo, ao, prOf }) {
  const d = card.doc;
  if (d.state !== 'started' || !d.session) return { rerun: false };
  if (!isGone(await ao.session(d.session))) return { rerun: false };
  const p = await ao.sessionPRs(d.session);
  if (!p.ok && p.status !== 404) return { rerun: false }; // AO keeps an ended session's pull requests; unread is unknown
  const nums = new Set([...(d.prs ?? []), ...(p.ok && Array.isArray(p.body?.prs) ? p.body.prs.map((x) => x?.number) : [])].filter(Number.isInteger));
  for (const number of nums) {
    const g = await prOf({ repo, number });
    if (!g?.ok || g.state !== 'closed') return { rerun: false };
  }
  return { rerun: true, from: d.session };
}

// Spawns are spaced SPAWN_GAP_MS apart. 1 Dec runs 2 and 3: 20 spawns ~0.3 s apart, and 2 then 5 of the Claude Code
// sessions never sent AO a single hook call (not even SessionStart) until the gate restarted them; no smaller burst
// lost one. The mechanism isn't confirmed (the panes weren't kept); 1 s spreads 20 starts over ~20 s.
export const SPAWN_GAP_MS = 1_000;
const pause = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

/**
 * Starts every card of one idea that hasn't started and whose depends_on have all merged, one AO session each, saving
 * the card file after each start, so a card that has started is never started again (AO also replays a repeated start,
 * clientRequestId). A started card whose worker ended with no pull request open or merged (endedWithNoPr) is started
 * again, once per ended session: never while its worker may still be alive. Go calls it, and the merge gate calls it
 * after a merge (gate/roadmap.mjs startNext), so the owner's one Go covers every wave. → { started, waiting, failed }
 */
export async function startReady({ state, config, fs, ao, now, rulesText, prOf = ghPrOf(), gapMs = SPAWN_GAP_MS, sleep = pause }) {
  const started = []; const waiting = []; const failed = [];
  let spawned = 0;
  for (const card of cardList(state)) {
    let rerun = null;
    if (card.doc.state === 'started') {
      const r = await endedWithNoPr({ card, repo: config.repo, ao, prOf });
      if (!r.rerun) continue;
      rerun = r.from;
    } else if (card.doc.state !== 'draft') continue;
    const wait = waitingOn(state, card);
    if (!rerun && wait.length) { waiting.push(`${card.id} waits for ${wait.join(' and ')} to merge`); continue; }
    const restart = rerun ? (card.doc.restarts ?? 0) + 1 : 0;
    let req;
    // The merge commits of the cards it builds on (tick-row records each), so its worker brings its branch up to them.
    const after = (card.doc.depends_on ?? []).map((d) => ({ id: d, sha: state.cards[d]?.doc.merged?.sha })).filter((a) => a.sha);
    try { req = spawnRequest({ idea: state.idea, card: { id: card.id, ...card.doc, brief: card.doc.brief }, config, rulesText, restart, after }); } catch (e) { failed.push(`${card.id}: ${e.message}`); continue; }
    if (spawned > 0 && gapMs > 0) await sleep(gapMs);
    spawned += 1;
    const r = await ao.spawn(req);
    const sid = r.ok ? r.body?.session?.id : null;
    if (!sid) {
      card.doc.start_error = r.ok ? 'AO answered without a session id' : r.reason;
      state.cards[card.id].doc = card.doc;
      failed.push(`${card.id}: ${card.doc.start_error}`);
      saveIdea({ stateDir: config.stateDir, state, fs });
      continue;
    }
    const again = rerun ? { restarts: restart, ended_sessions: [...(card.doc.ended_sessions ?? []), rerun] } : {};
    state.cards[card.id].doc = { ...card.doc, ...again, state: 'started', session: sid, started_at: now, start_error: undefined };
    state.cards[card.id].rev += 1;
    saveIdea({ stateDir: config.stateDir, state, fs });
    started.push(`${card.id} (${card.doc.title}) on ${card.doc.ai.harness}: AO session ${sid}${rerun ? ` (a re-run: its worker in AO session ${rerun} had ended with no pull request open or merged)` : ''}`);
  }
  return { started, waiting, failed };
}

/**
 * `planText`: the plan file's bytes; `code`: the code the owner's read-back showed; `ao`: ao-client.mjs's client;
 * `now`: an ISO time; `land`: land-roadmap.mjs's landRoadmap with its io bound (tests pass one that lands in place).
 * → { ok, text, started, waiting, failed, changed: [roadmap files landed, relative], landed: the landing's answer }
 */
export async function goIdea({ planText, code, config, configFile = null, fs, ao, now, run = runScript, land = realLand, prOf = ghPrOf(), gapMs = SPAWN_GAP_MS, sleep = pause }) {
  if (planCode(planText) !== code) return no(`the plan changed after it was read back (its code is now ${planCode(planText)}, not ${code}); read it back again first`);
  const parsed = parsePlan(planText);
  if (!parsed.ok) return no(parsed.reason);
  const plan = parsed.plan;
  const root = config.root;
  const withBlueprint = hasBlueprint(root, fs);
  const modules = withBlueprint ? blueprintModules(root, fs) : null;
  if (withBlueprint && modules === null) return no('docs/blueprint/blueprint.yaml can\'t be read');
  const problems = checkIdeaPlan(plan, { permission: config.permission, modules });
  if (problems.length) return no(`the plan has ${problems.length} problem(s): ${problems.join('; ')}`);
  if (!config.aoProjectId) return no('.bob/ao.json has no "aoProjectId", so AO doesn\'t know which project to start the cards in');
  if (!config.workerRulesFile || !fs.exists(config.workerRulesFile)) return no(`the worker rules file ${config.workerRulesFile ?? '(none set)'} isn't there, and no card starts without it ("workerRulesFile" in .bob/ao.json)`);
  const rulesText = fs.read(config.workerRulesFile);

  const loaded = loadIdea({ stateDir: config.stateDir, repo: config.repo, idea: plan.idea, fs });
  if (!loaded.ok) return no(loaded.reason);
  const state = loaded.state;
  const sha = planCode(planText);
  // A card that has started keeps its plan: the same card again is skipped, a changed one refuses the whole plan.
  const open = [];
  for (const c of plan.cards) {
    const cur = state.cards[c.id];
    if (!cur || cur.doc.state === 'draft') { open.push(c); continue; }
    const was = { module: cur.doc.module, tier: cur.doc.tier, depends_on: cur.doc.depends_on ?? [], brief: cur.doc.brief };
    if (!same(was, { module: c.module, tier: c.tier, depends_on: c.depends_on ?? [], brief: c.brief })) return no(`card ${c.id} has ${cur.doc.state}, so its plan can't change; nothing in this plan was applied`);
  }
  const cardsNow = cardList(state).map((c) => ({ id: c.id, doc: c.doc, rev: c.rev }));
  const applied = !open.length ? { ok: true, writes: [], dropped: [] } : planCards({ text: JSON.stringify({ ...plan, cards: open }), sha256: sha, mainCommit: null, product: config.repo,
    read: (id) => (state.cards[id] ? { doc: state.cards[id].doc, rev: state.cards[id].rev } : null), cards: cardsNow });
  if (!applied.ok) return no(applied.reason);

  // The plan's cards, with the fields AO needs, on every card that hasn't started (a started card keeps what it started with).
  for (const w of applied.writes) state.cards[w.id] = { doc: w.doc, rev: w.expectRev + 1 };
  for (const c of plan.cards) {
    const cur = state.cards[c.id];
    if (cur.doc.state === 'draft') Object.assign(cur.doc, { title: c.title, ai: { ...c.ai }, row: rowIdOf(plan.idea, c), wave: c.wave });
  }
  Object.assign(state, { said: plan.said, plan_sha256: sha, milestone: plan.milestone ?? null });

  // Row changes, worked out later against the base branch's head (land-roadmap.mjs). Each `make` answers the row to
  // write, or null for no change.
  const ops = [];
  const notes = [];
  const setRow = (id, make) => { if (withBlueprint && id) ops.push({ id, make }); };
  for (const id of applied.dropped) {
    const row = state.cards[id]?.doc.row;
    delete state.cards[id];
    setRow(row, (r) => (r?.status === 'planned' ? { ...r, status: 'dropped' } : null));
    notes.push(`Card ${id} is no longer in the plan${row && withBlueprint ? `; its row ${row} is marked dropped if it was still planned` : ''}.`);
  }
  for (const c of plan.cards) {
    const card = state.cards[c.id];
    const fresh = {
      id: card.doc.row, what: c.title, module: c.module, milestone: plan.milestone ?? null, capability: null, owner: config.owner,
      date: null, trigger: `started from the idea ${plan.idea}`, done_when: c.brief.done_when, status: 'planned', receipts: [],
    };
    if (withBlueprint && card.doc.state === 'draft') {
      const bad = rowProblems(fresh);
      if (bad.length) return no(`its roadmap row ${card.doc.row} can't be written (${bad.join('; ')})`);
    }
    setRow(card.doc.row, (r) => (r ? null : fresh));
  }
  // Where this Go read its settings, so the merge gate can start the next wave the same way after a merge (startReady).
  state.go = { root: config.root, configFile: configFile ?? null };
  saveIdea({ stateDir: config.stateDir, state, fs });

  const { started, waiting, failed } = await startReady({ state, config, fs, ao, now, rulesText, prOf, gapMs, sleep });

  for (const card of cardList(state)) if (card.doc.state === 'started') setRow(card.doc.row, (r) => (r?.status === 'planned' ? { ...r, status: 'building' } : null));

  let landed = null;
  let changed = [];
  if (ops.length) {
    const apply = async (dir, { head }) => {
      // The fact-twice result before Go's first row is written, as the tick and add-row read it: a check already failing
      // is reported, not blamed on this change. Nothing runs when no row changes.
      let before = null;
      const wrote = [];
      for (const op of ops) {
        const cur = readRow(dir, op.id, fs);
        if (!cur.ok && !cur.missing) return { ok: false, reason: cur.reason };
        const next = op.make(cur.ok ? cur.row : null);
        if (!next) continue;
        if (!before) before = run('fact-twice-check.mjs', [dir]);
        const w = writeRow(dir, next, fs);
        if (!w.ok) return { ok: false, reason: `the roadmap row ${op.id} can't be written (${w.reason})` };
        if (!wrote.includes(w.path)) wrote.push(w.path);
      }
      if (!wrote.length) return { ok: true, paths: [] };
      const r = refreshBlueprint({ root: dir, commit: head.slice(0, 12), now, run, factTwiceBefore: before });
      if (!r.ok) return { ok: false, reason: r.problems.join(' ') };
      // The page builder's refilled Blueprint blocks land with the rows (D-060), or they go stale on main.
      return { ok: true, paths: [...wrote, ...pagePaths(dir), ...(r.refilled ?? [])].map((p) => relative(dir, p)), notes: r.notes };
    };
    landed = await land({ repo: config.repo, base: config.base ?? 'main', files: apply, message: `Roadmap: add rows for ${plan.idea}` });
    if (landed.ok) { changed = landed.paths; notes.push(...(landed.notes ?? [])); }
  } else if (!withBlueprint) notes.push('This product has no Blueprint (docs/blueprint/), so no roadmap rows were added.');

  const L = [];
  if (started.length) L.push(`Started ${started.length}:`, ...started.map((s) => `- ${s}`));
  if (waiting.length) L.push(`Waiting ${waiting.length}:`, ...waiting.map((s) => `- ${s}`));
  if (failed.length) L.push(`Couldn't start ${failed.length} (say Go again to retry):`, ...failed.map((s) => `- ${s}`));
  if (!started.length && !waiting.length && !failed.length) L.push('Every card in this plan has already started.');
  const base = config.base ?? 'main';
  if (landed?.ok && !landed.already) L.push(`Roadmap rows are on ${base} (commit ${String(landed.commit).slice(0, 7)}: ${changed.join(', ')}). Pull ${base} to see them here.`);
  if (landed && !landed.ok) L.push(`The roadmap rows couldn't be put on ${base}: ${landed.reason}. The cards are recorded; say Go again on the same plan to try again.`);
  L.push(...notes);
  return { ok: failed.length === 0 && (!landed || landed.ok), text: L.join('\n'), started, waiting, failed, changed, landed };
}
