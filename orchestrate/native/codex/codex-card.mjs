#!/usr/bin/env node
// codex-card.mjs: one card, built by a Codex worker, handed in as one pull request (design §0.1, owner's P8.3 "any AI,
// interchangeably"). Claude Code's own helper sessions are Claude-only; this lets Codex take a card under the same
// worker rules and the same review before merge.
//
//   node orchestrate/native/codex/codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]
//
// What it does, in order, stopping with a plain reason at the first thing that fails:
//   1. fetches <base> from origin and makes a git worktree at <repo>/.claude/worktrees/codex-<slug> on a new branch
//      codex/<slug>, started from origin/<base> (the slug is the card file's name);
//   2. runs `codex exec` there with the Codex worker rules (../../ao/rules/codex-worker-rules.md, made by
//      ../../ao/rules/generate.mjs from Bob's own worker wording) and the card as the prompt, under an explicit
//      sandbox and approval mode, and a time limit (CODEX_SAFETY below);
//   3. commits what Codex changed (Codex can't: its sandbox keeps git's own folder read-only), refusing a change under
//      .github/workflows/ and refusing when there is nothing to commit;
//   4. pushes codex/<slug> (never <base>, never main) and opens one pull request with `gh pr create`, titled
//      "[codex] <card title>", the card and Codex's report in its body;
//   5. prints the pull request's link as the last line on stdout.
// It never merges. The review that runs before merge is orchestrate/native/review/review-pr.mjs; the pull request's body
// says so. When it stops after making the worktree, the worktree is left as it is, for inspection.
//
// Exit codes: 0 a pull request was opened; 1 it stopped (the reason is on stderr); 2 bad arguments.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codexWorkerRules } from '../../ao/rules/generate.mjs';
import { runCmd, ghEnv } from '../../ao/review/io.mjs';

export const USAGE = 'usage: codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]';
const MAX_REPORT = 20_000;
const MAX_CARD = 30_000;

// Codex's sandbox and approvals are always set here, never left to Codex's or the owner's defaults (design §16.4: an
// orchestrator's "default" Codex mode passed the flag that turns both off). workspace-write: Codex writes only inside
// the worktree (and temp); no network; approval "never": a command the sandbox refuses fails back to Codex instead of
// waiting for a person who isn't there. FORBIDDEN is checked on every run, so no later edit can add them.
export const CODEX_SAFETY = Object.freeze([
  '--sandbox', 'workspace-write',
  '-c', 'approval_policy="never"',
  '-c', 'sandbox_workspace_write.network_access=false',
]);
export const FORBIDDEN = Object.freeze(['--dangerously-bypass-approvals-and-sandbox', 'danger-full-access', '--approve-for-me', '--yolo', '--full-auto', '--search']);

export function parseArgs(argv) {
  const pos = [];
  const o = { base: 'main', timeoutMin: 30, model: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base' || a === '--timeout-min' || a === '--model') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) return { error: `${a} needs a value` };
      if (a === '--base') o.base = v;
      else if (a === '--model') o.model = v;
      else {
        o.timeoutMin = Number(v);
        if (!Number.isFinite(o.timeoutMin) || o.timeoutMin <= 0 || o.timeoutMin > 24 * 60) return { error: '--timeout-min must be a number of minutes, 1 to 1440' };
      }
    } else if (a.startsWith('--')) return { error: `unknown option ${a}` };
    else pos.push(a);
  }
  if (pos.length !== 2) return { error: 'give a repo path and a card file' };
  if (!/^[A-Za-z0-9._\/-]+$/.test(o.base) || o.base.startsWith('-') || o.base.includes('..')) return { error: `--base ${o.base} is not a plain branch name` };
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

export function codexArgs({ worktree, lastMessageFile, model }) {
  const args = ['exec', ...CODEX_SAFETY, '--cd', worktree, '--output-last-message', lastMessageFile, '--color', 'never'];
  if (model) args.push('--model', model);
  args.push('-'); // the prompt comes on stdin
  const bad = args.filter((a) => FORBIDDEN.includes(a));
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

const tail = (s, n = 1500) => (s || '').trim().slice(-n);

/**
 * Runs one card. io: { git(args) , gh(args, {cwd, input}), codex(args, {cwd, input, timeoutMs}) → {code, stdout, stderr},
 * readFile(p) → string (throws if missing), exists(p) → bool, tempDir() → a new empty folder, out(line), err(line) }.
 * → { code, url? }
 */
export async function runCard(opts, io) {
  const stop = (why, code = 1) => { io.err(why); return { code }; };
  const { base } = opts;
  if (base === 'HEAD') return stop('--base HEAD is not a branch');

  let cardText;
  try { cardText = io.readFile(opts.card); } catch { return stop(`can't read the card file ${opts.card}`); }
  if (!cardText.trim()) return stop(`the card file ${opts.card} is empty`);
  const slug = slugOf(opts.card);
  if (!slug) return stop(`can't make a branch name from the card file's name ${path.basename(opts.card)}`);
  const title = titleOf(cardText, slug);
  const branch = `codex/${slug}`;
  if (branch === base) return stop('the card branch would be the base branch');

  const top = await io.git(['-C', opts.repo, 'rev-parse', '--show-toplevel']);
  if (top.code !== 0) return stop(`${opts.repo} is not a git repository: ${tail(top.stderr)}`);
  const repo = top.stdout.trim();
  const worktree = path.join(repo, '.claude', 'worktrees', `codex-${slug}`);
  if (io.exists(worktree)) return stop(`${worktree} already exists: inspect it or remove it (git worktree remove) first`);
  const known = await io.git(['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (known.code === 0) return stop(`branch ${branch} already exists in ${repo}: delete it or rename the card file`);

  const fetched = await io.git(['-C', repo, 'fetch', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (fetched.code !== 0) return stop(`couldn't fetch ${base} from origin: ${tail(fetched.stderr)}`);
  const added = await io.git(['-C', repo, 'worktree', 'add', '-b', branch, worktree, `refs/remotes/origin/${base}`]);
  if (added.code !== 0) return stop(`couldn't make the worktree: ${tail(added.stderr)}`);
  const head = await io.git(['-C', worktree, 'rev-parse', 'HEAD']);
  if (head.code !== 0) return stop(`couldn't read the worktree's start: ${tail(head.stderr)}`);
  const start = head.stdout.trim();
  const left = `The worktree is left at ${worktree} (branch ${branch}) for inspection.`;
  io.err(`codex-card: worktree ${worktree} on ${branch} from origin/${base} (${start.slice(0, 12)}); running Codex (limit ${opts.timeoutMin} min)`);

  const lastMessageFile = path.join(io.tempDir(), 'codex-last-message.md');
  const prompt = buildPrompt({ rules: codexWorkerRules(), cardText, branch, base });
  const ran = await io.codex(codexArgs({ worktree, lastMessageFile, model: opts.model }), { cwd: worktree, input: prompt, timeoutMs: opts.timeoutMin * 60_000 });
  if (ran.code !== 0) return stop(`Codex did not finish cleanly (exit ${ran.code}): ${tail(ran.stderr) || '(no error text)'}\n${left}`);
  let report = '';
  try { report = io.readFile(lastMessageFile); } catch { /* no final message: said in the body */ }

  const staged = await io.git(['-C', worktree, 'add', '-A']);
  if (staged.code !== 0) return stop(`couldn't stage Codex's changes: ${tail(staged.stderr)}\n${left}`);
  const changed = await io.git(['-C', worktree, 'diff', '--cached', '--name-only', start]);
  if (changed.code !== 0) return stop(`couldn't list Codex's changes: ${tail(changed.stderr)}\n${left}`);
  const files = changed.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!files.length) return stop(`Codex made no changes, so there is nothing to commit and no pull request. Its last message:\n${tail(report) || '(none)'}\n${left}`);
  const workflows = files.filter((f) => f.startsWith('.github/workflows/'));
  if (workflows.length) return stop(`Codex changed ${workflows.join(', ')}; a worker never touches .github/workflows/, so nothing is committed or pushed.\n${left}`);

  const dirty = await io.git(['-C', worktree, 'diff', '--cached', '--quiet']);
  if (dirty.code === 1) {
    const msg = `codex: ${title}\n\nWritten by Codex; committed by orchestrate/native/codex/codex-card.mjs (Codex's sandbox keeps git read-only).`;
    const committed = await io.git(['-C', worktree, 'commit', '-q', '-m', msg]);
    if (committed.code !== 0) return stop(`couldn't commit Codex's changes: ${tail(committed.stderr || committed.stdout)}\n${left}`);
  } else if (dirty.code !== 0) return stop(`couldn't check for staged changes: ${tail(dirty.stderr)}\n${left}`);

  const count = await io.git(['-C', worktree, 'rev-list', '--count', `${start}..HEAD`]);
  const commits = Number(count.stdout.trim());
  if (count.code !== 0 || !(commits > 0)) return stop(`there are no commits on ${branch} after Codex ran.\n${left}`);
  const onBranch = await io.git(['-C', worktree, 'symbolic-ref', '--short', 'HEAD']);
  if (onBranch.code !== 0 || onBranch.stdout.trim() !== branch) return stop(`the worktree is no longer on ${branch} (${onBranch.stdout.trim() || 'detached'}); nothing pushed.\n${left}`);

  const pushed = await io.git(['-C', worktree, 'push', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
  if (pushed.code !== 0) return stop(`couldn't push ${branch}: ${tail(pushed.stderr)}\n${left}`);
  const pr = await io.gh(['pr', 'create', '--base', base, '--head', branch, '--title', `[codex] ${title}`, '--body-file', '-'],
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
    // GitHub tokens are left out of Codex's environment (ghEnv drops them); it has no network to use them anyway.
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

export function realIo({ codexPath = process.env.CODEX_PATH || 'codex', gitPath = 'git', ghPath = 'gh' } = {}) {
  return {
    git: (args) => runCmd(gitPath, args, { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 10 * 60_000 }),
    gh: (args, { cwd, input } = {}) => runCmd(ghPath, args, { cwd, input, env: ghEnv(), timeoutMs: 5 * 60_000 }),
    codex: (args, o) => runCodex(codexPath, args, o),
    readFile: (p) => readFileSync(p, 'utf8'),
    exists: (p) => existsSync(p),
    tempDir: () => mkdtempSync(path.join(tmpdir(), 'codex-card-')),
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
