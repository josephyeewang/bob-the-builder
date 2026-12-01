// go.mjs — the owner's Go on a read-back plan: record its cards, add their roadmap rows, start every card that can start.
//
// Only the plan the owner read back starts: Go names the plan's code (idea-plan.mjs planCode), and a plan whose bytes
// changed since is refused. The cards are recorded through M9 plan-cards.mjs, the Record's own rule for a plan's cards:
// a later plan may change only cards that haven't started, never a card's module or depends_on, and a card a later
// plan leaves out is dropped (its row, if still planned, is marked dropped). Running Go again is safe: started cards
// are skipped, a card that failed to start is tried again, and AO itself replays a repeated start (clientRequestId).
// A card starts once every card it depends on has merged (tick-row marks that), so the next wave starts by saying Go
// again, or "where are we?" says what is waiting.

import { planCards } from '../../modules/M9-record/plan-cards.mjs';
import { join } from 'node:path';
import { same } from '../../modules/M9-record/guard.mjs';
import { blueprintDir, blueprintModules, hasBlueprint, readRow, refreshBlueprint, runScript, writeRow } from '../blueprint/rows.mjs';
import { cardList, loadIdea, saveIdea, waitingOn } from './cards-store.mjs';
import { checkIdeaPlan, parsePlan, planCode, rowIdOf, spawnRequest } from './idea-plan.mjs';

const no = (reason) => ({ ok: false, reason, text: `Nothing was started: ${reason}.` });

/**
 * `planText`: the plan file's bytes; `code`: the code the owner's read-back showed; `ao`: ao-client.mjs's client;
 * `now`: an ISO time. → { ok, text, started, waiting, failed, changed: [files written in the product] }
 */
export async function goIdea({ planText, code, config, fs, ao, now, run = runScript }) {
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

  const changed = [];
  const notes = [];
  const setRow = (id, make) => {
    if (!withBlueprint) return null;
    const cur = readRow(root, id, fs);
    if (!cur.ok && !cur.missing) return cur.reason;
    const next = make(cur.ok ? cur.row : null);
    if (!next) return null;
    const w = writeRow(root, next, fs);
    if (!w.ok) return w.reason;
    if (!changed.includes(w.path)) changed.push(w.path);
    return null;
  };
  for (const id of applied.dropped) {
    const row = state.cards[id]?.doc.row;
    delete state.cards[id];
    const why = row ? setRow(row, (r) => (r?.status === 'planned' ? { ...r, status: 'dropped' } : null)) : null;
    notes.push(`Card ${id} is no longer in the plan${row && withBlueprint ? `; its row ${row} ${why ? `couldn't be marked dropped (${why})` : 'is marked dropped if it was still planned'}` : ''}.`);
  }
  for (const c of plan.cards) {
    const card = state.cards[c.id];
    if (card.doc.state !== 'draft') continue;
    const why = setRow(card.doc.row, (r) => (r ? null : {
      id: card.doc.row, what: c.title, module: c.module, milestone: plan.milestone ?? null, capability: null, owner: config.owner,
      date: null, trigger: `started from the idea ${plan.idea}`, done_when: c.brief.done_when, status: 'planned', receipts: [],
    }));
    if (why) return no(`its roadmap row ${card.doc.row} can't be written (${why})`);
  }
  saveIdea({ stateDir: config.stateDir, state, fs });

  const started = []; const waiting = []; const failed = [];
  for (const card of cardList(state)) {
    if (card.doc.state !== 'draft') continue;
    const wait = waitingOn(state, card);
    if (wait.length) { waiting.push(`${card.id} waits for ${wait.join(' and ')} to merge`); continue; }
    let req;
    try { req = spawnRequest({ idea: plan.idea, card: { id: card.id, ...card.doc, brief: card.doc.brief }, config, rulesText }); } catch (e) { failed.push(`${card.id}: ${e.message}`); continue; }
    const r = await ao.spawn(req);
    const sid = r.ok ? r.body?.session?.id : null;
    if (!sid) {
      card.doc.start_error = r.ok ? 'AO answered without a session id' : r.reason;
      state.cards[card.id].doc = card.doc;
      failed.push(`${card.id}: ${card.doc.start_error}`);
      saveIdea({ stateDir: config.stateDir, state, fs });
      continue;
    }
    state.cards[card.id].doc = { ...card.doc, state: 'started', session: sid, started_at: now, start_error: undefined };
    state.cards[card.id].rev += 1;
    saveIdea({ stateDir: config.stateDir, state, fs });
    const why = setRow(card.doc.row, (row) => (row && row.status === 'planned' ? { ...row, status: 'building' } : null));
    if (why) notes.push(`${card.id} started, but its row couldn't be set to building (${why}).`);
    started.push(`${card.id} (${card.doc.title}) on ${card.doc.ai.harness}: AO session ${sid}`);
  }

  if (changed.length) {
    const r = refreshBlueprint({ root, now, run });
    if (!r.ok || r.notes.length) notes.push(...r.problems);
    changed.push(join(blueprintDir(root), 'BLUEPRINT.md'));
  } else if (!withBlueprint) notes.push('This product has no Blueprint (docs/blueprint/), so no roadmap rows were added.');

  const L = [];
  if (started.length) L.push(`Started ${started.length}:`, ...started.map((s) => `- ${s}`));
  if (waiting.length) L.push(`Waiting ${waiting.length}:`, ...waiting.map((s) => `- ${s}`));
  if (failed.length) L.push(`Couldn't start ${failed.length} (say Go again to retry):`, ...failed.map((s) => `- ${s}`));
  if (!started.length && !waiting.length && !failed.length) L.push('Every card in this plan has already started.');
  if (changed.length) L.push(`Roadmap files changed in ${root}: ${changed.map((p) => p.slice(root.length + 1)).join(', ')}. Commit them with the next roadmap change.`);
  L.push(...notes);
  return { ok: failed.length === 0, text: L.join('\n'), started, waiting, failed, changed };
}
