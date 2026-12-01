// doctor.mjs — the AO layer's daily safety check (L1372 PR 1). Read only: it looks, asks GitHub and AO read-only questions,
// and changes nothing. It runs as the run user (launchd.mjs doctorJob), so "can't read the owner's home" is tested by trying.
//
// Each row is { state: 'PASS' | 'FAIL' | 'NOTE', what, why? } in plain English. Any FAIL makes the exit code 1. A NOTE is a
// thing the doctor cannot see for itself; it does not fail. The robot token is read from an environment variable and is never
// put in a row, an error or a log.
//
// io (all injected; tests pass fakes):
//   user() -> string                      the user this runs as
//   readFile(path) -> string              throws { code } like fs
//   lstat(path) -> { uid, mode, isFile }  throws { code }
//   readdir(path) -> string[]             throws { code }
//   run(cmd, args) -> { code, stdout }    a read-only program (plutil, ps)
//   fetch(url, { headers }) -> Promise<{ status, header(name) -> string|null, json() -> Promise<any> }>   throws on no answer
//   env(name) -> string|undefined
//   now() -> ms since 1970

import {
  SWITCHES, FORBIDDEN_ENV, SECRET_NAME, ALLOWED_PERMISSIONS, DAEMON_JOB, jobLabel, daemonBinary, optOutMarker, mobileConfig,
  managedCloudflared,
} from './settings.mjs';

export const SERVICE_NAME = 'agent-orchestrator-daemon'; // backend/internal/daemonmeta/meta.go 6
export const LAUNCH_DAEMONS = '/Library/LaunchDaemons';
export const SHELL_FILES = ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.profile', '.bash_profile', '.bashrc'];
/** Classic token scopes that could change workflows or settings. */
export const RISKY_SCOPES = ['workflow', 'admin:org', 'admin:repo_hook', 'admin:org_hook', 'admin:public_key', 'admin:gpg_key', 'admin:enterprise', 'delete_repo', 'site_admin'];
const GITHUB = 'https://api.github.com';

const pass = (what) => ({ state: 'PASS', what });
const fail = (what, why) => ({ state: 'FAIL', what, why });
const note = (what, why) => ({ state: 'NOTE', what, why });
const codeOf = (e) => e?.code ?? 'error';

function readJson(io, path) {
  try { return { value: JSON.parse(io.readFile(path)) }; } catch (e) { return { error: e instanceof SyntaxError ? 'is not valid JSON' : `can't be read (${codeOf(e)})` }; }
}

/** The installed daemon job, as JSON (plutil reads every plist form). */
function readJob(io, v) {
  const path = `${LAUNCH_DAEMONS}/${jobLabel(v, DAEMON_JOB)}.plist`;
  const r = io.run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path]);
  if (r.code !== 0) return { path, error: 'is not installed or cannot be read' };
  try { return { path, job: JSON.parse(r.stdout) }; } catch { return { path, error: 'could not be read as settings' }; }
}

export function checkRunUser(io, v) {
  const me = io.user();
  return [me === v.runUser ? pass(`the check runs as ${v.runUser}, the user AO runs as`) : fail(`the check runs as ${v.runUser}`, `it runs as ${me}; the results below are not what AO's workers see`)];
}

export function checkJob(io, v) {
  const { path, job, error } = readJob(io, v);
  if (error) return [fail(`AO's background job ${path} is in place`, error)];
  const rows = [];
  const env = job.EnvironmentVariables ?? {};
  for (const s of SWITCHES) {
    rows.push(env[s.name] === s.value ? pass(`${s.name} is ${s.value}: ${s.why}`) : fail(`${s.name} is ${s.value}: ${s.why}`, env[s.name] === undefined ? 'it is not set' : `it is "${env[s.name]}"`));
  }
  rows.push(env.AO_PORT === String(v.port) ? pass(`AO listens on port ${v.port}, inside the builder wall's range`) : fail(`AO listens on port ${v.port}`, env.AO_PORT === undefined ? 'AO_PORT is not set, so AO uses 3001, which the builder wall blocks' : `AO_PORT is "${env.AO_PORT}"`));
  rows.push(job.UserName === v.runUser ? pass(`AO runs as ${v.runUser}, not as the owner`) : fail(`AO runs as ${v.runUser}`, `the job runs as ${job.UserName ?? 'root (no user named)'}`));
  const args = job.ProgramArguments ?? [];
  rows.push(args.includes(daemonBinary(v)) ? pass(`AO starts from the pinned copy at ${v.appPath}`) : fail(`AO starts from the pinned copy at ${v.appPath}`, 'the job starts some other program'));
  const bad = Object.keys(env).filter((k) => FORBIDDEN_ENV.includes(k) || SECRET_NAME.test(k));
  rows.push(bad.length === 0 ? pass('the job\'s settings hold no keys or tokens') : fail('the job\'s settings hold no keys or tokens', `it sets ${bad.join(', ')} (the file is readable by every user)`));
  return rows;
}

export function checkVersion(io, v) {
  const r = io.run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `${v.appPath}/Contents/Info.plist`]);
  const got = r.code === 0 ? r.stdout.trim() : null;
  if (got === v.aoVersion) return [pass(`the installed AO is the pinned version ${v.aoVersion}`)];
  return [fail(`the installed AO is the pinned version ${v.aoVersion}`, got ? `it is ${got}` : `no AO app found at ${v.appPath}`)];
}

/** Is AO answering on the port, as the run user, from the pinned copy? Returns rows and whether the API can be asked. */
export async function checkLive(io, v) {
  const what = `AO is running as ${v.runUser} and answering on port ${v.port}`;
  let r;
  try { r = await io.fetch(`http://127.0.0.1:${v.port}/healthz`, {}); } catch { return { rows: [fail(what, 'nothing answers on that port (if AO started while the port was taken, it moved to a random port the wall blocks)')], up: false }; }
  let body = null; try { body = await r.json(); } catch { /* checked below */ }
  if (r.status !== 200 || body?.service !== SERVICE_NAME) return { rows: [fail(what, 'something else answers on that port')], up: false };
  const owner = Number.isInteger(body.pid) ? io.run('/bin/ps', ['-o', 'user=', '-p', String(body.pid)]) : { code: 1, stdout: '' };
  const who = owner.code === 0 ? owner.stdout.trim() : '';
  const rows = [];
  rows.push(who === v.runUser ? pass(what) : fail(what, who ? `it runs as ${who}` : 'its process could not be found'));
  rows.push(body.executablePath === daemonBinary(v) ? pass('the running AO is the pinned copy') : fail('the running AO is the pinned copy', `it runs from ${body.executablePath ?? 'an unknown place'}`));
  return { rows, up: who === v.runUser };
}

/** Every process as { user, exe } (the program's full path, which may hold spaces), or null if the list can't be read. */
function processes(io) {
  const r = io.run('/bin/ps', ['-axo', 'user=,comm=']);
  if (r.code !== 0) return null;
  return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.search(/\s/); return i < 0 ? { user: l, exe: '' } : { user: l.slice(0, i), exe: l.slice(i).trim() }; });
}

/** No second AO: one the owner opened by hand would run with the owner's own logins. */
export function checkNoOtherAo(io, v) {
  const rows = [];
  const ps = processes(io);
  if (!ps) return [fail('no AO runs as any other user', 'the process list could not be read')];
  const others = ps.filter((p) => /\/Contents\/Resources\/daemon\/ao$/.test(p.exe) && p.user !== v.runUser).map((p) => p.user);
  rows.push(others.length === 0 ? pass(`no AO runs as any user but ${v.runUser}`) : fail(`no AO runs as any user but ${v.runUser}`, `one runs as ${[...new Set(others)].join(', ')}: quit it (tray, Quit AO Completely)`));
  let apps = [];
  try { apps = io.readdir('/Applications').filter((n) => /orchestrator/i.test(n) && n.endsWith('.app')); } catch { /* none to see */ }
  rows.push(apps.length === 0 ? pass('no AO app sits in /Applications, where it could be opened by hand') : fail('no AO app sits in /Applications', `found ${apps.join(', ')}: opening it starts AO as yourself with telemetry on`));
  return rows;
}

export function checkPrivacy(io, v) {
  const rows = [];
  try { io.lstat(optOutMarker(v)); rows.push(pass('the "no usage reports" marker is set (it also covers a paired phone)')); } catch { rows.push(fail('the "no usage reports" marker is set', `${optOutMarker(v)} is missing`)); }
  let st = null; let unread = false;
  try { st = JSON.parse(io.readFile(mobileConfig(v))); } catch (e) {
    if (codeOf(e) !== 'ENOENT') { unread = true; rows.push(fail('remote access is off or home-network only', 'its settings could not be read')); }
  }
  if (st && typeof st === 'object') {
    if (st.accountTokenHash) rows.push(fail('this Mac is not linked to an AO account', 'remote access is linked to an account'));
    else rows.push(pass('this Mac is not linked to an AO account'));
    if (st.enabled && !st.noPublicTunnel) rows.push(fail('remote access is off or home-network only', 'it is on with the public tunnel allowed (run: ao remote-host enable, which keeps it home-network only)'));
    else rows.push(pass(st.enabled ? 'remote access is home-network only (no public tunnel)' : 'remote access is off'));
  } else if (!unread) rows.push(pass('remote access is off'));
  const ps = processes(io);
  const tunnels = ps ? ps.filter((p) => p.user === v.runUser && /(^|\/)cloudflared$/.test(p.exe)) : null;
  rows.push(tunnels === null ? fail(`no public tunnel (cloudflared) runs as ${v.runUser}`, 'the process list could not be read')
    : tunnels.length === 0 ? pass(`no public tunnel (cloudflared) runs as ${v.runUser}`) : fail(`no public tunnel (cloudflared) runs as ${v.runUser}`, `${tunnels.length} running: stop AO and turn remote access off`));
  let downloaded = false; try { io.lstat(managedCloudflared(v)); downloaded = true; } catch { /* absent */ }
  rows.push(downloaded ? fail('AO has not downloaded its own tunnel program', `${managedCloudflared(v)} exists`) : pass('AO has not downloaded its own tunnel program'));
  return rows;
}

export function checkWall(io, v) {
  const rows = [];
  const what = `${v.runUser} cannot read the owner's home folder`;
  try { io.readdir(v.ownerHome); rows.push(fail(what, `it can list ${v.ownerHome}`)); } catch (e) {
    rows.push(['EACCES', 'EPERM'].includes(codeOf(e)) ? pass(what) : fail(what, `${v.ownerHome} ${codeOf(e) === 'ENOENT' ? 'does not exist (check ownerHome)' : `gave ${codeOf(e)}`}`));
  }
  const leaky = [];
  for (const f of SHELL_FILES) {
    let text; try { text = io.readFile(`${v.runHome}/${f}`); } catch { continue; }
    if (text.split('\n').some((l) => /^\s*(export\s+)?[A-Za-z0-9_]*(TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*=/i.test(l))) leaky.push(f);
  }
  rows.push(leaky.length === 0 ? pass(`${v.runUser}'s shell files hold no keys (AO hands them to every worker)`) : fail(`${v.runUser}'s shell files hold no keys`, `${leaky.join(', ')} set a key or token`));
  let hosts = ''; try { hosts = io.readFile(`${v.runHome}/.config/gh/hosts.yml`); } catch { /* none */ }
  rows.push(/oauth_token/.test(hosts) ? fail(`${v.runUser} has no saved GitHub login of its own`, 'gh has a saved login there; run gh auth logout as that user') : pass(`${v.runUser} has no saved GitHub login of its own (it uses only the robot token)`));
  return rows;
}

export function checkGuard(io, v) {
  const what = 'the Mac-wide Claude guard is in place';
  let st; try { st = io.lstat(v.guardFile); } catch { return [fail(what, `${v.guardFile} is missing`)]; }
  if (!st.isFile) return [fail(what, `${v.guardFile} is not a plain file`)];
  if (st.uid !== 0 || (st.mode & 0o022) !== 0) return [fail(what, `${v.guardFile} is not root's own read-only file`)];
  const { value, error } = readJson(io, v.guardFile);
  if (error) return [fail(what, `${v.guardFile} ${error}`)];
  const hooks = value?.hooks?.PreToolUse;
  return [Array.isArray(hooks) && hooks.length > 0 ? pass(what) : fail(what, 'it holds no check that runs before each tool')];
}

/** The robot's GitHub token: is it set, does it work, and can it change workflows or settings? */
export async function checkToken(io, v) {
  const token = io.env(v.robotTokenEnv);
  if (!token) return [fail('the robot\'s GitHub token is available to the check', `${v.robotTokenEnv} is empty (is ${v.robotTokenFile} there and readable?)`)];
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ao-doctor' };
  const get = async (path) => { try { return await io.fetch(`${GITHUB}${path}`, { headers }); } catch { return null; } };
  const rows = [];
  const me = await get('/user');
  if (!me) return [fail('GitHub answers the robot\'s token', 'GitHub could not be reached')];
  if (me.status !== 200) return [fail('GitHub accepts the robot\'s token', `GitHub said ${me.status} (expired or revoked?)`)];
  rows.push(pass('GitHub accepts the robot\'s token'));
  const expires = me.header('github-authentication-token-expiration');
  if (expires) {
    const days = Math.floor((Date.parse(expires.replace(' UTC', 'Z').replace(' ', 'T')) - io.now()) / 86400000);
    rows.push(Number.isNaN(days) ? note('the robot\'s token expiry', `GitHub gave a date the check could not read: ${expires}`)
      : days >= v.tokenWarnDays ? pass(`the robot's token is good for ${days} more days`) : fail(`the robot's token is good for ${v.tokenWarnDays}+ more days`, `it ends in ${days} days: make a new one`));
  }
  const scopes = me.header('x-oauth-scopes');
  if (scopes !== null) {
    const list = scopes.split(',').map((s) => s.trim()).filter(Boolean);
    const risky = list.filter((s) => RISKY_SCOPES.includes(s));
    rows.push(!list.includes('workflow') ? pass('the robot\'s token cannot change workflow files (so it cannot switch the main guard off)') : fail('the robot\'s token cannot change workflow files', 'it has the "workflow" scope'));
    rows.push(risky.filter((s) => s !== 'workflow').length === 0 ? pass('the robot\'s token has no admin scope') : fail('the robot\'s token has no admin scope', `it has ${risky.filter((s) => s !== 'workflow').join(', ')}`));
  }
  for (const repo of v.repos) {
    const r = await get(`/repos/${repo}`);
    let body = null; try { body = r && r.status === 200 ? await r.json() : null; } catch { /* below */ }
    if (!body) { rows.push(fail(`the robot can reach ${repo}`, r ? `GitHub said ${r.status}` : 'GitHub could not be reached')); continue; }
    const p = body.permissions ?? {};
    rows.push(!p.admin && !p.maintain ? pass(`the robot is not an admin of ${repo}`) : fail(`the robot is not an admin of ${repo}`, `its role there is ${p.admin ? 'admin' : 'maintain'}: make it Write`));
    if (scopes === null) {
      const a = await get(`/repos/${repo}/actions/permissions`);
      rows.push(a && (a.status === 403 || a.status === 404) ? pass(`the robot's token cannot read ${repo}'s admin settings`) : fail(`the robot's token cannot read ${repo}'s admin settings`, a ? `GitHub said ${a.status}: the token has Administration access` : 'GitHub could not be reached'));
    }
  }
  if (scopes === null) rows.push(note('the robot\'s token cannot change workflow files', 'GitHub does not show a fine-grained token\'s Workflows permission to the token itself; check once on the token\'s page that Workflows says "No access"'));
  return rows;
}

/** AO's own per-project settings: a named, safe permission for every role; no forwarded settings or linked files. */
export async function checkProjects(io, v) {
  const api = async (path) => { const r = await io.fetch(`http://127.0.0.1:${v.port}/api/v1/${path}`, {}); if (r.status !== 200) throw new Error(String(r.status)); return r.json(); };
  let list; try { list = (await api('projects')).projects ?? []; } catch { return [fail('AO\'s projects can be read', 'AO did not answer')]; }
  if (list.length === 0) return [pass('AO has no projects yet (nothing to check)')];
  const rows = [];
  for (const { id } of list) {
    let cfg; try { cfg = (await api(`projects/${encodeURIComponent(id)}`)).project?.config ?? {}; } catch { rows.push(fail(`project ${id}'s settings can be read`, 'AO did not answer')); continue; }
    const modes = { project: cfg.agentConfig?.permissions, worker: cfg.worker?.agentConfig?.permissions, planner: cfg.orchestrator?.agentConfig?.permissions };
    const bad = Object.entries(modes).filter(([, m]) => !ALLOWED_PERMISSIONS.includes(m)).map(([k, m]) => `${k} is ${m ? `"${m}"` : 'empty'}`);
    rows.push(bad.length === 0 ? pass(`project ${id} names a safe permission for every role`) : fail(`project ${id} names a safe permission for every role`, `${bad.join(', ')} (empty or "default" turns every Codex safety check off)`));
    const leaks = [];
    if (cfg.env && Object.keys(cfg.env).length) leaks.push(`forwards ${Object.keys(cfg.env).join(', ')}`);
    if (cfg.symlinks?.length) leaks.push(`links ${cfg.symlinks.join(', ')} into every worker`);
    if (cfg.trackerIntake?.enabled) leaks.push('starts workers from GitHub issues');
    rows.push(leaks.length === 0 ? pass(`project ${id} passes no settings or files to workers`) : fail(`project ${id} passes no settings or files to workers`, leaks.join('; ')));
  }
  return rows;
}

/** Every check, in the order a person reads them. */
export async function runDoctor(io, v) {
  const rows = [...checkRunUser(io, v), ...checkJob(io, v), ...checkVersion(io, v)];
  const live = await checkLive(io, v);
  rows.push(...live.rows, ...checkNoOtherAo(io, v), ...checkPrivacy(io, v), ...checkWall(io, v), ...checkGuard(io, v));
  rows.push(...await checkToken(io, v));
  if (live.up) rows.push(...await checkProjects(io, v));
  return rows;
}

/** Plain lines, and the exit code (1 on any FAIL). */
export function report(rows, when) {
  const lines = [`AO safety check, ${when}`];
  for (const r of rows) lines.push(`${r.state.padEnd(4)}  ${r.what}${r.why ? ` — ${r.why}` : ''}`);
  const fails = rows.filter((r) => r.state === 'FAIL').length;
  lines.push(fails ? `${fails} problem${fails === 1 ? '' : 's'} found.` : 'All clear.');
  return { text: lines.join('\n'), code: fails ? 1 : 0 };
}
