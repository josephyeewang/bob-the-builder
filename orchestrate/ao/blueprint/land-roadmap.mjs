// land-roadmap.mjs — puts roadmap files on the product's base branch, as the owner, straight to the branch (L1375).
//
// Roadmap rows are facts about the plan, not code, so they skip the pull request. Today two native tools call this:
// add-row-native.mjs lands the row it adds on the owner's go, and merge-pr.mjs lands the row it marks done after a
// merge; where the branch refuses direct pushes, merge-pr.mjs sends the tick as a pull request instead (tick-pr.mjs).
// Both run as the owner. (It was built for the parked AO layer, where /idea's Go and the merge gate called it and the
// owner's login was on main-guard's allowed list, MAIN_GUARD_ALLOWED; those callers are kept, not run.)
//
//   landRoadmap({ repo, base, files, message, io, gitUrl?, ghPath?, ownerLogin?, retries? })
//     → { ok: true, commit, head, attempts, paths, notes } | { ok: true, already: true, head, paths: [], notes }
//     | { ok: false, reason, raced? }
//
// How: a fresh temp clone at the base branch's current head; `files` applied there, and only those files staged; one
// commit as the owner with a plain message; a push to the base branch leased on that head
// (--force-with-lease=refs/heads/<base>:<head>), so a commit someone else landed meanwhile is never overwritten. A push
// the lease refuses (the branch moved) starts again from a fresh clone, up to `retries` more times; after that it gives
// up with `raced: true` and the caller alerts. Nothing changed (the files are already so) → `already`, no commit.
//
// `files`: a list of { path, text } (text null removes the file), or a function (copyDir, { head }) →
// { ok, paths: [relative paths it changed], notes? } | { ok: false, reason }, called afresh on every attempt so a
// change is always worked out against the head it is pushed onto. Only paths under docs/blueprint/ are taken: this
// push skips review, so it can carry roadmap facts and nothing else. The one exception (D-060): a .md file elsewhere
// whose change sits wholly inside its <!-- blueprint:<kind> --> blocks (the page builder's refill), judged by the same
// rule the tick checks use (native/review/blocks-judge.mjs, its text at the head against the text to push).
//
// `io` is review/io.mjs's shape (git, gh, tmpdir). gh runs as the owner's own sign-in (ghEnv drops any token in the
// environment), and git signs in through that same gh (`gh auth git-credential`), so the pusher GitHub records is the
// login `gh api user` names. `ownerLogin`, when given, must be that login, or nothing is pushed.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { REPO_NAME } from '../front-door/config.mjs';
import { HEX40 } from '../review/stamp.mjs';
import { diffConfinedToBlocks, parseBlocks } from '../../native/review/blocks-judge.mjs';

export const LAND_RETRIES = 3;
export const ROADMAP_PREFIX = 'docs/blueprint/';
const BRANCH = /^(?!.*\.\.)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/;
// Tokens git's credential helper (gh) would use before the owner's keychain sign-in: blanked for every git call.
const NO_TOKENS = { GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '', AO_GITHUB_TOKEN: '' };
const RACE = /stale info|\[rejected\]|fetch first|non-fast-forward|cannot lock ref|failed to update ref/i;

const shq = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const first = (s) => String(s ?? '').trim().split('\n').filter(Boolean).slice(-3).join(' / ').slice(0, 300);

/** The owner as gh knows them. → { ok: true, login, name, email } | { ok: false, reason } */
export async function ownerIdentity(io) {
  const r = await io.gh(['api', 'user']);
  if (r.code !== 0) return { ok: false, reason: `gh can't say who it is signed in as (${first(r.stderr) || `gh ended ${r.code}`})` };
  let u;
  try { u = JSON.parse(r.stdout); } catch { return { ok: false, reason: 'gh answered "who am I" with something that is not JSON' }; }
  if (typeof u?.login !== 'string' || !u.login || !Number.isInteger(u.id)) return { ok: false, reason: 'gh did not name a login' };
  const name = typeof u.name === 'string' && u.name.trim() ? u.name.trim() : u.login;
  return { ok: true, login: u.login, name, email: `${u.id}+${u.login}@users.noreply.github.com` };
}

/** A roadmap path as given → the clean relative path, or null when it is outside docs/blueprint/ or escapes. */
export function roadmapPath(p) {
  if (typeof p !== 'string' || !p || isAbsolute(p) || p.includes('\\')) return null;
  const n = normalize(p);
  if (n.split('/').includes('..') || !n.startsWith(ROADMAP_PREFIX) || n === ROADMAP_PREFIX) return null;
  return n;
}

/** A path outside docs/blueprint/ that may hold Blueprint blocks → its clean relative path, or null. */
export function blockFilePath(p) {
  if (typeof p !== 'string' || !p || isAbsolute(p) || p.includes('\\')) return null;
  const n = normalize(p);
  if (n.split('/').includes('..') || n.startsWith('.git/') || !n.endsWith('.md')) return null;
  return n;
}
const notRoadmap = (p) => `"${String(p).slice(0, 120)}" is not a roadmap file (only files under ${ROADMAP_PREFIX} are landed, and elsewhere only a change wholly inside a file's Blueprint blocks)`;
// The file's text at the head that was checked out, or null when it is not there.
async function textAtHead(git, copy, rel) {
  const r = await git(['-C', copy, 'show', `HEAD:${rel}`]);
  return r.code === 0 ? String(r.stdout) : null;
}

/**
 * A file outside the roadmap folder, judged as a block refill (D-060): its text at the head against the text to push.
 * → { rel } to land it; { skip } with a note when it can't be judged (it is reached through a link, or a block in it is
 * broken), so the rows and pages still land and the owner hears which file needs a fix; or null when its change is not
 * a refill (an edit outside its blocks, a new block, an added or deleted file), which refuses the whole landing.
 */
function judgeBlockFile(copy, p, before, after) {
  const b = blockFilePath(p);
  if (!b) return null;
  const abs = join(copy, b);
  if (existsSync(abs)) {
    let real = null;
    try { real = realpathSync(abs); } catch { real = null; }
    if (real !== join(realpathSync(copy), b)) return { skip: `${b} was not landed: it is reached through a link, so its Blueprint blocks can't be judged here. Fix the link, then re-render` };
  }
  const broken = [before, after].some((t) => typeof t === 'string' && parseBlocks(t).problems.length);
  if (broken) return { skip: `${b} was not landed: a Blueprint block in it is broken (unclosed, unknown or stray), so its refill can't be judged. Fix it (node <bob>/scripts/blueprint/fact-twice-check.mjs . names the line), then re-render` };
  return diffConfinedToBlocks(before, after) ? { rel: b } : null;
}

function writeList(dir, list) {
  const paths = [];
  const notes = [];
  for (const f of list) {
    let rel = roadmapPath(f?.path);
    if (!rel) {
      const b = blockFilePath(f?.path);
      const before = b && existsSync(join(dir, b)) ? readFileSync(join(dir, b), 'utf8') : null;
      const j = f?.text == null ? null : judgeBlockFile(dir, f?.path, before, String(f.text));
      if (j?.skip) { notes.push(j.skip); continue; }
      rel = j?.rel ?? null;
    }
    if (!rel) return { ok: false, reason: notRoadmap(f?.path) };
    const abs = join(dir, rel);
    if (f.text == null) rmSync(abs, { force: true });
    else { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, String(f.text)); }
    paths.push(rel);
  }
  return { ok: true, paths, notes };
}

export async function landRoadmap({ repo, base = 'main', files, message, io, gitUrl = 'https://github.com/{repo}.git', ghPath = 'gh', ownerLogin = null, retries = LAND_RETRIES }) {
  if (!REPO_NAME.test(String(repo ?? ''))) return { ok: false, reason: `the repo must be written owner/name, not "${String(repo).slice(0, 80)}"` };
  if (!BRANCH.test(String(base ?? ''))) return { ok: false, reason: `"${String(base).slice(0, 80)}" is not a branch name` };
  if (typeof message !== 'string' || !message.trim()) return { ok: false, reason: 'a roadmap commit needs a message' };
  if (typeof files !== 'function' && !Array.isArray(files)) return { ok: false, reason: 'no roadmap files were given' };
  const who = await ownerIdentity(io);
  if (!who.ok) return who;
  if (ownerLogin && who.login.toLowerCase() !== String(ownerLogin).toLowerCase()) {
    return { ok: false, reason: `gh is signed in as ${who.login}, not ${ownerLogin}; main-guard would put a push by ${who.login} back, so nothing was pushed` };
  }
  const url = gitUrl.replace('{repo}', repo);
  const signIn = url.startsWith('https://github.com/') ? ['-c', 'credential.helper=', '-c', `credential.helper=!${shq(ghPath)} auth git-credential`] : [];
  const ident = ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
  const git = (args) => io.git(args, { env: NO_TOKENS });
  let last = '';
  for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
    const root = mkdtempSync(join(io.tmpdir(), 'ao-land-'));
    try {
      const copy = join(root, 'copy');
      const step = async (args, what) => {
        const r = await git(args);
        if (r.code !== 0) throw new Error(`${what} failed: ${first(r.stderr)}`);
        return String(r.stdout).trim();
      };
      await step(['init', '-q', '-b', 'ao-land', copy], 'git init');
      await step(['-C', copy, ...signIn, 'fetch', '--no-tags', '--quiet', '--depth=1', url, `+refs/heads/${base}:refs/remotes/origin/${base}`], `fetching ${base}`);
      const head = await step(['-C', copy, 'rev-parse', `refs/remotes/origin/${base}`], `reading ${base}'s head`);
      if (!HEX40.test(head)) throw new Error(`${base}'s head is not a commit`);
      await step(['-C', copy, '-c', 'core.hooksPath=/dev/null', 'checkout', '-q', '--detach', head], `checking out ${base}`);
      const applied = typeof files === 'function' ? await files(copy, { head }) : writeList(copy, files);
      if (!applied?.ok) return { ok: false, reason: applied?.reason ?? 'the roadmap change could not be worked out' };
      const paths = [];
      const notes = [...(applied.notes ?? [])];
      for (const p of applied.paths ?? []) {
        let rel = roadmapPath(p);
        if (!rel) {
          // A file outside the roadmap folder lands only as a block refill: the same rule the tick checks use (D-060).
          const b = blockFilePath(p);
          const after = b && existsSync(join(copy, b)) ? readFileSync(join(copy, b), 'utf8') : null;
          const j = judgeBlockFile(copy, p, b ? await textAtHead(git, copy, b) : null, after);
          if (j?.skip) { if (!notes.includes(j.skip)) notes.push(j.skip); continue; }
          rel = j?.rel ?? null;
        }
        if (!rel) return { ok: false, reason: notRoadmap(p) };
        if (!paths.includes(rel)) paths.push(rel);
      }
      if (!paths.length) return { ok: true, already: true, head, paths: [], notes };
      for (const p of paths) {
        if (existsSync(join(copy, p))) await step(['-C', copy, 'add', '-A', '--', p], `staging ${p}`);
        else await step(['-C', copy, 'rm', '-q', '--cached', '--ignore-unmatch', '--', p], `staging the removal of ${p}`);
      }
      const diff = await git(['-C', copy, 'diff', '--cached', '--quiet']);
      if (diff.code === 0) return { ok: true, already: true, head, paths: [], notes };
      await step(['-C', copy, ...ident, 'commit', '-q', '-m', message], 'committing');
      const commit = await step(['-C', copy, 'rev-parse', 'HEAD'], 'reading the commit');
      const push = await git(['-C', copy, ...signIn, 'push', '--quiet', `--force-with-lease=refs/heads/${base}:${head}`, url, `HEAD:refs/heads/${base}`]);
      if (push.code === 0) return { ok: true, commit, head, attempts: attempt, paths, notes };
      last = first(push.stderr) || `git push ended ${push.code}`;
      if (!RACE.test(String(push.stderr))) return { ok: false, reason: `the push to ${base} was refused: ${last}` };
    } catch (e) {
      return { ok: false, reason: e.message };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  return { ok: false, raced: true, reason: `${base} kept moving: the push was refused ${retries + 1} times (${last})` };
}
