// The stamp reviewer (L1372, adoption plan §4 row 4), run as the owner. For each open pull request whose checks are
// green on its head and that has no stamp and no finished review at that head, it:
//   1. fetches exactly that head commit into a fresh temp folder (and the base branch beside it as refs/heads/main),
//      with none of the owner's git config, so no filter, hook or helper runs on the change's files;
//   2. makes M5's review package there (the diff, written outside the copy, with git's safe settings);
//   3. runs a fresh reviewer: `claude -p --restricted` with Read, Grep and Glob only, Bob's reviewer prompt, the copy as
//      its working folder; the change's own Claude settings are not loaded (--restricted), and no MCP server is;
//   4. reads the verdict with M9's own reading.
// 0 Material: the stamp is written (stamp.mjs) and GitHub gets a green "bob/review" status. Material: the findings go
// on the pull request as a comment (AO sends PR comments back to the worker, which fixes and pushes; the new head is
// reviewed again, which is the audit → fix → re-audit loop for Tier 1), the status goes red, and the owner is alerted.
// A pull request labelled with a Tier-1 label is audited (M5's auditor role) instead of reviewed.

import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPackage } from '../../modules/M5-review-audit/review-package.mjs';
import { changeReaders, quoteFound, QUOTE_NOTE } from '../../modules/M5-review-audit/findings.mjs';
import { stampReviewPrompt, readAnswer } from './prompt.mjs';
import { listStamps, writeStamp, HEX40 } from './stamp.mjs';
import { openPrs, readPr, checksGreen, postStatus } from '../gate/github.mjs';
import { alert } from '../gate/alert.mjs';
import { withLock } from '../gate/lock.mjs';
import { findCard } from '../blueprint/tick-row.mjs';
import { nodeFs } from '../front-door/config.mjs';

export const REVIEW_TOOLS = 'Read,Grep,Glob';
const short = (sha) => sha.slice(0, 7);

export function claudeArgs(cfg, pkgDir) {
  return ['-p', '--model', cfg.reviewer.model, ...(cfg.reviewer.effort ? ['--effort', cfg.reviewer.effort] : []), '--output-format', 'json', '--restricted',
    '--tools', REVIEW_TOOLS, '--allowedTools', REVIEW_TOOLS, '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--no-session-persistence', '--add-dir', pkgDir];
}

/**
 * Which /idea card the pull request builds, for the reviewer. Card ids repeat across ideas (two ideas can both have
 * C-10), so the card is found by the branch, idea/<idea>/<card>, or the card files' pull request numbers (tick-row.mjs
 * findCard), never by a card id alone. → { scoped: true, idea, card, row, text } | { scoped: false, text }
 */
export async function cardContext({ cfg, repo, pr, fs = nodeFs }) {
  let f = null;
  try { if (cfg.frontDoor?.stateDir) f = await findCard({ repo, number: pr.number, stateDir: cfg.frontDoor.stateDir, fs, ao: null, branch: pr.branch || null }); } catch { f = null; }
  if (!f?.state) {
    return { scoped: false, text: `Which /idea card this pull request builds could not be told: its branch ${JSON.stringify(pr.branch ?? '')} is not idea/<idea>/<card>, and no card file lists pull request ${pr.number}. Card ids repeat across ideas (C-10 of one idea is not C-10 of another), so if you match this change to a roadmap row or another card by a card id, say in that finding that the match is a guess, and do not block on a row or card that may belong to another idea.` };
  }
  const { state, card } = f;
  const row = card.doc.row ?? null;
  const deps = (card.doc.depends_on ?? []).map((d) => {
    const c = state.cards[d]?.doc;
    const now = !c ? 'not in this idea\'s card file' : c.state === 'merged' ? `merged (pull request ${c.merged?.number ?? '?'})` : c.state === 'started' ? 'started, not merged yet' : 'not started';
    return `${d} of the same idea (row ${c?.row ?? 'unknown'}): ${now}`;
  });
  const from = f.how === 'branch' ? `its branch ${JSON.stringify(pr.branch)}` : `the card file, which lists pull request ${pr.number}`;
  const text = [
    `This pull request builds card ${card.id} of the idea ${JSON.stringify(state.idea)} (known from ${from}). Its roadmap row is ${row ?? '(none recorded)'}${row ? ` (docs/blueprint/rows/${row}.yaml)` : ''}.`,
    `Card ids repeat across ideas: ${card.id} of another idea is a different card with a different row. Judge this change only against this idea's row and cards, never a row or card of another idea with the same card id.`,
    deps.length ? `It depends on these cards; their state now, from the card file: ${deps.join('; ')}.` : 'It depends on no other card.',
  ].join(' ');
  return { scoped: true, idea: state.idea, card: card.id, row, text };
}

const roleOf = (cfg, labels) => (labels.some((l) => cfg.reviewer.tier1Labels.includes(l)) ? 'auditor' : 'reviewer');
const shq = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

/**
 * The bob/review failure status's words, and the pattern that tells a Material verdict from any other failure.
 * settleReview spells the same words out, so its alert pins stay as ruled; review-pr.test's M1 test checks they match.
 */
export const failedDescription = (material) => `${material} Material finding(s); see the comment`;
export const MATERIAL_FAILURE = /^\d+ Material finding\(s\); see the comment$/;

/**
 * One review of one pull request at one head. → { outcome: 'pass'|'blocked'|'moved'|'error', ... }
 * `contextOf({ cfg, repo, pr, pkg })` → { scoped, text }: what the reviewer is told the change is for. The /idea card by
 * default; the native reviewer (orchestrate/native/review) passes the pull request's own description instead. `readOnlyNote`
 * is prompt.mjs's word on what already ran (READ_ONLY_NOTE unless the caller says otherwise).
 */
export async function reviewPr({ cfg, io, repo, pr, contextOf = cardContext, readOnlyNote }) {
  const { number: n, head, base, title, labels } = pr;
  if (!HEX40.test(head ?? '')) return { outcome: 'error', reason: 'the head is not a 40-hex commit' };
  const role = roleOf(cfg, labels);
  const root = mkdtempSync(join(io.tmpdir(), 'ao-review-'));
  try {
    const copy = join(root, 'copy');
    const pkgDir = join(root, 'package');
    const url = cfg.gitUrl.replace('{repo}', repo);
    const signIn = url.startsWith('https://github.com/') ? ['-c', 'credential.helper=', '-c', `credential.helper=!${shq(cfg.ghPath)} auth git-credential`] : [];
    const step = async (args, what) => {
      const r = await io.git(args);
      if (r.code !== 0) throw new Error(`${what} failed: ${String(r.stderr).trim().slice(0, 300)}`);
      return String(r.stdout);
    };
    await step(['init', '-q', '-b', 'ao-review-copy', copy], 'git init');
    await step(['-C', copy, ...signIn, 'fetch', '--no-tags', '--quiet', url, `+refs/pull/${n}/head:refs/ao/pr`, `+refs/heads/${base}:refs/heads/main`], 'fetching the pull request');
    if ((await step(['-C', copy, 'rev-parse', 'refs/ao/pr'], 'reading the fetched head')).trim() !== head) return { outcome: 'moved' };
    await step(['-C', copy, '-c', 'core.hooksPath=/dev/null', 'checkout', '-q', '--detach', head], 'checking out the head');
    const pkg = await reviewPackage({ copy, head, dir: pkgDir });
    if (!pkg.ok) return { outcome: 'error', reason: `no review package: ${pkg.reason}` };
    const scope = await contextOf({ cfg, repo, pr, pkg });
    const prompt = stampReviewPrompt({ role, repo, pr: n, head, title, pkg, askTypes: cfg.askTypes, cardText: scope.text, tier1Labels: cfg.reviewer.tier1Labels, ...(readOnlyNote ? { readOnlyNote } : {}) });
    const out = await io.claude(claudeArgs(cfg, pkgDir), { cwd: copy, input: prompt, timeoutMs: cfg.reviewer.timeoutMin * 60_000 });
    if (out.code !== 0) return { outcome: 'error', reason: `the reviewer stopped (${out.code}): ${String(out.stderr).trim().slice(0, 200)}` };
    let result;
    try { result = JSON.parse(out.stdout); } catch { return { outcome: 'error', reason: 'the reviewer\'s output is not JSON' }; }
    if (result?.is_error || typeof result?.result !== 'string') return { outcome: 'error', reason: 'the reviewer ended in an error' };
    const ans = readAnswer(result.result, { role, pr: n, head, askTypes: cfg.askTypes });
    if (!ans.ok) return { outcome: 'error', reason: ans.reason };
    const modelsUsed = Object.keys(result.modelUsage ?? {});
    // A label for the reader only (M5's finding-checker): a quote that can't be found is flagged, never dropped.
    let notes = ans.notes;
    try {
      const { readFile, readBase } = await changeReaders({ gitDir: join(copy, '.git'), head });
      const squashed = new Map();
      notes = [];
      for (const f of ans.notes) notes.push((await quoteFound(f, readFile, readBase, squashed)) ? f : { ...f, quote_found: false });
    } catch { /* unlabelled: the finding stands as written */ }
    // base: the merge base the review package's diff started from (what the reviewer actually read).
    return { outcome: ans.passed ? 'pass' : 'blocked', role, material: ans.material, notes, ask: ans.ask, modelsUsed, scoped: scope.scoped, base: pkg.base };
  } catch (e) {
    return { outcome: 'error', reason: e.message };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Every comment Bob's own tools post on a pull request or issue, as it can be told from its text. They post under the
 * owner's GitHub name, so anything counting the owner's own comments (native/measures/touches.mjs) leaves these out. One
 * list: a tool that starts posting a new kind of comment adds its marker here (or a hidden <!-- bob:<name> --> line).
 */
export const BOB_COMMENT_MARKERS = Object.freeze([
  { by: 'review or audit findings (findingsComment, here)', test: /^\s*\*\*Bob (?:review|audit): / },
  { by: 'the owner approval record (native/review/merge-pr.mjs approvalComment)', test: /^\s*\*\*Owner approval recorded for an ask-first change\*\*/ },
  { by: 'a gate alert (ao/gate/alert.mjs)', test: /<sub>key: [^\n]* sent at most once a day per key<\/sub>\s*$/ },
  { by: 'an outside-check notice (modules/M13-ledger/outside-check/notify.mjs)', test: /^\s*(?:Still failing since |Cleared: the check passes again\.)/ },
  { by: 'any Bob tool comment with a hidden marker', test: /<!-- bob:[a-z0-9-]+ -->/ },
]);
/** Whether a comment's text is one Bob's tools posted. */
export const isBobComment = (body) => BOB_COMMENT_MARKERS.some((m) => m.test.test(String(body ?? '')));

export function findingsComment({ head, role, material, notes, scoped = true }) {
  const head7 = short(head);
  const lines = [`**Bob ${role === 'auditor' ? 'audit' : 'review'}: ${material} Material finding(s) on \`${head7}\`.** This pull request does not merge until a new commit is reviewed with 0 Material. Fix what is below and push.`, ''];
  if (!scoped) lines.push('_Which /idea card this pull request builds could not be told (its branch is not idea/<idea>/<card>), so any roadmap row or card named below was matched by card id alone, which repeats across ideas._', '');
  if (!notes.length) lines.push('The review did not pass but listed no finding; it will run again on the next commit.');
  notes.forEach((f, i) => {
    const at = f.file ? ` \`${f.file}${f.line ? `:${f.line}` : ''}\`` : '';
    lines.push(`${i + 1}. **${f.level}**${at}: ${f.says}`);
    if (f.quote) for (const q of String(f.quote).split('\n').slice(0, 8)) lines.push(`   > ${q}`);
    if (f.quote_found === false) lines.push(`   _(${QUOTE_NOTE})_`);
  });
  return `${lines.join('\n')}\n`;
}

// What was reviewed at which head, so a head is reviewed once (an error is tried again, up to maxAttempts).
const reviewedFile = (cfg, repo, sha) => join(cfg.stateDir, 'reviewed', ...repo.split('/'), `${sha}.json`);
export function readReviewed(cfg, repo, sha) {
  try { return JSON.parse(readFileSync(reviewedFile(cfg, repo, sha), 'utf8')); } catch { return null; }
}
function writeReviewed(cfg, repo, sha, rec) {
  const file = reviewedFile(cfg, repo, sha);
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Act on one review's outcome. → what was done, for the log. */
export async function settleReview({ cfg, io, repo, pr, res }) {
  const { number: n, head } = pr;
  const now = io.now().toISOString();
  const link = `https://github.com/${repo}/pull/${n}`;
  if (res.outcome === 'pass') {
    writeStamp(cfg.stampDir, {
      repo, pr: n, sha: head, time: now, reviewerModel: cfg.reviewer.model, modelsUsed: res.modelsUsed, role: res.role, ask: res.ask,
      minor: res.notes.filter((f) => f.level === 'minor').length, cosmetic: res.notes.filter((f) => f.level === 'cosmetic').length,
    });
    writeReviewed(cfg, repo, head, { pr: n, result: 'stamped', time: now });
    await postStatus(io, repo, head, 'success', `0 Material on this commit (${res.role})`);
    return `stamped ${repo}#${n} at ${short(head)}`;
  }
  if (res.outcome === 'blocked') {
    writeReviewed(cfg, repo, head, { pr: n, result: 'material', material: res.material, time: now });
    const c = await io.gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'], { input: findingsComment({ head, ...res }) });
    await postStatus(io, repo, head, 'failure', `${res.material} Material finding(s); see the comment`);
    await alert(`The review of ${repo}#${n} at ${short(head)} found ${res.material} Material problem(s)${c.code === 0 ? '; the findings are on the pull request for the worker' : ', and the comment with them could not be posted'}: ${link}`, `material ${repo}#${n} ${short(head)}`, { cfg, io });
    return `blocked ${repo}#${n} at ${short(head)}: ${res.material} Material`;
  }
  if (res.outcome === 'moved') return `${repo}#${n} moved past ${short(head)} while fetching; next pass`;
  const prev = readReviewed(cfg, repo, head);
  const attempts = (prev?.result === 'error' ? prev.attempts : 0) + 1;
  writeReviewed(cfg, repo, head, { pr: n, result: 'error', attempts, reason: res.reason, time: now });
  if (attempts >= cfg.reviewer.maxAttempts) {
    await alert(`The review of ${repo}#${n} at ${short(head)} could not finish after ${attempts} tries (last: ${res.reason}). It will not merge until it is reviewed: ${link}`, `review-stuck ${repo}#${n} ${short(head)}`, { cfg, io });
  }
  return `review of ${repo}#${n} at ${short(head)} failed (try ${attempts}): ${res.reason}`;
}

export const RESCAN_MS = 15_000;
const done = (cfg, prev) => prev && (prev.result !== 'error' || prev.attempts >= cfg.reviewer.maxAttempts);

/**
 * One pass over every configured repository. Reviews run side by side, up to cfg.reviewer.concurrency at once, oldest
 * pull request first (gh lists newest first); each time one ends, and every RESCAN_MS, the pass looks again for newly
 * eligible pull requests, and it ends when nothing is running and nothing is left. Each head is claimed while it is
 * reviewed (a folder under <stateDir>/reviewing, gate/lock.mjs), so two passes that overlap never review the same head
 * twice. `onStamp()` runs after each stamp is written (run.mjs starts the merge gate's job then). → the log lines.
 */
export async function reviewPass({ cfg, io, onStamp = null }) {
  const said = [];
  const tried = new Set();
  const running = new Set();
  const claims = join(cfg.stateDir, 'reviewing');
  mkdirSync(claims, { recursive: true, mode: 0o700 });
  const reviewOne = async (rc, pr) => {
    const r = await withLock(claims, `${rc.repo.replace('/', '__')}__${pr.head}`, 2 * cfg.reviewer.timeoutMin * 60_000, async () => {
      // Read again under the claim: an overlapping pass may have just finished this head.
      if (listStamps(cfg.stampDir, rc.repo).stamps.some((s) => s.sha === pr.head) || done(cfg, readReviewed(cfg, rc.repo, pr.head))) return null;
      const res = await reviewPr({ cfg, io, repo: rc.repo, pr });
      said.push(await settleReview({ cfg, io, repo: rc.repo, pr, res }));
      return res.outcome;
    });
    if (r.ran && r.result === 'pass' && onStamp) {
      try { await onStamp(); } catch (e) { said.push(`after the stamp of ${rc.repo}#${pr.number}: ${e.message}`); }
    }
  };
  const fill = async () => {
    for (const rc of cfg.repos) {
      if (running.size >= cfg.reviewer.concurrency) return;
      let prs;
      try { prs = await openPrs(io, rc.repo); } catch (e) { said.push(e.message); continue; }
      const stamped = new Set(listStamps(cfg.stampDir, rc.repo).stamps.map((s) => s.sha));
      for (const p of [...prs].sort((a, b) => a.number - b.number)) {
        if (running.size >= cfg.reviewer.concurrency) return;
        const key = `${rc.repo}@${p.head}`;
        if (tried.has(key) || p.draft || p.base !== rc.base || stamped.has(p.head) || done(cfg, readReviewed(cfg, rc.repo, p.head))) continue;
        // The list's own checks first, so a pull request still waiting on its checks costs no extra GitHub call.
        if (!checksGreen(p.checks, { allowNoChecks: rc.allowNoChecks }).green) continue;
        let view;
        try { view = await readPr(io, rc.repo, p.number); } catch (e) { said.push(e.message); continue; }
        if (view.head !== p.head || view.state !== 'OPEN' || view.draft) continue;
        if (!checksGreen(view.checks, { allowNoChecks: rc.allowNoChecks }).green) continue;
        tried.add(key);
        const pr = { number: p.number, head: view.head, branch: view.branch, base: view.base, title: view.title, labels: view.labels };
        const job = reviewOne(rc, pr).catch((e) => { said.push(`review of ${rc.repo}#${p.number}: ${e.message}`); }).finally(() => running.delete(job));
        running.add(job);
      }
    }
  };
  await fill();
  while (running.size) {
    let timer;
    await Promise.race([...running, new Promise((ok) => { timer = setTimeout(ok, RESCAN_MS); })]);
    clearTimeout(timer);
    await fill();
  }
  return said;
}
