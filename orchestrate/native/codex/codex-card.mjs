#!/usr/bin/env node
// codex-card.mjs: one card, built by a Codex worker, handed in as one pull request (design §0.1, owner's P8.3 "any AI,
// interchangeably"). Claude Code's own helper sessions are Claude-only; this lets Codex take a card under the same
// worker rules and the same review before merge.
//
//   node orchestrate/native/codex/codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]
//
// What it does, in order, stopping with a plain reason at the first thing that fails:
//   1. checks origin is a GitHub repo and codex/<slug> exists neither here nor on origin, fetches <base>, and makes a
//      git worktree at <repo>/.claude/worktrees/codex-<slug> on a new branch codex/<slug> from origin/<base> (the slug
//      is the card file's name);
//   2. runs `codex exec` there with the Codex worker rules (../../ao/rules/codex-worker-rules.md, made by
//      ../../ao/rules/generate.mjs from Bob's own worker wording) and the card as the prompt, under an explicit
//      sandbox, approval mode and shell environment, none of the owner's Codex config, rules, MCP servers, apps,
//      plugins or hooks, and a time limit (CODEX_SAFETY below);
//   3. commits what Codex changed (Codex can't: its sandbox keeps git's own folder read-only), refusing any path under
//      .github/workflows/ (every path, old and new, NUL-separated: no quoting or rename hides one), refusing when there
//      is nothing to commit, and refusing when gitleaks finds a secret in the change or in Codex's report;
//   4. pushes codex/<slug> (never <base>, never main) and opens one pull request with `gh pr create --repo`, titled
//      "[codex] <card title>", the card and Codex's report in its body;
//   5. prints the pull request's link as the last line on stdout.
// Every git call after Codex has written runs with no hooks, no fsmonitor and no global or system git config
// (hooklessGitArgs, hooklessGitEnv): Codex wrote the files, so nothing the owner's hooks would run from them may run
// outside Codex's sandbox. The owner's name and e-mail are read once, before, and passed to the commit; the push signs
// in through gh's own credential helper.
// It never merges. The review that runs before merge is orchestrate/native/review/review-pr.mjs; the pull request's body
// says so. When it stops after making the worktree, the worktree is left as it is, for inspection.
//
// Exit codes: 0 a pull request was opened; 1 it stopped (the reason is on stderr); 2 bad arguments.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codexWorkerRules } from '../../ao/rules/generate.mjs';
import { runCmd, ghEnv } from '../../ao/review/io.mjs';

export const USAGE = 'usage: codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]';
const MAX_REPORT = 20_000;
const MAX_CARD = 30_000;

// Codex's sandbox, approvals, shell environment and tools are all set here, never left to Codex's or the owner's
// defaults (design §16.4: an orchestrator's "default" Codex mode passed the flag that turns sandbox and approvals off).
// --ignore-user-config: the owner's ~/.codex/config.toml is not read (sign-in still is), so none of its MCP servers
// (whose tools run outside the sandbox), hooks, instructions, profiles or project trust apply; with no trust entry, a
// repo's own .codex/config.toml is refused as untrusted too. --ignore-rules: no user or project exec-policy rules.
// workspace-write with no extra writable folders and neither $TMPDIR nor /tmp: Codex writes only inside the worktree;
// no network; approval "never": a command the sandbox refuses fails back to Codex instead of waiting for a person who
// isn't there; shell environment "core": Codex's commands get only the basic variables (HOME, PATH, ...), no keys.
// The account's own extras are switched off too: ChatGPT apps (connectors), plugins, web search, image generation,
// browser and computer use, hooks, and any MCP server. Checked against codex-cli 0.172.0 (2026-12-01): a real run
// listed no MCP, app, web or plugin tool, and a repo .codex/config.toml with an MCP server did not start it.
export const CODEX_SAFETY = Object.freeze([
  '--ignore-user-config', '--ignore-rules',
  '--sandbox', 'workspace-write',
  '-c', 'approval_policy="never"',
  '-c', 'sandbox_workspace_write.network_access=false',
  '-c', 'sandbox_workspace_write.writable_roots=[]',
  '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
  '-c', 'sandbox_workspace_write.exclude_slash_tmp=true',
  '-c', 'shell_environment_policy.inherit="core"',
  '-c', 'mcp_servers={}',
  '-c', 'web_search="disabled"',
  ...['apps', 'plugins', 'remote_plugin', 'hooks', 'image_generation', 'browser_use', 'computer_use', 'tool_suggest'].flatMap((f) => ['-c', `features.${f}=false`]),
]);
const REQUIRED_SWITCHES = ['--ignore-user-config', '--ignore-rules'];
// Flags never passed to codex, in either the "--flag value" or the "--flag=value" form.
export const FORBIDDEN = Object.freeze(['--dangerously-bypass-approvals-and-sandbox', '--approve-for-me', '--yolo', '--full-auto', '--search',
  '-a', '--ask-for-approval', '--add-dir', '-p', '--profile', '--config', '--enable', '--disable', '--dangerously-bypass-hook-trust', '--trust']);

// git, after Codex has written: no hooks, no fsmonitor, gh as the only credential helper. With hooklessGitEnv's empty global
// and system config, the only config left is the repo's own .git/config, which Codex's sandbox can't write.
export function hooklessGitArgs(ghPath = 'gh') {
  return ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', `credential.helper=!${ghPath} auth git-credential`];
}
// As ao/review/io.mjs gitEnv, and with GitHub tokens left out (ghEnv): gh's helper signs in with the owner's own login.
export function hooklessGitEnv(extra = {}) {
  return { ...ghEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...extra };
}

export function parseArgs(argv) {
  const pos = [];
  const o = { base: 'main', timeoutMin: 30, model: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base' || a === '--timeout-min' || a === '--model') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('-')) return { error: `${a} needs a value (not starting with -)` };
      if (a === '--base') o.base = v;
      else if (a === '--model') {
        if (!/^[A-Za-z0-9._:/-]{1,100}$/.test(v)) return { error: `--model ${v} is not a plain model name` };
        o.model = v;
      } else {
        o.timeoutMin = Number(v);
        if (!Number.isFinite(o.timeoutMin) || o.timeoutMin <= 0 || o.timeoutMin > 24 * 60) return { error: '--timeout-min must be a number of minutes, 1 to 1440' };
      }
    } else if (a.startsWith('-')) return { error: `unknown option ${a}` };
    else pos.push(a);
  }
  if (pos.length !== 2) return { error: 'give a repo path and a card file' };
  if (!/^[A-Za-z0-9._\/-]+$/.test(o.base) || o.base.includes('..') || o.base === 'HEAD') return { error: `--base ${o.base} is not a plain branch name` };
  return { repo: pos[0], card: pos[1], ...o };
}

/** The card's slug: its file name, lower case, runs of other characters made one hyphen, at most 50 long. */
export function slugOf(cardPath) {
  return branchWord(path.basename(cardPath).replace(/\.[^.]*$/, ''));
}
// A branch-name word, not a repo path key (so not shared/plan-fingerprint.mjs foldKey): it only names codex/<slug>.
function branchWord(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');
}

/** The card's title: its first "# " heading, else the slug. */
export function titleOf(cardText, slug) {
  const m = cardText.match(/^#\s+(.+?)\s*#*\s*$/m);
  return (m ? m[1] : slug).slice(0, 200);
}

/** owner/name from a GitHub remote address (https or ssh), else null. */
export function githubRepoOf(url) {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  const dots = (x) => x === '.' || x === '..';
  return m && !dots(m[1]) && !dots(m[2]) ? `${m[1]}/${m[2]}` : null;
}

/** The temp folders a repo must not live in (as real paths): the sandbox keeps Codex out of them, so a worktree there
 *  would put Codex's writable folder inside one it is meant not to reach. */
export function tempRoots(vars = process.env) {
  const real = (p) => { try { return realpathSync(p); } catch { return null; } };
  return [...new Set([tmpdir(), vars.TMPDIR, '/tmp', '/var/tmp'].filter(Boolean).map(real).filter(Boolean))];
}
export function isUnder(p, roots) {
  return roots.some((r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
}

/** The problems in a codex argument list: a forbidden flag (either form), any short flag but a lone -c (so no -s, -a,
 *  -p, and no joined form like -sX), a remote connection, a config override CODEX_SAFETY does not set, or a missing
 *  --ignore-user-config / --ignore-rules. */
export function codexArgProblems(args) {
  const allowedConfig = new Set(CODEX_SAFETY.filter((_, i) => CODEX_SAFETY[i - 1] === '-c'));
  const bad = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const flag = a.startsWith('-') ? a.split('=')[0] : null;
    if (flag && FORBIDDEN.includes(flag)) bad.push(a);
    if (/^-[^-]/.test(a) && a !== '-c') bad.push(a);
    if (/^--remote/.test(a)) bad.push(a);
    if (a === 'danger-full-access' || /^--sandbox=/.test(a)) bad.push(a);
    if (a === '--sandbox' && args[i + 1] !== 'workspace-write') bad.push(`${a} ${args[i + 1]}`);
    if (a === '-c' && !allowedConfig.has(args[i + 1])) bad.push(`-c ${args[i + 1]}`);
  }
  if (args.filter((a) => a === '--sandbox').length !== 1) bad.push('--sandbox must appear exactly once');
  for (const s of REQUIRED_SWITCHES) if (!args.includes(s)) bad.push(`${s} is missing`);
  return bad;
}

export function codexArgs({ worktree, lastMessageFile, model }) {
  const args = ['exec', ...CODEX_SAFETY, '--cd', worktree, '--output-last-message', lastMessageFile, '--color', 'never'];
  if (model) args.push('--model', model);
  args.push('-'); // the prompt comes on stdin
  const bad = codexArgProblems(args);
  if (bad.length) throw new Error(`refusing to run codex with ${bad.join(', ')}`);
  return args;
}

export function buildPrompt({ rules, cardText, branch, base }) {
  return [
    rules.trimEnd(),
    `# Your card\nYour working folder is the current folder, on branch ${branch}, started from the latest ${base}. The card below is your brief.\n\n${cardText.trim()}`,
  ].join('\n\n') + '\n';
}

const cap = (s, n) => (s.length > n ? `${s.slice(0, n)}\n\n…(cut at ${n} characters)` : s);

export function prBody({ cardText, report, base, commits }) {
  return [
    '**Built by Codex** (OpenAI Codex CLI, run by `orchestrate/native/codex/codex-card.mjs`: workspace-write sandbox, no network, approvals never). '
      + `${commits} commit(s) on top of \`${base}\`.`,
    '**Not merged, and not to be merged by this runner.** Before merge it goes through the same review as every card: `orchestrate/native/review/review-pr.mjs`.',
    `## Codex's report\n\n${cap(report.trim() || '(Codex left no final message.)', MAX_REPORT)}`,
    `## Card\n\n<details><summary>The card Codex was given</summary>\n\n${cap(cardText.trim(), MAX_CARD)}\n\n</details>`,
  ].join('\n\n') + '\n';
}

/** Paths from `git diff --name-status --no-renames -z`: status NUL path NUL, ... → every path. */
export function pathsOfNameStatus(z) {
  const parts = z.split('\0');
  if (parts.at(-1) === '') parts.pop();
  const paths = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (!/^[ACDMTUX]$/.test(parts[i]) || parts[i + 1] === undefined) throw new Error(`unexpected diff entry ${JSON.stringify(parts[i])}`);
    paths.push(parts[i + 1]);
  }
  return paths;
}
// Any case, since a case-insensitive disk (the Mac's) takes .GitHub/Workflows/ as the same folder.
export const isWorkflowPath = (p) => /^\.github\/workflows(\/|$)/i.test(p);

const tail = (s, n = 1500) => (s || '').trim().slice(-n);

/**
 * Runs one card. io:
 *   git(args, {owner}) → {code, stdout, stderr}   (owner: true runs with the owner's own git config, used only before
 *                                                  Codex runs; otherwise hooklessGitArgs + hooklessGitEnv)
 *   gh(args, {cwd, input}), codex(args, {cwd, input, timeoutMs}), gitleaks(text) → {code, stdout, stderr}
 *   readFile(p) → string (throws if missing), exists(p) → bool, underTemp(p) → bool (p is in a temp folder),
 *   tempDir() → a new empty folder, removeDir(p),
 *   out(line), err(line)
 * → { code, url? }
 */
export async function runCard(opts, io) {
  const stop = (why, code = 1) => { io.err(why); return { code }; };
  const { base } = opts;

  let cardText;
  try { cardText = io.readFile(opts.card); } catch { return stop(`can't read the card file ${opts.card}`); }
  if (!cardText.trim()) return stop(`the card file ${opts.card} is empty`);
  const slug = slugOf(opts.card);
  if (!slug) return stop(`can't make a branch name from the card file's name ${path.basename(opts.card)}`);
  const title = titleOf(cardText, slug);
  const branch = `codex/${slug}`;
  if (branch === base) return stop('the card branch would be the base branch');

  const top = await io.git(['-C', opts.repo, 'rev-parse', '--show-toplevel'], { owner: true });
  if (top.code !== 0) return stop(`${opts.repo} is not a git repository: ${tail(top.stderr)}`);
  const repo = top.stdout.trim();
  if (io.underTemp(repo)) return stop(`${repo} is in a temp folder; Codex's sandbox keeps it out of those, so clone the repo somewhere else`);
  const origin = await io.git(['-C', repo, 'config', '--get-all', 'remote.origin.url'], { owner: true });
  const urls = origin.code === 0 ? origin.stdout.split('\n').filter((l) => l.trim()) : [];
  const ghRepo = urls.length === 1 ? githubRepoOf(urls[0]) : null;
  if (!ghRepo) return stop(`origin in ${repo} is not one GitHub repository (${urls.join(', ') || 'no origin'}); the pull request needs one`);
  // The push goes where the pull request is opened: no push address for origin that names another repository, and no
  // pushInsteadOf rewriting (read as the push will read config: the repo's own, no global or system).
  const pushUrls = await io.git(['-C', repo, 'config', '--get-all', 'remote.origin.pushurl']);
  if (pushUrls.code === 0) {
    const other = pushUrls.stdout.split('\n').filter((l) => l.trim()).filter((u) => githubRepoOf(u) !== ghRepo);
    if (other.length) return stop(`origin in ${repo} pushes to ${other.join(', ')}, not ${ghRepo} where the pull request opens; remove remote.origin.pushurl first`);
  } else if (pushUrls.code !== 1) return stop(`couldn't read origin's push address: ${tail(pushUrls.stderr)}`);
  const rewrites = await io.git(['-C', repo, 'config', '--get-regexp', '^url\\..*\\.pushinsteadof$']);
  if (rewrites.code === 0 && rewrites.stdout.trim()) return stop(`${repo} rewrites push addresses (url.*.pushInsteadOf): ${tail(rewrites.stdout, 300)}; the push must go to ${ghRepo}`);
  if (rewrites.code !== 0 && rewrites.code !== 1) return stop(`couldn't read ${repo}'s push rewrites: ${tail(rewrites.stderr)}`);
  const who = {};
  for (const k of ['name', 'email']) {
    const r = await io.git(['-C', repo, 'config', '--get', `user.${k}`], { owner: true });
    if (r.code !== 0 || !r.stdout.trim()) return stop(`git user.${k} is not set for ${repo}; the commit needs it`);
    who[k] = r.stdout.trim();
  }
  const worktree = path.join(repo, '.claude', 'worktrees', `codex-${slug}`);
  if (io.exists(worktree)) return stop(`${worktree} already exists: inspect it or remove it (git worktree remove) first`);
  const known = await io.git(['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (known.code === 0) return stop(`branch ${branch} already exists in ${repo}: delete it or rename the card file`);
  const remote = await io.git(['-C', repo, 'ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`]);
  if (remote.code === 0) return stop(`branch ${branch} already exists on origin: delete it or rename the card file`);
  if (remote.code !== 2) return stop(`couldn't check origin for ${branch}: ${tail(remote.stderr)}`);

  const fetched = await io.git(['-C', repo, 'fetch', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (fetched.code !== 0) return stop(`couldn't fetch ${base} from origin: ${tail(fetched.stderr)}`);
  const added = await io.git(['-C', repo, 'worktree', 'add', '-b', branch, worktree, `refs/remotes/origin/${base}`]);
  if (added.code !== 0) return stop(`couldn't make the worktree: ${tail(added.stderr)}`);
  const head = await io.git(['-C', worktree, 'rev-parse', 'HEAD']);
  if (head.code !== 0) return stop(`couldn't read the worktree's start: ${tail(head.stderr)}`);
  const start = head.stdout.trim();
  const left = `The worktree is left at ${worktree} (branch ${branch}) for inspection.`;
  io.err(`codex-card: worktree ${worktree} on ${branch} from origin/${base} (${start.slice(0, 12)}); running Codex (limit ${opts.timeoutMin} min)`);

  const scratch = io.tempDir();
  const lastMessageFile = path.join(scratch, 'codex-last-message.md');
  const prompt = buildPrompt({ rules: codexWorkerRules(), cardText, branch, base });
  const ran = await io.codex(codexArgs({ worktree, lastMessageFile, model: opts.model }), { cwd: worktree, input: prompt, timeoutMs: opts.timeoutMin * 60_000 });
  let report = '';
  try { report = io.readFile(lastMessageFile); } catch { /* no final message: said in the body */ }
  io.removeDir(scratch);
  if (ran.code !== 0) return stop(`Codex did not finish cleanly (exit ${ran.code}): ${tail(ran.stderr) || '(no error text)'}\n${left}`);

  const staged = await io.git(['-C', worktree, 'add', '-A']);
  if (staged.code !== 0) return stop(`couldn't stage Codex's changes: ${tail(staged.stderr)}\n${left}`);
  const changed = await io.git(['-C', worktree, 'diff', '--cached', '--name-status', '--no-renames', '-z', start]);
  if (changed.code !== 0) return stop(`couldn't list Codex's changes: ${tail(changed.stderr)}\n${left}`);
  let files;
  try { files = pathsOfNameStatus(changed.stdout); } catch (e) { return stop(`couldn't read Codex's change list: ${e.message}\n${left}`); }
  if (!files.length) return stop(`Codex made no changes, so there is nothing to commit and no pull request. Its last message:\n${tail(report) || '(none)'}\n${left}`);
  const workflows = files.filter(isWorkflowPath);
  if (workflows.length) return stop(`Codex changed ${workflows.map((f) => JSON.stringify(f)).join(', ')}; a worker never touches .github/workflows/, so nothing is committed or pushed.\n${left}`);

  // --text: a file marked -diff, or with a NUL byte, is shown in full rather than as "Binary files differ", so it is scanned.
  const patch = await io.git(['-C', worktree, 'diff', '--cached', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--text', start]);
  if (patch.code !== 0) return stop(`couldn't read Codex's change: ${tail(patch.stderr)}\n${left}`);
  const leaks = await io.gitleaks(`${patch.stdout}\n${report}`);
  if (leaks.code !== 0) {
    return stop(`gitleaks ${leaks.code === 1 ? 'found a possible secret in Codex\'s change or report' : `could not check Codex's change (exit ${leaks.code})`}, so nothing is committed or pushed: ${tail(leaks.stdout + leaks.stderr, 800)}\n${left}`);
  }

  const dirty = await io.git(['-C', worktree, 'diff', '--cached', '--quiet']);
  if (dirty.code === 1) {
    const msg = `codex: ${title}\n\nWritten by Codex; committed by orchestrate/native/codex/codex-card.mjs (Codex's sandbox keeps git read-only).`;
    const committed = await io.git(['-C', worktree, '-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', msg]);
    if (committed.code !== 0) return stop(`couldn't commit Codex's changes: ${tail(committed.stderr || committed.stdout)}\n${left}`);
  } else if (dirty.code !== 0) return stop(`couldn't check for staged changes: ${tail(dirty.stderr)}\n${left}`);

  const count = await io.git(['-C', worktree, 'rev-list', '--count', `${start}..HEAD`]);
  const commits = Number(count.stdout.trim());
  if (count.code !== 0 || !(commits > 0)) return stop(`there are no commits on ${branch} after Codex ran.\n${left}`);
  const onBranch = await io.git(['-C', worktree, 'symbolic-ref', '--short', 'HEAD']);
  if (onBranch.code !== 0 || onBranch.stdout.trim() !== branch) return stop(`the worktree is no longer on ${branch} (${onBranch.stdout.trim() || 'detached'}); nothing pushed.\n${left}`);

  const pushed = await io.git(['-C', worktree, 'push', '--no-verify', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
  if (pushed.code !== 0) return stop(`couldn't push ${branch}: ${tail(pushed.stderr)}\n${left}`);
  const pr = await io.gh(['pr', 'create', '--repo', ghRepo, '--base', base, '--head', branch, '--title', `[codex] ${title}`, '--body-file', '-'],
    { cwd: worktree, input: prBody({ cardText, report, base, commits }) });
  const url = (pr.stdout.match(/https:\/\/\S+\/pull\/\d+/g) || []).pop();
  if (pr.code !== 0 || !url) return stop(`${branch} is pushed but the pull request didn't open: ${tail(pr.stderr || pr.stdout)}\n${left}`);
  io.out(url);
  return { code: 0, url };
}

// Codex can run for many minutes, so its output streams to stderr as it comes rather than being held to the end.
function runCodex(cmd, args, { cwd, input, timeoutMs }) {
  return new Promise((resolve) => {
    let errText = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    // GitHub tokens are left out of Codex's environment (ghEnv drops them); its shell commands get only "core" anyway.
    const child = spawn(cmd, args, { cwd, env: ghEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
      finish({ code: -1, stdout: '', stderr: `codex did not end within ${Math.round(timeoutMs / 60_000)} min and was stopped` });
    }, timeoutMs);
    child.stdout.on('data', (b) => process.stderr.write(b));
    child.stderr.on('data', (b) => { process.stderr.write(b); errText = (errText + b.toString('utf8')).slice(-8000); });
    child.on('error', (e) => finish({ code: -1, stdout: '', stderr: `could not start ${cmd}: ${e.code ?? 'error'}` }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: '', stderr: errText }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

export function realIo({ codexPath = process.env.CODEX_PATH || 'codex', gitPath = 'git', ghPath = 'gh', gitleaksPath = 'gitleaks' } = {}) {
  const scanDir = () => mkdtempSync(path.join(tmpdir(), 'codex-card-scan-'));
  return {
    git: (args, { owner = false } = {}) => (owner
      ? runCmd(gitPath, args, { env: { ...ghEnv(), GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 60_000 })
      : runCmd(gitPath, [...hooklessGitArgs(ghPath), ...args], { env: hooklessGitEnv(), timeoutMs: 10 * 60_000 })),
    gh: (args, { cwd, input } = {}) => runCmd(ghPath, args, { cwd, input, env: ghEnv(), timeoutMs: 5 * 60_000 }),
    codex: (args, o) => runCodex(codexPath, args, o),
    // Run from a fresh empty folder with an explicit config that is gitleaks' own default rules (so no .gitleaks.toml or
    // .gitleaksignore of the worktree's, or of the folder it runs in, and no GITLEAKS_CONFIG applies) and with
    // gitleaks:allow comments ignored.
    gitleaks: async (text) => {
      const dir = scanDir();
      try {
        const config = path.join(dir, 'codex-card-gitleaks.toml');
        writeFileSync(config, 'title = "codex-card: gitleaks default rules"\n[extend]\nuseDefault = true\n');
        const env = { ...ghEnv() };
        delete env.GITLEAKS_CONFIG; delete env.GITLEAKS_CONFIG_TOML;
        return await runCmd(gitleaksPath, ['stdin', '--no-banner', '--redact', '--ignore-gitleaks-allow', '--exit-code', '1', '-c', config, '-i', dir], { cwd: dir, input: text, env, timeoutMs: 5 * 60_000 });
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    readFile: (p) => readFileSync(p, 'utf8'),
    exists: (p) => existsSync(p),
    underTemp: (p) => isUnder(realpathSync(p), tempRoots()),
    tempDir: () => mkdtempSync(path.join(tmpdir(), 'codex-card-')),
    removeDir: (p) => rmSync(p, { recursive: true, force: true }),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const o = parseArgs(process.argv.slice(2));
  if (o.error) { console.error(`${o.error}\n${USAGE}`); process.exitCode = 2; }
  else {
    const r = await runCard({ ...o, repo: path.resolve(o.repo), card: path.resolve(o.card) }, realIo());
    process.exitCode = r.code;
  }
}
