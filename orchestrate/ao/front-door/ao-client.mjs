// ao-client.mjs — the three calls the front door makes to Orchestrator.inc (AO) v0.15.8's local control point.
//
// Read from the tag v0.15.8 (commit 5e44c43), never run:
//   POST /api/v1/sessions                 backend/internal/httpd/controllers/sessions.go:228 (route), 350-407 (handler);
//                                         body SpawnSessionRequest, controllers/dto.go:698-764; answer 201
//                                         SpawnSessionResponse { session, promptBytes, systemPromptBytes }, dto.go:793-797.
//   GET  /api/v1/sessions/{id}            sessions.go:593-604 → SessionResponse { session } (dto.go:786-788); the
//                                         session's displayStatus and prs[] (SessionView, dto.go:585-628; SessionPRFacts 1585-1598).
//   GET  /api/v1/sessions/{id}/pr         sessions.go:275, 2088-2103 → { sessionId, prs: [SessionPRSummary], linkedPrs }
//                                         (dto.go:1784-1788); each pr has repo, number, state, headSha (dto.go:1603-1626).
// Errors come back as { error, code, message } (httpd/envelope/envelope.go:84-89, 100-114).
// The control point has no password (ADOPTION-PLAN §9), so nothing secret is sent or kept here.

export const AO_DOWN = (url) => `AO isn't answering at ${url}. Is the Orchestrator app running on this Mac with AO_PORT set?`;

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
  };
}
