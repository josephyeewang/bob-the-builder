import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { runCmd, gitEnv } from '../review/io.mjs';
import { PATCH_DIR, applyPatches, buildPinned, fetchSource, goEnv, ldflags, loadManifest, parseArgs, parseManifest } from './build.mjs';
import { alertKey, alertText, checkOnce, isNewer, readState, summarise } from './check-update.mjs';
import { JOBS, plist, stableNode } from '../gate/launchd.mjs';
import { FakeGitHub, makeCfg } from '../gate/fake-world.test-helper.mjs';

const m = loadManifest();
const NEW_SHA = 'b'.repeat(40);

// ---- the manifest and the patches -------------------------------------------------------------------------------

test('the manifest pins one full commit, and lists exactly the patch files there are, each with a reason', () => {
  assert.match(m.commit, /^[0-9a-f]{40}$/);
  assert.equal(m.tag, `v${m.version}`);
  assert.equal(m.package, './cmd/ao');
  const files = fs.readdirSync(PATCH_DIR).filter((f) => f.endsWith('.patch')).sort();
  assert.deepEqual(m.patches.map((p) => p.file), files, 'every patch file is listed, in order, and only those');
  for (const p of m.patches) {
    const text = fs.readFileSync(path.join(PATCH_DIR, p.file), 'utf8');
    assert.match(text, /^--- a\/backend\//m, `${p.file} is a plain diff of the backend`);
    assert.match(text, /Patched \(orchestrate\/ao\/upstream \d\d\)/, `${p.file} marks the code it changes`);
    assert.ok(text.split('\n').length < 60, `${p.file} stays small`);
  }
  assert.throws(() => parseManifest({ ...m, commit: m.commit.slice(0, 12) }), /full 40-character/);
  assert.throws(() => parseManifest({ ...m, gitUrl: 'http://example.com/x.git' }), /github\.com https/);
  assert.throws(() => parseManifest({ ...m, package: '../x' }), /package/);
  assert.throws(() => parseManifest({ ...m, patches: [{ file: '01-x.patch', why: '' }] }), /patches/);
});

test('each patch does what its reason says', () => {
  const read = (f) => fs.readFileSync(path.join(PATCH_DIR, f), 'utf8');
  const added = (f) => read(f).split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  assert.match(added('01-telemetry-off.patch'), /Telemetry\.Remote = TelemetryRemoteOff[\s\S]*PostHogKey = ""[\s\S]*SentryDSN = ""/);
  const t = added('02-tunnel-off.patch');
  for (const fn of ['CloudflaredAbsent', 'return Plan{}, false', 'Unsupported: true']) assert.ok(t.includes(fn), fn);
  for (const k of ['HarnessUpdateChecks', 'UpdateWhileRunning', 'UpdateWhenIdle', 'VersionRefresh', 'TUIVersionRefresh', 'ManagedHarnessInstalls']) {
    assert.match(added('03-updates-off.patch'), new RegExp(`cfg\\.${k} = false`), k);
  }
  assert.match(added('04-port-no-fallback.patch'), /return nil, fmt\.Errorf\("bind %s: %w"/);
  assert.match(read('04-port-no-fallback.patch'), /^-.*ephemeral|^-.*fallback/m, 'the random-port fallback is removed');
  assert.match(added('05-cloud-off.patch'), /CloudOffering = false[\s\S]*CloudControlPlaneURL = ""/);
});

// The patches against the real pinned source: the touched files are fetched at the pinned commit and patched in order
// with git apply. Skipped only when GitHub cannot be reached; a patch that does not apply fails.
test('every patch still applies, in order, to the pinned commit', async (t) => {
  const touched = [...new Set(m.patches.flatMap((p) => [...fs.readFileSync(path.join(PATCH_DIR, p.file), 'utf8').matchAll(/^\+\+\+ b\/(\S+)/gm)].map((x) => x[1])))];
  assert.ok(touched.length >= 4);
  const dir = tempDir('orch-ao-upstream-');
  for (const f of touched) {
    let res;
    try {
      res = await fetch(`https://raw.githubusercontent.com/${m.ghRepo}/${m.commit}/${f}`, { signal: AbortSignal.timeout(20_000) });
    } catch (e) { t.skip(`GitHub cannot be reached (${e.message})`); return; }
    if (res.status >= 500 || res.status === 429) { t.skip(`GitHub answered ${res.status}`); return; }
    assert.equal(res.status, 200, `${f} exists at ${m.commit}`);
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), Buffer.from(await res.arrayBuffer()));
  }
  assert.equal((await runCmd('git', ['init', '-q', dir], { env: gitEnv() })).code, 0);
  const io = { git: (args) => runCmd('git', args, { env: gitEnv() }) };
  const r = await applyPatches(io, { dir, patches: m.patches });
  assert.deepEqual(r.results.filter((x) => !x.applies), [], 'every patch applies');
  const cfg = fs.readFileSync(path.join(dir, 'backend/internal/config/config.go'), 'utf8');
  assert.match(cfg, /orchestrate\/ao\/upstream 05/);
});

// ---- the build, with fake git and go ----------------------------------------------------------------------------

function fakeTools({ commit = m.commit, failPatch = [], goFail = null, goVersion = 'go1.27.4' } = {}) {
  const calls = [];
  const git = async (args) => {
    calls.push(['git', ...args]);
    if (args[0] === 'init') { fs.mkdirSync(args[2], { recursive: true }); return { code: 0, stdout: '', stderr: '' }; }
    const sub = args[2];
    if (sub === 'rev-parse') return { code: 0, stdout: `${commit}\n`, stderr: '' };
    if (sub === 'apply') {
      const file = path.basename(args.at(-1));
      return failPatch.includes(file) ? { code: 1, stdout: '', stderr: `error: patch failed: ${file}` } : { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const go = async (args, { cwd } = {}) => {
    calls.push(['go', ...args, `@${cwd}`]);
    if (args[0] === 'version') return { code: 0, stdout: `go version ${goVersion} darwin/arm64\n`, stderr: '' };
    if (goFail && args[0] === goFail) return { code: 1, stdout: '', stderr: `go: ${goFail} broke` };
    if (args[0] === 'build') fs.writeFileSync(args[args.indexOf('-o') + 1], 'fake ao binary');
    return { code: 0, stdout: '', stderr: '' };
  };
  return { git, goCmd: go, calls };
}

test('build: fetches only the pinned commit, applies every patch, builds locked, and writes the binary, sha256 and record', async () => {
  const root = tempDir('orch-ao-upstream-');
  const tools = fakeTools();
  const lines = [];
  const r = await buildPinned({ io: { ...tools, log: (l) => lines.push(l) }, outRoot: path.join(root, 'out'), work: path.join(root, 'work'), now: () => new Date('2026-11-30T00:00:00Z') });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.dir, path.join(root, 'out', `${m.version}-${m.commit.slice(0, 12)}`));
  assert.equal(fs.readFileSync(r.binary, 'utf8'), 'fake ao binary');
  assert.equal(fs.readFileSync(path.join(r.dir, 'ao.sha256'), 'utf8'), `${r.sha256}  ao\n`);
  const rec = JSON.parse(fs.readFileSync(path.join(r.dir, 'build-record.json'), 'utf8'));
  assert.equal(rec.commit, m.commit); assert.equal(rec.sha256, r.sha256); assert.equal(rec.go, 'go1.27.4');
  assert.deepEqual(rec.patches.map((p) => p.file), m.patches.map((p) => p.file));
  const fetchCall = tools.calls.find((c) => c.includes('fetch'));
  assert.ok(fetchCall.includes(m.commit) && fetchCall.includes(m.gitUrl) && fetchCall.includes('--depth'));
  // No make, no script, no go generate: only these commands touch the source.
  assert.deepEqual([...new Set(tools.calls.map((c) => (c[0] === 'git' ? `git ${c.find((a) => ['init', 'fetch', 'checkout', 'rev-parse', 'apply'].includes(a))}` : `go ${c[1]}`)))].sort(),
    ['git apply', 'git checkout', 'git fetch', 'git init', 'git rev-parse', 'go build', 'go mod', 'go version'].sort());
  const build = tools.calls.find((c) => c[0] === 'go' && c[1] === 'build');
  assert.ok(build.includes('-trimpath') && build.includes('-buildvcs=false') && build.includes('./cmd/ao'));
  assert.ok(build.at(-1).endsWith(`${path.sep}backend`), 'built inside the module folder');
  assert.ok(tools.calls.some((c) => c[1] === 'mod' && c[2] === 'verify'), 'the module hashes are verified');
  // A second build into the same folder is refused, never overwriting a built binary.
  const again = await buildPinned({ io: { ...fakeTools(), log: () => {} }, outRoot: path.join(root, 'out'), work: path.join(root, 'work2') });
  assert.equal(again.ok, false); assert.match(again.why, /already exists/);
});

test('build: a different fetched commit, a patch that fails, or a failed go step stops it with nothing written', async () => {
  const root = tempDir('orch-ao-upstream-');
  const out = path.join(root, 'out');
  const io = (o) => ({ ...fakeTools(o), log: () => {} });
  let r = await buildPinned({ io: io({ commit: 'c'.repeat(40) }), outRoot: out, work: path.join(root, 'w1') });
  assert.equal(r.ok, false); assert.match(r.why, /not 5e44c43/);
  r = await buildPinned({ io: io({ failPatch: ['03-updates-off.patch'] }), outRoot: out, work: path.join(root, 'w2') });
  assert.equal(r.ok, false); assert.match(r.why, /03-updates-off\.patch does not apply/);
  r = await buildPinned({ io: io({ goFail: 'mod' }), outRoot: out, work: path.join(root, 'w3') });
  assert.equal(r.ok, false); assert.match(r.why, /go mod download failed/);
  assert.equal(fs.existsSync(out), false, 'no output folder');
  const notEmpty = path.join(root, 'full');
  fs.mkdirSync(notEmpty); fs.writeFileSync(path.join(notEmpty, 'x'), '');
  assert.match((await fetchSource(fakeTools(), { gitUrl: m.gitUrl, commit: m.commit, dir: notEmpty })).why, /not empty/);
});

test('build: go runs locked, offline from any toolchain download, with no C compiler and no inherited settings', () => {
  const e = goEnv('/opt/homebrew/bin/go', '/h', '/t');
  assert.equal(e.GOFLAGS, '-mod=readonly'); assert.equal(e.GOTOOLCHAIN, 'local'); assert.equal(e.CGO_ENABLED, '0');
  assert.equal(e.GOWORK, 'off'); assert.equal(e.GOENV, 'off'); assert.equal(e.GONOSUMDB, ''); assert.equal(e.GOSUMDB, 'sum.golang.org');
  assert.equal(e.GOPROXY, 'https://proxy.golang.org', 'no direct fetch from version-control hosts');
  assert.deepEqual(Object.keys(e).filter((k) => /TOKEN|KEY|SECRET/i.test(k)), [], 'no credential reaches go');
  assert.equal(ldflags(m), `-X github.com/aoagents/agent-orchestrator/backend/internal/cli.Version=${m.version} -X github.com/aoagents/agent-orchestrator/backend/internal/cli.Commit=${m.commit.slice(0, 12)}`);
  assert.deepEqual(parseArgs(['--out', '/x']), { out: '/x' });
  assert.ok(parseArgs(['--install', '/x']).error);
});

// ---- the weekly check, with fake gh, git and go -----------------------------------------------------------------

const NOTES = [
  '## What\'s changed',
  '- Faster session list',
  '- Fix a crash when a worktree is removed',
  '- **Security:** the local API now checks the Origin header (CVE-2026-12345)',
  '- New telemetry event for spawn failures',
  '- [Network] retry GitHub calls',
  '- Workers need a new macOS permission for screen capture',
  '**Full Changelog**: https://github.com/x/y/compare/v0.15.8...v0.16.0',
].join('\n');

function world({ latest = 'v0.16.0', notes = NOTES, failPatch = [], goFail = null, alertsDown = false } = {}) {
  const root = tempDir('orch-ao-upstream-');
  const cfg = makeCfg(root);
  const github = new FakeGitHub();
  const tools = fakeTools({ commit: NEW_SHA, failPatch, goFail });
  const ghCalls = [];
  const gh = async (args, opt) => {
    ghCalls.push(args);
    if (args[0] === 'api' && /releases\/latest$/.test(args[1])) return { code: 0, stdout: JSON.stringify({ tag_name: latest, body: notes, html_url: `https://github.com/${m.ghRepo}/releases/tag/${latest}` }), stderr: '' };
    if (args[0] === 'api' && /\/commits\//.test(args[1])) return { code: 0, stdout: `${NEW_SHA}\n`, stderr: '' };
    if (alertsDown && args[0] === 'issue') return { code: 1, stdout: '', stderr: 'down' };
    return github.gh(args, opt);
  };
  const lines = [];
  const io = { gh, git: tools.git, goCmd: tools.goCmd, now: () => new Date('2026-11-30T17:00:00Z'), log: (l) => lines.push(l) };
  let n = 0;
  const work = () => path.join(root, `work${++n}`);
  return { root, cfg, github, tools, io, ghCalls, lines, work };
}

test('weekly check: a newer release is fetched, patched and built in scratch, and reported once with its risky lines', async () => {
  const w = world();
  const r = await checkOnce({ cfg: w.cfg, io: w.io, work: w.work() });
  assert.equal(r.status, 'sent', r.why);
  assert.equal(w.github.issues.length, 1);
  const issue = w.github.issues[0];
  assert.match(issue.title, new RegExp(alertKey('0.16.0')));
  assert.match(issue.body, /AO 0\.16\.0 is out \(we run 0\.15\.8\): Faster session list; Fix a crash/);
  assert.match(issue.body, /our patches apply and it builds; reply to update\./);
  for (const l of ['CVE-2026-12345', 'telemetry event', 'Network', 'macOS permission']) assert.ok(issue.body.includes(l), l);
  assert.doesNotMatch(issue.body, /Full Changelog/);
  assert.match(issue.body, /Nothing was installed/);
  assert.ok(w.tools.calls.some((c) => c.includes('fetch') && c.includes(NEW_SHA)), 'the release commit was fetched');
  assert.ok(w.tools.calls.find((c) => c[1] === 'build').some((a) => a.includes('cli.Version=0.16.0')));
  assert.equal(readState(w.cfg.stateDir).versions['0.16.0'].alerted, true);
  // Next week, and the week after: quiet, and nothing is fetched again.
  const before = w.tools.calls.length;
  assert.equal((await checkOnce({ cfg: w.cfg, io: { ...w.io, now: () => new Date('2026-12-07T17:00:00Z') }, work: w.work() })).status, 'already-sent');
  assert.equal(w.tools.calls.length, before);
  assert.equal(w.github.issues.length, 1);
  assert.equal(w.github.issues[0].comments.length, 0);
});

test('weekly check: the pinned version or an older one is quiet; no fetch, no alert', async () => {
  for (const latest of ['v0.15.8', 'v0.15.7', 'nightly']) {
    const w = world({ latest });
    const r = await checkOnce({ cfg: w.cfg, io: w.io, work: w.work() });
    assert.ok(['current', 'error'].includes(r.status), latest);
    assert.equal(w.tools.calls.length, 0);
    assert.equal(w.github.issues.length, 0);
  }
});

test('weekly check: a patch that no longer applies is reported, and the release is not built', async () => {
  const w = world({ failPatch: ['04-port-no-fallback.patch'] });
  const r = await checkOnce({ cfg: w.cfg, io: w.io, work: w.work() });
  assert.equal(r.status, 'sent');
  assert.match(w.github.issues[0].body, /our patches DON'T all apply \(04-port-no-fallback\.patch need redoing\)/);
  assert.equal(w.tools.calls.filter((c) => c[0] === 'go').length, 0);
  assert.equal(readState(w.cfg.stateDir).versions['0.16.0'].patchesApply, false);
});

test('weekly check: a build failure is reported in the alert', async () => {
  const w = world({ goFail: 'build' });
  await checkOnce({ cfg: w.cfg, io: w.io, work: w.work() });
  assert.match(w.github.issues[0].body, /our patches apply but it does NOT build \(go build/);
});

test('weekly check: an alert that is not delivered is tried again next week; a newer version gets its own alert', async () => {
  const w = world({ alertsDown: true });
  assert.equal((await checkOnce({ cfg: w.cfg, io: w.io, work: w.work() })).status, 'alert-failed');
  assert.equal(readState(w.cfg.stateDir).versions['0.16.0'], undefined);
  const w2 = world();
  await checkOnce({ cfg: w2.cfg, io: w2.io, work: w2.work() });
  const io3 = { ...w2.io, gh: async (args, o) => (args[0] === 'api' && /latest$/.test(args[1]) ? { code: 0, stdout: JSON.stringify({ tag_name: 'v0.16.1', body: '- small fix' }), stderr: '' } : w2.io.gh(args, o)) };
  assert.equal((await checkOnce({ cfg: w2.cfg, io: io3, work: w2.work() })).status, 'sent');
  assert.equal(w2.github.issues.length, 2);
});

test('weekly check: it installs nothing and touches no install folder', async () => {
  const w = world();
  await checkOnce({ cfg: w.cfg, io: w.io, work: w.work() });
  const every = JSON.stringify([...w.tools.calls, ...w.ghCalls]);
  for (const bad of ['/Library/', 'sudo', 'launchctl', 'install', 'cp ', 'ditto']) assert.ok(!every.includes(bad), bad);
  assert.deepEqual(fs.readdirSync(w.cfg.stateDir).sort(), ['alerts', 'ao-upstream.json']);
});

test('summarise: plain lines, the first few, and every security, CVE, telemetry, network or permission line', () => {
  const s = summarise(NOTES);
  assert.equal(s.summary, 'Faster session list; Fix a crash when a worktree is removed; Security: the local API now checks the Origin header (CVE-2026-12345); New telemetry event for spawn failures; [Network] retry GitHub calls');
  assert.equal(s.flagged.length, 4);
  assert.equal(summarise('').summary, 'the release has no notes');
  assert.ok(isNewer('0.16.0', '0.15.8') && isNewer('1.0.0', '0.99.99') && !isNewer('0.15.8', '0.15.8') && !isNewer('x', '0.1.0'));
  const text = alertText({ rel: { version: '0.16.0', url: '' }, pinned: '0.15.8', s, t: { fetched: false, patches: [], built: false, why: 'offline' } });
  assert.match(text, /we could not fetch it to test our patches \(offline\)/);
});

test('a job names Homebrew\'s opt link for node, not the versioned folder an upgrade deletes', () => {
  const has = (p) => p === '/opt/homebrew/opt/node/bin/node' || p === '/usr/local/opt/node@22/bin/node';
  assert.equal(stableNode('/opt/homebrew/Cellar/node/26.0.0/bin/node', has), '/opt/homebrew/opt/node/bin/node');
  assert.equal(stableNode('/usr/local/Cellar/node@22/22.9.0/bin/node', has), '/usr/local/opt/node@22/bin/node');
  assert.equal(stableNode('/opt/homebrew/Cellar/node/26.0.0/bin/node', () => false), '/opt/homebrew/Cellar/node/26.0.0/bin/node');
  assert.equal(stableNode('/usr/local/bin/node', has), '/usr/local/bin/node');
});

test('the weekly job runs the checkout\'s check as the owner, once a week', () => {
  const p = plist({ job: 'upstream', configFile: '/Users/o/ao.json', stateDir: '/Users/o/.ao-layer', node: '/opt/homebrew/bin/node' });
  const { label: LABEL, script: SCRIPT } = JOBS.upstream;
  assert.equal(SCRIPT, path.join(path.dirname(PATCH_DIR), 'check-update.mjs'));
  assert.match(p, new RegExp(`<string>${LABEL}</string>`));
  assert.match(p, /<key>ProgramArguments<\/key>\s*<array>\s*<string>\/opt\/homebrew\/bin\/node<\/string>/);
  assert.ok(p.includes(`<string>${SCRIPT}</string>`));
  assert.match(p, /<key>StartCalendarInterval<\/key>\s*<dict><key>Weekday<\/key><integer>1<\/integer>/);
  assert.doesNotMatch(p, /UserName|RunAtLoad|StartInterval/);
});
