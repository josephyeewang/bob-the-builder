// A worker that stopped with no pull request (1 Dec test: its push failed, it told the orchestrator it was blocked, and
// it went idle, with nothing but "Idle" to show for it). Each gate pass looks at every started card with no pull
// request; when AO says its worker has stopped (ao-client.mjs isStopped) for more than IDLE_ALERT_MS, the owner is alerted
// once for that card's session, with the worker's own last words, and the gate tries one restart: exit-agent, then
// resume-agent. AO may refuse either (it answered SERVICE_UNAVAILABLE and "No signal" in that test), so the restart is
// best-effort and the alert goes out whatever it does. The card file remembers the session it alerted for.
//
// A worker that is gone for good while its pull request waits on it (1 Dec test: two pull requests blocked by the review,
// their workers Terminated, so the findings comment reached no one and the gate said "not reviewed" every pass): when AO
// says the card's session has ended (isGone) and an open pull request of the card is blocked by the review, failing its
// checks, or in conflict, the owner is alerted once for that session, with what to do: close it and say Go again, which
// re-runs a card whose worker ended with no pull request open (go.mjs startReady). A worker that has stopped (isStopped)
// for IDLE_ALERT_MS while its pull request waits on it gets the same one alert, saying to tell it what to fix in AO.
//
// A worker that never did its first turn (1 Dec run 3: 5 of 20 Claude Code sessions started in one ~9 s burst never
// sent AO a single hook call, not even SessionStart, until the 3-min restart; after it they worked): once AO has heard
// nothing from it for NO_TURN_MS since it started, the gate gives it the same exit-then-resume, once per session, quietly
// (a log line, no alert). AO's own word for it is "No signal" (its 90 s grace, contract/status.go silentPastGrace); before
// that, AO's session still shows the activity it was created with (idle, lastActivityAt = createdAt,
// session_manager/manager.go seedRecordWithDefault), which no hook has moved. The 3-min rule above still applies after.

import { aoClient, isGone, isStopped, lastWords } from '../front-door/ao-client.mjs';
import { readPr, checkState, isStampStatus } from './github.mjs';
import { listStamps } from '../review/stamp.mjs';
import { readReviewed } from '../review/review.mjs';
import { nodeFs } from '../front-door/config.mjs';
import { cardList, loadAll, saveIdea } from '../front-door/cards-store.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { alert } from './alert.mjs';

export const IDLE_ALERT_MS = 3 * 60_000;
export const NO_TURN_MS = 75_000;

/** Whether AO's session view says its worker has never reported anything since it was created or restarted. */
export function noFirstTurn(s, now) {
  if (s?.displayStatus === 'No signal' || s?.status === 'no_signal') return true;
  const made = pastTime(s?.createdAt, now);
  const last = pastTime(s?.activity?.lastActivityAt, now);
  return s?.activity?.state === 'idle' && made !== null && last !== null && Math.abs(last - made) <= 2_000;
}
export const idleKey = (repo, idea, card) => `idle-worker ${repo} ${idea}/${card}`;
export const goneKey = (repo, idea, card, n) => `worker-gone ${repo} ${idea}/${card} #${n}`;

/** Why an open pull request waits on its worker, or null: blocked by the review, failing checks, or a conflict. */
export async function waitsOnWorker({ cfg, io, repo, n }) {
  const v = await readPr(io, repo, n);
  if (v.state !== 'OPEN' || listStamps(cfg.stampDir, repo).stamps.some((x) => x.pr === n && x.sha === v.head)) return null;
  const rev = readReviewed(cfg, repo, v.head);
  if (rev?.result === 'material') return `the review found ${rev.material} Material problem(s) at ${String(v.head).slice(0, 7)}`;
  const failed = v.checks.filter((c) => !isStampStatus(c) && checkState(c) === 'failed');
  if (failed.length) return `${failed.length} check(s) failing`;
  if (v.mergeable === 'CONFLICTING') return 'a merge conflict';
  return null;
}

const tryCall = async (fn) => {
  try { const r = await fn(); return r?.ok ? 'done' : `refused (${String(r?.reason ?? 'no answer').slice(0, 160)})`; } catch (e) { return `failed (${String(e?.message ?? e).slice(0, 160)})`; }
};

/** One look at every started card. `deps`: fs and makeAo (tests). → log lines. */
export async function watchIdle({ cfg, io, deps = {} }) {
  const fs = deps.fs ?? nodeFs;
  const ao = (deps.makeAo ?? ((port) => aoClient({ baseUrl: `http://127.0.0.1:${port}/api/v1` })))(cfg.frontDoor.aoPort);
  const now = io.now().getTime();
  const lines = [];
  for (const rc of cfg.repos) {
    for (const state of loadAll({ stateDir: cfg.frontDoor.stateDir, repo: rc.repo, fs }).ideas) {
      let changed = false;
      for (const card of cardList(state)) {
        const d = state.cards[card.id].doc;
        if (d.state !== 'started' || !d.session || (d.idle_alerted === d.session && d.gone_alerted === d.session)) continue;
        const s = await ao.session(d.session);
        const name = `${state.idea}/${card.id}`;
        const gone = isGone(s);
        const prsOf = async () => { const p = await ao.sessionPRs(d.session); return [...new Set([...(d.prs ?? []), ...(p.ok && Array.isArray(p.body?.prs) ? p.body.prs.map((x) => x?.number) : [])].filter(Number.isInteger))]; };
        // 1 Dec run 5: #175 and #176 were blocked by the review while their workers sat stopped ("Idle", not ended) for
        // good, and no alert went out: a worker that has stopped for IDLE_ALERT_MS is waited on as one that has ended.
        const stoppedFor = now - Math.max(pastTime(s.body?.session?.activity?.lastActivityAt, now) ?? -Infinity, pastTime(d.started_at, now) ?? -Infinity);
        const stopped = !gone && s.ok && isStopped(s.body?.session) && stoppedFor > IDLE_ALERT_MS;
        const nums = (gone || stopped) && d.gone_alerted !== d.session ? await prsOf() : [];
        let told = false;
        for (const n of nums) {
          let why = null;
          try { why = await waitsOnWorker({ cfg, io, repo: rc.repo, n }); } catch { /* GitHub didn't answer: next pass */ }
          if (!why) continue;
          const link = `https://github.com/${rc.repo}/pull/${n}`;
          const said = `AO session ${d.session} says "${s.body?.session?.displayStatus ?? 'not found'}"`;
          const a = await alert(gone
            ? `Card ${name} in ${rc.repo}: pull request #${n} waits on its worker (${why}), but the worker has ended (${said}), so nothing will fix it. To re-run the card: close #${n} (${link}), then say Go again on the idea's plan; Go starts a fresh worker for a card whose worker ended with no pull request open.`
            : `Card ${name} in ${rc.repo}: pull request #${n} waits on its worker (${why}), but the worker has stopped (${said}), so nothing is fixing it. Open AO session ${d.session} and tell it what to fix: ${link}`, goneKey(rc.repo, state.idea, card.id, n), { cfg, io });
          if (a.sent || a.deduped) { d.gone_alerted = d.session; changed = true; }
          lines.push(`${rc.repo} card ${name}: #${n} waits on a worker that has ${gone ? 'ended' : 'stopped'}; owner ${a.sent || a.deduped ? 'alerted' : `not alerted yet (${a.error})`}`);
          told = true;
          break;
        }
        if (gone ? nums.length : told) continue;
        if (d.idle_alerted === d.session) continue;
        if (!s.ok || !isStopped(s.body?.session)) continue;
        const p = await ao.sessionPRs(d.session);
        if (!p.ok || (Array.isArray(p.body?.prs) && p.body.prs.length)) continue;
        const age = now - Math.max(pastTime(s.body.session.createdAt, now) ?? -Infinity, pastTime(d.started_at, now) ?? -Infinity);
        if (d.noturn_restarted !== d.session && noFirstTurn(s.body.session, now) && age > NO_TURN_MS) {
          let retry = 'not tried';
          try {
            const exit = await tryCall(() => ao.exitAgent(d.session));
            const resume = await tryCall(() => ao.resumeAgent(d.session));
            retry = `stopping it ${exit}, starting it again ${resume}`;
          } finally {
            d.noturn_restarted = d.session;
            changed = true;
            lines.push(`${rc.repo} card ${name}: no first turn ${Math.round(age / 1000)} s after it started; restart: ${retry}`);
          }
          continue;
        }
        // Stopped since its last activity, but never counted from before the card started.
        const since = Math.max(pastTime(s.body.session.activity?.lastActivityAt, now) ?? -Infinity, pastTime(d.started_at, now) ?? -Infinity);
        if (!(now - since > IDLE_ALERT_MS)) continue;
        let said = null;
        try { said = await lastWords(ao, d.session); } catch { /* the alert goes out without them */ }
        let retry = 'not tried';
        try {
          const exit = await tryCall(() => ao.exitAgent(d.session));
          const resume = await tryCall(() => ao.resumeAgent(d.session));
          retry = `stopping it ${exit}, starting it again ${resume}`;
        } finally {
          const mins = Math.round((now - since) / 60_000);
          await alert(`Card ${name} in ${rc.repo} has stopped for ${Number.isFinite(mins) ? `${mins} min` : 'a while'} with no pull request (AO says "${s.body.session.displayStatus ?? s.body.session.activity?.state}"). ${said ? `It last said: "${said}"` : 'AO gave none of its last words.'} One automatic restart: ${retry}. ${gone ? `Its AO session ${d.session} has ended, so say Go again on the idea's plan to re-run the card.` : `If it doesn't open a pull request soon, look at AO session ${d.session}.`}`, idleKey(rc.repo, state.idea, card.id), { cfg, io });
          d.idle_alerted = d.session;
          changed = true;
          lines.push(`${rc.repo} card ${name}: stopped with no pull request; owner alerted; restart: ${retry}`);
        }
      }
      if (changed) saveIdea({ stateDir: cfg.frontDoor.stateDir, state, fs });
    }
  }
  return lines;
}
