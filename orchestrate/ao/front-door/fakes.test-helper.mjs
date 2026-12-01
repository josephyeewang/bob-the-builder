// fakes.test-helper.mjs — an in-memory file system and a fake AO control point for the front door's and tick-row's tests.

import { dirname } from 'node:path';

export function memFs(files = {}) {
  const m = new Map(Object.entries(files));
  return {
    files: m,
    read: (p) => { if (!m.has(p)) { const e = new Error(`ENOENT ${p}`); e.code = 'ENOENT'; throw e; } return m.get(p); },
    write: (p, t) => { m.set(p, String(t)); },
    exists: (p) => m.has(p) || [...m.keys()].some((k) => k.startsWith(`${p}/`)),
    list: (d) => [...new Set([...m.keys()].filter((k) => dirname(k) === d).map((k) => k.slice(d.length + 1)))],
    remove: (p) => { m.delete(p); },
  };
}

/**
 * A fake AO: records every request; `sessions` maps a session id to { displayStatus, prs: [SessionPRSummary-like] }.
 * `spawnFails` (a set of displayName prefixes) answers those spawns with AO's error shape.
 */
export function fakeAo({ sessions = {}, spawnFails = new Set(), down = false } = {}) {
  const calls = [];
  let n = 0;
  const err = (status, code, message) => ({ ok: false, status, reason: `AO refused: ${message} (${code})` });
  return {
    calls,
    sessions,
    spawn: async (req) => {
      calls.push({ method: 'POST', path: '/sessions', body: req });
      if (down) return { ok: false, status: 0, reason: 'AO isn\'t answering at http://127.0.0.1:47100/api/v1. Is AO\'s background job running? The AO safety check shows.' };
      if ([...spawnFails].some((p) => req.displayName.startsWith(p))) return err(400, 'HARNESS_UNAVAILABLE', 'harness not ready');
      const id = `ao-${++n}`;
      sessions[id] = sessions[id] ?? { displayStatus: 'Working', prs: [] };
      return { ok: true, status: 201, body: { session: { id, displayStatus: 'Working', prs: [] }, promptBytes: req.prompt.length, systemPromptBytes: 0 } };
    },
    session: async (id) => {
      calls.push({ method: 'GET', path: `/sessions/${id}` });
      if (down) return { ok: false, status: 0, reason: 'AO isn\'t answering' };
      const x = sessions[id];
      return x ? { ok: true, status: 200, body: { session: { id, displayStatus: x.displayStatus, ...(x.activity ? { activity: x.activity } : {}), ...(x.status ? { status: x.status } : {}), ...(x.isTerminated ? { isTerminated: true } : {}), ...(x.createdAt ? { createdAt: x.createdAt } : {}) } } } : err(404, 'SESSION_NOT_FOUND', 'no such session');
    },
    sessionPRs: async (id) => {
      calls.push({ method: 'GET', path: `/sessions/${id}/pr` });
      if (down) return { ok: false, status: 0, reason: 'AO isn\'t answering' };
      return sessions[id] ? { ok: true, status: 200, body: { sessionId: id, prs: sessions[id].prs ?? [], linkedPrs: [] } } : err(404, 'SESSION_NOT_FOUND', 'no such session');
    },
    // `turns` (newest first) as GET /sessions/{id}/history gives them; `refuse` lists the calls AO answers 503 to.
    history: async (id) => {
      calls.push({ method: 'GET', path: `/sessions/${id}/history` });
      return sessions[id] ? { ok: true, status: 200, body: { turns: sessions[id].turns ?? [], total: (sessions[id].turns ?? []).length, offset: 0 } } : err(404, 'SESSION_NOT_FOUND', 'no such session');
    },
    exitAgent: async (id) => {
      calls.push({ method: 'POST', path: `/sessions/${id}/exit-agent` });
      return sessions[id]?.refuse?.includes('exit') ? err(503, 'SERVICE_UNAVAILABLE', 'agent not reachable') : { ok: true, status: 200, body: { ok: true } };
    },
    resumeAgent: async (id) => {
      calls.push({ method: 'POST', path: `/sessions/${id}/resume-agent` });
      return sessions[id]?.refuse?.includes('resume') ? err(503, 'SERVICE_UNAVAILABLE', 'no signal') : { ok: true, status: 200, body: { ok: true } };
    },
  };
}

export const ROOT = '/p/product';
export const HOME = '/h';
export const RULES = 'Never merge. Never push main. Open a pull request and stop.\n';

/** A product with .bob/ao.json, a worker rules file and, unless `blueprint` is false, a Blueprint with module M1. */
export function productFs({ blueprint = true, config = {} } = {}) {
  const files = {
    [`${ROOT}/.bob/ao.json`]: JSON.stringify({ repo: 'acme/shop', aoProjectId: 'proj-1', workerRulesFile: '.bob/worker-rules.md', stateDir: '/h/state', owner: 'Owner', ...config }),
    [`${ROOT}/.bob/worker-rules.md`]: RULES,
  };
  if (blueprint) files[`${ROOT}/docs/blueprint/blueprint.yaml`] = 'product: "Shop"\nmodules:\n  - id: M1\n    name: "Store"\n  - id: M2\n    name: "Search"\n';
  return files;
}

/**
 * Go's landing, in place: applies the row changes in `root` itself (the in-memory product) as land-roadmap.mjs would in
 * its fresh copy, and records each call in `calls`. `fail` answers a refusal instead.
 */
export function landHere(root = ROOT, { fail = null } = {}) {
  const calls = [];
  const land = async (args) => {
    calls.push(args);
    if (fail) return { ok: false, reason: fail };
    const r = await args.files(root, { head: 'f'.repeat(40) });
    if (!r.ok) return r;
    return r.paths.length ? { ok: true, commit: 'c'.repeat(40), head: 'f'.repeat(40), attempts: 1, paths: r.paths, notes: r.notes ?? [] } : { ok: true, already: true, paths: [], notes: r.notes ?? [] };
  };
  land.calls = calls;
  return land;
}

export function plan(over = {}) {
  return {
    idea: 'csv-export',
    said: 'Let people download the report as a CSV file.',
    milestone: null,
    cards: [
      { id: 'C-1', title: 'Export button on the report page', wave: 1, tier: 2, module: 'M1', depends_on: [],
        ai: { harness: 'claude-code', model: 'opus', effort: 'high' },
        brief: { goal: 'Add an Export button to the report page.', done_when: 'Clicking Export downloads report.csv.', files: ['src/report.js'], not_in_scope: 'The report layout.' } },
      { id: 'C-2', title: 'Export matches the table', wave: 2, tier: 1, module: 'M2', depends_on: ['C-1'],
        ai: { harness: 'codex', model: 'gpt-5.6', effort: 'high' },
        brief: { goal: 'Make every exported figure equal the table.', done_when: 'A test compares each CSV cell with the table.', files: ['src/export.js'], not_in_scope: 'Number formats on screen.' } },
    ],
    ...over,
  };
}
