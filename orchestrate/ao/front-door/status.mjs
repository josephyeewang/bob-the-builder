// status.mjs — "where are we?": every card the front door started for this product, in plain words, one line each:
// what AO says its worker is doing, its pull request, and whether the review stamp covers the pull request's latest
// commit.
//
// AO's words are its own read model (SessionView.displayStatus, e.g. "Working", "CI failing", "Mergeable"; domain/
// session.go:738), and its pull requests come from GET /sessions/{id}/pr (repo, number, state, headSha). The stamp is
// read through `stampOf({ repo, sha })`, which answers 'stamped' | 'none' | 'unknown'. The default asks GitHub for the
// "bob/review" commit status, the stamp reviewer's public mirror of its stamp (ADOPTION-PLAN §5.3); the merge gate
// trusts the stamp file, not this mirror, so this line is for reading, never for deciding a merge.

import { execFileSync } from 'node:child_process';
import { cardList, loadAll, waitingOn } from './cards-store.mjs';
import { REPO_NAME } from './config.mjs';

export const STAMP_CONTEXT = 'bob/review';

/** The default stamp read: the latest "bob/review" status on that commit, through the owner's gh login. */
export function ghStampOf({ repo, sha }) {
  if (!REPO_NAME.test(String(repo)) || !/^[0-9a-f]{7,40}$/i.test(String(sha))) return 'unknown';
  try {
    const out = execFileSync('gh', ['api', `repos/${repo}/commits/${sha}/status`, '--jq', `[.statuses[] | select(.context == "${STAMP_CONTEXT}")][0].state // "none"`], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out === 'success' ? 'stamped' : out === 'none' || out === 'pending' || out === 'failure' || out === 'error' ? 'none' : 'unknown';
  } catch { return 'unknown'; }
}

const STAMP_WORDS = { stamped: 'review stamp: 0 problems on this exact version', none: 'no review stamp on this version yet', unknown: 'review stamp unknown (GitHub didn\'t answer)' };

/** Remembers the pull request numbers a card's session opened, so tick-row finds the card without asking AO. */
const notePRs = (card, prs) => {
  const nums = [...new Set([...(card.doc.prs ?? []), ...prs.map((p) => p.number).filter(Number.isInteger)])].sort((a, b) => a - b);
  const grew = nums.length !== (card.doc.prs ?? []).length;
  card.doc.prs = nums;
  return grew;
};

async function cardLine({ state, card, repo, ao, stampOf }) {
  const d = card.doc;
  const head = `${card.id} ${d.title ?? ''}`.trim();
  if (d.state === 'merged') return { text: `${head}: merged (${repo}#${d.merged?.number} at ${String(d.merged?.sha ?? '').slice(0, 12)}, ${d.merged?.on}); roadmap row ${d.row} done` };
  if (d.state === 'draft') {
    if (d.start_error) return { text: `${head}: couldn't start (${d.start_error}); say Go again to retry` };
    const wait = waitingOn(state, card);
    return { text: `${head}: ${wait.length ? `waiting for ${wait.join(' and ')} to merge` : 'not started yet; say Go to start it'}` };
  }
  const s = await ao.session(d.session);
  if (!s.ok) return { text: `${head}: AO session ${d.session}; live status unknown (${s.reason})` };
  const doing = s.body?.session?.displayStatus ?? s.body?.session?.status ?? 'status not given';
  const p = await ao.sessionPRs(d.session);
  const prs = p.ok && Array.isArray(p.body?.prs) ? p.body.prs : [];
  const grew = notePRs(card, prs);
  if (!prs.length) return { text: `${head}: ${doing}; no pull request yet`, grew };
  const parts = [];
  for (const pr of prs) {
    const stamp = pr.state === 'open' || pr.state === 'draft' ? (pr.headSha ? STAMP_WORDS[stampOf({ repo, sha: pr.headSha })] ?? STAMP_WORDS.unknown : STAMP_WORDS.unknown) : null;
    parts.push(`pull request #${pr.number} ${pr.state}${pr.ci?.state ? `, checks ${pr.ci.state}` : ''}${stamp ? `, ${stamp}` : ''}`);
  }
  return { text: `${head}: ${doing}; ${parts.join('; ')}`, grew };
}

/**
 * The answer to "where are we?" for one product, optionally one idea. `save(state)` keeps pull request numbers it
 * learned. → { text }
 */
export async function whereAreWe({ config, fs, ao, stampOf = ghStampOf, idea = null, save = null }) {
  const { ideas, unread } = loadAll({ stateDir: config.stateDir, repo: config.repo, fs });
  const chosen = idea ? ideas.filter((s) => s.idea === idea) : ideas;
  const L = [];
  if (!chosen.length) L.push(idea ? `No idea called ${idea} has been started for ${config.repo}.` : `Nothing has been started from /idea for ${config.repo} yet.`);
  for (const state of chosen) {
    const cards = cardList(state);
    const merged = cards.filter((c) => c.doc.state === 'merged').length;
    L.push(`${state.idea}: ${merged} of ${cards.length} card${cards.length === 1 ? '' : 's'} merged. "${String(state.said ?? '').replace(/\s+/g, ' ').slice(0, 100)}"`);
    let grew = false;
    for (const card of cards) {
      const r = await cardLine({ state, card, repo: config.repo, ao, stampOf });
      grew = grew || r.grew;
      L.push(`- ${r.text}`);
    }
    if (grew && save) save(state);
  }
  for (const u of unread) L.push(`Couldn't read: ${u}`);
  return { text: L.join('\n') };
}
