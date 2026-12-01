// cards-store.mjs — the link between an idea's cards, the AO sessions that build them, their pull requests and their
// roadmap rows (the one piece of M9's Record this layer keeps, ADOPTION-PLAN §8: "the Blueprint row ↔ card link only").
//
// One JSON file per idea: <stateDir>/<owner>__<name>/idea-<idea id>.json. It sits in the owner's home, not the
// product's repo, so the front door and the merge gate (both run as the owner, on the same Mac) read the same file
// whichever checkout they work in, and nothing here needs a commit. AO keeps the sessions themselves.
//
//   { idea, repo, said, plan_sha256, milestone, cards: { <card id>: { doc, rev } } }
//   doc: M9 plan-cards.mjs's card doc (state, module, depends_on, what, tier, files, done_when, brief, plan_sha256)
//        plus title, ai { harness, model, effort }, row, and, once started: session, started_at; start_error;
//        prs: [numbers]; merged: { number, sha, on }.
//   doc.state: draft (not started) → started (AO has a session) → merged (its pull request merged; row done).

import { join } from 'node:path';

export const IDEA_FILE = /^idea-([a-z0-9][a-z0-9-]{0,39})\.json$/;
export const repoFolder = (stateDir, repo) => join(stateDir, String(repo).replace('/', '__'));
export const ideaPath = (stateDir, repo, idea) => join(repoFolder(stateDir, repo), `idea-${idea}.json`);

/** → { ok: true, state } (a new empty one when there is no file yet) | { ok: false, reason } */
export function loadIdea({ stateDir, repo, idea, fs }) {
  const p = ideaPath(stateDir, repo, idea);
  if (!fs.exists(p)) return { ok: true, state: { idea, repo, said: null, plan_sha256: null, milestone: null, cards: {} }, fresh: true };
  try {
    const s = JSON.parse(fs.read(p));
    if (s?.idea !== idea || s?.repo !== repo || !s.cards || typeof s.cards !== 'object') return { ok: false, reason: `${p} isn't the card file for ${repo} idea ${idea}` };
    seen.set(s, copy(s));
    return { ok: true, state: s };
  } catch (e) { return { ok: false, reason: `${p} can't be read (${String(e?.message ?? e).slice(0, 160)})` }; }
}

// What each loaded idea file held when it was read. A save writes back only what its writer changed since then, on top
// of the file as it is now: 1 Dec run 5, "where are we?" read the file, spent ~2 min asking AO and GitHub, then saved
// its whole copy, and put back C-01 "started" and C-21 "draft" over the gate's C-01 "merged" and C-21 "started".
const seen = new WeakMap();
const copy = (x) => JSON.parse(JSON.stringify(x));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Field by field: what this writer left as it read it takes the file's current value. `state` is changed in place. */
function mergeInto(state, base, disk) {
  for (const k of new Set([...Object.keys(state), ...Object.keys(disk)])) {
    if (k === 'cards' || !same(state[k], base[k])) continue;
    if (k in disk) state[k] = disk[k]; else delete state[k];
  }
  const was = base.cards ?? {};
  for (const id of new Set([...Object.keys(state.cards), ...Object.keys(disk.cards)])) {
    const mine = state.cards[id]; const theirs = disk.cards[id];
    if (!mine) { if (!was[id] && theirs) state.cards[id] = theirs; continue; } // another writer's new card; one this writer dropped stays dropped
    if (!theirs) { if (was[id] && same(mine, was[id])) delete state.cards[id]; continue; }
    const d = mine.doc; const wd = was[id]?.doc ?? {}; const td = theirs.doc ?? {};
    for (const f of new Set([...Object.keys(d), ...Object.keys(td)])) {
      if (!same(d[f], wd[f])) continue;
      if (f in td) d[f] = td[f]; else delete d[f];
    }
    mine.rev = Math.max(mine.rev ?? 0, theirs.rev ?? 0);
  }
}

export function saveIdea({ stateDir, state, fs }) {
  const p = ideaPath(stateDir, state.repo, state.idea);
  let disk = null;
  try { if (fs.exists(p)) disk = JSON.parse(fs.read(p)); } catch { disk = null; }
  if (disk?.cards && typeof disk.cards === 'object') mergeInto(state, seen.get(state) ?? { cards: {} }, disk);
  fs.write(p, `${JSON.stringify(state, null, 2)}\n`);
  seen.set(state, copy(state));
}

/** Every idea file of one repo. → { ideas: [state], unread: [plain reasons] } */
export function loadAll({ stateDir, repo, fs }) {
  const ideas = [];
  const unread = [];
  for (const name of fs.list(repoFolder(stateDir, repo)).sort()) {
    const m = IDEA_FILE.exec(name);
    if (!m) continue;
    const r = loadIdea({ stateDir, repo, idea: m[1], fs });
    if (r.ok) ideas.push(r.state); else unread.push(r.reason);
  }
  return { ideas, unread };
}

/** Plan order: the cards as the plan listed them (wave, then id). */
export const cardList = (state) => Object.entries(state.cards).map(([id, c]) => ({ id, ...c })).sort((a, b) => (a.doc.wave ?? 0) - (b.doc.wave ?? 0) || (a.id < b.id ? -1 : 1));

/** A card's cards it waits for that haven't merged yet. */
export const waitingOn = (state, card) => (card.doc.depends_on ?? []).filter((d) => state.cards[d]?.doc.state !== 'merged');
