// The native reviewer's settings (design §0.1, 1 Dec 2026: ORCHESTRATE is Bob in the owner's normal tabs, with no AO,
// no /idea, no robot login). Nothing needs a config file: every value has a default, and the optional
// ~/.bob/review.json may set only the reviewer's model and effort:
//   { "model": "opus", "effort": "high" }
// The shape is the one ao/review/review.mjs reviewPr and ao/review/io.mjs realIo read, so the reviewer is reused as is.
//
//   nativeConfig({ home, readFile }) → the config; throws with a plain reason when ~/.bob/review.json is off.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ASK_TYPES, REPO } from '../../ao/review/config.mjs';
import { findingsFile } from '../../ao/review/findings-log.mjs';

export { REPO };
/** A branch name as review-pr, merge-pr and launchd take it after --base. */
export const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
// The owner's model table (global instructions, "Model per job"): a review is correctness work, so the main model at
// deliberate effort.
export const DEFAULTS = Object.freeze({ model: 'opus', effort: 'high' });
export const settingsFile = (home) => join(home, '.bob', 'review.json');
/** The review timer's list of repositories: one owner/repo per line, `#` starts a comment (launchd.mjs --discover prints one). */
export const reposFile = (home) => join(home, '.bob', 'review', 'repos.txt');
/** The stuck work the timer saw (stuck.mjs prints it). */
export const stuckFile = (home) => join(home, '.bob', 'review', 'stuck.json');

/** A repos.txt's text → { repos, bad: [{ line, text }] }: each owner/repo once, comments and blank lines left out. */
export function parseRepos(text) {
  const repos = [];
  const bad = [];
  String(text ?? '').split('\n').forEach((raw, i) => {
    const t = raw.replace(/#.*$/, '').trim();
    if (!t) return;
    if (!REPO.test(t)) bad.push({ line: i + 1, text: t.slice(0, 80) });
    else if (!repos.includes(t)) repos.push(t);
  });
  return { repos, bad };
}

/** The repositories a repos.txt names → [repo]; throws in plain words when it is missing, empty or has a bad line. */
/**
 * owner/repo from a git remote's URL when it is on GitHub (https, with or without a user; git@github.com:; ssh://),
 * else null. The one reading of a remote address: launchd.mjs --discover, ready-next.mjs and next/common.mjs use it.
 */
export function repoFromUrl(url) {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(String(url ?? '').trim());
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`;
  return REPO.test(repo) ? repo : null;
}

export function readRepos(file, readFile = (f) => readFileSync(f, 'utf8')) {
  let text;
  try { text = readFile(file); } catch (e) {
    throw new Error(`${file} ${e?.code === 'ENOENT' ? 'does not exist' : `can't be read (${e?.code ?? e?.message})`}: print one with "node orchestrate/native/review/launchd.mjs --discover"`);
  }
  const { repos, bad } = parseRepos(text);
  if (bad.length) throw new Error(`${file} line ${bad[0].line} is not owner/repo: "${bad[0].text}"`);
  if (!repos.length) throw new Error(`${file} names no repository (one owner/repo per line)`);
  return repos;
}

const no = (file, why) => { throw new Error(`${file}: ${why}`); };

/** The optional overrides file, read and checked. → { model?, effort? } */
export function readOverrides(file, readFile) {
  let text;
  try { text = readFile(file); } catch (e) { if (e?.code === 'ENOENT') return {}; no(file, `can't be read (${e?.code ?? e?.message})`); }
  let o;
  try { o = JSON.parse(text); } catch { no(file, 'is not JSON'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) no(file, 'must hold one JSON object');
  const extra = Object.keys(o).filter((k) => !['model', 'effort'].includes(k));
  if (extra.length) no(file, `may set only "model" and "effort", not ${extra.map((k) => JSON.stringify(k)).join(', ')}`);
  if (o.model !== undefined && !(typeof o.model === 'string' && /^[A-Za-z0-9._\-[\]]{1,80}$/.test(o.model))) no(file, '"model" must be a model name, like opus');
  if (o.effort !== undefined && !EFFORTS.includes(o.effort)) no(file, `"effort" must be one of ${EFFORTS.join(', ')}`);
  return { ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}) };
}

/** The labels that make a pull request Tier 1, so its review is an audit (review.mjs roleOf). */
export const TIER1_LABELS = Object.freeze(['tier-1']);

export function nativeConfig({ home = homedir(), readFile = (f) => readFileSync(f, 'utf8') } = {}) {
  const o = { ...DEFAULTS, ...readOverrides(settingsFile(home), readFile) };
  const base = join(home, '.bob', 'review');
  return {
    // Where the stamps (ao/review/stamp.mjs, one file per reviewed commit) and the reviewer's own notes are kept.
    stampDir: join(base, 'stamps'),
    stateDir: join(base, 'state'),
    // The timer's record of stuck pull requests (stuck.mjs prints it).
    stuckFile: stuckFile(home),
    reviewer: { model: o.model, effort: o.effort, timeoutMin: 30, maxAttempts: 3, tier1Labels: [...TIER1_LABELS] },
    askTypes: DEFAULT_ASK_TYPES,
    ghPath: 'gh',
    gitPath: 'git',
    claudePath: 'claude',
    // The second reviewer, used only when Claude can't review (ao/review/review.mjs claudeUnavailable).
    codexPath: 'codex',
    // Every finished review adds its findings here, one line each (ao/review/findings-log.mjs); the scorecard reads it.
    findingsFile: findingsFile(home),
    gitUrl: 'https://github.com/{repo}.git',
  };
}
