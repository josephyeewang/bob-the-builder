#!/usr/bin/env node
// Prints the launchd job for the native reviewer's timer mode (`review-pr.mjs --open <repos>`), to save in the owner's
// own LaunchAgents folder. It only prints: it installs and loads nothing. The job runs as the owner (a LaunchAgent has
// no UserName), from this checkout, so gh signs in as the owner and claude uses the owner's own login. The job names
// this file's own folder, so print it from the main checkout: one printed from a worktree breaks when the worktree is
// removed.
//
//   node orchestrate/native/review/launchd.mjs [<owner/repo>...] [--every <seconds>] [--allow-no-checks] [--base <branch>]
//     With no repository named, the job reads ~/.bob/review/repos.txt (one owner/repo per line, # comments) on every
//     run, so adding a repository there needs no new job; that file must exist and name one. Repositories named on the
//     line are used instead, fixed in the job, as before.
//   node orchestrate/native/review/launchd.mjs --discover
//     Lists the candidate repositories: folders in ~/Desktop with docs/blueprint/ or .bob/ and a GitHub remote. It
//     prints the content of a repos.txt for the owner to check and save; it writes nothing.
//
// To switch it on later, by hand: save the output as ~/Library/LaunchAgents/local.bob.native-review.plist, then
// `launchctl bootstrap gui/$(id -u) <that file>`. This file never loads or unloads a job itself.

import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { plistXml, stableNode } from '../../ao/gate/launchd.mjs';
import { REPO, BRANCH, reposFile, readRepos, repoFromUrl } from './config.mjs';

export const LABEL = 'local.bob.native-review';
// Every minute, the shortest this tool prints, so a pull request whose checks just went green is not left waiting. A
// run with nothing to start asks GitHub, per repository, for its open pull requests and its default branch, and per
// passed but unmerged pull request for its statuses and a comparison with its base; a refused or failed head is read
// in full again only every 10 minutes (review-pr.mjs RETRY_MS). A run starts each due review as its own process and ends
// in seconds, so the next run is never held up by a review; a commit whose review is still going is left alone (its
// claim, review-pr.mjs), so no commit is reviewed twice.
export const DEFAULT_EVERY = 60;
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'review-pr.mjs');

const isExe = (p) => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } };

const localBin = (home) => join(home, '.local', 'bin'); // where Claude Code's own installer puts claude
// A folder named for one version of a tool (a Node version manager's …/versions/node/v22.1.0/bin, Homebrew's
// …/Cellar/<name>/1.2.3/bin, and the like), which goes away when that version is removed.
const VERSIONED = /\/v?\d+\.\d+(?:\.\d+)?[^/]*\//;

/** The one lookup of the claude a printed job runs: the first claude on your shell's PATH, so the job reviews with
 *  the same Claude Code as your tabs (with launchd's fixed list, an old Homebrew copy was found first and refused the
 *  reviewer's --restricted option). None on the PATH: ~/.local/bin. Returns { dir, onPath, versioned }. */
export function findClaude({ searchPath = process.env.PATH ?? '', home = homedir(), exe = isExe } = {}) {
  const found = searchPath.split(':').find((d) => d.startsWith('/') && exe(join(d, 'claude')));
  const dir = found ?? localBin(home);
  return { dir, onPath: found !== undefined, versioned: VERSIONED.test(`${dir}/`) };
}

/** What the printer says about the claude the job will run, so a wrong or missing one is seen before reloading. */
export function claudeNote({ dir, onPath, versioned }) {
  const exe = join(dir, 'claude');
  if (!onPath) {
    return `no claude found on your PATH, so the job will look for ${exe}, where Claude Code's installer puts it. `
      + 'If it is not there, every run fails: install Claude Code, or print the job again from a shell where `claude` works.';
  }
  const note = `the job will run ${exe}, the first claude on your PATH`;
  return versioned
    ? `${note}. That folder belongs to one version of a tool, so the job stops finding claude when that version is removed: print and reload the job again after an upgrade.`
    : note;
}

/** The PATH a launchd job runs with: your claude's folder first, then the system folders, Homebrew and ~/.local/bin.
 *  One definition for every Bob launchd job (the review timer, the weekly lessons list). */
export function jobPath({ home = homedir(), claude = findClaude({ home }).dir } = {}) {
  const dirs = [claude, '/usr/bin', '/bin', '/usr/sbin', '/sbin', '/opt/homebrew/bin', '/usr/local/bin', localBin(home)];
  return dirs.filter((d, i) => dirs.indexOf(d) === i).join(':');
}

/**
 * The job. repos: the repositories, fixed in the job; or, with none named, reposList: the repos.txt the job reads on
 * every run (its path, already checked to name at least one).
 */
export function plist({ repos, reposList = null, every = DEFAULT_EVERY, allowNoChecks = false, base = null, home = homedir(), node = stableNode(process.execPath), claude = findClaude({ home }).dir }) {
  if (reposList && repos?.length) throw new Error('name the repositories or use repos.txt, not both');
  if (!reposList && (!repos?.length || repos.some((r) => !REPO.test(r)))) throw new Error('name at least one repository, written owner/repo');
  if (!Number.isInteger(every) || every < 60) throw new Error('--every is a whole number of seconds, at least 60');
  if (base !== null && (typeof base !== 'string' || !BRANCH.test(base) || base.startsWith('-'))) throw new Error('--base needs a branch name');
  const args = [node, SCRIPT, '--open', ...(reposList ? ['--repos-file', reposList] : repos), ...(allowNoChecks ? ['--allow-no-checks'] : []), ...(base !== null ? ['--base', base] : [])];
  // launchd's own PATH has neither claude nor Homebrew's gh. Your claude's folder comes first, so an older copy found
  // elsewhere on the list never runs instead. Every other tool in that folder comes first too: fine for ~/.local/bin,
  // and the printed note below names the folder so you can check it before reloading.
  const path = jobPath({ home, claude });
  // AbandonProcessGroup: when a run ends, launchd leaves the reviews it started running (each is its own process, in
  // its own session; by default launchd ends what is left of a job's process group when the job exits).
  const when = `  <key>StartInterval</key><integer>${every}</integer>\n  <key>RunAtLoad</key><true/>\n  <key>AbandonProcessGroup</key><true/>`;
  return plistXml({ label: LABEL, args, when, env: [['PATH', path], ['HOME', home]], log: join(home, '.bob', 'review', 'review.log') });
}


/**
 * The git folder that holds a checkout's config → its path, or null. It reads files and starts no git (only
 * safe-git.mjs starts git): `.git` is a folder, or, in a worktree, a file `gitdir: <path>` whose folder names the
 * shared one in `commondir`.
 */
export function gitConfigDir(checkoutDir, { read = (f) => readFileSync(f, 'utf8'), isDirAt = (p) => isDir(p) } = {}) {
  const dotGit = join(checkoutDir, '.git');
  if (isDirAt(dotGit)) return dotGit;
  let pointer;
  try { pointer = /^gitdir:\s*(.+?)\s*$/m.exec(read(dotGit))?.[1]; } catch { return null; }
  if (!pointer) return null;
  const gitDir = isAbsolute(pointer) ? pointer : resolve(checkoutDir, pointer);
  try {
    const common = read(join(gitDir, 'commondir')).trim();
    return common ? (isAbsolute(common) ? common : resolve(gitDir, common)) : gitDir;
  } catch { return gitDir; }
}

/** A git config text's `[remote "origin"]` url, or null. */
export function originUrlIn(configText) {
  let inOrigin = false;
  for (const raw of String(configText ?? '').split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) { inOrigin = /^\[remote\s+"origin"\]$/.test(line); continue; }
    const m = inOrigin && /^url\s*=\s*(.+?)\s*$/.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** A checkout's origin remote URL, read from its git config file (no git started), or null. */
export function originUrlOf(checkoutDir, opts = {}) {
  const configDir = gitConfigDir(checkoutDir, opts);
  if (!configDir) return null;
  try { return originUrlIn((opts.read ?? ((f) => readFileSync(f, 'utf8')))(join(configDir, 'config'))); } catch { return null; }
}
const remoteUrl = (dir) => originUrlOf(dir);
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/**
 * The candidate repositories for the timer: each folder in `desktop` (one level) that has docs/blueprint/ or .bob/
 * (a Bob project) and an origin remote on GitHub. → { found: [{ dir, repo }], skipped: [{ dir, why }] }
 */
export function discover({ desktop = join(homedir(), 'Desktop'), list = (d) => readdirSync(d), dirExists = isDir, remote = remoteUrl } = {}) {
  const found = [];
  const skipped = [];
  let names;
  try { names = list(desktop); } catch (e) { throw new Error(`${desktop} can't be read (${e?.code ?? e?.message})`); }
  for (const name of [...names].sort()) {
    if (name.startsWith('.')) continue;
    const dir = join(desktop, name);
    if (!dirExists(dir)) continue;
    if (!dirExists(join(dir, 'docs', 'blueprint')) && !dirExists(join(dir, '.bob'))) continue;
    const url = remote(dir);
    const repo = repoFromUrl(url);
    if (!repo) { skipped.push({ dir, why: url ? `its remote is not on GitHub (${url.slice(0, 80)})` : 'it has no origin remote' }); continue; }
    if (found.some((f) => f.repo === repo)) { skipped.push({ dir, why: `${repo} is listed already` }); continue; }
    found.push({ dir, repo });
  }
  return { found, skipped };
}

/** The repos.txt the owner checks and saves, from discover(). */
export function reposText({ found, skipped }, { home = homedir(), today = new Date().toISOString().slice(0, 10) } = {}) {
  const at = (d) => (d.startsWith(`${home}/`) ? `~/${d.slice(home.length + 1)}` : d);
  return [
    '# The repositories the Bob review timer reviews: one owner/repo per line; # starts a comment.',
    `# Listed by launchd.mjs --discover on ${today}: folders in ~/Desktop with docs/blueprint/ or .bob/ and a GitHub remote.`,
    '# Delete a line to stop reviewing that repository.',
    ...found.map((f) => `${f.repo}  # ${at(f.dir)}`),
    ...(skipped.length ? ['', '# Bob projects left out:', ...skipped.map((s) => `#   ${at(s.dir)}: ${s.why}`)] : []),
    '',
  ].join('\n');
}

export function parseArgs(argv) {
  const o = { repos: [], every: DEFAULT_EVERY, allowNoChecks: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--allow-no-checks') o.allowNoChecks = true;
    else if (argv[i] === '--discover') o.discover = true;
    else if (argv[i] === '--every' && i + 1 < argv.length) o.every = /^\d+$/.test(argv[i + 1]) ? Number(argv[++i]) : NaN;
    else if (argv[i] === '--base') o.base = i + 1 < argv.length ? argv[++i] : '';
    else o.repos.push(argv[i]);
  }
  return o;
}

/**
 * What to print, from the arguments. → { out, note } ; throws in plain words. home: whose repos.txt;
 * readFile: how it is read (tests).
 */
export function run(argv, { home = homedir(), readFile, claudeFound = findClaude({ home }), discoverOpts = {} } = {}) {
  const o = parseArgs(argv);
  if (o.discover) {
    if (argv.length !== 1) throw new Error('--discover takes nothing else');
    const d = discover({ desktop: join(home, 'Desktop'), ...discoverOpts });
    const file = reposFile(home);
    const tail = d.found.length
      ? `found ${d.found.length} repositor${d.found.length === 1 ? 'y' : 'ies'}. Check the list, then save it as ${file}${existsSync(file) ? ' (one is there already: compare before replacing it)' : ''}.`
      : 'found no Bob project with a GitHub remote in ~/Desktop.';
    return { out: reposText(d, { home }), note: tail };
  }
  const { discover: _, ...opts } = o;
  if (!opts.repos.length) {
    const file = reposFile(home);
    const repos = readRepos(file, readFile);
    return { out: plist({ ...opts, repos: [], reposList: file, home, claude: claudeFound.dir }), note: `${claudeNote(claudeFound)}. The job reads ${file} on every run (${repos.length} repositor${repos.length === 1 ? 'y' : 'ies'} now: ${repos.join(', ')})` };
  }
  return { out: plist({ ...opts, home, claude: claudeFound.dir }), note: claudeNote(claudeFound) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const r = run(process.argv.slice(2));
    process.stdout.write(r.out);
    console.error(`launchd: ${r.note}`);
  } catch (e) { console.error(`launchd: ${e.message}`); process.exitCode = 1; }
}
