// launchd.mjs — the two launchd jobs of the AO layer (L1372 PR 1), as plist text. Both run as the run user, with no desktop
// login: AO's daemon is its own program (`ao daemon`, backend/internal/cli/root.go 404-413) that serves its loopback control
// point, keeps its state and runs workers in tmux without the desktop app (README.md, "Runs without a desktop").
//
// Secrets never sit in a plist (/Library/LaunchDaemons is readable by every user). Each job is a fixed /bin/sh script that
// reads the token files at start and passes their paths, never their contents, as arguments.

import { DAEMON_JOB, DOCTOR_JOB, daemonBinary, daemonEnvironment, jobLabel } from './settings.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function node(x, pad) {
  const p = '  '.repeat(pad);
  if (typeof x === 'string') return `${p}<string>${esc(x)}</string>`;
  if (typeof x === 'boolean') return `${p}<${x}/>`;
  if (Number.isInteger(x)) return `${p}<integer>${x}</integer>`;
  if (Array.isArray(x)) return [`${p}<array>`, ...x.map((y) => node(y, pad + 1)), `${p}</array>`].join('\n');
  if (x && typeof x === 'object') {
    const rows = Object.keys(x).sort().flatMap((k) => [`${p}  <key>${esc(k)}</key>`, node(x[k], pad + 1)]);
    return [`${p}<dict>`, ...rows, `${p}</dict>`].join('\n');
  }
  throw new Error(`a plist cannot hold ${typeof x}`);
}

/** Plist text for a plain object. */
export function toPlist(obj) {
  return ['<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">', node(obj, 0), '</plist>', ''].join('\n');
}

// $1 robot token file, $2 Claude sign-in file, $3 the daemon binary. A missing or empty file stops the start (78: a
// settings problem), so AO never runs on some other login. gh reads GH_TOKEN; AO reads AO_GITHUB_TOKEN first
// (backend/internal/adapters/scm/github/auth.go 43-60); Claude reads CLAUDE_CODE_OAUTH_TOKEN (claudecode/auth.go 52-56).
export const DAEMON_SCRIPT = [
  'umask 077',
  't=$(/bin/cat -- "$1") || exit 78',
  's=$(/bin/cat -- "$2") || exit 78',
  '[ -n "$t" ] && [ -n "$s" ] || exit 78',
  'AO_GITHUB_TOKEN=$t; GH_TOKEN=$t; CLAUDE_CODE_OAUTH_TOKEN=$s',
  'export AO_GITHUB_TOKEN GH_TOKEN CLAUDE_CODE_OAUTH_TOKEN',
  'unset t s',
  'exec "$3" daemon',
].join('\n');

/** The doctor's start script: the robot token into the named variable (empty if unreadable: the doctor then fails that row). */
export const doctorScript = (envName) => [
  'umask 022',
  `${envName}=$(/bin/cat -- "$1" 2>/dev/null) || ${envName}=`,
  `export ${envName}`,
  'exec "$2" "$3" doctor --values "$4"',
].join('\n');

/** Both jobs, by name: the one list the plists and the log-file script are made from. */
export const JOBS = [DAEMON_JOB, DOCTOR_JOB];
/** Where a job's log goes. launchd opens it as the job's user, so that user must own the file (see installLogsScript). */
export const logFile = (v, job) => `${v.logDir}/${job}.log`;

/**
 * install-logs.sh: makes each job's log file, owned by the run user. launchd opens StandardOutPath as the job's user and
 * exits 78 (EX_CONFIG) with no log if it cannot, which a root-owned log folder causes. Run it with sudo, before bootstrap.
 */
export function installLogsScript(v) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  return ['#!/bin/sh', '# Makes the log files for AO\'s launchd jobs, owned by the user the jobs run as. Run with sudo before launchctl bootstrap.',
    'set -e', `mkdir -p ${q(v.logDir)}`,
    ...JOBS.map((j) => `install -o ${q(v.runUser)} -g ${q(v.runUser)} -m 644 /dev/null ${q(logFile(v, j))}`), ''].join('\n');
}

/** The AO daemon, always on, as the run user. */
export function daemonJob(v) {
  return {
    Label: jobLabel(v, DAEMON_JOB),
    UserName: v.runUser,
    ProgramArguments: ['/bin/sh', '-c', DAEMON_SCRIPT, DAEMON_JOB, v.robotTokenFile, v.claudeSigninFile, daemonBinary(v)],
    EnvironmentVariables: daemonEnvironment(v),
    WorkingDirectory: v.runHome,
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 30,
    Umask: 0o077,
    StandardOutPath: logFile(v, DAEMON_JOB),
    StandardErrorPath: logFile(v, DAEMON_JOB),
  };
}

/** The doctor, once a day, as the run user, so it sees exactly what AO's workers can see. Its log is readable by the owner. */
export function doctorJob(v) {
  return {
    Label: jobLabel(v, DOCTOR_JOB),
    UserName: v.runUser,
    ProgramArguments: ['/bin/sh', '-c', doctorScript(v.robotTokenEnv), DOCTOR_JOB, v.robotTokenFile, v.nodePath, v.doctorScript, v.valuesFile],
    EnvironmentVariables: { HOME: v.runHome, PATH: v.path, LANG: 'en_US.UTF-8' },
    WorkingDirectory: '/tmp',
    StartCalendarInterval: { Hour: v.doctorTime.hour, Minute: v.doctorTime.minute },
    RunAtLoad: false,
    Umask: 0o022,
    StandardOutPath: logFile(v, DOCTOR_JOB),
    StandardErrorPath: logFile(v, DOCTOR_JOB),
  };
}
