// Tests for the AO layer's setup and daily check (L1372 PR 1). Every check runs against a fake Mac (io below): a clean one
// that must pass, then one planted fault at a time that must fail with a plain reason. Nothing here touches the real Mac.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseValues, projectConfig, daemonEnvironment, SWITCHES, optOutMarker, mobileConfig, managedCloudflared, daemonBinary } from './settings.mjs';
import { toPlist, daemonJob, doctorJob, DAEMON_SCRIPT, JOBS, logFile, installLogsScript } from './launchd.mjs';
import { runDoctor, report, checkToken, checkLogFiles, checkClaudeSetup, SERVICE_NAME } from './doctor.mjs';
import { main, parseArgs, buildFiles, realSeedIo } from './ao-setup.mjs';
import { seedClaude, seededText, missingSetup, claudeConfigPath } from './claude-seed.mjs';
import { tempDir, removeAll } from '../../shared/test-tmp.mjs';

test.after(() => removeAll());

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const EXAMPLE = JSON.parse(fs.readFileSync(here('values.example.json'), 'utf8'));
const V = parseValues(EXAMPLE).values;
const BIN_DIR = V.aoBinary.slice(0, V.aoBinary.lastIndexOf('/'));
const OTHER_SHA = 'f'.repeat(64);
const TOKEN = 'ghp_FAKEfakeFAKEfake0123456789';
const PID = 4242;

const errno = (code) => Object.assign(new Error(code), { code });
const resp = (status, body = {}, headers = {}) => ({ status, header: (n) => headers[n.toLowerCase()] ?? null, json: async () => body });

/** A clean, safe Mac. `over` changes one thing. */
function fakeMac(over = {}) {
  const job = JSON.parse(JSON.stringify(daemonJob(V)));
  const files = {
    [V.guardFile]: JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '/x' }] }] } }),
    [claudeConfigPath(V)]: JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', projects: {} }),
    ...over.files,
  };
  const stats = {
    ...Object.fromEntries(JOBS.map((j) => [logFile(V, j), { uid: 601, mode: 0o100644, isFile: true }])),
    [optOutMarker(V)]: { uid: 601, mode: 0o100600, isFile: true },
    [V.guardFile]: { uid: 0, mode: 0o100644, isFile: true },
    [V.aoBinary]: { uid: 0, mode: 0o100755, isFile: true },
    [BIN_DIR]: { uid: 0, mode: 0o40755, isFile: false },
    ...over.stats,
  };
  const sums = { [V.aoBinary]: V.aoSha256, ...over.sums };
  const comms = over.comms ?? [`${V.runUser} ${daemonBinary(V)}`, 'root /sbin/launchd'];
  const project = over.project ?? projectConfig(V);
  const gh = {
    '/user': resp(200, { login: 'robot' }, { 'x-oauth-scopes': 'repo', 'github-authentication-token-expiration': '2027-03-01 00:00:00 UTC' }),
    [`/repos/${V.repos[0]}`]: resp(200, { permissions: { admin: false, maintain: false, push: true } }),
    [`/repos/${V.repos[0]}/actions/permissions`]: resp(403),
    ...over.gh,
  };
  const local = {
    '/healthz': resp(200, { status: 'ok', service: SERVICE_NAME, pid: PID, executablePath: daemonBinary(V) }),
    '/api/v1/projects': resp(200, { projects: [{ id: 'p1' }] }),
    '/api/v1/projects/p1': resp(200, { status: 'ok', project: { config: project } }),
    ...over.local,
  };
  const seen = [];
  const io = {
    user: () => over.user ?? V.runUser,
    uid: () => 601,
    readFile: (p) => { if (files[p] !== undefined) return files[p]; throw errno('ENOENT'); },
    lstat: (p) => { if (stats[p]) return stats[p]; throw errno('ENOENT'); },
    sha256: (p) => { if (sums[p] && stats[p]) return sums[p]; throw errno('ENOENT'); },
    readdir: (p) => {
      if (p === V.ownerHome) { if (over.ownerReadable) return ['Desktop']; throw errno('EACCES'); }
      if (p === '/Applications') return over.apps ?? ['Safari.app'];
      throw errno('ENOENT');
    },
    run: (cmd, args) => {
      if (cmd === '/usr/bin/plutil' && args[0] === '-convert') return over.noJob ? { code: 1, stdout: '' } : { code: 0, stdout: JSON.stringify(over.job ? over.job(job) : job) };
      if (cmd === V.aoBinary && args[0] === 'version') return over.version === null ? { code: 1, stdout: '' } : { code: 0, stdout: `${over.version ?? V.aoVersion} commit 5e44c43ff8de\n` };
      if (cmd === V.tmuxPath && args[0] === '-V') return over.noTmux ? { code: 127, stdout: '' } : { code: 0, stdout: 'tmux 3.5a\n' };
      if (cmd === '/usr/bin/mdfind') return { code: 0, stdout: (over.spotlight ?? []).join('\n') };
      if (cmd === '/bin/ps' && args[0] === '-o') return { code: 0, stdout: `${over.pidOwner ?? V.runUser}\n` };
      if (cmd === '/bin/ps' && args[1] === 'user=,comm=') return { code: 0, stdout: comms.join('\n') };
      return { code: 1, stdout: '' };
    },
    fetch: async (url, opts = {}) => {
      seen.push({ url, opts });
      const u = new URL(url);
      if (u.hostname === '127.0.0.1') { if (over.down) throw new Error('refused'); return local[u.pathname] ?? resp(404); }
      if (over.offline) throw new Error('offline');
      return gh[u.pathname] ?? resp(404);
    },
    env: (n) => (n === V.robotTokenEnv ? (over.token === undefined ? TOKEN : over.token) : undefined),
    now: () => Date.parse('2026-11-30T12:00:00Z'),
    seen,
  };
  return io;
}

const fails = (rows) => rows.filter((r) => r.state === 'FAIL');
const failing = async (over) => fails(await runDoctor(fakeMac(over), V));
const oneFail = async (over, re) => {
  const f = await failing(over);
  assert.equal(f.length, 1, `expected one FAIL, got:\n${f.map((r) => `${r.what} — ${r.why}`).join('\n')}`);
  assert.match(`${f[0].what} — ${f[0].why}`, re);
};

// ---- values ----

test('the example values file is valid', () => {
  assert.deepEqual(parseValues(EXAMPLE).problems, undefined);
  assert.equal(V.robotTokenEnv, 'AO_GITHUB_TOKEN');
});

test('values: unsafe or missing permissions are refused, for every AI', () => {
  for (const bad of [undefined, '', 'default', 'bypass-permissions', 'yolo']) {
    for (const ai of ['claude-code', 'codex', 'gemini']) {
      const r = parseValues({ ...EXAMPLE, permissions: { ...EXAMPLE.permissions, [ai]: bad } });
      assert.ok(r.problems?.some((p) => p.startsWith(`permissions.${ai}`)), `${ai}=${bad}`);
    }
  }
  assert.ok(parseValues({ ...EXAMPLE, permissions: undefined }).problems);
});

test('values: port must be inside the wall range and not a proxy port; the build must sit in a root-owned folder named for it', () => {
  assert.ok(parseValues({ ...EXAMPLE, port: 3001 }).problems.some((p) => /range/.test(p)));
  assert.ok(parseValues({ ...EXAMPLE, port: 47000 }).problems.some((p) => /proxy/.test(p)));
  for (const owned of ['/Applications/x/0.15.8-abc/ao', '/Users/o/ao-bin/0.15.8-abc/ao', '/opt/homebrew/bin/0.15.8-abc/ao', '/tmp/0.15.8-abc/ao']) {
    assert.ok(parseValues({ ...EXAMPLE, aoBinary: owned }).problems.some((p) => /root-owned/.test(p)), owned);
  }
  assert.ok(parseValues({ ...EXAMPLE, aoBinary: '/Library/x/../0.15.8-a/ao' }).problems.some((p) => /aoBinary/.test(p)));
  assert.ok(parseValues({ ...EXAMPLE, aoBinary: '/Library/x/0.15.8-a/Orchestrator.app' }).problems.some((p) => /ending in \/ao/.test(p)));
  assert.ok(parseValues({ ...EXAMPLE, aoBinary: '/Library/x/0.16.0-a/ao' }).problems.some((p) => /named for its build, 0\.15\.8-/.test(p)));
  for (const s of [undefined, 'abc', V.aoSha256.toUpperCase()]) assert.ok(parseValues({ ...EXAMPLE, aoSha256: s }).problems.some((p) => /aoSha256/.test(p)), String(s));
  assert.ok(parseValues({ ...EXAMPLE, tmuxPath: 'tmux' }).problems.some((p) => /tmuxPath/.test(p)));
  assert.ok(parseValues({ ...EXAMPLE, appPath: '/Library/x/Orchestrator.app' }).problems.some((p) => /unknown setting "appPath"/.test(p)), 'the app is no longer a setting');
  assert.ok(parseValues({ ...EXAMPLE, surprise: 1 }).problems.some((p) => /unknown/.test(p)));
  assert.ok(parseValues({ ...EXAMPLE, aoVersion: 'latest' }).problems.some((p) => /aoVersion/.test(p)));
  assert.ok(parseValues([]).problems);
});

// ---- config writer ----

test('the daemon job: every switch off (or on where safe), port set, runs as the run user, no secrets inside', () => {
  const j = daemonJob(V);
  assert.equal(j.UserName, 'builder');
  assert.equal(j.EnvironmentVariables.AO_PORT, '47100');
  for (const s of SWITCHES) assert.equal(j.EnvironmentVariables[s.name], s.value, s.name);
  assert.equal(j.EnvironmentVariables.AO_CLOUDFLARED_PATH, '/usr/bin/false');
  assert.ok(Object.keys(j.EnvironmentVariables).every((k) => !/TOKEN|SECRET|KEY|PASSWORD/.test(k)));
  assert.equal(j.ProgramArguments.at(-1), daemonBinary(V));
  assert.ok(j.ProgramArguments.includes(V.robotTokenFile) && j.ProgramArguments.includes(V.claudeSigninFile));
  assert.match(DAEMON_SCRIPT, /exec "\$3" daemon$/);
  assert.equal(j.Umask, 0o077);
  assert.equal(j.EnvironmentVariables.AO_TMUX_BINARY, '/opt/homebrew/bin/tmux');
  assert.ok(!JSON.stringify(j).includes('.app'), 'nothing of the desktop app is named');
  assert.equal(j.EnvironmentVariables.AO_ACP_RUNTIME_DIR, undefined);
});

test('every telemetry, cloud and update switch is off', () => {
  const env = daemonEnvironment(V);
  for (const k of Object.keys(env).filter((n) => /TELEMETRY|CLOUD_|UPDATE|VERSION_REFRESH|HARNESS|TRACKER/.test(n))) assert.equal(env[k], 'off', k);
});

test('the doctor job runs daily as the run user and gets the token by file, not in the plist', () => {
  const j = doctorJob(V);
  assert.equal(j.UserName, 'builder');
  assert.deepEqual(j.StartCalendarInterval, { Hour: 7, Minute: 30 });
  assert.ok(!JSON.stringify(j).includes(TOKEN));
  assert.ok(j.ProgramArguments.includes(V.robotTokenFile));
});

test('plist text escapes &, <, > and is well formed', () => {
  const t = toPlist({ A: 'x & <y>', B: [1, true], C: { D: 'e' } });
  assert.match(t, /x &amp; &lt;y&gt;/);
  assert.match(t, /<integer>1<\/integer>/);
  assert.match(t, /<true\/>/);
  assert.throws(() => toPlist({ A: 1.5 }));
});

test('project settings name a safe permission for every role; Codex is never empty', () => {
  const c = projectConfig(V);
  for (const m of [c.agentConfig.permissions, c.worker.agentConfig.permissions, c.orchestrator.agentConfig.permissions]) assert.equal(m, 'auto');
  assert.equal(c.trackerIntake.enabled, false);
  assert.equal(c.terminateOnPrMerge, true);
  assert.equal(c.env, undefined);
});

test('write makes the two jobs and the settings files; doctor exits 1 on a fault', async () => {
  const written = {};
  const out = Object.assign((s) => { out.text += s; }, { text: '' });
  const code = await main(['write', '--values', 'v.json', '--out', '/o'], {
    readFile: () => JSON.stringify(EXAMPLE), writeFile: (p, t) => { written[p] = t; }, mkdir: () => {}, out, err: out,
  });
  assert.equal(code, 0);
  assert.deepEqual(Object.keys(written).sort(), ['/o/com.example.ao-daemon.plist', '/o/com.example.ao-doctor.plist', '/o/install-logs.sh', '/o/permissions.json', '/o/project-config.json']);
  assert.deepEqual(Object.keys(buildFiles(V)).length, 5);
  const bad = await main(['write', '--values', 'v.json', '--out', '/o'], { readFile: () => JSON.stringify({ ...EXAMPLE, permissions: { codex: 'default' } }), out, err: out });
  assert.equal(bad, 2);
  assert.match(out.text, /permissions\.codex/);
  assert.ok(parseArgs(['doctor']).error);
  assert.ok(parseArgs(['write', '--values', 'x']).error);
  const d = Object.assign((s) => { d.text += s; }, { text: '' });
  const dc = await main(['doctor', '--values', 'v.json'], { readFile: () => JSON.stringify(EXAMPLE), io: fakeMac({ version: '0.16.0' }), out: d, err: d });
  assert.equal(dc, 1);
  assert.match(d.text, /^FAIL  the installed AO is the pinned version 0\.15\.8 — it is 0\.16\.0$/m);
});

// ---- doctor: the clean Mac ----

test('doctor: a clean Mac passes every check', async () => {
  const rows = await runDoctor(fakeMac(), V);
  assert.deepEqual(fails(rows), []);
  const { text, code } = report(rows, 'today');
  assert.equal(code, 0);
  assert.match(text, /All clear\./);
  for (const want of [/AO_TELEMETRY_REMOTE is off/, /port 47100/, /pinned version 0\.15\.8/, /PASS  AO's program is the recorded build \(sha256 1abede37ee1f…\)/,
    /PASS  the running AO's program is the recorded build/, /root's own and no one else can change it/, /tmux is installed \(tmux 3\.5a\)/, /no AO app is installed/, /every AO running as builder is the pinned build/, /cannot read the owner's home/, /cannot change workflow files/, /no admin scope/, /Claude guard is in place/, /no public tunnel \(cloudflared\) runs as builder/, /AO_CLOUDFLARED_PATH is \/usr\/bin\/false/]) {
    assert.match(text, want);
  }
});

test('doctor: the token is never printed, whatever happens', async () => {
  for (const over of [{}, { gh: { '/user': resp(401) } }, { offline: true }, { gh: { '/user': resp(200, {}, { 'x-oauth-scopes': 'repo, workflow, admin:org' }) } }]) {
    const io = fakeMac(over);
    const { text } = report(await runDoctor(io, V), 'today');
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.includes(TOKEN.slice(4, 14)));
  }
  // It is only ever sent to GitHub, never to AO.
  const io = fakeMac();
  await runDoctor(io, V);
  for (const s of io.seen) if (!s.url.startsWith('https://api.github.com/')) assert.ok(!JSON.stringify(s.opts).includes(TOKEN), s.url);
});

// ---- doctor: planted faults, one at a time ----

test('fault: the check runs as the wrong user', () => oneFail({ user: 'owner' }, /runs as owner/));
test('fault: a telemetry switch is on', () => oneFail({ job: (j) => { j.EnvironmentVariables.AO_TELEMETRY_REMOTE = 'on'; return j; } }, /AO_TELEMETRY_REMOTE.*"on"/));
test('fault: an update switch is missing', () => oneFail({ job: (j) => { delete j.EnvironmentVariables.AO_UPDATE_WHEN_IDLE; return j; } }, /AO_UPDATE_WHEN_IDLE.*not set/));
test('fault: the cloud switch is on', () => oneFail({ job: (j) => { j.EnvironmentVariables.AO_CLOUD_OFFERING = 'on'; return j; } }, /AO_CLOUD_OFFERING/));
test('fault: the tunnel kill switch is removed', () => oneFail({ job: (j) => { delete j.EnvironmentVariables.AO_CLOUDFLARED_PATH; return j; } }, /AO_CLOUDFLARED_PATH.*not set/));
test('fault: the port is unset', () => oneFail({ job: (j) => { delete j.EnvironmentVariables.AO_PORT; return j; } }, /3001/));
test('fault: the job runs as root', () => oneFail({ job: (j) => { delete j.UserName; return j; } }, /root/));
test('fault: the job starts another program', () => oneFail({ job: (j) => { j.ProgramArguments[j.ProgramArguments.length - 1] = '/tmp/ao'; return j; } }, /some other program/));
test('fault: a token is in the job file', () => oneFail({ job: (j) => { j.EnvironmentVariables.GH_TOKEN = 'x'; return j; } }, /GH_TOKEN/));
test('fault: the job is not installed', async () => { const f = await failing({ noJob: true }); assert.equal(f.length, 1); assert.match(f[0].what, /background job/); });
test('fault: a different AO version', () => oneFail({ version: '0.16.0' }, /it is 0\.16\.0/));
test('fault: the build does not run', () => oneFail({ version: null }, /does not run/));
test('fault: no build at the path', async () => {
  const f = await failing({ stats: { [V.aoBinary]: undefined } });
  assert.ok(f.some((r) => /there is no AO build at that path/.test(r.why)));
  assert.ok(f.some((r) => /running AO's program is the recorded build/.test(r.what) && /could not be read/.test(r.why)));
});
test('fault: the installed build is not the recorded one (and so neither is the running one)', async () => {
  const f = await failing({ sums: { [V.aoBinary]: OTHER_SHA } });
  assert.deepEqual(f.map((r) => r.what), ['AO\'s program is the recorded build (sha256 1abede37ee1f…)', 'the running AO\'s program is the recorded build']);
  assert.match(f[0].why, /its sha256 is ffffffffffff…: rebuild/);
});
test('fault: the build can be changed by others', () => oneFail({ stats: { [V.aoBinary]: { uid: 0, mode: 0o100775, isFile: true } } }, /not root's read-only file/));
test('fault: the build is not root\'s', () => oneFail({ stats: { [V.aoBinary]: { uid: 601, mode: 0o100755, isFile: true } } }, /not root's read-only file/));
test('fault: the build\'s folder is not root\'s', () => oneFail({ stats: { [BIN_DIR]: { uid: 501, mode: 0o40755, isFile: false } } }, /could swap the file/));
test('fault: the tmux setting is changed', () => oneFail({ job: (j) => { j.EnvironmentVariables.AO_TMUX_BINARY = '/tmp/tmux'; return j; } }, /AO_TMUX_BINARY is "\/tmp\/tmux"/));
test('no tmux is a NOTE, not a FAIL', async () => {
  const rows = await runDoctor(fakeMac({ noTmux: true }), V);
  assert.deepEqual(fails(rows), []);
  assert.ok(rows.some((r) => r.state === 'NOTE' && /brew install tmux/.test(r.why)));
});
test('fault: nothing answers on the port (and project checks are skipped)', () => oneFail({ down: true }, /nothing answers/));
test('fault: something else answers on the port', () => oneFail({ local: { '/healthz': resp(200, { service: 'other' }) } }, /something else/));
test('fault: AO answers but runs as the owner', async () => { const f = await failing({ pidOwner: 'owner' }); assert.ok(f.some((r) => /runs as owner/.test(r.why))); });
test('fault: the running AO is another copy', async () => {
  const app = '/Applications/Orchestrator.app/Contents/Resources/daemon/ao';
  const f = await failing({ local: { '/healthz': resp(200, { service: SERVICE_NAME, pid: PID, executablePath: app }) } });
  assert.deepEqual(f.map((r) => r.why), [`it runs from ${app}`, 'its program could not be read (ENOENT)']);
  const g = await failing({ local: { '/healthz': resp(200, { service: SERVICE_NAME, pid: PID, executablePath: '/Library/x/ao' }) } , stats: { '/Library/x/ao': { uid: 0, mode: 0o100755, isFile: true } }, sums: { '/Library/x/ao': OTHER_SHA } });
  assert.match(g[1].why, /its sha256 is ffffffffffff…, not 1abede37ee1f…/);
});
test('fault: a second AO runs as the owner', () => oneFail({ comms: [`${V.runUser} ${daemonBinary(V)}`, 'owner /Applications/Agent Orchestrator.app/Contents/Resources/daemon/ao'] }, /one runs as owner/));
test('fault: our own build run by hand as the owner', () => oneFail({ comms: [`${V.runUser} ${daemonBinary(V)}`, `owner ${daemonBinary(V)}`] }, /one runs as owner/));
test('fault: another AO program runs as the run user', () => oneFail({ comms: [`${V.runUser} ${daemonBinary(V)}`, `${V.runUser} /Library/x/older/ao`] }, /\/Library\/x\/older\/ao also runs/));
test('fault: an app copy in /Applications', () => oneFail({ apps: ['Orchestrator.app'] }, /\/Applications\/Orchestrator\.app/));
test('fault: an app copy anywhere Spotlight can see', () => oneFail({ spotlight: ['/Users/owner/Downloads/Orchestrator.app'] }, /Downloads\/Orchestrator\.app: opening it/));
test('a program merely ending in "ao" is not AO', async () => assert.deepEqual(await failing({ comms: [`${V.runUser} ${daemonBinary(V)}`, 'owner /usr/bin/cacao'] }), []));
test('fault: the no-reporting marker is missing', () => oneFail({ stats: { [optOutMarker(V)]: undefined } }, /telemetry_opt_out is missing/));
test('fault: remote access on with the public tunnel allowed', () => oneFail({ files: { [mobileConfig(V)]: JSON.stringify({ enabled: true, noPublicTunnel: false }) } }, /public tunnel allowed/));
test('remote access on, home-network only, passes', async () => assert.deepEqual(await failing({ files: { [mobileConfig(V)]: JSON.stringify({ enabled: true, noPublicTunnel: true }) } }), []));
test('fault: linked to an AO account', () => oneFail({ files: { [mobileConfig(V)]: JSON.stringify({ enabled: false, accountTokenHash: 'abc' }) } }, /linked to an account/));
test('fault: a cloudflared process runs as the run user', () => oneFail({ comms: [`${V.runUser} ${daemonBinary(V)}`, `${V.runUser} /Library/x/Agent Orchestrator.app/Contents/Resources/cloudflared/cloudflared`] }, /1 running/));
test('a cloudflared run by someone else is not this check\'s concern', async () => assert.deepEqual(await failing({ comms: ['other /usr/local/bin/cloudflared'] }), []));
test('fault: AO downloaded its own cloudflared', () => oneFail({ stats: { [managedCloudflared(V)]: { uid: 601, mode: 0o100755, isFile: true } } }, /bin\/cloudflared exists/));
test('fault: the run user can read the owner\'s home', () => oneFail({ ownerReadable: true }, /can list/));
test('fault: a key in the run user\'s shell file', () => oneFail({ files: { [`${V.runHome}/.zshrc`]: 'export OPENAI_API_KEY=sk-1\n' } }, /\.zshrc/));
test('fault: the run user has its own gh login', () => oneFail({ files: { [`${V.runHome}/.config/gh/hosts.yml`]: 'github.com:\n  oauth_token: x\n' } }, /gh auth logout/));
test('fault: the guard file is missing', () => oneFail({ files: { [V.guardFile]: undefined }, stats: { [V.guardFile]: undefined } }, /guard.*missing/));
test('fault: the guard file is writable by others', () => oneFail({ stats: { [V.guardFile]: { uid: 0, mode: 0o100666, isFile: true } } }, /read-only/));
test('fault: the guard file is not root\'s', () => oneFail({ stats: { [V.guardFile]: { uid: 501, mode: 0o100644, isFile: true } } }, /root/));
test('fault: the guard has no pre-tool check', () => oneFail({ files: { [V.guardFile]: '{"hooks":{}}' } }, /no check/));
test('fault: the guard is not JSON', () => oneFail({ files: { [V.guardFile]: '{' } }, /not valid JSON/));

test('fault: the token is empty', () => oneFail({ token: '' }, /AO_GITHUB_TOKEN is empty/));
test('fault: GitHub refuses the token', () => oneFail({ gh: { '/user': resp(401) } }, /401/));
test('fault: GitHub is offline', () => oneFail({ offline: true }, /could not be reached/));
test('fault: the token has the workflow scope', () => oneFail({ gh: { '/user': resp(200, {}, { 'x-oauth-scopes': 'repo, workflow' }) } }, /"workflow" scope/));
test('fault: the token has an admin scope', () => oneFail({ gh: { '/user': resp(200, {}, { 'x-oauth-scopes': 'repo, admin:org' }) } }, /admin:org/));
test('fault: the robot is an admin of the repo', () => oneFail({ gh: { [`/repos/${V.repos[0]}`]: resp(200, { permissions: { admin: true } }) } }, /admin: make it Write/));
test('fault: the robot cannot reach the repo', () => oneFail({ gh: { [`/repos/${V.repos[0]}`]: resp(404) } }, /said 404/));
test('fault: the token ends soon', () => oneFail({ gh: { '/user': resp(200, {}, { 'x-oauth-scopes': 'repo', 'github-authentication-token-expiration': '2026-12-05 00:00:00 UTC' }) } }, /ends in 4 days/));

test('a fine-grained token: admin is checked, workflows is a NOTE (GitHub does not show it)', async () => {
  const fine = { '/user': resp(200, {}, { 'github-authentication-token-expiration': '2027-03-01 00:00:00 UTC' }) };
  const rows = await checkToken(fakeMac({ gh: fine }), V);
  assert.deepEqual(fails(rows), []);
  assert.ok(rows.some((r) => r.state === 'NOTE' && /Workflows/.test(r.why)));
  assert.ok(rows.some((r) => r.state === 'PASS' && /admin settings/.test(r.what)));
  const admin = await checkToken(fakeMac({ gh: { ...fine, [`/repos/${V.repos[0]}/actions/permissions`]: resp(200, {}) } }), V);
  assert.equal(fails(admin).length, 1);
  assert.match(fails(admin)[0].why, /Administration access/);
});

test('fault: a project with no permission (the Codex trap)', () => oneFail({ project: { ...projectConfig(V), worker: { agentConfig: {} } } }, /worker is empty/));
test('fault: a project set to "default"', () => oneFail({ project: { ...projectConfig(V), orchestrator: { agentConfig: { permissions: 'default' } } } }, /planner is "default"/));
test('fault: a project forwards settings and links files', () => oneFail({ project: { ...projectConfig(V), env: { SECRET_THING: 'x' }, symlinks: ['.creds'] } }, /forwards SECRET_THING; links \.creds/));
test('fault: a project starts workers from issues', () => oneFail({ project: { ...projectConfig(V), trackerIntake: { enabled: true } } }, /GitHub issues/));
test('no projects yet passes', async () => assert.deepEqual(await failing({ local: { '/api/v1/projects': resp(200, { projects: [] }) } }), []));

test('report: FAIL lines say why, and the count is right', () => {
  const { text, code } = report([{ state: 'PASS', what: 'a' }, { state: 'FAIL', what: 'b', why: 'c' }, { state: 'NOTE', what: 'd', why: 'e' }], 't');
  assert.equal(code, 1);
  assert.match(text, /^FAIL  b — c$/m);
  assert.match(text, /^NOTE  d — e$/m);
  assert.match(text, /1 problem found\./);
});

test('the daemon start script hands both logins to AO and stops if one is missing', async () => {
  const { spawnSync } = await import('node:child_process');
  const path = await import('node:path');
  const dir = tempDir('orch-ao-start-');
  const [t, s, bin] = ['t', 's', 'bin'].map((n) => path.join(dir, n));
  fs.writeFileSync(t, 'robot-value'); fs.writeFileSync(s, 'signin-value');
  fs.writeFileSync(bin, '#!/bin/sh\necho "$1 ${#AO_GITHUB_TOKEN} ${#GH_TOKEN} ${#CLAUDE_CODE_OAUTH_TOKEN} ${t-gone}"\n', { mode: 0o755 });
  const sh = (a) => spawnSync('/bin/sh', ['-c', DAEMON_SCRIPT, 'ao-daemon', a, s, bin], { encoding: 'utf8' });
  const ok = sh(t);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.trim(), 'daemon 11 11 12 gone');
  assert.equal(sh(path.join(dir, 'nope')).status, 78);
  fs.writeFileSync(s, '');
  assert.equal(sh(t).status, 78);
});

test('install-logs.sh makes every plist log path, owned by the run user (one job list)', () => {
  const sh = installLogsScript(V);
  for (const j of [daemonJob(V), doctorJob(V)]) {
    assert.equal(j.StandardOutPath, j.StandardErrorPath);
    assert.ok(sh.includes(`install -o '${V.runUser}' -g '${V.runUser}' -m 644 /dev/null '${j.StandardOutPath}'`), j.StandardOutPath);
  }
  assert.equal(sh.split('\n').filter((l) => l.startsWith('install ')).length, JOBS.length);
  assert.match(sh, /^#!\/bin\/sh\n/);
});

test('fault: a job log file is missing', () => oneFail({ stats: { [logFile(V, 'ao-daemon')]: undefined } }, /AO engine's log file can't be written by .*launchd can't start it/));
test('fault: a job log file belongs to root', () => oneFail({ stats: { [logFile(V, 'ao-doctor')]: { uid: 0, mode: 0o100644, isFile: true } } }, /safety check's log file can't be written/));
test('checkLogFiles passes on a clean Mac', () => {
  assert.ok(checkLogFiles({ lstat: () => ({ uid: 601, isFile: true }), uid: () => 601 }, V).every((r) => r.state === 'PASS'));
});

// ---- Claude Code's first-time setup for the run user (L1379) ----

const SETUP_RE = /first-time setup isn't finished for builder, so workers would sit on the text-style picker/;
test('fault: builder never finished Claude Code\'s first-time setup (the 2.5-hour stall)', () => oneFail({ files: { [claudeConfigPath(V)]: JSON.stringify({ projects: { '/w': { hasTrustDialogAccepted: true } } }) } }, SETUP_RE));
test('fault: onboarding done but no theme', () => oneFail({ files: { [claudeConfigPath(V)]: JSON.stringify({ hasCompletedOnboarding: true }) } }, /lacks theme/));
test('fault: a theme but onboarding not marked done', () => oneFail({ files: { [claudeConfigPath(V)]: JSON.stringify({ theme: 'light', hasCompletedOnboarding: false }) } }, /lacks hasCompletedOnboarding;/));
test('fault: builder has no ~/.claude.json at all', () => oneFail({ files: { [claudeConfigPath(V)]: undefined } }, /\.claude\.json does not exist; run as builder: node ao-setup\.mjs seed-claude/));
test('fault: builder\'s ~/.claude.json is not JSON', () => oneFail({ files: { [claudeConfigPath(V)]: '{' } }, /\.claude\.json is not valid JSON/));
test('checkClaudeSetup passes a finished setup and names it', () => {
  assert.deepEqual(checkClaudeSetup(fakeMac(), V).map((r) => r.state), ['PASS']);
  assert.equal(missingSetup({ hasCompletedOnboarding: 'yes', theme: ' ' }).join(','), 'hasCompletedOnboarding,theme');
});

/** A fake home for seed-claude: one Map of files, with modes. */
function fakeHome(files = {}, { user = V.runUser, failRename = false } = {}) {
  const m = new Map(Object.entries(files).map(([p, t]) => [p, { text: t, mode: 0o644 }]));
  const calls = [];
  return {
    m, calls,
    user: () => user,
    readFile: (p) => { if (!m.has(p)) throw errno('ENOENT'); return m.get(p).text; },
    writeFile: (p, t, o) => { calls.push(['write', p, o]); if (o?.flag === 'wx' && m.has(p)) throw errno('EEXIST'); m.set(p, { text: t, mode: o?.mode ?? 0o644 }); },
    chmod: (p, mode) => { calls.push(['chmod', p, mode]); if (m.has(p)) m.get(p).mode = mode; },
    rename: (a, b) => { calls.push(['rename', a, b]); if (failRename) throw errno('EXDEV'); m.set(b, m.get(a)); m.delete(a); },
    remove: (p) => { calls.push(['remove', p]); m.delete(p); },
    pid: () => 77,
  };
}

test('seed-claude: adds the two keys, keeps every other key, writes temp-then-rename at mode 600', () => {
  const file = claudeConfigPath(V);
  const before = { userID: 'u1', projects: { '/w': { hasTrustDialogAccepted: true } }, numStartups: 3 };
  const h = fakeHome({ [file]: JSON.stringify(before) });
  const r = seedClaude(h, V);
  assert.equal(r.ok, true, r.text);
  const after = JSON.parse(h.m.get(file).text);
  assert.deepEqual(after, { ...before, hasCompletedOnboarding: true, theme: 'dark' });
  assert.equal(h.m.get(file).mode, 0o600);
  assert.deepEqual(h.calls.map((c) => c[0]), ['write', 'chmod', 'rename']);
  assert.equal(h.calls[0][1], `${file}.seed-77.tmp`);
  assert.equal(h.calls[0][2].flag, 'wx');
  assert.equal([...h.m.keys()].length, 1, 'no temp file left');
  // The doctor now passes it.
  assert.deepEqual(fails(checkClaudeSetup({ readFile: (p) => h.readFile(p) }, V)), []);
});

test('seed-claude: keeps a theme already chosen; creates the file when missing; a second run changes nothing', () => {
  const file = claudeConfigPath(V);
  const kept = fakeHome({ [file]: JSON.stringify({ theme: 'light' }) });
  seedClaude(kept, V);
  assert.deepEqual(JSON.parse(kept.m.get(file).text), { theme: 'light', hasCompletedOnboarding: true });
  const none = fakeHome();
  assert.equal(seedClaude(none, V).ok, true);
  assert.deepEqual(JSON.parse(none.m.get(file).text), { hasCompletedOnboarding: true, theme: 'dark' });
  const again = seedClaude(none, V);
  assert.match(again.text, /already finished.*nothing changed/);
  assert.ok(!none.calls.slice(3).some((c) => c[0] === 'write' || c[0] === 'rename'));
});

test('seed-claude: refuses the wrong user, a broken file, and tidies its temp file when the rename fails', () => {
  const file = claudeConfigPath(V);
  const owner = fakeHome({}, { user: 'owner' });
  const w = seedClaude(owner, V);
  assert.equal(w.ok, false);
  assert.match(w.text, /must run as builder \(it runs as owner\)/);
  assert.equal(owner.calls.length, 0);
  for (const bad of ['{', '[1,2]', 'null']) {
    const h = fakeHome({ [file]: bad });
    const r = seedClaude(h, V);
    assert.equal(r.ok, false, bad);
    assert.equal(h.m.get(file).text, bad, 'a file it cannot read as one object is left alone');
  }
  const h = fakeHome({ [file]: '{}' }, { failRename: true });
  const r = seedClaude(h, V);
  assert.equal(r.ok, false);
  assert.match(r.text, /could not be written \(EXDEV\); nothing changed/);
  assert.deepEqual([...h.m.keys()], [file]);
  assert.equal(h.m.get(file).text, '{}');
  assert.equal(seededText('').changed, true);
});

test('seed-claude through main, and on a real temp folder', async () => {
  const out = Object.assign((s) => { out.text += s; }, { text: '' });
  const h = fakeHome();
  assert.equal(await main(['seed-claude', '--values', 'v.json'], { readFile: () => JSON.stringify(EXAMPLE), seedIo: h, out, err: out }), 0);
  assert.match(out.text, /finished Claude Code's first-time setup for builder/);
  assert.equal(await main(['seed-claude', '--values', 'v.json'], { readFile: () => JSON.stringify(EXAMPLE), seedIo: fakeHome({}, { user: 'owner' }), out, err: out }), 1);
  assert.ok(parseArgs(['seed-claude']).error);
  // The real io: a real file, kept keys, mode 600, no temp file left.
  const dir = tempDir('orch-ao-seed-');
  const real = { ...realSeedIo(), user: () => V.runUser };
  const v = { ...V, runHome: dir };
  fs.writeFileSync(`${dir}/.claude.json`, JSON.stringify({ keep: 1 }), { mode: 0o644 });
  assert.equal(seedClaude(real, v).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${dir}/.claude.json`, 'utf8')), { keep: 1, hasCompletedOnboarding: true, theme: 'dark' });
  assert.equal(fs.statSync(`${dir}/.claude.json`).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['.claude.json']);
});
