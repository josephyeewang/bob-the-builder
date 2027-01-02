// The AO layer's one config (L1372, PR4-5): what the stamp reviewer and the merge gate read. Every value is data
// from a JSON file the owner keeps; nothing here names a product, an account or a machine path.
//
//   loadConfig(path) → the checked config, defaults filled in; throws with a plain reason on anything off.
//   parseConfig(obj) → the same, from an object (tests).
//
// Secrets never sit in this file: the alerts login and each deploy hook address are files of their own, named here by
// path, readable only by the owner (readOwnerFile).

import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DEFAULT_PORT } from '../front-door/config.mjs';
import { findingsFile } from './findings-log.mjs';

export const REPO = /^[A-Za-z0-9-]{1,39}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/**
 * The owner's ask-first list (Rule 34; orchestrate/front-door.md section 6): these wait for the owner's yes; everything
 * else merges on its own.
 * A pull request is ask-type when it carries one of a class's labels, touches one of its paths, removes a file (when the
 * class says `removedFiles`), or the reviewer names the class.
 */
export const DEFAULT_ASK_TYPES = Object.freeze([
  { name: 'first customer-visible feature', labels: ['ask:first-launch'], paths: [] },
  { name: 'messages to people', labels: ['ask:messages'], paths: [] },
  { name: 'public pages', labels: ['ask:public-page'], paths: [] },
  { name: 'production settings or data', labels: ['ask:production'], paths: ['vercel.json', '**/migrations/**'] },
  { name: 'deletes', labels: ['ask:delete'], paths: [], removedFiles: true },
]);

const no = (why) => { throw new Error(`config: ${why}`); };
export const NO_ALERTS_TOKEN = 'alerts.tokenFile is needed: alerts must be posted by a second GitHub login (for example the worker robot), because GitHub never notifies you of your own posts, so alerts sent as you would reach neither your phone nor your email';
const abs = (v, what) => (typeof v === 'string' && isAbsolute(v) ? v : no(`${what} must be an absolute path`));
const strList = (v, what) => (v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === 'string' && x) ? [...v] : no(`${what} must be a list of text`));
const posInt = (v, dflt, what) => (v === undefined ? dflt : Number.isInteger(v) && v > 0 ? v : no(`${what} must be a whole number above 0`));

export function parseConfig(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) no('the file must hold one JSON object');
  const ownerLogin = LOGIN.test(c.ownerLogin ?? '') ? c.ownerLogin : no('ownerLogin must be a GitHub login');
  if (!Array.isArray(c.repos) || !c.repos.length) no('repos must list at least one repository');
  const repos = c.repos.map((r, i) => {
    const o = typeof r === 'string' ? { repo: r } : r;
    if (!o || !REPO.test(o.repo ?? '')) no(`repos[${i}] must name owner/name`);
    return {
      repo: o.repo,
      base: typeof o.base === 'string' && o.base ? o.base : 'main',
      deployHookFile: o.deployHookFile === undefined ? null : abs(o.deployHookFile, `repos[${i}].deployHookFile`),
      allowNoChecks: o.allowNoChecks === true,
    };
  });
  const alerts = c.alerts ?? no('alerts must name the alerts repository');
  if (!REPO.test(alerts.repo ?? '')) no('alerts.repo must name owner/name');
  const rv = c.reviewer ?? {};
  const askTypes = (c.askTypes ?? DEFAULT_ASK_TYPES).map((t, i) => {
    if (!t || typeof t.name !== 'string' || !t.name.trim()) no(`askTypes[${i}] needs a name`);
    return { name: t.name, labels: strList(t.labels, `askTypes[${i}].labels`), paths: strList(t.paths, `askTypes[${i}].paths`), removedFiles: t.removedFiles === true };
  });
  const fd = c.frontDoor ?? {};
  const method = c.merge?.method ?? 'squash';
  if (!['squash', 'merge', 'rebase'].includes(method)) no('merge.method is squash, merge or rebase');
  return {
    ownerLogin,
    repos,
    stampDir: abs(c.stampDir, 'stampDir'),
    stateDir: abs(c.stateDir, 'stateDir'),
    // L1374: alerts are posted by a second login, never the owner's own: GitHub does not notify you of what you post.
    alerts: { repo: alerts.repo, tokenFile: alerts.tokenFile === undefined ? no(NO_ALERTS_TOKEN) : abs(alerts.tokenFile, 'alerts.tokenFile') },
    reviewer: {
      model: typeof rv.model === 'string' && rv.model ? rv.model : 'opus',
      timeoutMin: posInt(rv.timeoutMin, 30, 'reviewer.timeoutMin'),
      concurrency: posInt(rv.concurrency, 8, 'reviewer.concurrency'), // reviews at once; the old maxPerPass is ignored
      maxAttempts: posInt(rv.maxAttempts, 3, 'reviewer.maxAttempts'),
      tier1Labels: rv.tier1Labels === undefined ? ['tier-1'] : strList(rv.tier1Labels, 'reviewer.tier1Labels'),
    },
    askTypes,
    merge: { method, deleteBranch: c.merge?.deleteBranch !== false },
    // Where /idea keeps its card links and which port AO answers on (the front door's own defaults), so the gate can
    // find the card a merged pull request belongs to and mark its roadmap row done (L1375).
    frontDoor: {
      stateDir: fd.stateDir === undefined ? join(homedir(), '.bob', 'ao-front-door') : abs(fd.stateDir, 'frontDoor.stateDir'),
      aoPort: fd.aoPort === undefined ? DEFAULT_PORT : Number.isInteger(fd.aoPort) && fd.aoPort > 0 && fd.aoPort < 65536 ? fd.aoPort : no('frontDoor.aoPort must be a port number'),
    },
    ghPath: c.ghPath === undefined ? 'gh' : abs(c.ghPath, 'ghPath'),
    gitPath: c.gitPath === undefined ? 'git' : abs(c.gitPath, 'gitPath'),
    claudePath: c.claudePath === undefined ? 'claude' : abs(c.claudePath, 'claudePath'),
    // The second reviewer, used only when Claude can't review (review.mjs claudeUnavailable).
    codexPath: c.codexPath === undefined ? 'codex' : abs(c.codexPath, 'codexPath'),
    // Where every finished review adds its findings, one line each (findings-log.mjs); the scorecard reads it.
    findingsFile: c.findingsFile === undefined ? findingsFile(homedir()) : abs(c.findingsFile, 'findingsFile'),
    // Where a repository is fetched from; {repo} is filled in. Tests point it at a local folder.
    // The address goes on git's command line, so it may not carry a sign-in (user:token@host); gh's helper signs in.
    gitUrl: c.gitUrl === undefined ? 'https://github.com/{repo}.git'
      : typeof c.gitUrl === 'string' && c.gitUrl.includes('{repo}') && !/^[a-z+]+:\/\/[^/]*@/i.test(c.gitUrl) ? c.gitUrl
        : no('gitUrl must hold {repo} and no user or token before the host'),
  };
}

export function loadConfig(path) {
  let text;
  try { text = readFileSync(abs(path, 'the config path'), 'utf8'); } catch (e) { no(`can't read ${path}: ${e.code ?? e.message}`); }
  let obj;
  try { obj = JSON.parse(text); } catch { no(`${path} is not JSON`); }
  return parseConfig(obj);
}

/**
 * A secret kept in a file: a plain file (not a link), owned by this user, that no one else can read. → its text, trimmed.
 * The error never holds the text.
 */
export function readOwnerFile(path, what) {
  const st = lstatSync(path);
  if (!st.isFile()) throw new Error(`${what} is not a plain file`);
  if (st.uid !== process.getuid()) throw new Error(`${what} is not owned by this user`);
  if (st.mode & 0o077) throw new Error(`${what} can be read by others; chmod 600 it`);
  const v = readFileSync(path, 'utf8').trim();
  if (!v) throw new Error(`${what} is empty`);
  return v;
}
