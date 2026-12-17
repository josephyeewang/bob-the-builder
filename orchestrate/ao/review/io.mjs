// The real outside world for the stamp reviewer and the merge gate. Tests hand in a fake with the same shape:
//   gh(args, { input, env })                 → { code, stdout, stderr }   (as the owner, unless env sets GH_TOKEN)
//   git(args, { env, input })                → { code, stdout, stderr }
//   claude(args, { cwd, input, timeoutMs })  → { code, stdout, stderr }
//   codex(args, { cwd, input, timeoutMs })   → { code, stdout, stderr }   (the second reviewer, when Claude can't review)
//   fetch(url, init)                         → a Response (the deploy hook)
//   launchctl(args)                          → { code, stdout, stderr }   (the reviewer starts the gate's job)
//   now() → Date;  tmpdir() → a folder;  log(line)
//
// gh runs as the owner's own login (the keychain one `gh auth login` made): any GH_TOKEN, GITHUB_TOKEN or AO token in
// this process's environment is left out, so a robot token that leaked in can't make the gate merge as the robot.

import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

const MAX_OUT = 32 * 1024 * 1024;
const DROP = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'AO_GITHUB_TOKEN'];

export function runCmd(cmd, args, { cwd, input, env, timeoutMs = 10 * 60_000 } = {}) {
  return new Promise((resolve) => {
    let out = [];
    let err = [];
    let size = 0;
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { finish({ code: -1, stdout: '', stderr: `could not start ${cmd}: ${e.code ?? 'error'}` }); return; }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ code: -1, stdout: '', stderr: `${cmd} did not end within ${Math.round(timeoutMs / 1000)} s` }); }, timeoutMs);
    const take = (list) => (b) => { size += b.length; if (size > MAX_OUT) { child.kill('SIGKILL'); finish({ code: -1, stdout: '', stderr: `${cmd} printed too much` }); } else list.push(b); };
    child.stdout.on('data', take(out));
    child.stderr.on('data', take(err));
    child.on('error', (e) => finish({ code: -1, stdout: '', stderr: `could not start ${cmd}: ${e.code ?? 'error'}` }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

export function ghEnv(extra = {}) {
  const env = { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GH_PAGER: 'cat' };
  for (const k of DROP) delete env[k];
  return { ...env, ...extra };
}

// The review copy is fetched and checked out with no user or system git config, so no filter, hook or helper of the
// owner's runs on the change's files; the only helper is gh's own sign-in, named on the fetch.
export function gitEnv(extra = {}) {
  return { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...extra };
}

/**
 * The backup reviewer's environment (review.mjs codexReview): only what Codex needs to start and find its own login,
 * none of this process's other variables, so no token or key held in the environment reaches it or the change's own
 * code it may run.
 */
export const CODEX_ENV_KEYS = Object.freeze(['PATH', 'HOME', 'CODEX_HOME', 'LANG', 'TMPDIR']);
export function codexEnv(from = process.env) {
  return Object.fromEntries(CODEX_ENV_KEYS.filter((k) => typeof from[k] === 'string' && from[k]).map((k) => [k, from[k]]));
}

export function realIo(cfg) {
  return {
    gh: (args, { input, env } = {}) => runCmd(cfg.ghPath, args, { input, env: ghEnv(env), timeoutMs: 5 * 60_000 }),
    git: (args, { env, input } = {}) => runCmd(cfg.gitPath, args, { input, env: gitEnv(env), timeoutMs: 10 * 60_000 }),
    claude: (args, { cwd, input, timeoutMs }) => runCmd(cfg.claudePath, args, { cwd, input, env: process.env, timeoutMs }),
    codex: (args, { cwd, input, timeoutMs }) => runCmd(cfg.codexPath ?? 'codex', args, { cwd, input, env: codexEnv(), timeoutMs }),
    fetch: (url, init) => globalThis.fetch(url, init),
    launchctl: (args) => runCmd('/bin/launchctl', args, { env: process.env, timeoutMs: 15_000 }),
    now: () => new Date(),
    tmpdir: () => tmpdir(),
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  };
}
