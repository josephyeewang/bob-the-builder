#!/usr/bin/env node
// The review before every merge, freed from AO (design §0.1, roadmap step 3). It reuses the built reviewer as it is
// (ao/review/review.mjs reviewPr: a clean temp copy of exactly the head, `claude -p --restricted` with Read, Grep and
// Glob only, M5's checklist and verdict format) and posts the green or red "bob/review" status on that head. What
// differs from the AO reviewer: the brief is the pull request's own description (no /idea card), it runs as the owner's
// own gh login on any repository that login can read, it needs no config file and no alerts login, and it prints.
//
//   node orchestrate/native/review/review-pr.mjs <owner/repo> <pr-number> [--allow-no-checks]
//     Reviews that pull request's current head. Prints "0 Material — stamped <sha7>" or the findings.
//   node orchestrate/native/review/review-pr.mjs --open <owner/repo>... [--allow-no-checks] [--base <branch>]
//     The timer mode: reviews every open pull request into the default branch (or --base) whose checks are green and
//     whose head has no bob/review result, so pull requests from Codex or other tabs are reviewed too. launchd.mjs
//     prints a job that runs it.
//   Exit: 0 reviewed with 0 Material (or nothing to do) · 1 anything else.
//
// A Material verdict is final for its commit, as in the AO reviewer: a head whose newest bob/review is a Material
// failure is not reviewed again, so the same commit can't be re-rolled until a review passes it. A review that could not
// finish posts nothing and may be run again. An earlier success counts only when the owner's own login posted it.
//
// --allow-no-checks: a repository with no checks at all may be reviewed (the reviewer is told nothing ran). Without it
// a head needs at least one check, all green, as the AO gate asks.

import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { reviewPr, findingsComment, failedDescription } from '../../ao/review/review.mjs';
import { NO_CHECKS_NOTE } from '../../ao/review/prompt.mjs';
import { writeStamp, ownerDir, HEX40 } from '../../ao/review/stamp.mjs';
import { realIo } from '../../ao/review/io.mjs';
import { readPr, openPrs, checksGreen, postStatus, isStampStatus } from '../../ao/gate/github.mjs';
import { withLock } from '../../ao/gate/lock.mjs';
import { nativeConfig } from './config.mjs';
import { takeBase, reviewState, latestReview, ownerLogin, defaultBranch, checksCut, prBody, describeContext, badRepo, repoAndPr } from './pr.mjs';

const short = (sha) => String(sha).slice(0, 7);
const hasRealChecks = (checks) => checks.some((c) => !isStampStatus(c));

// A review that could not finish is noted per head, so the timer tries a head at most maxAttempts times.
const errorFile = (cfg, repo, sha) => join(cfg.stateDir, 'errors', ...repo.split('/'), `${sha}.json`);
export function attemptsOf(cfg, repo, sha) {
  try { return JSON.parse(readFileSync(errorFile(cfg, repo, sha), 'utf8')).attempts ?? 0; } catch { return 0; }
}
function noteError(cfg, repo, sha, reason, now) {
  const file = errorFile(cfg, repo, sha);
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ attempts: attemptsOf(cfg, repo, sha) + 1, reason, time: now.toISOString() })}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Reviews one pull request's current head and posts bob/review. → 0 | 1 */
export async function reviewOne({ cfg, io, repo, n, allowNoChecks = false, print }) {
  let view;
  try { view = await readPr(io, repo, n); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
  if (view.state !== 'OPEN') { print(`Not reviewed: ${repo}#${n} is ${String(view.state).toLowerCase()}, not open.`); return 1; }
  const { head } = view;
  if (!HEX40.test(head ?? '')) { print(`Not reviewed: ${repo}#${n} names no head commit.`); return 1; }
  const noChecks = !hasRealChecks(view.checks);
  const g = checksGreen(view.checks, { allowNoChecks });
  if (!g.green) {
    print(`Not reviewed: ${g.why} on ${short(head)}.${noChecks ? ' For a repository with no checks at all, pass --allow-no-checks.' : ' Run again when the checks are green.'}`);
    return 1;
  }
  const cut = checksCut(view.checks);
  if (cut) { print(`Not reviewed: ${cut}.`); return 1; }
  let login;
  let prior;
  try { [login, prior] = await Promise.all([ownerLogin(io), latestReview(io, repo, head)]); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
  if (prior?.materialSeen) {
    print(`Not reviewed again: ${short(head)} already has a Material verdict. A verdict is final for a commit: fix the findings on the pull request and push a new one.`);
    return 1;
  }
  if (prior?.state === 'SUCCESS' && prior.by === login) { print(`0 Material — stamped ${short(head)} (already reviewed)`); return 0; }
  let body;
  try { body = await prBody(io, repo, n); } catch (e) { print(`Not reviewed: ${e.message}`); return 1; }
  const claims = join(cfg.stateDir, 'reviewing');
  mkdirSync(claims, { recursive: true, mode: 0o700 });
  const claimed = await withLock(claims, `${repo.replace('/', '__')}__${head}`, 2 * cfg.reviewer.timeoutMin * 60_000, async () => {
    const pr = { number: n, head, branch: view.branch, base: view.base, title: view.title, labels: view.labels };
    const res = await reviewPr({ cfg, io, repo, pr, contextOf: async () => describeContext(body), readOnlyNote: noChecks ? NO_CHECKS_NOTE : undefined });
    return settle({ cfg, io, repo, n, head, res, print });
  });
  if (!claimed.ran) { print(`Not reviewed: a review of ${repo}#${n} at ${short(head)} is already running.`); return 1; }
  return claimed.result;
}

async function settle({ cfg, io, repo, n, head, res, print }) {
  const now = io.now();
  if (res.outcome === 'pass') {
    const minor = res.notes.filter((f) => f.level === 'minor');
    const cosmetic = res.notes.filter((f) => f.level === 'cosmetic');
    writeStamp(cfg.stampDir, {
      repo, pr: n, sha: head, time: now.toISOString(), reviewerModel: cfg.reviewer.model, modelsUsed: res.modelsUsed, role: res.role, ask: res.ask,
      minor: minor.length, cosmetic: cosmetic.length,
    });
    if (!(await postStatus(io, repo, head, 'success', `0 Material on this commit (${res.role})`))) {
      print(`0 Material on ${short(head)}, but the bob/review status could not be posted, so merge-pr.mjs will refuse it. Run this again.`);
      return 1;
    }
    print(`0 Material — stamped ${short(head)}`);
    for (const f of [...minor, ...cosmetic]) print(`  ${f.level}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${f.says}`);
    if (res.ask?.length) print(`  The reviewer says this change is one Joe asks to approve first: ${res.ask.join(', ')}.`);
    if (res.ask === null) print('  The reviewer did not say whether this change is one Joe asks to approve first; treat it as one.');
    return 0;
  }
  if (res.outcome === 'blocked') {
    const text = findingsComment({ head, ...res, scoped: true });
    const c = await io.gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'], { input: text });
    const posted = await postStatus(io, repo, head, 'failure', failedDescription(res.material));
    print(text.trimEnd());
    if (c.code !== 0) print('(The findings could not be posted on the pull request.)');
    if (!posted) print('(The red bob/review status could not be posted.)');
    return 1;
  }
  if (res.outcome === 'moved') { print(`Not reviewed: ${repo}#${n} moved past ${short(head)} while it was fetched. Run again.`); return 1; }
  noteError(cfg, repo, head, res.reason, now);
  print(`The review of ${repo}#${n} at ${short(head)} could not finish: ${res.reason}`);
  return 1;
}

/** The timer mode: every open pull request with green checks and no bob/review result at its head. → 0 | 1 */
export async function reviewOpen({ cfg, io, repos, allowNoChecks = false, base = null, print }) {
  let worst = 0;
  let reviewed = 0;
  let login = null;
  for (const repo of repos) {
    let prs;
    let into;
    try { [prs, into] = await Promise.all([openPrs(io, repo), base ?? defaultBranch(io, repo)]); } catch (e) { print(e.message); worst = 1; continue; }
    for (const p of [...prs].sort((a, b) => a.number - b.number)) {
      if (p.draft || !HEX40.test(p.head ?? '') || p.base !== into) continue;
      // A red result is final for that head, and so is a green one the owner posted; a new push is a new head. A green
      // one someone else posted is not trusted, so that head is reviewed. A review that could not finish is tried again,
      // up to maxAttempts times.
      const st = reviewState(p.checks);
      if (st === 'FAILURE') continue;
      if (!checksGreen(p.checks, { allowNoChecks }).green) continue;
      if (st === 'SUCCESS') {
        try {
          login = login ?? await ownerLogin(io);
          const prior = await latestReview(io, repo, p.head);
          if (prior?.state !== 'SUCCESS' || prior.by === login) continue;
        } catch (e) { print(e.message); worst = 1; continue; }
      }
      if (attemptsOf(cfg, repo, p.head) >= cfg.reviewer.maxAttempts) continue;
      reviewed += 1;
      print(`${repo}#${p.number} at ${short(p.head)}:`);
      if (await reviewOne({ cfg, io, repo, n: p.number, allowNoChecks, print: (l) => print(`  ${l}`) })) worst = 1;
    }
  }
  print(`${reviewed} pull request(s) reviewed in ${repos.join(', ')}.`);
  return worst;
}

export function parseArgs(argv) {
  const allowNoChecks = argv.includes('--allow-no-checks');
  const usage = 'usage: review-pr.mjs <owner/repo> <pr-number> [--allow-no-checks]  |  review-pr.mjs --open <owner/repo>... [--allow-no-checks] [--base <branch>]';
  const b = takeBase(argv.filter((a) => a !== '--allow-no-checks'), usage);
  if (b.error) return b;
  const { rest, base } = b;
  if (rest[0] === '--open') {
    const repos = rest.slice(1);
    if (!repos.length) return { error: `--open needs at least one owner/repo\n${usage}` };
    const bad = repos.map((r) => badRepo(r, usage)).find(Boolean);
    if (bad) return { error: bad };
    return { mode: 'open', repos, allowNoChecks, ...(base ? { base } : {}) };
  }
  if (base) return { error: `--base is for --open\n${usage}` };
  const t = repoAndPr(rest, usage);
  return t.error ? t : { mode: 'one', ...t, allowNoChecks };
}

export async function main(argv = process.argv.slice(2), { cfg, io, print = (l) => console.log(l) } = {}) {
  const o = parseArgs(argv);
  if (o.error) { print(o.error); return 1; }
  try { cfg = cfg ?? nativeConfig(); } catch (e) { print(`review-pr: ${e.message}`); return 1; }
  ownerDir(cfg.stampDir);
  ownerDir(cfg.stateDir);
  io = io ?? realIo(cfg);
  return o.mode === 'open'
    ? reviewOpen({ cfg, io, repos: o.repos, allowNoChecks: o.allowNoChecks, base: o.base ?? null, print })
    : reviewOne({ cfg, io, repo: o.repo, n: o.n, allowNoChecks: o.allowNoChecks, print });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`review-pr: ${e.message}`); process.exitCode = 1; });
}
