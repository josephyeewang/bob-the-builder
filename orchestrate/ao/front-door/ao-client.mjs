// ao-client.mjs — the calls the front door and the merge gate make to Orchestrator.inc (AO) v0.15.8's local control point.
//
// Read from the tag v0.15.8 (commit 5e44c43), never run:
//   POST /api/v1/sessions                 backend/internal/httpd/controllers/sessions.go:228 (route), 350-407 (handler);
//                                         body SpawnSessionRequest, controllers/dto.go:698-764; answer 201
//                                         SpawnSessionResponse { session, promptBytes, systemPromptBytes }, dto.go:793-797.
//   GET  /api/v1/sessions/{id}            sessions.go:593-604 → SessionResponse { session } (dto.go:786-788); the
//                                         session's displayStatus and prs[] (SessionView, dto.go:585-628; SessionPRFacts 1585-1598).
//   GET  /api/v1/sessions/{id}/pr         sessions.go:275, 2088-2103 → { sessionId, prs: [SessionPRSummary], linkedPrs }
//                                         (dto.go:1784-1788); each pr has repo, number, state, headSha (dto.go:1603-1626).
//   GET  /api/v1/sessions/{id}/history    conversations.go:172 → { turns: [HandoffTurn], total, offset }, newest first.
//   POST /api/v1/sessions/{id}/exit-agent and /resume-agent   sessions.go:285-286, 2316-2349: stop and restart the
//                                         session's AI (the merge gate's one retry for a worker that stopped, gate/idle.mjs).
// Errors come back as { error, code, message } (httpd/envelope/envelope.go:84-89, 100-114).
// The control point has no password (ADOPTION-PLAN §9), so nothing secret is sent or kept here.

export const AO_DOWN = (url) => `AO isn't answering at ${url}. Is AO's background job running? The AO safety check shows.`;

/** `fetchFn` is the global fetch unless a test passes its own. Every call → { ok: true, status, body } | { ok: false, status, reason }. */
export function aoClient({ baseUrl, fetchFn = globalThis.fetch }) {
  const call = async (method, path, body) => {
    let res;
    try {
      res = await fetchFn(`${baseUrl}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    } catch {
      return { ok: false, status: 0, reason: AO_DOWN(baseUrl) };
    }
    let parsed = null;
    try { parsed = await res.json(); } catch { parsed = null; }
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, body: parsed };
    const why = parsed && typeof parsed.message === 'string' ? `${parsed.message}${parsed.code ? ` (${parsed.code})` : ''}` : `HTTP ${res.status}`;
    return { ok: false, status: res.status, reason: `AO refused ${method} ${path}: ${why.slice(0, 300)}` };
  };
  return {
    spawn: (request) => call('POST', '/sessions', request),
    session: (id) => call('GET', `/sessions/${encodeURIComponent(id)}`),
    sessionPRs: (id) => call('GET', `/sessions/${encodeURIComponent(id)}/pr`),
    history: (id) => call('GET', `/sessions/${encodeURIComponent(id)}/history?limit=5`),
    exitAgent: (id) => call('POST', `/sessions/${encodeURIComponent(id)}/exit-agent`),
    resumeAgent: (id) => call('POST', `/sessions/${encodeURIComponent(id)}/resume-agent`),
  };
}

// A worker that has stopped: AO's activity state (domain/activity.go:21-25) or its display words (domain/session.go:738).
const STOPPED_STATES = new Set(['idle', 'blocked', 'waiting_input', 'exited']);
const STOPPED_WORDS = new Set(['Idle', 'Blocked', 'Needs input', 'Exited', 'No signal', 'Interrupted']);
/** Whether AO's session view (GET /sessions/{id} → session) says its worker has stopped. */
export const isStopped = (s) => STOPPED_STATES.has(s?.activity?.state) || STOPPED_WORDS.has(s?.displayStatus);

/**
 * Whether a session's worker is gone for good, from GET /sessions/{id}'s answer `r`: AO says it is terminated
 * (SessionView isTerminated / status "terminated" / displayStatus "Terminated", as AO v0.15.8 answered for the 1 Dec
 * test's ended workers), or AO doesn't know the session (404). AO not answering is not gone: it can't be told.
 */
export const isGone = (r) => (r?.ok
  ? r.body?.session?.isTerminated === true || r.body?.session?.status === 'terminated' || r.body?.session?.displayStatus === 'Terminated'
  : r?.status === 404);

/**
 * The worker's own last words: the newest turn with an agentResponse, from GET /sessions/{id}/history (newest first,
 * SessionHistoryResponse, dto.go:3657-3662; HandoffTurn.agentResponse, domain/handoff_note.go:30-35), on one line,
 * at most `max` characters. → the text, or null when AO gives none.
 */
export async function lastWords(ao, id, max = 200) {
  if (!ao.history) return null;
  const r = await ao.history(id);
  const turns = r.ok && Array.isArray(r.body?.turns) ? r.body.turns : [];
  const said = turns.map((t) => String(t?.agentResponse ?? '').replace(/\s+/g, ' ').trim()).find(Boolean);
  if (!said) return null;
  return said.length > max ? `${said.slice(0, max - 1)}…` : said;
}
