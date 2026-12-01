// settings.mjs — the one home of the AO layer's safe settings (L1372 PR 1). The config writer (launchd.mjs, project-config
// below) and the doctor (doctor.mjs) both read these tables, never a copy.
//
// Every value about a particular Mac (user, folders, label, version) comes from a values file (values.example.json), read as
// data: nothing here names a machine, an account or a key.
//
// Facts about AO are from its source at tag v0.15.8 (commit 5e44c43), read, not run. They are capability notes about that
// version (Principle 9): re-read them before pinning another version.
//
// L1376: AO runs as our own build of that source (orchestrate/ao/upstream: pinned commit, our patches, built with go by
// build.mjs), not from the desktop app. The patches turn usage reports, the tunnel, self-updates, the random-port move
// and the cloud off in the code itself; the switches below stay set as a second lock.

import { WALL_RANGE, PROXY_PORTS, inRange } from '../../shared/builder-ports.mjs';

/**
 * The switches set in the AO daemon's environment, each with the one value it must have. `why` is the doctor's line.
 * Source: backend/internal/config/config.go (Load, 290-560; toggles accept on|off, parseToggleEnv 605-614).
 */
export const SWITCHES = Object.freeze([
  // Usage reports. A daemon started without the desktop app already has capture and export off (docs/telemetry.md, "If you
  // run the daemon without the desktop app ..."); set anyway so a later default change cannot turn them on.
  { name: 'AO_TELEMETRY_EVENTS', value: 'off', why: 'usage events are not recorded' },
  { name: 'AO_TELEMETRY_REMOTE', value: 'off', why: 'usage events are not sent to the maker' },
  { name: 'AO_TELEMETRY_METRICS', value: 'off', why: 'usage counts are not recorded' },
  { name: 'AO_TELEMETRY_RENDERER', value: 'off', why: 'the app window sends no usage events (if it is ever opened)' },
  // Self-updates of the AI programs it manages (config.go 374-416).
  { name: 'AO_HARNESS_UPDATE_CHECKS', value: 'off', why: 'it does not check for AI program updates' },
  { name: 'AO_UPDATE_WHILE_RUNNING', value: 'off', why: 'it does not update AI programs while they run' },
  { name: 'AO_UPDATE_WHEN_IDLE', value: 'off', why: 'it does not update AI programs when idle' },
  { name: 'AO_VERSION_REFRESH', value: 'off', why: 'it does not refresh AI program versions' },
  { name: 'AO_TUI_VERSION_REFRESH', value: 'off', why: 'it does not refresh terminal AI program versions' },
  { name: 'AO_MANAGED_HARNESS_INSTALLS', value: 'off', why: 'it does not install AI programs by itself' },
  // Their cloud and issue intake (config.go 514-531).
  { name: 'AO_CLOUD_OFFERING', value: 'off', why: 'cloud offers are hidden' },
  { name: 'AO_TRACKER_INTAKE', value: 'off', why: 'GitHub issues do not start workers by themselves' },
  // The public internet tunnel. Our build's patch 02 makes AO find no cloudflared at all; on an unpatched AO, the program
  // AO_CLOUDFLARED_PATH names is used before any other copy and none is downloaded while it is set
  // (backend/internal/mobilebridge/tunnel.go ResolveCloudflared 175-191, LocalCloudflaredLookup 216-219). /usr/bin/false
  // exits at once, so no tunnel can start even if remote access is switched on.
  { name: 'AO_CLOUDFLARED_PATH', value: '/usr/bin/false', why: 'the public internet tunnel (cloudflared) cannot start' },
  // Sessions close once their pull request is merged (config.go 28, 435-441).
  { name: 'AO_TERMINATE_ON_PR_MERGE', value: 'on', why: 'a worker stops once its pull request is merged' },
]);

/** Names that must never be in the daemon job's settings: secrets, or a way to turn reporting back on. */
export const FORBIDDEN_ENV = Object.freeze([
  'AO_TELEMETRY_POSTHOG_KEY', 'AO_TELEMETRY_POSTHOG_HOST', 'AO_SENTRY_DSN', 'AO_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'AO_KEEP_DAEMON',
]);
export const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)/;

/**
 * The permission modes AO accepts (backend/internal/domain/agentconfig.go 16-19) and the ones we allow. "default" is the Codex
 * trap: AO maps an empty or "default" mode to `--dangerously-bypass-approvals-and-sandbox` for Codex
 * (backend/pkg/agentruntime/command.go CodexPermissionArgs 198-207). "bypass-permissions" turns every check off for every AI.
 */
export const ALLOWED_PERMISSIONS = Object.freeze(['auto', 'accept-edits']);
/** The AIs the layer names a mode for (backend/internal/domain/harness.go 8-20). Each must be in values.permissions. */
export const AIS = Object.freeze(['claude-code', 'codex', 'gemini']);

export const DAEMON_JOB = 'ao-daemon';
export const DOCTOR_JOB = 'ao-doctor';
export const jobLabel = (v, job) => `${v.labelPrefix}.${job}`;
/** Our build of AO (orchestrate/ao/upstream/build.mjs), copied into a root-owned folder by the install steps. */
export const daemonBinary = (v) => v.aoBinary;
/** Where a person might put an AO program they can change themselves: never where the pinned build lives. */
const OWNER_WRITABLE = /^\/(Applications|Users|tmp|private|opt\/homebrew|usr\/local|var\/folders)\//;
/** AO's state under the run user's home (backend/internal/config/config.go resolveRunFilePath/resolveDataDir 733-768). */
export const dataDir = (v) => `${v.runHome}/.ao/data`;
export const runFile = (v) => `${v.runHome}/.ao/running.json`;
/** The marker that also tells a paired phone not to report usage (backend/internal/adapters/telemetry/identity.go 18-21). */
export const optOutMarker = (v) => `${dataDir(v)}/telemetry_opt_out`;
/** Remote-access state (backend/internal/mobilebridge/config.go 22-74). */
export const mobileConfig = (v) => `${dataDir(v)}/mobile/config.json`;
/** Where AO keeps a cloudflared it downloaded itself (tunnel.go ManagedCloudflaredPath 205-211). */
export const managedCloudflared = (v) => `${dataDir(v)}/bin/cloudflared`;

const isAbs = (p) => typeof p === 'string' && p.startsWith('/') && !p.split('/').includes('..') && !/[\0\n]/.test(p);
export const VERSION = /^\d+\.\d+\.\d+$/;

/** Read and check a values file's object. Returns { values } or { problems: [plain lines] }. Unknown keys are refused. */
export function parseValues(raw) {
  const problems = [];
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!v) return { problems: ['the values file is not a JSON object'] };
  const known = ['aoVersion', 'aoBinary', 'aoSha256', 'tmuxPath', 'port', 'runUser', 'runHome', 'labelPrefix', 'robotTokenFile', 'claudeSigninFile',
    'robotTokenEnv', 'path', 'nodePath', 'doctorScript', 'valuesFile', 'logDir', 'doctorTime', 'ownerHome', 'guardFile',
    'permissions', 'repos', 'tokenWarnDays', '$comment'];
  for (const k of Object.keys(v)) if (!known.includes(k)) problems.push(`unknown setting "${k}"`);
  if (!VERSION.test(v.aoVersion ?? '')) problems.push('aoVersion must be a plain version like 0.15.8');
  for (const k of ['aoBinary', 'tmuxPath', 'runHome', 'robotTokenFile', 'claudeSigninFile', 'nodePath', 'doctorScript', 'valuesFile', 'logDir', 'ownerHome', 'guardFile']) {
    if (!isAbs(v[k])) problems.push(`${k} must be a full path`);
  }
  if (isAbs(v.aoBinary)) {
    if (!v.aoBinary.endsWith('/ao')) problems.push('aoBinary must be the built ao program (a path ending in /ao)');
    if (OWNER_WRITABLE.test(v.aoBinary)) problems.push('aoBinary must be in a root-owned folder (like /Library/orchestrate/ao-bin/<version>-<commit>/ao), not one a person or Homebrew can change');
    const folder = v.aoBinary.split('/').at(-2) ?? '';
    if (VERSION.test(v.aoVersion ?? '') && !folder.startsWith(`${v.aoVersion}-`)) problems.push(`aoBinary's folder must be named for its build, ${v.aoVersion}-<commit>`);
  }
  if (!/^[0-9a-f]{64}$/.test(v.aoSha256 ?? '')) problems.push('aoSha256 must be the build\'s sha256 (64 letters and digits, from ao.sha256)');
  if (!inRange(v.port)) problems.push(`port must be in the builder wall's range ${WALL_RANGE.first}-${WALL_RANGE.last}`);
  if (Object.values(PROXY_PORTS).includes(v.port)) problems.push('port is one of the allow-list proxy\'s ports');
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(v.runUser ?? '')) problems.push('runUser must be a Mac user name');
  if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(v.labelPrefix ?? '')) problems.push('labelPrefix must look like com.example');
  if (!/^[A-Z_][A-Z0-9_]*$/.test(v.robotTokenEnv ?? 'AO_GITHUB_TOKEN')) problems.push('robotTokenEnv must be an environment variable name');
  if (typeof v.path !== 'string' || !v.path.split(':').every(isAbs)) problems.push('path must be a list of full folder paths joined by ":"');
  const t = v.doctorTime ?? {};
  if (!Number.isInteger(t.hour) || t.hour < 0 || t.hour > 23 || !Number.isInteger(t.minute) || t.minute < 0 || t.minute > 59) problems.push('doctorTime must be { "hour": 0-23, "minute": 0-59 }');
  const p = v.permissions;
  if (!p || typeof p !== 'object') problems.push(`permissions must name a mode for each of ${AIS.join(', ')}`);
  else {
    for (const ai of AIS) {
      if (!ALLOWED_PERMISSIONS.includes(p[ai])) problems.push(`permissions.${ai} must be one of ${ALLOWED_PERMISSIONS.join(' or ')} (never empty, "default" or "bypass-permissions")`);
    }
    for (const ai of Object.keys(p)) if (!AIS.includes(ai) && !ALLOWED_PERMISSIONS.includes(p[ai])) problems.push(`permissions.${ai} must be one of ${ALLOWED_PERMISSIONS.join(' or ')}`);
  }
  if (!Array.isArray(v.repos) || v.repos.length === 0 || !v.repos.every((r) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r))) problems.push('repos must list at least one owner/name the robot works in');
  if (v.tokenWarnDays !== undefined && (!Number.isInteger(v.tokenWarnDays) || v.tokenWarnDays < 1)) problems.push('tokenWarnDays must be a whole number of days');
  if (problems.length) return { problems };
  return { values: { robotTokenEnv: 'AO_GITHUB_TOKEN', tokenWarnDays: 14, ...v } };
}

/** The daemon job's environment: no secrets (those are read from their files at start, launchd.mjs). */
export function daemonEnvironment(v) {
  const env = {
    HOME: v.runHome, USER: v.runUser, LOGNAME: v.runUser, PATH: v.path, LANG: 'en_US.UTF-8',
    AO_PORT: String(v.port),
    // Homebrew's tmux, named outright: a set AO_TMUX_BINARY is used or AO stops, with no search of other folders
    // (backend/internal/tmuxbin/resolve.go). Without the app there is no bundled tmux, and no AO_ACP_RUNTIME_DIR: that
    // runtime serves AO's chat sessions only, not the terminal workers this layer starts.
    AO_TMUX_BINARY: v.tmuxPath,
    AO_TMUX_SOCKET_NAME: 'ao',
  };
  for (const s of SWITCHES) env[s.name] = s.value;
  return env;
}


/**
 * AO's per-project settings (backend/internal/domain/projectconfig.go 20-95), for `ao project set-config --config-json`.
 * AO keeps one permission per role, not per AI; every role is set to the Codex mode (the strictest need), and the front door
 * names the AI's own mode on every spawn from values.permissions. Env and links stay empty, issue intake and AO's own
 * reviewer stay off (ours replaces it), and a worker closes when its pull request merges.
 */
export function projectConfig(v) {
  const mode = v.permissions.codex;
  const ac = { permissions: mode, terminateOnPrMerge: true };
  return {
    agentConfig: ac,
    worker: { agentConfig: { ...ac } },
    orchestrator: { agentConfig: { ...ac } },
    trackerIntake: { enabled: false },
    autoReview: false,
    workersRequestReview: false,
    terminateOnPrMerge: true,
  };
}
