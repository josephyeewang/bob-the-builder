#!/usr/bin/env node
// build.mjs — build AO's background program (the `ao` daemon/CLI) from its pinned source, with our patches (L1376).
//
//   node build.mjs --out <folder> [--git <path>] [--go <path>]
//
// What it does, in order, and nothing else:
//   1. makes an empty scratch folder, fetches exactly the pinned commit (source.json) into it, and checks the commit;
//   2. applies every patch in patches/ with `git apply`, in source.json's order (each must apply cleanly);
//   3. runs `go build` itself on the one package, with the module list locked (-mod=readonly: go.sum must already hold
//      every module's hash), no toolchain download (GOTOOLCHAIN=local), modules only from the Go proxy (no direct
//      fetches from version-control hosts), no C compiler (CGO_ENABLED=0), and no Go settings file of this user (GOENV=off);
//   4. writes <out>/<version>-<commit12>/ao, ao.sha256 and build-record.json, and removes the scratch folder.
//
// The fetched source is untrusted: none of its Makefiles, scripts, hooks or generators run. Only git (fetch, checkout,
// apply) and go (mod download, mod verify, build) touch it, both with no user or system git config.
//
// It installs nothing. Copying the result to the root-owned folder is the owner's step (AO-INSTALL-STEPS.md).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCmd, gitEnv } from '../review/io.mjs';
import { VERSION } from '../setup/settings.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MANIFEST_FILE = path.join(HERE, 'source.json');
export const PATCH_DIR = path.join(HERE, 'patches');
export const DEFAULT_GO = '/opt/homebrew/bin/go';
export const DEFAULT_GIT = '/usr/bin/git';
const SHA = /^[0-9a-f]{40}$/;

/** Check a manifest object. → the manifest, or throws with a plain reason. */
export function parseManifest(m) {
  const no = (why) => { throw new Error(`source.json: ${why}`); };
  if (!m || typeof m !== 'object') no('is not an object');
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(m.ghRepo ?? '')) no('ghRepo must be owner/name');
  if (!/^https:\/\/github\.com\/[A-Za-z0-9._/-]+\.git$/.test(m.gitUrl ?? '')) no('gitUrl must be a github.com https address');
  if (!SHA.test(m.commit ?? '')) no('commit must be a full 40-character sha');
  if (!VERSION.test(m.version ?? '') || m.tag !== `v${m.version}`) no('version must be X.Y.Z and tag vX.Y.Z');
  if (!/^[a-z0-9._/-]+$/.test(m.module ?? '') || m.module.split('/').includes('..')) no('module must be a folder inside the source');
  if (!/^\.\/[a-z0-9._/-]+$/.test(m.package ?? '') || m.package.split('/').includes('..')) no('package must be ./path');
  if (!Array.isArray(m.patches) || !m.patches.every((p) => /^[0-9]{2}-[a-z0-9-]+\.patch$/.test(p?.file ?? '') && typeof p.why === 'string' && p.why.length > 10)) no('patches must list { file: NN-name.patch, why }');
  return m;
}

export function loadManifest(file = MANIFEST_FILE) {
  return parseManifest(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** The -ldflags text: AO's own version stamp (so `ao version` names the build), and no date, so a rebuild is identical. */
export function ldflags(m, { version = m.version, commit = m.commit } = {}) {
  const fill = (s) => s.replace('{version}', version).replace('{commit12}', commit.slice(0, 12));
  return Object.entries(m.versionVars ?? {}).map(([k, v]) => `-X ${k}=${fill(v)}`).join(' ');
}

/** The whole environment go runs with: nothing inherited but HOME and the temp folder. */
export function goEnv(goPath, home = os.homedir(), tmp = os.tmpdir()) {
  return {
    HOME: home, TMPDIR: tmp, PATH: `${path.dirname(goPath)}:/usr/bin:/bin`, LANG: 'en_US.UTF-8',
    GOENV: 'off', GOFLAGS: '-mod=readonly', GOTOOLCHAIN: 'local', GOWORK: 'off', CGO_ENABLED: '0',
    GOPROXY: 'https://proxy.golang.org', GOSUMDB: 'sum.golang.org', GONOSUMDB: '', GONOPROXY: '', GOPRIVATE: '', GOINSECURE: '',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  };
}

export function realIo({ git = DEFAULT_GIT, go = DEFAULT_GO } = {}) {
  return {
    git: (args, { cwd } = {}) => runCmd(git, args, { cwd, env: gitEnv({ GIT_TERMINAL_PROMPT: '0' }), timeoutMs: 10 * 60_000 }),
    goCmd: (args, { cwd } = {}) => runCmd(go, args, { cwd, env: goEnv(go), timeoutMs: 30 * 60_000 }),
    log: (line) => console.log(line),
  };
}

const short = (r) => `${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' / ').slice(0, 400)}`;

/** Fetch exactly one commit into an empty folder. → { ok } | { ok: false, why }. */
export async function fetchSource(io, { gitUrl, commit, dir }) {
  if (!SHA.test(commit)) return { ok: false, why: `${commit} is not a full commit sha` };
  fs.mkdirSync(dir, { recursive: true });
  if (fs.readdirSync(dir).length) return { ok: false, why: `${dir} is not empty` };
  for (const args of [['init', '-q', dir], ['-C', dir, 'fetch', '-q', '--depth', '1', '--no-tags', gitUrl, commit], ['-C', dir, 'checkout', '-q', '--detach', 'FETCH_HEAD']]) {
    const r = await io.git(args);
    if (r.code !== 0) return { ok: false, why: `git ${args.find((a) => ['init', 'fetch', 'checkout'].includes(a))} failed: ${short(r)}` };
  }
  const head = await io.git(['-C', dir, 'rev-parse', 'HEAD']);
  if (head.code !== 0 || head.stdout.trim() !== commit) return { ok: false, why: `the fetched source is ${head.stdout.trim() || 'unknown'}, not ${commit}` };
  return { ok: true };
}

/**
 * Apply each patch in order. Every patch is tried, so one that fails is named with the others' results.
 * → { ok, results: [{ file, applies, why? }] }
 */
export async function applyPatches(io, { dir, patches, patchDir = PATCH_DIR }) {
  const results = [];
  for (const p of patches) {
    const file = path.join(patchDir, p.file);
    const check = await io.git(['-C', dir, 'apply', '--check', file]);
    if (check.code !== 0) { results.push({ file: p.file, applies: false, why: short(check) }); continue; }
    const r = await io.git(['-C', dir, 'apply', file]);
    results.push(r.code === 0 ? { file: p.file, applies: true } : { file: p.file, applies: false, why: short(r) });
  }
  return { ok: results.every((r) => r.applies), results };
}

/** go mod download + verify + build of the one package. → { ok, goVersion } | { ok: false, why }. */
export async function goBuild(io, { dir, m, outFile, version = m.version, commit = m.commit }) {
  const cwd = path.join(dir, m.module);
  const v = await io.goCmd(['version'], { cwd });
  if (v.code !== 0) return { ok: false, why: `go could not start: ${short(v)}` };
  const goVersion = (/go version (go[\d.]+)/.exec(v.stdout) ?? [])[1] ?? v.stdout.trim();
  for (const args of [['mod', 'download'], ['mod', 'verify'],
    ['build', '-trimpath', '-buildvcs=false', '-ldflags', ldflags(m, { version, commit }), '-o', outFile, m.package]]) {
    const r = await io.goCmd(args, { cwd });
    if (r.code !== 0) return { ok: false, why: `go ${args.slice(0, 2).join(' ')} failed: ${short(r)}`, goVersion };
  }
  return { ok: true, goVersion };
}

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** A fresh, empty scratch folder of our own, removed by the caller. */
export function scratchDir(prefix = 'ao-upstream-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * The whole build of the pinned source. → { ok, dir, binary, sha256, record } | { ok: false, why }.
 * `work` is an empty folder for the source (made and removed here when not given).
 */
export async function buildPinned({ io, m = loadManifest(), outRoot, work, patchDir = PATCH_DIR, now = () => new Date() }) {
  const own = !work;
  const scratch = work ?? scratchDir();
  try {
    const src = path.join(scratch, 'src');
    io.log(`fetching ${m.ghRepo} ${m.tag} (${m.commit})`);
    const f = await fetchSource(io, { gitUrl: m.gitUrl, commit: m.commit, dir: src });
    if (!f.ok) return f;
    const p = await applyPatches(io, { dir: src, patches: m.patches, patchDir });
    for (const r of p.results) io.log(`patch ${r.file}: ${r.applies ? 'applied' : `DOES NOT APPLY: ${r.why}`}`);
    if (!p.ok) return { ok: false, why: `patch ${p.results.filter((r) => !r.applies).map((r) => r.file).join(', ')} does not apply` };
    const name = `${m.version}-${m.commit.slice(0, 12)}`;
    const dest = path.join(outRoot, name);
    if (fs.existsSync(dest)) return { ok: false, why: `${dest} already exists; move it away to build again` };
    const staged = path.join(scratch, 'out');
    fs.mkdirSync(staged, { recursive: true });
    io.log('building (go build)');
    const b = await goBuild(io, { dir: src, m, outFile: path.join(staged, 'ao') });
    if (!b.ok) return b;
    const sha256 = sha256File(path.join(staged, 'ao'));
    const record = {
      name: m.name, version: m.version, tag: m.tag, commit: m.commit, go: b.goVersion,
      patches: m.patches.map((x) => ({ file: x.file, sha256: sha256File(path.join(patchDir, x.file)), why: x.why })),
      binary: 'ao', sha256, builtAt: now().toISOString(),
    };
    fs.writeFileSync(path.join(staged, 'ao.sha256'), `${sha256}  ao\n`);
    fs.writeFileSync(path.join(staged, 'build-record.json'), `${JSON.stringify(record, null, 2)}\n`);
    fs.mkdirSync(outRoot, { recursive: true });
    fs.renameSync(staged, dest);
    return { ok: true, dir: dest, binary: path.join(dest, 'ao'), sha256, record };
  } finally {
    if (own) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--out', '--git', '--go'].includes(argv[i]) || !argv[i + 1]) return { error: `unknown or incomplete option ${argv[i]}` };
    o[argv[i].slice(2)] = path.resolve(argv[i + 1]);
  }
  if (!o.out) return { error: '--out <folder> is needed' };
  return o;
}

export async function main(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  if (a.error) { console.error(`build: ${a.error}`); return 2; }
  const io = realIo({ git: a.git, go: a.go });
  const r = await buildPinned({ io, outRoot: a.out });
  if (!r.ok) { console.error(`build: ${r.why}`); return 1; }
  io.log(`built ${r.binary}\nsha256 ${r.sha256}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(`build: ${e.message}`); process.exitCode = 1; });
}
