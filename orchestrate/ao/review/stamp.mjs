// The review stamp (L1372, adoption plan §5 point 3): "0 Material on this exact commit", kept as a file in a folder only
// the owner's Mac user can write. The merge gate trusts this file, never GitHub's "bob/review" status, which is only a
// mirror for people to see.
//
// Layout: <stampDir>/<owner>/<name>/<40-hex sha>.json, one JSON object:
//   { repo, pr, sha, time, reviewerModel, modelsUsed, role, ask, minor, cosmetic }
// `ask` is the list of ask-type classes the reviewer named, or null when it named none in the right shape (the gate
// then treats the change as ask-type).
//
//   ownerDir(path)            make (0700) or check a folder: a real folder, this user's, no group or other write
//   writeStamp(stampDir, s)   → the file path; written whole (temporary file, then renamed)
//   listStamps(stampDir, repo)→ { stamps: [...], bad: [names] } every readable stamp of that repository

import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './config.mjs';

export const STATUS_CONTEXT = 'bob/review';
export const HEX40 = /^[0-9a-f]{40}$/;
// The form io.now().toISOString() writes; the gate reads the time through pastTime.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const owned = (st) => st.uid === process.getuid() && (st.mode & 0o022) === 0;

export function ownerDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${path} is not a real folder`);
  if (!owned(st)) throw new Error(`${path} must be this user's, with no group or other write (chmod 700)`);
  return path;
}

const repoDir = (stampDir, repo) => {
  if (!REPO.test(repo)) throw new Error(`not a repository name: ${repo}`);
  const [owner, name] = repo.split('/');
  return join(stampDir, owner, name);
};

export function stampProblem(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return 'a stamp is an object';
  if (!REPO.test(s.repo ?? '')) return 'a stamp names its repository';
  if (!Number.isInteger(s.pr) || s.pr < 1) return 'a stamp names its pull request';
  if (!HEX40.test(s.sha ?? '')) return 'a stamp names the 40-hex commit reviewed';
  if (typeof s.time !== 'string' || !ISO_TIME.test(s.time)) return 'a stamp says when';
  if (typeof s.reviewerModel !== 'string' || !s.reviewerModel) return 'a stamp names the reviewer model';
  if (s.ask !== null && !(Array.isArray(s.ask) && s.ask.every((x) => typeof x === 'string'))) return 'a stamp\'s ask is a list or null';
  return null;
}

export function writeStamp(stampDir, s) {
  const p = stampProblem(s);
  if (p) throw new Error(p);
  ownerDir(stampDir);
  const [owner] = s.repo.split('/');
  ownerDir(join(stampDir, owner));
  const dir = ownerDir(repoDir(stampDir, s.repo));
  const file = join(dir, `${s.sha}.json`);
  const tmp = join(dir, `.${s.sha}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(s)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  return file;
}

/** Only files this user wrote and no one else can change count; a stamp must name the repository and commit its file does. */
export function listStamps(stampDir, repo) {
  const dir = repoDir(stampDir, repo);
  let names;
  try { names = readdirSync(dir); } catch { return { stamps: [], bad: [] }; }
  const stamps = [];
  const bad = [];
  for (const n of names.sort()) {
    const m = /^([0-9a-f]{40})\.json$/.exec(n);
    if (!m) continue;
    try {
      const st = lstatSync(join(dir, n));
      if (!st.isFile() || !owned(st)) { bad.push(n); continue; }
      const s = JSON.parse(readFileSync(join(dir, n), 'utf8'));
      if (stampProblem(s) || s.repo !== repo || s.sha !== m[1]) { bad.push(n); continue; }
      stamps.push(s);
    } catch { bad.push(n); }
  }
  return { stamps, bad };
}
