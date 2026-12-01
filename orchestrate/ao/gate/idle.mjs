// A worker that stopped with no pull request (1 Dec test: its push failed, it told the orchestrator it was blocked, and
// it went idle, with nothing but "Idle" to show for it). Each gate pass looks at every started card with no pull
// request; when AO says its worker has stopped (ao-client.mjs isStopped) for more than IDLE_ALERT_MS, the owner is alerted
// once for that card's session, with the worker's own last words, and the gate tries one restart: exit-agent, then
// resume-agent. AO may refuse either (it answered SERVICE_UNAVAILABLE and "No signal" in that test), so the restart is
// best-effort and the alert goes out whatever it does. The card file remembers the session it alerted for.

import { aoClient, isStopped, lastWords } from '../front-door/ao-client.mjs';
import { nodeFs } from '../front-door/config.mjs';
import { cardList, loadAll, saveIdea } from '../front-door/cards-store.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { alert } from './alert.mjs';

export const IDLE_ALERT_MS = 3 * 60_000;
export const idleKey = (repo, idea, card) => `idle-worker ${repo} ${idea}/${card}`;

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
        if (d.state !== 'started' || !d.session || d.idle_alerted === d.session) continue;
        const s = await ao.session(d.session);
        if (!s.ok || !isStopped(s.body?.session)) continue;
        const p = await ao.sessionPRs(d.session);
        if (!p.ok || (Array.isArray(p.body?.prs) && p.body.prs.length)) continue;
        // Stopped since its last activity, but never counted from before the card started.
        const since = Math.max(pastTime(s.body.session.activity?.lastActivityAt, now) ?? -Infinity, pastTime(d.started_at, now) ?? -Infinity);
        if (!(now - since > IDLE_ALERT_MS)) continue;
        const name = `${state.idea}/${card.id}`;
        let said = null;
        try { said = await lastWords(ao, d.session); } catch { /* the alert goes out without them */ }
        let retry = 'not tried';
        try {
          const exit = await tryCall(() => ao.exitAgent(d.session));
          const resume = await tryCall(() => ao.resumeAgent(d.session));
          retry = `stopping it ${exit}, starting it again ${resume}`;
        } finally {
          const mins = Math.round((now - since) / 60_000);
          await alert(`Card ${name} in ${rc.repo} has stopped for ${Number.isFinite(mins) ? `${mins} min` : 'a while'} with no pull request (AO says "${s.body.session.displayStatus ?? s.body.session.activity?.state}"). ${said ? `It last said: "${said}"` : 'AO gave none of its last words.'} One automatic restart: ${retry}. If it doesn't open a pull request soon, look at AO session ${d.session}.`, idleKey(rc.repo, state.idea, card.id), { cfg, io });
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
