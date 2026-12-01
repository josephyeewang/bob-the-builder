// The merge gate (L1372, adoption plan §4 row 5 and §5), a launchd job as the owner, once a minute. It is the only thing
// that merges. A pull request merges only when, on one reading of it:
//   - its checks are green on its current head (github.mjs checksGreen);
//   - a stamp from the owner's stamp folder names this repository, this pull request and exactly that head;
//   - it is routine, or it is ask-type and the owner commented "/merge" after the stamp was written;
// and the merge itself names that head (`gh pr merge --match-head-commit <stamped sha>`), so a commit pushed after the
// reading is refused by GitHub too. After a merge it calls the repository's deploy hook, if one is set; the hook's
// address is read from an owner-only file and never printed. Then it marks the card's roadmap row done and pushes that
// to the base branch as the owner (roadmap.mjs, L1375); a pull request no /idea card is linked to is a NOTE in the log.
// A merge GitHub answers with a passing error (5xx, "Something went wrong") is tried once more ~3 s later; gh failing
// after the merge itself (deleting the branch) still counts as merged. The owner is alerted (alert.mjs, once a day per key) when a pull request waits for "/merge", when its head moved past
// its stamp, when GitHub refuses a merge, when the deploy hook fails, and when gh is signed in as someone else.

import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listStamps } from '../review/stamp.mjs';
import { readReviewed } from '../review/review.mjs';
import { readOwnerFile } from '../review/config.mjs';
import { openPrs, readPr, checksGreen, removedAndPaths } from './github.mjs';
import { alert } from './alert.mjs';
import { sweepMerged, tickPending } from './roadmap.mjs';
import { registerSecret } from '../../shared/secret-guard.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { withLock } from './lock.mjs';
import { watchIdle } from './idle.mjs';
import { nodeFs } from '../front-door/config.mjs';
import { cardList, loadAll, waitingOn } from '../front-door/cards-store.mjs';
import { cardBranch } from '../front-door/idea-plan.mjs';

const short = (sha) => String(sha).slice(0, 7);
const linkOf = (repo, n) => `https://github.com/${repo}/pull/${n}`;

/** A path pattern: `*` within one folder, `**` across folders, `?` one character. */
export function globMatch(pattern, path) {
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(path);
}

/** Why this pull request must wait for the owner's "/merge": [] when it is routine. */
export async function askReasons({ cfg, io, repo, view, stamp }) {
  const why = new Map();
  const add = (name, how) => { if (!why.has(name)) why.set(name, `${name} (${how})`); };
  for (const t of cfg.askTypes) for (const l of t.labels) if (view.labels.includes(l)) add(t.name, `label ${l}`);
  if (cfg.askTypes.some((t) => t.paths.length || t.removedFiles)) {
    let files;
    try { files = await removedAndPaths(io, repo, view.number); } catch { files = null; }
    if (!files) add('unknown', 'the list of changed files could not be read');
    else for (const t of cfg.askTypes) {
      const hit = files.paths.find((p) => t.paths.some((g) => globMatch(g, p)));
      if (hit) add(t.name, `touches ${hit}`);
      if (t.removedFiles && files.removed.length) add(t.name, `removes ${files.removed[0]}${files.removed.length > 1 ? ` and ${files.removed.length - 1} more` : ''}`);
    }
  }
  if (stamp.ask === null) add('unclassified', 'the reviewer did not say whether it is ask-type');
  else for (const c of stamp.ask) add(c, 'the reviewer says so');
  return [...why.values()];
}

/** The owner's "/merge": a comment by the owner's login, first line "/merge", made after the stamp. */
export function ownerSaidMerge(comments, owner, stampTime, now) {
  const after = pastTime(stampTime, now);
  if (after === null) return false;
  return comments.some((c) => c.author === owner && /^\/merge\s*$/.test(c.body.trim().split('\n')[0].trim()) && (pastTime(c.at, now) ?? -Infinity) > after);
}

export const NOT_REVIEWED = 'not reviewed at this commit yet';

/** One pull request. → { action: 'merged'|'wait'|'refused'|'skip', why } */
export async function gatePr({ cfg, io, rc, n }) {
  const repo = rc.repo;
  const view = await readPr(io, repo, n);
  if (view.state !== 'OPEN' || view.draft || view.base !== rc.base) return { action: 'skip', why: 'not an open pull request into the base branch' };
  const g = checksGreen(view.checks, { allowNoChecks: rc.allowNoChecks });
  if (!g.green) return { action: 'wait', why: g.why };
  const now = io.now().getTime();
  const mine = listStamps(cfg.stampDir, repo).stamps.filter((s) => s.pr === n);
  const stamp = mine.find((s) => s.sha === view.head);
  if (!stamp) {
    const old = mine.filter((s) => s.sha !== view.head).sort((a, b) => (pastTime(b.time, now) ?? 0) - (pastTime(a.time, now) ?? 0))[0];
    if (!old) {
      // 1 Dec run 5: #175 and #176 were reviewed and blocked, and every pass said "not reviewed" all the same.
      const rev = readReviewed(cfg, repo, view.head);
      return { action: 'wait', why: rev?.result === 'material' ? `blocked by review: ${rev.material} Material problem(s) at ${short(view.head)}` : NOT_REVIEWED };
    }
    await alert(`${repo}#${n} changed after its review: the stamp is for ${short(old.sha)}, the pull request is now at ${short(view.head)}. Nothing merges until the new commit is reviewed: ${linkOf(repo, n)}`, `stamp-mismatch ${repo}#${n} ${short(view.head)}`, { cfg, io });
    return { action: 'refused', why: `stamp is for ${short(old.sha)}, head is ${short(view.head)}` };
  }
  if (view.mergeable === 'CONFLICTING') return { action: 'wait', why: 'it conflicts with the base branch' };
  const ask = await askReasons({ cfg, io, repo, view, stamp });
  if (ask.length && !ownerSaidMerge(view.comments, cfg.ownerLogin, stamp.time, now)) {
    await alert(`${repo}#${n} ("${view.title}") is reviewed with 0 Material at ${short(stamp.sha)} and waits for you, because: ${ask.join('; ')}. To merge it, comment /merge on the pull request (the GitHub app works): ${linkOf(repo, n)}`, `merge-wait ${repo}#${n} ${short(stamp.sha)}`, { cfg, io });
    return { action: 'wait', why: `waits for /merge: ${ask.join('; ')}` };
  }
  const args = ['pr', 'merge', String(n), '--repo', repo, `--${cfg.merge.method}`, '--match-head-commit', stamp.sha];
  if (cfg.merge.deleteBranch) args.push('--delete-branch');
  let r = await io.gh(args);
  let merged = r.code === 0 || await mergedAt(io, repo, n, stamp.sha);
  // One retry, ~3 s later, for an error GitHub itself calls passing (1 Dec run 3: a GraphQL "Something went wrong" cost a
  // whole pass). Only after GitHub says the pull request is still open, and with the same --match-head-commit.
  if (!merged && isTransient(r.stderr)) {
    await (io.sleep ?? sleep)(MERGE_RETRY_MS);
    r = await io.gh(args);
    merged = r.code === 0 || await mergedAt(io, repo, n, stamp.sha);
  }
  if (!merged) {
    const said = String(r.stderr).trim().split('\n')[0].slice(0, 200);
    await alert(`GitHub refused to merge ${repo}#${n} at ${short(stamp.sha)}: ${said || `gh ended ${r.code}`}. ${linkOf(repo, n)}`, `merge-refused ${repo}#${n} ${short(stamp.sha)}`, { cfg, io });
    return { action: 'refused', why: said };
  }
  const at = io.now().toISOString();
  try { appendFileSync(join(cfg.stateDir, 'merged.jsonl'), `${JSON.stringify({ repo, pr: n, sha: stamp.sha, time: at, ask: ask.length > 0 })}\n`, { mode: 0o600 }); } catch { /* the merge stands; only the log line is lost */ }
  // gh merged but then failed to delete the branch (1 Dec run 3: #129, "failed to delete remote branch ... HTTP 500"):
  // the merge stands, so its row is ticked like any other; the branch is tried once more here, and left if that fails.
  const branchNote = r.code === 0 ? null : await deleteBranchAgain(io, repo, cfg.merge.deleteBranch ? view.branch : null, r.stderr);
  const deploy = await callDeployHook({ cfg, io, rc, n });
  return { action: 'merged', why: `merged at ${short(stamp.sha)}${branchNote ? `; ${branchNote}` : ''}${deploy ? `; ${deploy}` : ''}` };
}

export const MERGE_RETRY_MS = 3_000;
const sleep = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
/** An error GitHub itself calls passing: a 5xx, or GraphQL's "Something went wrong". Nothing else is retried. */
export const isTransient = (stderr) => /something went wrong|\bHTTP 5\d\d\b|\b50[234] (bad gateway|service unavailable|gateway time-?out)/i.test(String(stderr));

/** Whether GitHub says the pull request merged with `sha` as its head (gh may fail after the merge itself). */
async function mergedAt(io, repo, n, sha) {
  try { const v = await readPr(io, repo, n); return v.state === 'MERGED' && v.head === sha; } catch { return false; }
}

async function deleteBranchAgain(io, repo, branch, stderr) {
  const said = String(stderr).trim().split('\n')[0].slice(0, 160);
  if (!branch) return `gh ended with an error after the merge (${said})`;
  const d = await io.gh(['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`]);
  return d.code === 0 ? `its branch was deleted on a second try (gh said: ${said})` : `its branch ${branch} was not deleted (gh said: ${said}); left as it is`;
}

/** After a merge: the repository's deploy hook, if set. The address is never printed, not even in an error. */
export async function callDeployHook({ cfg, io, rc, n }) {
  if (!rc.deployHookFile) return null;
  let status = null;
  try {
    const url = registerSecret(readOwnerFile(rc.deployHookFile, 'the deploy hook file'));
    if (!url.startsWith('https://')) throw new Error('not https');
    const res = await io.fetch(url, { method: 'POST', signal: AbortSignal.timeout(30_000) });
    status = res.status;
    if (!res.ok) throw new Error('refused');
  } catch {
    await alert(`${rc.repo}#${n} merged, but its deploy hook ${status ? `answered HTTP ${status}` : 'could not be called'}, so production may not have updated. Check the deploy, or check the hook file the config names.`, `deploy-failed ${rc.repo}#${n}`, { cfg, io });
    return `deploy hook failed${status ? ` (HTTP ${status})` : ''}`;
  }
  return `deploy hook HTTP ${status}`;
}

/** Whether the card on `branch` (idea/<idea>/<card>) is the last card some unstarted card of its idea waits for. */
export function unblocksACard(cfg, repo, branch) {
  try {
    for (const state of loadAll({ stateDir: cfg.frontDoor.stateDir, repo, fs: nodeFs }).ideas) {
      const card = cardList(state).find((c) => cardBranch(state.idea, c.id) === branch);
      if (card && cardList(state).some((c) => c.doc.state === 'draft' && (c.doc.depends_on ?? []).includes(card.id) && waitingOn(state, c).every((id) => id === card.id))) return true;
    }
  } catch { /* the end of the pass still ticks it */ }
  return false;
}

/** One pass. → the log lines. `roadmap`: roadmap.mjs tickOne's deps (tests swap the pieces). */
export async function gatePass({ cfg, io, roadmap = {} }) {
  const said = [];
  const who = await io.gh(['api', 'user', '--jq', '.login']);
  const login = String(who.stdout).trim();
  if (who.code !== 0 || login !== cfg.ownerLogin) {
    const as = who.code === 0 ? login : 'no one (gh could not answer)';
    await alert(`The merge gate is signed in to GitHub as ${as}, not ${cfg.ownerLogin}, so it merged nothing. Sign gh in as ${cfg.ownerLogin} in the owner's account.`, 'gate-login', { cfg, io });
    return [`gh is signed in as ${as}; nothing merged`];
  }
  for (const rc of cfg.repos) {
    let prs;
    try { prs = await openPrs(io, rc.repo); } catch (e) { said.push(e.message); continue; }
    // Oldest first (gh lists newest first): the pull request that has waited longest merges first.
    const byNumber = (a, b) => a.number - b.number;
    const queue = prs.filter((p) => !p.draft && p.base === rc.base).sort(byNumber);
    // A stamp written after its pull request's turn in this pass (1 Dec run 4: #133's stamp landed 1 s after the pass
    // read it, and it waited a whole extra pass). After each pull request the stamps are read again, and one that has a
    // stamp now goes back in the queue, oldest first, once; gatePr makes every check again.
    const unstamped = [];
    while (queue.length) {
      const p = queue.shift();
      try {
        const r = await gatePr({ cfg, io, rc, n: p.number });
        said.push(`${rc.repo}#${p.number}: ${r.action}: ${r.why}`);
        if (r.action === 'wait' && r.why === NOT_REVIEWED && !p.again) unstamped.push(p);
        // A merge that was the last thing a card waited for: tick its row now, which starts that card, not at the
        // pass's end (1 Dec run 3: wave 2 waited for the whole pass). Other merges' rows still land together below.
        if (r.action === 'merged' && unblocksACard(cfg, rc.repo, p.branch)) {
          try { said.push(...await tickPending({ cfg, io, deps: roadmap })); } catch (e) { said.push(`roadmap rows: ${e.message}`); }
        }
      } catch (e) { said.push(`${rc.repo}#${p.number}: ${e.message}`); }
      if (!unstamped.length) continue;
      const stamped = new Set(listStamps(cfg.stampDir, rc.repo).stamps.map((s) => s.pr));
      for (const late of unstamped.filter((x) => stamped.has(x.number))) {
        unstamped.splice(unstamped.indexOf(late), 1);
        queue.push({ ...late, again: true });
        said.push(`${rc.repo}#${late.number}: its stamp came in during this pass: tried again now`);
      }
      queue.sort(byNumber);
    }
  }
  try { said.push(...await sweepMerged({ cfg, io })); } catch (e) { said.push(`merged cards: ${e.message}`); }
  try { said.push(...await tickPending({ cfg, io, deps: roadmap })); } catch (e) { said.push(`roadmap rows: ${e.message}`); }
  try { said.push(...await watchIdle({ cfg, io, deps: roadmap })); } catch (e) { said.push(`idle workers: ${e.message}`); }
  return said;
}

export const GATE_STALE_MS = 15 * 60_000;
export const GATE_RERUNS = 5;
/**
 * The stamp reviewer asks for a gate pass by writing this file and starting the gate's launchd job (review/run.mjs
 * kickGate). launchd ignores a start while the job runs, so a gate run checks the file before it ends: a stamp written
 * during a pass gets one more pass, never waits for the next minute.
 */
export const rerunFile = (cfg) => join(cfg.stateDir, 'gate.rerun');
export function askGateRerun(cfg, now = new Date()) { writeFileSync(rerunFile(cfg), `${now.toISOString()}\n`, { mode: 0o600 }); }

/** Passes under the lock: one, then one more each time a rerun was asked for during the last (up to GATE_RERUNS). */
async function passes({ cfg, io }) {
  const said = [];
  for (let i = 0; ; i += 1) {
    rmSync(rerunFile(cfg), { force: true });
    said.push(...await gatePass({ cfg, io }));
    if (i >= GATE_RERUNS || !existsSync(rerunFile(cfg))) return said;
    said.push('a stamp came in during this pass: one more pass');
  }
}

/**
 * One gate run under the gate's lock (launchd's job; a hand run shares it). While another run holds the lock it tries
 * again `retries` times, `waitMs` apart. → the log lines.
 */
export async function gateOnce({ cfg, io, retries = 0, waitMs = 5_000 }) {
  for (let i = 0; ; i += 1) {
    const r = await withLock(cfg.stateDir, 'gate', GATE_STALE_MS, () => passes({ cfg, io }));
    if (r.ran) return r.result;
    if (i >= retries) return [r.why];
    await new Promise((ok) => { setTimeout(ok, waitMs); });
  }
}
