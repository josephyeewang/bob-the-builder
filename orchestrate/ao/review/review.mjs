// The stamp reviewer (L1372, adoption plan §4 row 4), run as the owner. For each open pull request whose checks are
// green on its head and that has no stamp and no finished review at that head, it:
//   1. fetches exactly that head commit into a fresh temp folder (and the base branch beside it as refs/heads/main),
//      with none of the owner's git config, so no filter, hook or helper runs on the change's files;
//   2. makes M5's review package there (the diff, written outside the copy, with git's safe settings);
//   3. runs a fresh reviewer: `claude -p --restricted` with Read, Grep and Glob only, Bob's reviewer prompt, the copy as
//      its working folder; the change's own Claude settings are not loaded (--restricted), and no MCP server is;
//   4. reads the verdict with M9's own reading.
// When Claude can't review (claudeUnavailable: not installed, signed out, a usage limit, out of time), step 3 runs
// Codex instead (codexArgs: `codex exec`, read-only sandbox) with the same prompt, read the same way; the
// findings comment names it (native review-pr.mjs names it on its bob/review status too; settleReview's words here are
// left as they are, so its ruled alert pins hold). This AO path writes nothing to the findings file (findings-log.mjs):
// it carries no finding's id from round to round, so only the native reviewer records findings.
// 0 Material: the stamp is written (stamp.mjs) and GitHub gets a green "bob/review" status. Material: the findings go
// on the pull request as a comment (AO sends PR comments back to the worker, which fixes and pushes; the new head is
// reviewed again, which is the audit → fix → re-audit loop for Tier 1), the status goes red, and the owner is alerted.
// A pull request labelled with a Tier-1 label is audited (M5's auditor role) instead of reviewed.

import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { reviewPackage } from '../../modules/M5-review-audit/review-package.mjs';
import { changeReaders, quoteFound, QUOTE_NOTE } from '../../modules/M5-review-audit/findings.mjs';
import { stampReviewPrompt, readAnswer } from './prompt.mjs';
import { listStamps, writeStamp, HEX40 } from './stamp.mjs';
import { openPrs, readPr, checksGreen, postStatus } from '../gate/github.mjs';
import { alert } from '../gate/alert.mjs';
import { withLock } from '../gate/lock.mjs';
import { findCard } from '../blueprint/tick-row.mjs';
import { nodeFs } from '../front-door/config.mjs';
import { appendFindings, findingId, findingsFile, kindOf } from './findings-log.mjs';
import { findCredentials } from '../../modules/M12-sensors/mask.mjs';

export const REVIEW_TOOLS = 'Read,Grep,Glob';
const short = (sha) => sha.slice(0, 7);

export function claudeArgs(cfg, pkgDir) {
  return ['-p', '--model', cfg.reviewer.model, ...(cfg.reviewer.effort ? ['--effort', cfg.reviewer.effort] : []), '--output-format', 'json', '--restricted',
    '--tools', REVIEW_TOOLS, '--allowedTools', REVIEW_TOOLS, '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--no-session-persistence', '--add-dir', pkgDir];
}

/**
 * The second reviewer (roadmap row R-RG-3), used only when the Claude review can't run (claudeUnavailable): `codex exec`
 * in its read-only sandbox (it may read files and run read-only commands; it writes nothing and has no network), with
 * none of the owner's Codex config (so no MCP server or other tool is loaded), nothing kept after it, the same prompt
 * on stdin, and its last message written to `answerFile`, outside the copy, by Codex itself.
 */
export function codexArgs(copy, answerFile) {
  return ['exec', '--sandbox', 'read-only', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '--color', 'never', '--cd', copy, '--output-last-message', answerFile, '-'];
}

/** Why the Claude review can't run, in the words a status and comment carry. Any other failure is not a reason to fall back. */
export const CLAUDE_UNAVAILABLE = Object.freeze(['not installed', 'signed out', 'usage limit', 'timed out']);

/**
 * Whether the Claude reviewer's run ended because Claude can't review now → one of CLAUDE_UNAVAILABLE | null. Read
 * from io.mjs runCmd's own words for a program that could not start or ran out of time, and from Claude Code's answer
 * (its error result, or what it printed) for a login that is gone or a usage limit. A review Claude finished, or a
 * failure of any other kind (an answer that can't be read, say), is not one: it stays an error, with no fallback.
 */
export function claudeUnavailable(out) {
  const err = String(out?.stderr ?? '');
  if (out?.code === -1 && /^could not start /.test(err)) return 'not installed';
  if (out?.code === -1 && / did not end within /.test(err)) return 'timed out';
  let said = `${err}\n${String(out?.stdout ?? '')}`;
  let failed = out?.code !== 0;
  try {
    const r = JSON.parse(out?.stdout ?? '');
    if (r?.is_error) { failed = true; said = `${err}\n${String(r.result ?? '')}\n${String(r.subtype ?? '')}`; }
    else if (out?.code === 0) return null;
  } catch { /* not JSON: what it printed is read as it is */ }
  if (!failed) return null;
  if (/usage limit|limit reached|hit your (?:usage )?limit|rate[ _-]?limit|quota|credit balance is too low/i.test(said)) return 'usage limit';
  if (/not logged in|please (?:run )?\/?login|log in|invalid api key|authenticat|unauthori[sz]ed|oauth token|token (?:has )?expired|revoked/i.test(said)) return 'signed out';
  return null;
}

/** Who reviewed, as findingsComment, the status and the printed verdict say it. */
export const reviewerLabel = (reviewer) => (reviewer?.name === 'codex' ? `reviewer: Codex (Claude unavailable: ${reviewer.why})` : 'reviewer: Claude');

/** The words a review that stopped on a secret-like answer gives; nothing Codex wrote is posted or kept. */
export const CODEX_SECRET_REASON = 'the backup reviewer\'s answer looked like it contained a secret; nothing was posted';

/**
 * Whether the pull request's head is in the repository itself (not a fork), from readPr's headRepo. Unknown is not
 * the same repository: the Codex fallback runs only on what the repository's own writers pushed.
 */
export const sameRepoHead = (repo, pr) => typeof pr?.headRepo === 'string' && pr.headRepo.toLowerCase() === String(repo).toLowerCase();

/**
 * Where the answer holds something shaped like a credential (M12 mask.mjs findCredentials: known key shapes, a value
 * after a secret-sounding name, long high-entropy strings, and the exact values of this process's own secret-named
 * environment variables). → [{ line, kind }], never the value.
 */
export function secretSpots(text, env = process.env) {
  const s = String(text ?? '');
  return findCredentials(s, { env }).map(({ kind, at }) => ({ line: s.slice(0, at).split('\n').length, kind }));
}

/**
 * Runs the second reviewer. → { ok: true, text } | { ok: false, reason }. An io with no codex (a test's, say) is the
 * same as Codex not installed. The boundary, in layers (Codex can read files outside the copy, unlike the Claude
 * reviewer's Read/Grep/Glob): it runs only for a head in the repository itself (sameRepoHead); io.mjs starts it with a
 * minimal environment (codexEnv), so no secret-named variable reaches it; and its whole answer is scanned (secretSpots)
 * before any of it is read: on a hit nothing it wrote is posted, kept or recorded, and the review could not finish.
 * Its time is what is left of 1.75 × the reviewer's limit, so Claude's timeout plus Codex stays inside the per-head
 * claim (2 × the limit) and an overlapping pass never takes the head over.
 */
async function codexReview({ cfg, io, repo, pr, copy, root, prompt, startedAt }) {
  if (typeof io.codex !== 'function') return { ok: false, reason: 'Codex is not installed' };
  if (!sameRepoHead(repo, pr)) return { ok: false, reason: `the backup reviewer runs only on a pull request whose head is in ${repo} itself, and this one's head is ${pr?.headRepo ? `in ${pr.headRepo}` : 'in a repository that could not be told'}` };
  const left = 1.75 * cfg.reviewer.timeoutMin * 60_000 - (io.now().getTime() - startedAt);
  if (left < 60_000) return { ok: false, reason: 'no time was left for it within the review\'s time limit' };
  const answerFile = join(root, 'codex-answer.txt');
  const out = await io.codex(codexArgs(copy, answerFile), { cwd: copy, input: prompt, timeoutMs: Math.min(cfg.reviewer.timeoutMin * 60_000, left) });
  if (out.code === -1 && /^could not start /.test(String(out.stderr))) return { ok: false, reason: 'Codex is not installed' };
  if (out.code !== 0) {
    // What Codex printed stays on this Mac: the reason can reach an alert, so it carries only the exit code.
    io.log(`Codex stopped (${out.code}): ${String(out.stderr).trim().slice(-400)}`);
    return { ok: false, reason: `Codex stopped (${out.code}); what it printed is in this run's log` };
  }
  let text;
  try { text = readFileSync(answerFile, 'utf8'); } catch { text = String(out.stdout ?? ''); }
  if (!text.trim()) return { ok: false, reason: 'Codex gave no answer' };
  const spots = secretSpots(text);
  if (spots.length) {
    io.log(`the Codex answer was not used: something shaped like a secret at ${spots.slice(0, 10).map((x) => `line ${x.line} (${x.kind})`).join(', ')}`);
    return { ok: false, secret: true, reason: `${CODEX_SECRET_REASON} (at ${spots.slice(0, 10).map((x) => `line ${x.line}, ${x.kind}`).join('; ')})` };
  }
  return { ok: true, text };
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
export const failedDescription = (material, reviewer = null) => `${material} Material finding(s); see the comment${reviewer?.name === 'codex' ? ` (${reviewerLabel(reviewer)})` : ''}`;
// native/review/after-merge-check.mjs keeps a copy (it is copied alone into product repositories); its test holds them equal.
export const MATERIAL_FAILURE = /^\d+ Material finding\(s\); see the comment(?: \(reviewer: Codex \(Claude unavailable: [a-z ]{1,40}\)\))?$/;

/**
 * One review of one pull request at one head. → { outcome: 'pass'|'blocked'|'moved'|'error', ... }
 * `contextOf({ cfg, repo, pr, pkg })` → { scoped, text }: what the reviewer is told the change is for. The /idea card by
 * default; the native reviewer (orchestrate/native/review) passes the pull request's own description instead. `readOnlyNote`
 * is prompt.mjs's word on what already ran (READ_ONLY_NOTE unless the caller says otherwise). Every finding gets its
 * id here (findings-log.mjs findingId), whatever the reviewer wrote in `id`; native/review/pr.mjs restated puts the
 * earlier finding's id back on a "not resolved" restatement. Findings are recorded in the findings file only by the
 * native reviewer (review-pr.mjs settle), which carries ids from round to round; the AO path here records none.
 */
export async function reviewPr({ cfg, io, repo, pr, contextOf = cardContext, readOnlyNote }) {
  const { number: n, head, base, title, labels } = pr;
  if (!HEX40.test(head ?? '')) return { outcome: 'error', reason: 'the head is not a 40-hex commit' };
  const role = roleOf(cfg, labels);
  const startedAt = io.now().getTime();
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
    // Claude can't review now (not installed, signed out, a usage limit, out of time): the same prompt goes to Codex,
    // read-only, and its answer is read the same way. Codex unavailable too: the review could not finish; nothing passes.
    const gone = claudeUnavailable(out);
    let text;
    let modelsUsed;
    let reviewer = { name: 'claude' };
    if (gone) {
      const cx = await codexReview({ cfg, io, repo, pr, copy, root, prompt, startedAt });
      if (cx.secret) return { outcome: 'error', reason: `the Claude reviewer is unavailable (${gone}); ${cx.reason}` };
      if (!cx.ok) return { outcome: 'error', reason: `the Claude reviewer is unavailable (${gone}) and the Codex fallback could not run: ${cx.reason}` };
      text = cx.text;
      modelsUsed = ['codex'];
      reviewer = { name: 'codex', why: gone };
    } else {
      if (out.code !== 0) return { outcome: 'error', reason: `the reviewer stopped (${out.code}): ${String(out.stderr).trim().slice(0, 200)}` };
      let result;
      try { result = JSON.parse(out.stdout); } catch { return { outcome: 'error', reason: 'the reviewer\'s output is not JSON' }; }
      if (result?.is_error || typeof result?.result !== 'string') return { outcome: 'error', reason: 'the reviewer ended in an error' };
      text = result.result;
      modelsUsed = Object.keys(result.modelUsage ?? {});
    }
    const ans = readAnswer(text, { role, pr: n, head, askTypes: cfg.askTypes });
    // Codex's whole answer goes to a local log (mode 600) and nowhere else; what is posted is built from fixed words.
    let localLog = null;
    if (reviewer.name === 'codex') {
      const file = codexLogFile(cfg, repo, n, head);
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(file, `# Codex review of ${repo}#${n} at ${head}\n\n(${reviewerLabel(reviewer)})\n\n${text}\n`, { mode: 0o600 });
        localLog = shownPath(file);
      } catch (e) { io.log(`warning: the Codex review log could not be written to ${file} (${e.code ?? e.message})`); }
      if (!ans.ok) {
        io.log(`the Codex answer could not be read: ${ans.reason}`);
        return { outcome: 'error', reason: `the Codex fallback's answer could not be read (details in the local review log: ${localLog ?? 'not written'})` };
      }
    }
    if (!ans.ok) return { outcome: 'error', reason: ans.reason };
    // A label for the reader only (M5's finding-checker): a quote that can't be found is flagged, never dropped.
    let notes = ans.notes;
    try {
      const { readFile, readBase } = await changeReaders({ gitDir: join(copy, '.git'), head });
      const squashed = new Map();
      notes = [];
      for (const f of ans.notes) notes.push((await quoteFound(f, readFile, readBase, squashed)) ? f : { ...f, quote_found: false });
    } catch { /* unlabelled: the finding stands as written */ }
    // base: the merge base the review package's diff started from (what the reviewer actually read).
    notes = notes.map((f) => ({ ...f, id: findingId(f, { repo, pr: n }) }));
    return { outcome: ans.passed ? 'pass' : 'blocked', role, material: ans.material, notes, ask: ans.ask, modelsUsed, scoped: scope.scoped, base: pkg.base, reviewer, changed: pkg.files.map((f) => f.path), localLog };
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


/**
 * The findings comment of a review Codex gave (R-RG-3). Codex's own words never leave this Mac, and what does is
 * narrowed to fixed words: the counts, each finding's level, its kind from the fixed list (findings-log.mjs kindOf),
 * its FILE when the change itself touches it (never a line number: a number is a free channel), at most
 * CODEX_ITEMS_SHOWN items, the reviewer label and where the local log is. A determined injection could still signal tens
 * of bytes per review through which kinds and files it lists and how many; it can't send a file's contents in bulk. pr.mjs earlierFindings never reads
 * this comment back (CODEX_COMMENT): the next review's earlier findings come from this Mac's mark.
 */
/** How a Codex review's findings comment is told from any other (native/review/pr.mjs earlierFindings skips it). */
export const CODEX_COMMENT = /^_reviewer: Codex \(Claude unavailable: [a-z ]{1,40}\)\. Codex's own words stay on this Mac/m;
/** The most Codex findings one comment lists; the rest are counted and left to the local log. */
export const CODEX_ITEMS_SHOWN = 20;

function codexFindingsComment({ head, role, material, notes, scoped, reviewer, changed = [], localLog = null }) {
  const count = (level) => notes.filter((f) => f.level === level).length;
  const lines = [`**Bob ${role === 'auditor' ? 'audit' : 'review'}: ${material} Material finding(s) on \`${short(head)}\`.** This pull request does not merge until a new commit is reviewed with 0 Material. Fix what is below and push.`, ''];
  lines.push(`_${reviewerLabel(reviewer)}. Codex's own words stay on this Mac: only each finding's level, kind and file in the change are shown. Details are in the local review log: ${localLog ?? '(it could not be written)'}._`, '');
  if (!scoped) lines.push('_Which /idea card this pull request builds could not be told (its branch is not idea/<idea>/<card>), so any roadmap row or card it names was matched by card id alone, which repeats across ideas._', '');
  lines.push(`Findings: ${count('material')} Material, ${count('minor')} minor, ${count('cosmetic')} cosmetic.`, '');
  notes.slice(0, CODEX_ITEMS_SHOWN).forEach((f, i) => {
    const onChange = Boolean(f.file) && changed.includes(f.file);
    lines.push(`${i + 1}. **${f.level}**${onChange ? ` \`${f.file}\`` : ''}: kind ${kindOf(f)}${onChange ? '' : ' (location withheld)'}`);
  });
  if (notes.length > CODEX_ITEMS_SHOWN) lines.push(`… and ${notes.length - CODEX_ITEMS_SHOWN} more, in the local log.`);
  return `${lines.join('\n')}\n`;
}

/** The hidden mark that carries a finding's id in a findings comment, so a review on another Mac reads it back. */
export const findingMark = (id) => `<!-- finding:${id} -->`;
export const FINDING_MARK = /^<!-- finding:([0-9a-f]{12}) -->\s*/;

/** The local review log of a Codex review (mode 600, under ~/.bob/review/codex/): its whole answer, for the owner only. */
export const codexLogFile = (cfg, repo, n, head) => join(dirname(cfg.findingsFile ?? findingsFile(homedir())), 'codex', ...repo.split('/'), `${n}-${short(head)}.md`);
/** A path as a comment shows it: the home folder as ~, so the account name is not posted. */
export const shownPath = (p, home = homedir()) => (p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);

export function findingsComment({ head, role, material, notes, scoped = true, reviewer = null, changed = [], localLog = null }) {
  if (reviewer?.name === 'codex') return codexFindingsComment({ head, role, material, notes, scoped, reviewer, changed, localLog });
  const head7 = short(head);
  const lines = [`**Bob ${role === 'auditor' ? 'audit' : 'review'}: ${material} Material finding(s) on \`${head7}\`.** This pull request does not merge until a new commit is reviewed with 0 Material. Fix what is below and push.`, ''];
  if (!scoped) lines.push('_Which /idea card this pull request builds could not be told (its branch is not idea/<idea>/<card>), so any roadmap row or card named below was matched by card id alone, which repeats across ideas._', '');
  if (!notes.length) lines.push('The review did not pass but listed no finding; it will run again on the next commit.');
  notes.forEach((f, i) => {
    const at = f.file ? ` \`${f.file}${f.line ? `:${f.line}` : ''}\`` : '';
    lines.push(`${i + 1}. **${f.level}**${at}: ${/^[0-9a-f]{12}$/.test(String(f.id ?? '')) ? `${findingMark(f.id)} ` : ''}${f.says}`);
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

/**
 * Adds a finished review's findings to the findings file (findings-log.mjs), one line each, with the kind the reviewer
 * named. → null, or a warning: a write that fails never fails the review.
 */
export function recordFindings({ cfg, repo, n, head, now, res }) {
  if (!cfg.findingsFile) return null;
  return appendFindings(cfg.findingsFile, { repo, pr: n, sha: head, date: typeof now === 'string' ? now : now.toISOString(), notes: res.notes, reviewer: res.reviewer?.name ?? 'claude' });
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

/** Why taking over a commit's own claim is a failed try of that commit: what its note says (`why`: lock.mjs takeLock's onTakeover). */
export const leftClaimReason = (why) => (why === 'dead' ? 'an earlier review of this commit died without finishing' : 'an earlier review of this commit left its claim and never finished');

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
    let leftBy = null;
    const r = await withLock(claims, `${rc.repo.replace('/', '__')}__${pr.head}`, 2 * cfg.reviewer.timeoutMin * 60_000, async () => {
      // Read again under the claim: an overlapping pass may have just finished this head.
      const settled = () => listStamps(cfg.stampDir, rc.repo).stamps.some((s) => s.sha === pr.head) || done(cfg, readReviewed(cfg, rc.repo, pr.head));
      if (settled()) return null;
      // Taking over this head's claim is one failed try of the head, as in the native reviewer (review-pr.mjs): its
      // last review never finished and left no note of its own, so a head whose review keeps dying stops after
      // maxAttempts like any other failure, and the owner is told once.
      if (leftBy) {
        said.push(await settleReview({ cfg, io, repo: rc.repo, pr, res: { outcome: 'error', reason: leftClaimReason(leftBy) } }));
        if (settled()) return null;
      }
      const res = await reviewPr({ cfg, io, repo: rc.repo, pr });
      said.push(await settleReview({ cfg, io, repo: rc.repo, pr, res }));
      return res.outcome;
    }, Date.now(), { onTakeover: (why) => { leftBy = why; } });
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
        const pr = { number: p.number, head: view.head, branch: view.branch, base: view.base, title: view.title, labels: view.labels, headRepo: view.headRepo };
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
