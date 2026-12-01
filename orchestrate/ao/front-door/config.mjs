// config.mjs — the /idea front door's settings for one product, and the one file-system adapter every piece here uses.
//
// The settings live in the product's own folder, `.bob/ao.json` (project facts, no secrets):
//   {
//     "repo": "owner/name",                 the GitHub repo the cards' pull requests land in (required)
//     "base": "main",                       the branch the cards merge into and Go lands roadmap rows on (default main)
//     "aoProjectId": "<AO project id>",     the project as Orchestrator.inc (AO) knows it (required to start cards)
//     "aoPort": 47100,                      AO's local control point; 47100 sits inside the builder wall's range
//     "workerRulesFile": ".bob/worker-rules.md",  attached to every card AO starts (required to start cards)
//     "permission": { "claude-code": "auto", "codex": "auto", "gemini": "auto" },
//     "owner": "<who owns the roadmap rows>",
//     "stateDir": "<folder for the card links; default ~/.bob/ao-front-door>"
//   }
// Permission is always named per AI and only `auto` or `accept-edits` are taken. AO's `default` turns every Codex
// safety check off and `bypass-permissions` turns them off for every AI (ADOPTION-PLAN §2.2), so neither is accepted,
// and an AI with no entry can't be started.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const CONFIG_FILE = join('.bob', 'ao.json');
export const DEFAULT_PORT = 47100;
export const SAFE_PERMISSIONS = Object.freeze(['auto', 'accept-edits']);
export const DEFAULT_PERMISSION = Object.freeze({ 'claude-code': 'auto', codex: 'auto', gemini: 'auto' });
export const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The real file system, in the small shape every module here takes (tests pass an in-memory one). */
export const nodeFs = Object.freeze({
  read: (p) => readFileSync(p, 'utf8'),
  write: (p, text) => { mkdirSync(dirname(p), { recursive: true }); const tmp = `${p}.tmp-${process.pid}`; writeFileSync(tmp, text); renameSync(tmp, p); },
  exists: (p) => existsSync(p),
  list: (d) => (existsSync(d) ? readdirSync(d) : []),
  remove: (p) => rmSync(p, { force: true }),
});

/** → { ok: true, config } | { ok: false, reason } (a plain sentence). `root` is the product's folder. */
export function readConfig(root, { fs = nodeFs, file = null, home = homedir() } = {}) {
  const path = file ? resolve(root, file) : join(root, CONFIG_FILE);
  if (!fs.exists(path)) return { ok: false, reason: `there is no ${CONFIG_FILE} in ${root}, so the front door doesn't know this product's repo or AO project` };
  let raw;
  try { raw = JSON.parse(fs.read(path)); } catch (e) { return { ok: false, reason: `${path} is not readable JSON (${String(e?.message ?? e).slice(0, 120)})` }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: `${path} must hold one JSON object` };
  if (!REPO_NAME.test(String(raw.repo ?? ''))) return { ok: false, reason: `${path} needs "repo" as owner/name` };
  const port = raw.aoPort ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: `${path}: "aoPort" must be a port number` };
  const permission = { ...DEFAULT_PERMISSION, ...(raw.permission ?? {}) };
  for (const [ai, mode] of Object.entries(permission)) {
    if (!SAFE_PERMISSIONS.includes(mode)) return { ok: false, reason: `${path}: the permission for ${ai} is "${mode}"; only ${SAFE_PERMISSIONS.join(' or ')} is allowed, because "default" and "bypass-permissions" can turn an AI's safety checks off` };
  }
  const base = raw.base ?? 'main';
  if (typeof base !== 'string' || !/^(?!.*\.\.)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/.test(base)) return { ok: false, reason: `${path}: "base" must be a branch name` };
  const at = (p) => (p == null ? null : isAbsolute(p) ? p : resolve(root, p));
  return {
    ok: true,
    config: {
      root,
      repo: raw.repo,
      base,
      aoProjectId: typeof raw.aoProjectId === 'string' && raw.aoProjectId.trim() ? raw.aoProjectId.trim() : null,
      aoPort: port,
      aoUrl: `http://127.0.0.1:${port}/api/v1`,
      workerRulesFile: at(raw.workerRulesFile),
      permission,
      owner: typeof raw.owner === 'string' && raw.owner.trim() ? raw.owner.trim() : 'owner',
      stateDir: at(raw.stateDir) ?? join(home, '.bob', 'ao-front-door'),
    },
  };
}
