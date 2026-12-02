#!/usr/bin/env node
// codex-card.mjs: one card, built by a Codex worker, handed in as one pull request (design §0.1, owner's P8.3 "any AI,
// interchangeably"). Claude Code's own helper sessions are Claude-only; this lets Codex take a card under the same
// worker rules and the same review before merge.
//
//   node orchestrate/native/codex/codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]
//
// What it does, in order, stopping with a plain reason at the first thing that fails:
//   1. checks the repo is not in a temp folder, origin is one GitHub repo and every fetch and push address of origin
//      (after any pushurl or url rewrite) is that same repo, and codex/<slug> exists neither here nor on origin; fetches <base>,
//      and makes a git worktree at <repo>/.claude/worktrees/codex-<slug> on a new branch codex/<slug> from origin/<base> (the slug
//      is the card file's name);
//   2. runs `codex exec` there with the Codex worker rules (../../ao/rules/codex-worker-rules.md, made by
//      ../../ao/rules/generate.mjs from Bob's own worker wording) and the card as the prompt, under an explicit
//      permissions profile (the home folder unreadable except the worktree, the repo's git folder and a few toolchain
//      folders; /tmp, $TMPDIR and the Mac's per-user temp folder unreadable; no network; writes only to the worktree and
//      a per-run temp folder),
//      approvals never, a basic shell environment, none of the owner's Codex config.toml, exec-policy rules,
//      MCP servers, apps, plugins or hooks, and a time limit (codexSafety below). Codex runs in its own process group,
//      killed whole when it ends; then any process still in this run's sandbox (one that left the group) is killed
//      and the run stops (sweepLeftovers), and it stops too if anything new appeared in a folder on the way down from
//      home to the worktree, which Codex could have read. Codex itself (not its commands) still reads the owner's
//      global AGENTS.md and skills from its home folder: no setting of codex-cli 0.172.0 turns those off;
//   3. commits what Codex changed (Codex can't: its sandbox keeps git's own folder read-only), refusing any path under
//      .github/workflows/ or a file a tool runs by itself (.claude settings, hooks, agents; .vscode tasks, settings;
//      every path, old and new, NUL-separated: no quoting or rename hides one), any submodule or
//      nested repository (mode 160000) and any .gitmodules change, refusing when there is nothing to commit, and
//      refusing when gitleaks finds a secret in the change or in Codex's report (a backstop: the barrier is that Codex
//      can't read secrets in the first place; gitleaks misses a secret that is encoded);
//   4. pushes codex/<slug> (never <base>, never main) and opens one pull request with `gh pr create --repo`, titled
//      "[codex] <card title>", the card first in its body and Codex's report last, short and fenced as unverified;
//   5. prints the pull request's link as the last line on stdout, and removes the worktree (the branch is on origin).
// No GIT_* variable of the caller's reaches git, gh, codex or gitleaks (cleanEnv); the ones wanted are set on purpose.
// Every git call after Codex has written runs with no hooks, no fsmonitor and no global or system git config
// (hooklessGitArgs, hooklessGitEnv): Codex wrote the files, so nothing the owner's hooks would run from them may run
// outside Codex's sandbox. The owner's name and e-mail are read once, before, and passed to the commit; the push signs
// in through gh's own credential helper.
// It never merges. The review that runs before merge is orchestrate/native/review/review-pr.mjs; the pull request's body
// says so. When it stops after making the worktree, the worktree is left as it is, for inspection (not for running).
//
// Exit codes: 0 a pull request was opened; 1 it stopped (the reason is on stderr); 2 bad arguments.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codexWorkerRules } from '../../ao/rules/generate.mjs';
import { runCmd, ghEnv } from '../../ao/review/io.mjs';

export const USAGE = 'usage: codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]';
const MAX_REPORT = 3_000;
const MAX_CARD = 30_000;

// The home folder is unreadable to Codex's commands but for what the card needs (an allow-list: a list of secret places
// can never be complete, and anything Codex can read it can put, encoded, into the pull request past gitleaks). Kept:
// the worktree (write), the repo's git folder (read, so git status and diff work) and these toolchain folders, where
// version managers keep node, python and the like (read, if they exist). Everything else in home is denied.
export const HOME_TOOLCHAIN = Object.freeze([
  '.nvm', '.volta', '.asdf/installs', '.local/share/mise/installs', '.local/share/fnm', '.pyenv/versions', '.rbenv/versions', '.rustup/toolchains',
]);
// Defence in depth, inside the denied home: secret stores, sign-in files, browser profiles and the keychain stay denied
// even under a folder re-allowed above (the more specific entry wins). It mirrors the kind of deny list a personal Codex
// permissions profile keeps, kept generic (Bob is public: no one's names or paths). The one copy.
export const HOME_DENY = Object.freeze([
  '.ssh', '.aws', '.config/gh', '.codex', '.netrc', '.git-credentials', '.config/git/credentials', '.docker/config.json',
  '.kube', '.gnupg', '.npmrc', '.pypirc', '.config/gcloud', '.azure', '.password-store', '.claude', '.claude.json',
  '.mozilla', '.config/google-chrome', '.config/chromium', '.config/BraveSoftware', '.local/share/keyrings',
  'Library/Keychains', 'Library/Cookies', 'Library/Safari', 'Library/Application Support/Google/Chrome',
  'Library/Application Support/BraveSoftware', 'Library/Application Support/Firefox',
  'Library/Application Support/Microsoft Edge', 'Library/Application Support/Arc',
]);
// Environment and local-secret files anywhere under home, the worktree included: a worker has no need to read one.
// npm and pip config files can hold registry tokens.
export const HOME_DENY_GLOBS = Object.freeze(['**/.env', '**/.env.*', '**/.envrc', '**/.dev.vars', '**/.dev.vars.*', '**/npmrc', '**/.npmrc', '**/pip.conf']);
// Outside home: Homebrew's global npm config (it can hold a registry token), and the system temp folders that $TMPDIR
// may not name (/private/var/tmp; the Mac's per-user temp folder is passed in as denyAlso, since $TMPDIR can be unset).
export const OUTSIDE_DENY = Object.freeze(['/opt/homebrew/etc/npmrc', '/usr/local/etc/npmrc', '/private/var/tmp']);
export const PROFILE = 'codex_card';
// A file the runner makes inside the run temp folder, which the profile denies. With the folder itself writable, the
// pair (may write the run temp folder, may not read this file in it) marks this run's sandbox and no other: the folder
// is new and randomly named. sweepLeftovers finds Codex's leftover processes by it. The file must exist: the macOS
// sandbox answers "no" for a missing file under many other profiles too.
export const FINGERPRINT = '.codex-card-run';

/** The run's filesystem permissions. Home is denied by listing: on the way down from home to each kept folder, every
 *  entry that is neither kept nor on the way to one is denied. (Denying home whole and re-allowing the kept folders
 *  doesn't work in codex-cli 0.172.0: a denied parent can't even be looked at, so git and node, which resolve every
 *  folder above the one they work in, fail with "Operation not permitted"; a `home/**` deny glob beats the re-allows.)
 *  The folders on the way stay readable as folders, so their names can be listed; their other contents can't be read.
 *  Then the kept folders, the secret stores denied again, /tmp and $TMPDIR denied (other sessions' files are there),
 *  and the run temp folder writable. Outside home and the temp folders (the system, /opt) stays readable.
 *  list(dir) → the names in dir (it throws if dir can't be listed: the run then stops). All paths real (no links). */
/** The kept folders inside home (with their modes) and the folders on the way down to them, home included. */
export function homeLayout({ home, worktree, gitDir, list }) {
  const toolchain = HOME_TOOLCHAIN.map((d) => path.join(home, d)).filter((d) => { try { list(d); return true; } catch { return false; } });
  const kept = [[worktree, 'write'], [gitDir, 'read'], ...toolchain.map((d) => [d, 'read'])].filter(([k]) => isUnder(k, [home]) && k !== home);
  const onTheWay = new Set();
  for (const [k] of kept) for (let d = path.dirname(k); isUnder(d, [home]); d = path.dirname(d)) onTheWay.add(d);
  return { kept, onTheWay: [...onTheWay].sort() };
}
/** The names in each folder on the way, before Codex runs; compared after (newInHome). Codex can't make an entry there,
 *  and anything new there during the run was readable to it, so the run stops if one appears. */
export function homeSnapshot({ home, worktree, gitDir, list }) {
  return Object.fromEntries(homeLayout({ home, worktree, gitDir, list }).onTheWay.map((d) => [d, [...list(d)].sort()]));
}
/** The entries that appeared since the snapshot, as full paths (a folder that can't be listed now counts as changed). */
export function newInHome(before, list) {
  const found = [];
  for (const [d, names] of Object.entries(before)) {
    let now;
    try { now = list(d); } catch { found.push(`${d} (can't be listed now)`); continue; }
    const had = new Set(names);
    for (const n of now) if (!had.has(n)) found.push(path.join(d, n));
  }
  return found;
}

export function permissionsFilesystem({ home, runTmp, worktree, gitDir, list, denyAlso = [] }) {
  const { kept, onTheWay } = homeLayout({ home, worktree, gitDir, list });
  const fs = {};
  if (!kept.length) fs[home] = 'deny';
  const keptPaths = new Set(kept.map(([k]) => k));
  for (const d of onTheWay) {
    for (const name of list(d)) {
      const p = path.join(d, name);
      if (!onTheWay.includes(p) && !keptPaths.has(p)) fs[p] = 'deny';
    }
  }
  for (const [k, mode] of kept) fs[k] = mode;
  if (!isUnder(worktree, [home])) fs[worktree] = 'write';
  for (const d of HOME_DENY) fs[path.join(home, d)] = 'deny';
  for (const g of HOME_DENY_GLOBS) fs[`${home}/${g}`] = 'deny';
  for (const p of OUTSIDE_DENY) fs[p] = 'deny';
  fs[':slash_tmp'] = 'deny';
  fs[':tmpdir'] = 'deny';
  for (const p of denyAlso) fs[p] = 'deny';
  fs[runTmp] = 'write';
  fs[path.join(runTmp, FINGERPRINT)] = 'deny';
  return fs;
}
const tomlInline = (o) => `{${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`).join(',')}}`;
const FEATURES_OFF = ['apps', 'plugins', 'remote_plugin', 'hooks', 'image_generation', 'browser_use', 'computer_use', 'tool_suggest'];

// Codex's sandbox, approvals, shell environment and tools are all set here, never left to Codex's or the owner's
// defaults (design §16.4: an orchestrator's "default" Codex mode passed the flag that turns sandbox and approvals off).
// - --ignore-user-config: the owner's ~/.codex/config.toml is not read (sign-in still is), so none of its MCP servers
//   (whose tools run outside the sandbox), hooks, profiles, developer instructions or project trust apply; with no
//   trust entry a repo's own .codex/config.toml is refused as untrusted. --ignore-rules: no exec-policy rules.
// - The sandbox is a named permissions profile, not --sandbox: an explicit --sandbox workspace-write replaces any
//   profile with plain workspace-write, which reads all of / (so ~/.ssh and the rest). The profile extends ":workspace"
//   (write the worktree, read the rest) with permissionsFilesystem (home unreadable but for the worktree, the repo's git
//   folder and the toolchain; /tmp and $TMPDIR unreadable; a per-run temp folder writable) and no network. The shell's
//   TMPDIR and npm's cache point into the run temp folder, and git reads no global config (the home one is unreadable).
// - approval "never": a command the sandbox refuses fails back to Codex instead of waiting for a person who isn't
//   there; shell environment "core": Codex's commands get only the basic variables (HOME, PATH, ...), no keys.
// - The account's own extras are off: ChatGPT apps (connectors), plugins, web search, image generation, browser and
//   computer use, hooks, MCP servers (the list_mcp_resources tools remain, with no server behind them).
// Checked against codex-cli 0.172.0 with real runs on a planted fake home (codex-card.test.mjs runs the same check with
// `codex sandbox` when codex is installed, so an upgrade that drops a key is caught); no MCP, app, web or plugin tool
// was listed, and a repo .codex/config.toml with an MCP server did not start it.
export function codexSafety({ home, runTmp, worktree, gitDir, list, denyAlso = [] }) {
  for (const [k, v] of Object.entries({ home, runTmp, worktree, gitDir, ...Object.fromEntries(denyAlso.map((d, i) => [`denyAlso[${i}]`, d])) })) {
    if (!path.isAbsolute(v || '')) throw new Error(`codexSafety needs an absolute ${k}`);
  }
  return Object.freeze([
    '--ignore-user-config', '--ignore-rules',
    '-c', `default_permissions="${PROFILE}"`,
    '-c', `permissions.${PROFILE}.extends=":workspace"`,
    '-c', `permissions.${PROFILE}.filesystem=${tomlInline(permissionsFilesystem({ home, runTmp, worktree, gitDir, list, denyAlso }))}`,
    '-c', `permissions.${PROFILE}.network.enabled=false`,
    '-c', 'approval_policy="never"',
    '-c', 'shell_environment_policy.inherit="core"',
    '-c', `shell_environment_policy.set=${tomlInline(shellSet(runTmp))}`,
    '-c', 'mcp_servers={}',
    '-c', 'web_search="disabled"',
    ...FEATURES_OFF.flatMap((f) => ['-c', `features.${f}=false`]),
  ]);
}
// Set in Codex's shell: temp files and npm's cache in the run temp folder, and no global git config (it is in the
// unreadable home).
const shellSet = (runTmp) => ({ TMPDIR: runTmp, npm_config_cache: path.join(runTmp, 'npm-cache'), GIT_CONFIG_GLOBAL: '/dev/null' });
const REQUIRED_SWITCHES = ['--ignore-user-config', '--ignore-rules'];
// Flags never passed to codex, in either the "--flag value" or the "--flag=value" form. --sandbox is one: it would
// replace the permissions profile.
export const FORBIDDEN = Object.freeze(['--dangerously-bypass-approvals-and-sandbox', '--approve-for-me', '--yolo', '--full-auto', '--search',
  '-a', '--ask-for-approval', '--add-dir', '-p', '--profile', '--config', '--enable', '--disable', '--dangerously-bypass-hook-trust', '--trust',
  '--sandbox', '-s']);

// git, after Codex has written: no hooks, no fsmonitor, gh as the only credential helper. With hooklessGitEnv's empty global
// and system config, the only config left is the repo's own .git/config, which Codex's sandbox can't write.
export function hooklessGitArgs(ghPath = 'gh') {
  return ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', `credential.helper=!${ghPath} auth git-credential`];
}
// The environment every git, gh, codex and gitleaks call starts from: GitHub tokens left out (ghEnv), and every GIT_*
// variable left out (GIT_DIR, GIT_CONFIG_*, GIT_SSH_COMMAND and the rest could point git elsewhere); the ones wanted are
// set on purpose by the caller.
export function cleanEnv(extra = {}) {
  const env = ghEnv();
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return { ...env, ...extra };
}
// As ao/review/io.mjs gitEnv, from cleanEnv: gh's helper signs in with the owner's own login.
export function hooklessGitEnv(extra = {}) {
  return cleanEnv({ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...extra });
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

/** The problems in a codex argument list, against the run's codexSafety list: a forbidden flag (either form, so any
 *  --sandbox), any short flag but a lone -c (so no -s, -a, -p, and no joined form like -sX), a remote connection, a
 *  config override the safety list does not set, one of its overrides missing, or a missing --ignore-user-config /
 *  --ignore-rules. */
export function codexArgProblems(args, safety) {
  const want = safety.filter((_, i) => safety[i - 1] === '-c');
  const allowedConfig = new Set(want);
  const given = new Set();
  const bad = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const flag = a.startsWith('-') ? a.split('=')[0] : null;
    if (flag && FORBIDDEN.includes(flag)) bad.push(a);
    if (/^-[^-]/.test(a) && a !== '-c') bad.push(a);
    if (/^--remote/.test(a)) bad.push(a);
    if (a === 'danger-full-access') bad.push(a);
    if (a === '-c') {
      if (!allowedConfig.has(args[i + 1])) bad.push(`-c ${args[i + 1]}`);
      else given.add(args[i + 1]);
    }
  }
  for (const w of want) if (!given.has(w)) bad.push(`-c ${w.split('=')[0]} is missing`);
  for (const s of REQUIRED_SWITCHES) if (!args.includes(s)) bad.push(`${s} is missing`);
  return bad;
}

export function codexArgs({ worktree, lastMessageFile, model, home, runTmp, gitDir, list, denyAlso = [] }) {
  const safety = codexSafety({ home, runTmp, worktree, gitDir, list, denyAlso });
  const args = ['exec', ...safety, '--cd', worktree, '--output-last-message', lastMessageFile, '--color', 'never'];
  if (model) args.push('--model', model);
  args.push('-'); // the prompt comes on stdin
  const bad = codexArgProblems(args, safety);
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

// A code fence longer than any run of backticks in the text, so the text can't close it and write outside it.
export const fenceFor = (text) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));

// The card comes first, so a reviewer that reads only the start of the body (review-pr.mjs cuts it) always has the
// brief. Codex's report is Codex's own words: short, last, and in a code block it can't break out of.
export function prBody({ cardText, report, base, commits }) {
  const said = cap(report.trim() || '(Codex left no final message.)', MAX_REPORT);
  const fence = fenceFor(said);
  return [
    '**Built by Codex** (OpenAI Codex CLI, run by `orchestrate/native/codex/codex-card.mjs`: a sandbox where the home folder is unreadable except the worktree and the toolchain, no network, approvals never). '
      + `${commits} commit(s) on top of \`${base}\`.`,
    '**Not merged, and not to be merged by this runner.** Before merge it goes through the same review as every card: `orchestrate/native/review/review-pr.mjs`.',
    `## Card\n\nThe card Codex was given:\n\n${cap(cardText.trim(), MAX_CARD)}`,
    `## Codex's own account, unverified\n\nWhat Codex said it did, as it wrote it. It is not checked; the diff is what counts.\n\n${fence}text\n${said}\n${fence}`,
  ].join('\n\n') + '\n';
}

/** Entries of `git diff --raw --no-renames -z`: ":oldmode newmode oldsha newsha status" NUL path NUL, ... */
export function rawEntriesOf(z) {
  const parts = z.split('\0');
  if (parts.at(-1) === '') parts.pop();
  const entries = [];
  for (let i = 0; i < parts.length; i += 2) {
    const m = /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]+ [0-9a-f]+ ([ACDMTUX])$/.exec(parts[i]);
    if (!m || parts[i + 1] === undefined) throw new Error(`unexpected diff entry ${JSON.stringify(parts[i])}`);
    entries.push({ oldMode: m[1], newMode: m[2], status: m[3], path: parts[i + 1] });
  }
  return entries;
}
// A submodule pointer or a nested repository: git records it as mode 160000.
export const isGitlink = (e) => e.oldMode === '160000' || e.newMode === '160000';
// Any case, since a case-insensitive disk (the Mac's) takes .GitHub/Workflows/ as the same folder.
export const isWorkflowPath = (p) => /^\.github\/workflows(\/|$)/i.test(p);
// Files a tool runs or obeys by itself when the repo is opened or a session starts: Claude Code's project settings,
// hooks and helper definitions, and VS Code's tasks and settings. A worker's change never needs one, and one written by
// Codex would run outside its sandbox on the owner's Mac.
export const isSelfRunningPath = (p) => isWorkflowPath(p)
  || /^\.claude\/(settings[^/]*\.json$|hooks(\/|$)|agents(\/|$))/i.test(p)
  || /^\.vscode\/(tasks|settings)\.json$/i.test(p);

const tail = (s, n = 1500) => (s || '').trim().slice(-n);

/** After Codex has exited: every process still running in this run's sandbox (found by its FINGERPRINT) is killed,
 *  and the list is read again. A command can leave its process group (setsid), so the group kill alone doesn't reach
 *  it; it can't leave the sandbox, so the sandbox is what is asked about. Only processes under exactly this run's
 *  profile match: a test that matched any sandbox allowed to write a folder also took in system services, whose
 *  profiles allow the user's cache and temp folders.
 *  → { found: [{pid, command}], survivors: [...] } or { error } */
// Two guards keep it from killing anything else: the fingerprint file must still be there (if it is gone the check
// can't tell sandboxes apart, so nothing is killed and the run stops), and only processes that did not exist before
// Codex started (`before`, a Set of process ids) are counted.
export async function sweepLeftovers(io, runTmp, before) {
  if (!io.exists(path.join(runTmp, FINGERPRINT))) return { error: `the run's marker file ${FINGERPRINT} in the run temp folder is gone, so leftover processes can't be told apart; nothing was killed` };
  const ours = async () => {
    const r = await io.sandboxed(runTmp);
    return r.error ? r : { pids: r.pids.filter((p) => !before.has(p.pid)) };
  };
  const first = await ours();
  if (first.error) return { error: first.error };
  if (!first.pids.length) return { found: [], survivors: [] };
  for (const p of first.pids) io.kill(p.pid);
  await io.pause(500);
  const again = await ours();
  if (again.error) return { error: again.error };
  return { found: first.pids, survivors: again.pids };
}
const procList = (ps) => ps.map((p) => `${p.pid} ${p.command}`).join(', ');

/**
 * Runs one card. io:
 *   git(args, {owner}) → {code, stdout, stderr}   (owner: true runs with the owner's own git config, used only before
 *                                                  Codex runs; otherwise hooklessGitArgs + hooklessGitEnv)
 *   gh(args, {cwd, input}), codex(args, {cwd, input, timeoutMs}), gitleaks(text) → {code, stdout, stderr}
 *   readFile(p) → string (throws if missing), exists(p) → bool, underTemp(p) → bool (p is in a temp folder), home() → the
 *   home folder Codex may not read, realPath(p) → p with links resolved, list(dir) → the names in dir (throws if it can't),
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
  // The push goes where the pull request is opened. git's own answer for where a push to origin goes takes in
  // remote.origin.pushurl and any url.*.insteadOf or pushInsteadOf rewrite; it is read as the push reads config (the
  // repo's own, no global or system), and every address must be the same GitHub repository.
  const pushTo = await io.git(['-C', repo, 'remote', 'get-url', '--push', '--all', 'origin']);
  if (pushTo.code !== 0) return stop(`couldn't read where a push to origin goes: ${tail(pushTo.stderr)}`);
  const pushUrls = pushTo.stdout.split('\n').filter((l) => l.trim());
  const elsewhere = pushUrls.filter((u) => githubRepoOf(u) !== ghRepo);
  if (!pushUrls.length || elsewhere.length) {
    return stop(`origin in ${repo} pushes to ${elsewhere.join(', ') || 'nowhere'}, not ${ghRepo} where the pull request opens (remote.origin.pushurl or a url.*.insteadOf / pushInsteadOf rewrite); remove it first`);
  }
  // The fetch too: the worktree starts from origin's <base>, so every address a fetch from origin reads (after any
  // url.*.insteadOf rewrite) must be the same GitHub repository.
  const fetchFrom = await io.git(['-C', repo, 'remote', 'get-url', '--all', 'origin']);
  if (fetchFrom.code !== 0) return stop(`couldn't read where a fetch from origin comes from: ${tail(fetchFrom.stderr)}`);
  const fetchUrls = fetchFrom.stdout.split('\n').filter((l) => l.trim());
  const fetchElsewhere = fetchUrls.filter((u) => githubRepoOf(u) !== ghRepo);
  if (!fetchUrls.length || fetchElsewhere.length) {
    return stop(`origin in ${repo} fetches from ${fetchElsewhere.join(', ') || 'nowhere'}, not ${ghRepo} (a url.*.insteadOf rewrite); remove it first`);
  }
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
  const common = await io.git(['-C', worktree, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common.code !== 0 || !path.isAbsolute(common.stdout.trim())) return stop(`couldn't find the repo's git folder: ${tail(common.stderr)}`);
  const gitDir = common.stdout.trim();
  const left = `The worktree is left at ${worktree} (branch ${branch}) for inspection. Everything in it is Codex's: read it, but don't run its scripts or open it in a tool that runs project settings; remove it with git worktree remove --force when done.`;
  io.err(`codex-card: worktree ${worktree} on ${branch} from origin/${base} (${start.slice(0, 12)}); running Codex (limit ${opts.timeoutMin} min)`);

  // Two fresh folders outside the worktree: one Codex can't write, for its last message; one it can, for its temp files.
  const scratch = io.tempDir();
  const runTmp = io.tempDir();
  const lastMessageFile = path.join(scratch, 'codex-last-message.md');
  const prompt = buildPrompt({ rules: codexWorkerRules(), cardText, branch, base });
  let args;
  let place;
  let before;
  let pidsBefore;
  try {
    place = { worktree: io.realPath(worktree), home: io.realPath(io.home()), gitDir: io.realPath(gitDir), list: io.list };
    before = homeSnapshot(place);
    args = codexArgs({ ...place, lastMessageFile, model: opts.model, runTmp, denyAlso: io.userTempDirs() });
    io.writeFile(path.join(runTmp, FINGERPRINT), '');
    pidsBefore = io.pids();
  } catch (e) {
    io.removeDir(scratch); io.removeDir(runTmp);
    return stop(`${e.message}\n${left}`);
  }
  const ran = await io.codex(args, { cwd: worktree, input: prompt, timeoutMs: opts.timeoutMin * 60_000 });
  const swept = await sweepLeftovers(io, runTmp, pidsBefore);
  let report = '';
  try { report = io.readFile(lastMessageFile); } catch { /* no final message: said in the body */ }
  io.removeDir(scratch);
  io.removeDir(runTmp);
  if (swept.error) return stop(`couldn't check for processes Codex left running (${swept.error}), so nothing is committed or pushed.\n${left}`);
  if (swept.found.length) {
    return stop(`processes Codex started were still running after it ended (${procList(swept.found)})${swept.survivors.length ? `, and these survived being killed: ${procList(swept.survivors)}` : '; they were killed'}. A command that slips out of Codex's process group is not normal worker behaviour, so the run is treated as tampered with: nothing is committed or pushed.\n${left}`);
  }
  let appeared;
  try { appeared = newInHome(before, io.list); } catch (e) { appeared = [`(couldn't list: ${e.message})`]; }
  if (appeared.length) {
    return stop(`while Codex ran, ${appeared.join(', ')} appeared in a folder on the way to the worktree, where Codex could read it (it can't write there, so something else made it). Nothing is committed or pushed; check what it is.\n${left}`);
  }
  if (ran.code !== 0) return stop(`Codex did not finish cleanly (exit ${ran.code}): ${tail(ran.stderr) || '(no error text)'}\n${left}`);

  const staged = await io.git(['-C', worktree, 'add', '-A']);
  if (staged.code !== 0) return stop(`couldn't stage Codex's changes: ${tail(staged.stderr)}\n${left}`);
  const changed = await io.git(['-C', worktree, 'diff', '--cached', '--raw', '--no-renames', '--no-abbrev', '-z', start]);
  if (changed.code !== 0) return stop(`couldn't list Codex's changes: ${tail(changed.stderr)}\n${left}`);
  let entries;
  try { entries = rawEntriesOf(changed.stdout); } catch (e) { return stop(`couldn't read Codex's change list: ${e.message}\n${left}`); }
  const files = entries.map((e) => e.path);
  if (!files.length) return stop(`Codex made no changes, so there is nothing to commit and no pull request. Its last message:\n${tail(report) || '(none)'}\n${left}`);
  const selfRunning = files.filter(isSelfRunningPath);
  if (selfRunning.length) return stop(`Codex changed ${selfRunning.map((f) => JSON.stringify(f)).join(', ')}; a worker never touches .github/workflows/ or a file a tool runs by itself (.claude/settings*.json, .claude/hooks/, .claude/agents/, .vscode/tasks.json, .vscode/settings.json), so nothing is committed or pushed.\n${left}`);
  const nested = entries.filter((e) => isGitlink(e) || /^\.gitmodules$/i.test(e.path)).map((e) => e.path);
  if (nested.length) return stop(`Codex added or changed a submodule or nested repository (${nested.map((f) => JSON.stringify(f)).join(', ')}); a worker's change is plain files, so nothing is committed or pushed.\n${left}`);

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
  // The branch is on origin and in the pull request, so the worktree is not needed; it goes, so nobody works on in
  // Codex's files by mistake.
  const gone = await io.git(['-C', repo, 'worktree', 'remove', '--force', worktree]);
  if (gone.code !== 0) io.err(`couldn't remove the worktree ${worktree} (${tail(gone.stderr)}); remove it with git worktree remove --force.`);
  io.out(url);
  return { code: 0, url };
}

// Codex can run for many minutes, so its output streams to stderr as it comes rather than being held to the end.
// Codex runs in its own process group, and the whole group is killed when it ends (on success too), so a background
// job it started can't go on editing the worktree while the runner checks and commits it. A job that left the group
// (setsid) is caught after, by sweepLeftovers.
function runCodex(cmd, args, { cwd, input, timeoutMs, env = cleanEnv() }) {
  return new Promise((resolve) => {
    let errText = '';
    let done = false;
    let child;
    const killGroup = (sig) => { try { process.kill(-child.pid, sig); } catch { /* already gone */ } };
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); killGroup('SIGKILL'); resolve(r); } };
    // GitHub tokens and GIT_* are left out of Codex's environment (cleanEnv); its shell commands get only "core" anyway.
    child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    const timer = setTimeout(() => {
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 10_000).unref();
      finish({ code: -1, stdout: '', stderr: `codex did not end within ${Math.round(timeoutMs / 60_000)} min and was stopped` });
    }, timeoutMs);
    child.stdout.on('data', (b) => process.stderr.write(b));
    child.stderr.on('data', (b) => { process.stderr.write(b); errText = (errText + b.toString('utf8')).slice(-8000); });
    child.on('error', (e) => finish({ code: -1, stdout: '', stderr: `could not start ${cmd}: ${e.code ?? 'error'}` }));
    // When codex itself exits, the rest of its group is killed at once: a job still holding its output open would
    // otherwise both go on running and hold 'close' back until it ended.
    child.on('exit', () => killGroup('SIGKILL'));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: '', stderr: errText }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

// The processes of this user (from ps, on stdin) that run in this run's sandbox: allowed to write runTmp, and not
// allowed to read the FINGERPRINT file in it. The macOS sandbox is asked about each (sandbox_check, the call macOS's own
// tools use), through Python's ctypes because Node can't call a C function without a dependency. sandbox_check takes
// the path as a variadic argument, which Apple's arm64 passes on the stack: the five zero words fill the remaining
// argument registers so the path lands there. Mac only; elsewhere it answers an error, so the run stops rather than
// going on unchecked. (A per-run variable in the commands' environment was the first idea, but macOS's ps no longer
// shows another process's environment, even unsandboxed; and lsof +D misses a process that has left the folder.)
const SANDBOX_CHECK_PY = `
import ctypes, os, platform, sys
f = ctypes.CDLL('/usr/lib/system/libsystem_sandbox.dylib').sandbox_check
f.restype = ctypes.c_int
NO_REPORT, PATH = 0x40000000, 1
pad = [ctypes.c_long(0)] * 5 if platform.machine() == 'arm64' else []
for line in sys.stdin.read().splitlines():
    parts = line.strip().split(None, 1)
    if not parts or int(parts[0]) == os.getpid():
        continue
    pid = ctypes.c_int(int(parts[0]))
    if f(pid, None, ctypes.c_int(NO_REPORT)) != 1:
        continue
    may = lambda op, p: f(pid, op, ctypes.c_int(PATH | NO_REPORT), *pad, ctypes.c_char_p(p.encode())) == 0
    if may(b'file-write-data', sys.argv[1]) and not may(b'file-read-data', sys.argv[2]):
        print(parts[0] + '\\t' + (parts[1] if len(parts) > 1 else ''))
`;
export async function inRunSandbox(runTmp, { python = '/usr/bin/python3' } = {}) {
  if (process.platform !== 'darwin') return { error: 'the leftover-process check runs on a Mac only' };
  const ps = await runCmd('/bin/ps', ['-U', String(process.getuid()), '-o', 'pid=,comm='], { env: cleanEnv(), timeoutMs: 60_000 });
  if (ps.code !== 0) return { error: `ps failed: ${tail(ps.stderr, 300) || `exit ${ps.code}`}` };
  const r = await runCmd(python, ['-I', '-c', SANDBOX_CHECK_PY, runTmp, path.join(runTmp, FINGERPRINT)], { input: ps.stdout, env: cleanEnv(), timeoutMs: 60_000 });
  if (r.code !== 0) return { error: `the sandbox check failed: ${tail(r.stderr, 300) || `exit ${r.code}`}` };
  const pids = r.stdout.split('\n').filter(Boolean).map((l) => { const [pid, command = ''] = l.split('\t'); return { pid: Number(pid), command }; })
    .filter((p) => Number.isInteger(p.pid) && p.pid > 1 && p.pid !== process.pid);
  return { pids };
}

export function realIo({ codexPath = process.env.CODEX_PATH || 'codex', gitPath = 'git', ghPath = 'gh', gitleaksPath = 'gitleaks' } = {}) {
  const scanDir = () => mkdtempSync(path.join(tmpdir(), 'codex-card-scan-'));
  return {
    git: (args, { owner = false } = {}) => (owner
      ? runCmd(gitPath, args, { env: cleanEnv({ GIT_TERMINAL_PROMPT: '0' }), timeoutMs: 60_000 })
      : runCmd(gitPath, [...hooklessGitArgs(ghPath), ...args], { env: hooklessGitEnv(), timeoutMs: 10 * 60_000 })),
    // gh runs git for some commands: no global or system git config reaches it either.
    gh: (args, { cwd, input } = {}) => runCmd(ghPath, args, { cwd, input, env: cleanEnv({ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }), timeoutMs: 5 * 60_000 }),
    codex: (args, o) => runCodex(codexPath, args, o),
    // Run from a fresh empty folder with an explicit config that is gitleaks' own default rules (so no .gitleaks.toml or
    // .gitleaksignore of the worktree's, or of the folder it runs in, and no GITLEAKS_CONFIG applies) and with
    // gitleaks:allow comments ignored.
    gitleaks: async (text) => {
      const dir = scanDir();
      try {
        const config = path.join(dir, 'codex-card-gitleaks.toml');
        writeFileSync(config, 'title = "codex-card: gitleaks default rules"\n[extend]\nuseDefault = true\n');
        const env = cleanEnv();
        delete env.GITLEAKS_CONFIG; delete env.GITLEAKS_CONFIG_TOML;
        return await runCmd(gitleaksPath, ['stdin', '--no-banner', '--redact', '--ignore-gitleaks-allow', '--exit-code', '1', '-c', config, '-i', dir], { cwd: dir, input: text, env, timeoutMs: 5 * 60_000 });
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    readFile: (p) => readFileSync(p, 'utf8'),
    exists: (p) => existsSync(p),
    underTemp: (p) => isUnder(realpathSync(p), tempRoots()),
    home: () => homedir(),
    realPath: (p) => realpathSync(p),
    list: (dir) => readdirSync(dir),
    tempDir: () => realpathSync(mkdtempSync(path.join(tmpdir(), 'codex-card-'))),
    userTempDirs: () => (process.platform === 'darwin' ? [realpathSync(execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR']).toString().trim())] : []),
    sandboxed: (runTmp) => inRunSandbox(runTmp),
    pids: () => new Set(execFileSync('/bin/ps', ['-U', String(process.getuid()), '-o', 'pid=']).toString().split('\n').map((l) => Number(l.trim())).filter((n) => n > 0)),
    writeFile: (p, text) => writeFileSync(p, text, { flag: 'wx' }),
    kill: (pid) => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } },
    pause: (ms) => new Promise((res) => setTimeout(res, ms)),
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
