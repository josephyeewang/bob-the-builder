#!/usr/bin/env node
// tick-row.mjs — after a pull request merges, mark its card's roadmap row done (ADOPTION-PLAN §4 piece 7, L1372).
//
// The merge gate calls it with the merged pull request (repo, number, merge commit). It finds the card the front door
// started for that pull request (the card file cards-store.mjs keeps; when the card file doesn't know the number yet,
// it asks AO which of the cards' sessions opened it), sets the card's row to done with the merge date and a receipt
// naming the pull request and the merge commit, rebuilds the Blueprint page at that commit, and runs the Blueprint's
// checks. A check this change breaks puts the row back as it was and refuses. Running it again for the same pull
// request changes nothing (idempotent). A pull request no card is linked to is refused in plain words, and nothing
// changes. Committing the changed files is the caller's: it returns which files changed.
//
//   import { tickRow } from './tick-row.mjs';
//   await tickRow({ repo, number, sha, root, stateDir, fs, ao, now })
//     → { ok: true, already?: true, changed: [paths], text } | { ok: false, reason, text, unlinked?, missing? }
//   (unlinked: no card started from /idea is linked to the pull request; missing: the card's row file isn't there.)
//
//   node orchestrate/ao/blueprint/tick-row.mjs --repo owner/name --pr 12 --sha <merge commit> --root <product checkout>
//        [--now <ISO time>] [--state-dir <dir>] [--no-ao] [--json]
//   Exit: 0 done (or already done) · 1 refused · 2 usage or setup error

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aoClient } from '../front-door/ao-client.mjs';
import { cardList, loadAll, saveIdea } from '../front-door/cards-store.mjs';
import { REPO_NAME, nodeFs, readConfig } from '../front-door/config.mjs';
import { cardBranch } from '../front-door/idea-plan.mjs';
import { blueprintDir, hasBlueprint, readRow, refreshBlueprint, rowPath, rowProblems, rowYaml, runScript } from './rows.mjs';

const SHA = /^[0-9a-f]{7,40}$/i;
export const receiptFor = (repo, number, sha) => `merged ${repo}#${number} at ${String(sha).slice(0, 12)}`;
const refuse = (reason) => ({ ok: false, reason, text: `Roadmap not changed: ${reason}.` });
const prMatches = (repo, number) => (pr) => pr?.number === number
  && (String(pr.repo ?? '').toLowerCase() === repo.toLowerCase() || String(pr.url ?? '').toLowerCase().includes(`/${repo.toLowerCase()}/pull/${number}`));

/**
 * The one card the pull request belongs to. → { state, card, how } | { reason }
 * Card ids are unique only within an idea (two ideas can both have C-10), so a card is never found by its id alone:
 * first by the pull request's branch, idea/<idea>/<card> (spawnRequest's cardBranch), which names both; then by the
 * pull request numbers the card files keep; then, when `ao` is given, by asking AO which card's session opened it.
 */
export async function findCard({ repo, number, stateDir, fs, ao, branch = null }) {
  const { ideas, unread } = loadAll({ stateDir, repo, fs });
  if (branch) {
    for (const state of ideas) for (const card of cardList(state)) if (cardBranch(state.idea, card.id) === branch) return { state, card, how: 'branch' };
  }
  const hits = [];
  for (const state of ideas) for (const card of cardList(state)) {
    if ((card.doc.prs ?? []).includes(number) || card.doc.merged?.number === number) hits.push({ state, card });
  }
  let unasked = 0;
  if (!hits.length && ao) {
    for (const state of ideas) for (const card of cardList(state)) {
      if (!card.doc.session) continue;
      const r = await ao.sessionPRs(card.doc.session);
      if (!r.ok && card.doc.state !== 'merged') unasked += 1;
      if (r.ok && Array.isArray(r.body?.prs) && r.body.prs.some(prMatches(repo, number))) hits.push({ state, card });
    }
  }
  if (hits.length > 1) return { reason: `${repo}#${number} is linked to more than one card (${hits.map((h) => `${h.state.idea}/${h.card.id}`).join(', ')}), so which row to mark can't be told` };
  // AO not answering for a card still building: the pull request may be that card's, so this isn't a plain "no card".
  if (!hits.length && unasked) return { reason: `AO didn't answer for ${unasked} card(s) still building, so whether ${repo}#${number} belongs to one can't be told yet` };
  if (!hits.length) return { unlinked: true, reason: `${repo}#${number} isn't linked to any card started from /idea${unread.length ? ` (and ${unread.length} card file(s) couldn't be read: ${unread.join('; ').slice(0, 300)})` : ''}, so there is no row to mark done` };
  return { ...hits[0], how: 'number' };
}

export async function tickRow({ repo, number, sha, root, stateDir, fs = nodeFs, ao = null, now, run = runScript }) {
  if (!REPO_NAME.test(String(repo ?? ''))) return refuse(`"${String(repo).slice(0, 80)}" is not a repo written owner/name`);
  if (!Number.isInteger(number) || number < 1) return refuse(`"${String(number).slice(0, 20)}" is not a pull request number`);
  if (!SHA.test(String(sha ?? ''))) return refuse(`"${String(sha).slice(0, 60)}" is not a commit hash`);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(String(now ?? ''))) return refuse('the time of the merge must be an ISO time');
  const on = now.slice(0, 10);
  const found = await findCard({ repo, number, stateDir, fs, ao });
  if (found.reason) return { ...refuse(found.reason), unlinked: found.unlinked === true };
  const { state, card } = found;
  const merged = () => {
    const c = state.cards[card.id];
    if (c.doc.state === 'merged' && c.doc.merged?.number === number) return;
    c.doc = { ...c.doc, state: 'merged', merged: { number, sha, on }, prs: [...new Set([...(c.doc.prs ?? []), number])] };
    c.rev += 1;
    saveIdea({ stateDir, state, fs });
  };
  const rowId = card.doc.row;
  const name = `${state.idea}/${card.id}`;
  if (!hasBlueprint(root, fs)) { merged(); return { ok: true, changed: [], text: `Card ${name} is marked merged. ${root} has no Blueprint (docs/blueprint/), so there is no roadmap row to mark.` }; }
  const cur = readRow(root, rowId, fs);
  if (!cur.ok) { merged(); return { ...refuse(`card ${name} is marked merged, but ${cur.reason}`), missing: cur.missing === true }; }
  const receipt = receiptFor(repo, number, sha);
  const receipts = Array.isArray(cur.row.receipts) ? cur.row.receipts.map(String) : [];
  if (cur.row.status === 'done' && receipts.some((r) => r.startsWith(`merged ${repo}#${number} `))) {
    merged();
    return { ok: true, already: true, changed: [], text: `Row ${rowId} was already done for ${repo}#${number}; nothing changed.` };
  }
  const next = { ...cur.row, status: 'done', date: on, receipts: [...receipts, receipt] };
  const bad = rowProblems(next);
  if (bad.length) return refuse(`row ${rowId} can't be marked done: ${bad.join('; ')}`);
  const before = run('fact-twice-check.mjs', [root]);
  const file = rowPath(root, rowId);
  fs.write(file, rowYaml(next));
  const checked = refreshBlueprint({ root, commit: sha.slice(0, 12), now, run, factTwiceBefore: before });
  if (!checked.ok) {
    fs.write(file, cur.text);
    refreshBlueprint({ root, commit: sha.slice(0, 12), now, run, factTwiceBefore: before });
    return refuse(`marking row ${rowId} done broke a Blueprint check, so the row was put back: ${checked.problems.join(' ')}`);
  }
  merged();
  const changed = [file, path.join(blueprintDir(root), 'BLUEPRINT.md')];
  return { ok: true, changed, text: [`Row ${rowId} (card ${name}) is done: ${receipt}, ${on}. Blueprint page rebuilt at ${sha.slice(0, 12)}.`, ...checked.notes].join('\n') };
}

// ── the command line ──────────────────────────────────────────────────────────────────────────────────────────────
export function parseArgs(argv) {
  const o = { json: false, useAo: true };
  const flags = { '--repo': 'repo', '--pr': 'pr', '--sha': 'sha', '--root': 'root', '--now': 'now', '--state-dir': 'stateDir' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--no-ao') o.useAo = false;
    else if (a in flags && i + 1 < argv.length) o[flags[a]] = argv[++i];
    else return { error: `unknown or incomplete argument "${a}"` };
  }
  for (const k of ['repo', 'pr', 'sha', 'root']) if (!o[k]) return { error: `--${k} is needed` };
  o.number = /^\d+$/.test(o.pr) ? Number(o.pr) : NaN;
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.error) { console.error(`tick-row: ${o.error}\nusage: tick-row.mjs --repo owner/name --pr <n> --sha <merge commit> --root <product checkout> [--now <ISO>] [--state-dir <dir>] [--no-ao] [--json]`); process.exit(2); }
  const root = path.resolve(o.root);
  const cfg = readConfig(root);
  if (!cfg.ok && !o.stateDir) { console.error(`tick-row: ${cfg.reason}; pass --state-dir to run without it`); process.exit(2); }
  const stateDir = o.stateDir ? path.resolve(o.stateDir) : cfg.config.stateDir;
  const ao = o.useAo && cfg.ok ? aoClient({ baseUrl: cfg.config.aoUrl }) : null;
  const r = await tickRow({ repo: o.repo, number: o.number, sha: o.sha, root, stateDir, ao, now: o.now ?? new Date().toISOString() });
  console.log(o.json ? JSON.stringify(r) : r.text);
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) main();
