#!/usr/bin/env node
// check-update.mjs — the weekly look at AO's newest release (L1376). Run as the owner, never the builder:
//
//   node check-update.mjs --config <the AO layer's config JSON> [--go <path>]
//
// 1. Asks GitHub for AO's latest release. If it is not newer than the pinned version (source.json), it stops.
// 2. If it is newer and not yet reported: fetches that release's exact commit into an empty scratch folder, checks that
//    each of our patches still applies, and builds it the same locked way build.mjs does — into the scratch folder,
//    which is then removed. It installs nothing and changes nothing outside its scratch and state folders.
// 3. Sends ONE alert for that version (alert.mjs), saying what changed, in the release's own words, with every line
//    that mentions security, a CVE, telemetry, the network or permissions pulled out, and whether our patches apply.
//    A version is reported once: its state is kept in <stateDir>/ao-upstream.json, so a later week stays quiet.
//
// Updating is the owner's call: reply to the alert, and a session bumps source.json, rebuilds, and the owner runs the
// install steps again.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../review/config.mjs';
import { realIo as reviewIo, runCmd } from '../review/io.mjs';
import { alert } from '../gate/alert.mjs';
import { DEFAULT_GO, PATCH_DIR, applyPatches, fetchSource, goBuild, goEnv, loadManifest, scratchDir } from './build.mjs';

export const STATE_FILE = 'ao-upstream.json';
export const alertKey = (version) => `ao-upstream-${version}`;
const WATCH = /\b(security|secur\w*|cve-\d{4}-\d+|cve|vulnerab\w*|telemetry|analytics|posthog|sentry|network\w*|tunnel\w*|cloudflared|permission\w*|sandbox\w*|credential\w*|token\w*)\b/i;

/** "1.2.3" or "v1.2.3" → [1,2,3], or null. */
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim());
  return m ? m.slice(1).map(Number) : null;
}

export function isNewer(a, b) {
  const x = parseVersion(a); const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Plain lines from release notes (markdown marks and links stripped). */
function plainLines(body) {
  return String(body ?? '').split(/\r?\n/)
    .map((l) => l.replace(/<[^>]+>/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*(#+|[-*+]|\d+\.)\s*/, '').replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 2 && !/^(full changelog|what's changed|new contributors)\b/i.test(l));
}

/**
 * What changed, short enough for a phone: the first few lines of the notes, then every line that mentions security, a
 * CVE, telemetry, the network or permissions (L1376). → { summary, flagged: [lines] }
 */
export function summarise(body, { headLines = 5, maxFlagged = 12 } = {}) {
  const lines = plainLines(body);
  const flagged = [...new Set(lines.filter((l) => WATCH.test(l)))].slice(0, maxFlagged).map((l) => l.slice(0, 240));
  const head = lines.slice(0, headLines).map((l) => l.slice(0, 200));
  const summary = head.length ? head.join('; ') : 'the release has no notes';
  return { summary, flagged };
}

export function readState(stateDir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(stateDir, STATE_FILE), 'utf8'));
    return s && typeof s.versions === 'object' && s.versions ? s : { versions: {} };
  } catch { return { versions: {} }; }
}

function writeState(stateDir, state) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const file = path.join(stateDir, STATE_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** AO's latest release: → { ok, tag, version, body, url, commit } | { ok: false, why }. */
export async function latestRelease(io, ghRepo) {
  const r = await io.gh(['api', `repos/${ghRepo}/releases/latest`]);
  if (r.code !== 0) return { ok: false, why: `GitHub did not answer for ${ghRepo}'s latest release (${r.code})` };
  let rel;
  try { rel = JSON.parse(r.stdout); } catch { return { ok: false, why: 'the release answer is not JSON' }; }
  const tag = String(rel.tag_name ?? '');
  if (!parseVersion(tag)) return { ok: false, why: `the latest release's tag ${JSON.stringify(tag).slice(0, 60)} is not vX.Y.Z` };
  const c = await io.gh(['api', `repos/${ghRepo}/commits/${tag}`, '--jq', '.sha']);
  const commit = c.stdout.trim();
  if (c.code !== 0 || !/^[0-9a-f]{40}$/.test(commit)) return { ok: false, why: `can't find the commit of ${tag}` };
  return { ok: true, tag, version: tag.replace(/^v/, ''), body: String(rel.body ?? ''), url: String(rel.html_url ?? ''), commit };
}

/** Fetch, patch and build one release in a scratch folder that is always removed. → { fetched, patches, built, why } */
export async function tryRelease(io, { m, rel, patchDir = PATCH_DIR, work }) {
  const own = !work;
  const scratch = work ?? scratchDir('ao-upstream-check-');
  try {
    const src = path.join(scratch, 'src');
    const f = await fetchSource(io, { gitUrl: m.gitUrl, commit: rel.commit, dir: src });
    if (!f.ok) return { fetched: false, patches: [], built: false, why: f.why };
    const p = await applyPatches(io, { dir: src, patches: m.patches, patchDir });
    if (!p.ok) return { fetched: true, patches: p.results, built: false, why: 'a patch does not apply, so it was not built' };
    const b = await goBuild(io, { dir: src, m, outFile: path.join(scratch, 'ao'), version: rel.version, commit: rel.commit });
    return { fetched: true, patches: p.results, built: b.ok, why: b.ok ? '' : b.why };
  } finally {
    if (own) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The alert text, in plain words. */
export function alertText({ rel, pinned, s, t }) {
  const failed = t.patches.filter((p) => !p.applies).map((p) => p.file);
  const patches = !t.fetched ? `we could not fetch it to test our patches (${t.why})`
    : failed.length ? `our patches DON'T all apply (${failed.join(', ')} need redoing), so it was not built`
      : t.built ? 'our patches apply and it builds' : `our patches apply but it does NOT build (${t.why})`;
  const lines = [`AO ${rel.version} is out (we run ${pinned}): ${s.summary}; ${patches}; reply to update.`];
  if (s.flagged.length) lines.push('', 'Lines in the notes about security, telemetry, network or permissions:', ...s.flagged.map((l) => `- ${l}`));
  if (rel.url) lines.push('', `Release notes: ${rel.url}`);
  lines.push('', 'Nothing was installed. Updating means bumping orchestrate/ao/upstream/source.json, rebuilding, and running the install steps again.');
  return lines.join('\n');
}

/** One weekly pass. → { status: 'current' | 'already-sent' | 'sent' | 'alert-failed' | 'error', ... } */
export async function checkOnce({ cfg, io, m = loadManifest(), patchDir = PATCH_DIR, work }) {
  const rel = await latestRelease(io, m.ghRepo);
  if (!rel.ok) { io.log(`upstream check: ${rel.why}`); return { status: 'error', why: rel.why }; }
  if (!isNewer(rel.version, m.version)) { io.log(`upstream check: AO ${rel.version} is the latest; we run ${m.version}`); return { status: 'current', version: rel.version }; }
  const state = readState(cfg.stateDir);
  if (state.versions[rel.version]?.alerted) { io.log(`upstream check: AO ${rel.version} was already reported`); return { status: 'already-sent', version: rel.version }; }
  io.log(`upstream check: AO ${rel.version} is out; testing our patches and the build`);
  const t = await tryRelease(io, { m, rel, patchDir, work });
  const s = summarise(rel.body);
  const text = alertText({ rel, pinned: m.version, s, t });
  const a = await alert(text, alertKey(rel.version), { cfg, io });
  const record = { commit: rel.commit, patchesApply: t.fetched && t.patches.every((p) => p.applies), builds: t.built, checkedAt: io.now().toISOString() };
  if (a.sent || a.deduped) {
    state.versions[rel.version] = { ...record, alerted: true };
    writeState(cfg.stateDir, state);
    io.log(`upstream check: reported AO ${rel.version}`);
    return { status: 'sent', version: rel.version, text, ...record };
  }
  io.log(`upstream check: the alert for AO ${rel.version} failed (${a.error}); will try again next week`);
  return { status: 'alert-failed', version: rel.version, why: a.error, text };
}

export function realIo(cfg, { go = DEFAULT_GO } = {}) {
  const base = reviewIo(cfg);
  return {
    ...base,
    goCmd: (args, { cwd } = {}) => runCmd(go, args, { cwd, env: goEnv(go), timeoutMs: 30 * 60_000 }),
  };
}

export async function main(argv = process.argv.slice(2)) {
  const at = (k) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : undefined);
  if (!at('--config')) { console.error('check-update: --config <path> is needed'); return 2; }
  if (process.getuid?.() === 0) { console.error('check-update: run this as the owner, not as root'); return 2; }
  const cfg = loadConfig(path.resolve(at('--config')));
  const r = await checkOnce({ cfg, io: realIo(cfg, { go: at('--go') ? path.resolve(at('--go')) : DEFAULT_GO }) });
  return r.status === 'error' || r.status === 'alert-failed' ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(`check-update: ${e.message}`); process.exitCode = 1; });
}
