#!/usr/bin/env node
// The main tab's merge, refusing an unreviewed head (design §0.1: helpers open pull requests, the main tab merges).
// It merges only a pull request into the default branch (or --base) whose checks are all green on the current head
// (the AO gate's own checksGreen, refusing a list gh may have cut at 100) AND whose head's newest bob/review status is a
// success posted by the owner's own login (`gh api user`), in a review's own words ("0 Material on this commit (…)"),
// with no Material verdict ever posted on that head, from the auditor when the pull request carries a Tier 1 label
// now (a label added after a reviewer's pass asks for an audit first), and given on the diff that would merge now: the
// pass names the base branch and merge base it was given on, so a stacked pull request passed on feat-a..feat-b and
// then retargeted to main (which would merge all of feat-a) is refused, as is one whose base was rewritten. The merge
// names that head (`gh pr merge --squash --match-head-commit <sha>`), so a commit pushed after the reading is refused by
// GitHub too. A head whose commit message carries a CI skip marker is refused (GitHub ran no workflow on it, so its
// checks can look green with none of the tests run), and so is a title carrying one. A marker is not the only way no
// workflow starts (a push made with a workflow's GITHUB_TOKEN, or a fork's pull request awaiting approval, starts none
// either), so when a workflow surely runs for the pull request (workflows.mjs), GitHub must list a successful run of
// that workflow file on the head, for the event that runs it. A findings comment the owner's login posted on the head is a Material verdict,
// even if its red status never posted, whether on this pull request or on another from the same branch (pr.mjs
// changeComments, the set review-pr reads). Right before the merge the pull request is read again and the whole decision
// made again on that reading: a base branch, labels or head changed since the first reading stop it, as does anything
// that no longer passes (a Material verdict posted meanwhile, a check gone red, a base rewritten under the pass). The
// very last call before the merge reads it once more, and any change since that decision stops it. The squash
// commit's subject and body are named ("<title> (#n)" and "Reviewed at <sha12> (bob/review)."), so no commit message
// of the branch, with a marker or not, is carried into main. Otherwise it prints why and merges nothing.
//
// Ask-first changes wait for the owner's yes (Rule 34, D-045). The pass review-pr posts records the kinds of change the
// owner asks to approve first that the reviewer named (public pages, production data or settings, deletes, messages to
// people, a first customer launch). The change is ask-first when the pass on the head names any, does not say, or
// predates that record, or when, read through the one shared definition the AO gate uses too (ao/review/ask-reasons.mjs
// askReasons over config.mjs DEFAULT_ASK_TYPES), it carries one of those kinds' labels, touches one of their paths (a
// migration, the hosting settings file) or removes a file, or when the risk script (risk.mjs, R-RG-1) finds a kind in the
// changed files and their diffs (a rules or instructions file, a message sender, a new public page, a flag switched on,
// a database or hosting change); that one list of changed files is read once for both, and unread counts as ask-first.
// Then the merge is refused unless --owner-approved carries the owner's own words from the chat, verbatim. Given them, it posts a comment on the pull request recording the words, the date and the head
// it merges (a comment that fails to post stops the merge), and names the approval in the squash commit's body.
//
//   node orchestrate/native/review/merge-pr.mjs <owner/repo> <pr-number> [--allow-no-checks] [--base <branch>]
//        [--owner-approved "<the owner's words, verbatim>"]
//   Exit: 0 merged · 1 not merged
//
// After the merge it ticks the pull request's roadmap row (Rule 34): the description names it on a line of its own,
// `Row: R-…` (add-row-native.mjs made the row on "go"). The row is marked done on a fresh copy of the branch the merge
// landed on, with a receipt naming the pull request and the merge commit, the Blueprint page rebuilt and its checks
// run (rows.mjs markRowDone, as tick-row-native.mjs does by hand), and pushed there as you in one follow-up commit
// that changes only docs/blueprint/ (ao/blueprint/land-roadmap.mjs; after-merge-check.yml lets such a commit through as
// TICK_PATHS). A pull request that names no row, or more than one, still merges, and a one-line note says no row was
// ticked; so does a product with no Blueprint. A tick that fails leaves the merge as it is (exit 0) and prints the
// hand command that does it.
//
// Why the poster is checked: a status's name is not proof. Anyone with write access, or a workflow in the pull request
// itself using its GITHUB_TOKEN, can post "bob/review: success"; only the owner's login (the one review-pr.mjs runs
// as) counts. That is a line against other people and other workflows, not against your own machine: any process
// signed in as your gh login can post it. --allow-no-checks is refused when the base branch or the head has workflow
// files, or the head has any check suite, since checks may still be on their way. The local stamp files (~/.bob/review/stamps) are a record, not checked here,
// because the review may have run on another Mac.

import { realpathSync } from 'node:fs';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { readPr, checksGreen, isStampStatus, removedAndPaths } from '../../ao/gate/github.mjs';
import { HEX40 } from '../../ao/review/stamp.mjs';
import { nativeConfig, TIER1_LABELS } from './config.mjs';
import { takeBase, materialCommentOn, changeComments, latestReview, passProblem, baseDrift, ownerLogin, defaultBranch, ciPresent, checksCut, repoAndPr, headCommit, skipMarker, skipWhy, passAsk, prBody } from './pr.mjs';
import { askReasons } from '../../ao/review/ask-reasons.mjs';
import { withRisk } from './risk.mjs';
import { DEFAULT_ASK_TYPES } from '../../ao/review/config.mjs';
import { actionsExpected, noActionsWhy } from './workflows.mjs';
import { landRoadmap } from '../../ao/blueprint/land-roadmap.mjs';
import { nodeFs } from '../../ao/front-door/config.mjs';
import { markProblem, markRowDone, receiptFor, runScript } from '../../ao/blueprint/rows.mjs';
import { NO_BLUEPRINT } from './add-row-native.mjs';

const short = (sha) => String(sha).slice(0, 7);
const realChecks = (checks) => (checks ?? []).some((c) => !isStampStatus(c));
/** Green checks: whether a GitHub Actions run of some workflow is expected among them must be read (workflows.mjs). */
const actionsToRead = (view) => realChecks(view.checks);
const sameLabels = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

/**
 * → { merge: true, head } | { merge: false, why } — on one reading of the pull request and of its head's statuses.
 * facts: base (the branch it must target), login (the owner gh runs as), review (pr.mjs latestReview of the head),
 * ci (pr.mjs ciPresent, read only when the head has no checks and --allow-no-checks was given), tier1Labels, drift
 * (pr.mjs baseDrift: why the pass no longer covers the diff that would merge, or null), message (the head commit's
 * message: one with a CI skip marker ran no workflow, so its green checks prove nothing), actions (workflows.mjs
 * actionsExpected, read whenever the head has a check other than bob/review: none of them proves a workflow ran),
 * comments (pr.mjs changeComments: this pull request's and its same-branch siblings', as review-pr reads them; the
 * view's own when not given), ask (askFirstOf: the reasons this change needs the owner's yes, [] when routine; not
 * given, nothing merges), ownerApproved (the owner's words from --owner-approved, or null). A merge that needs the
 * owner's yes first says why in `askFirst`; without his words it is refused.
 */
export function mayMerge(view, { allowNoChecks = false, base, login, review = null, ci = null, tier1Labels = TIER1_LABELS, drift = null, message = null, actions = null, comments = null, ask = null, ownerApproved = null } = {}) {
  if (view.state !== 'OPEN') return { merge: false, why: `it is ${String(view.state).toLowerCase()}, not open` };
  if (view.draft) return { merge: false, why: 'it is a draft' };
  if (!HEX40.test(view.head ?? '')) return { merge: false, why: 'it names no head commit' };
  if (view.base !== base) return { merge: false, why: `it targets ${view.base}, not ${base} (pass --base ${view.base} if that is meant)` };
  if (typeof message !== 'string') return { merge: false, why: 'its head commit\'s message was not read' };
  const skip = skipMarker(message);
  if (skip) return { merge: false, why: skipWhy(view.head, skip) };
  const inTitle = skipMarker(view.title);
  if (inTitle) return { merge: false, why: `its title carries the CI skip marker ${JSON.stringify(inTitle)}, which the merge commit's subject would carry into ${base}, so no check would run there. Take the marker out of the title` };
  const cut = checksCut(view.checks);
  if (cut) return { merge: false, why: cut };
  const g = checksGreen(view.checks, { allowNoChecks });
  if (!g.green) return { merge: false, why: `its checks are not green on ${short(view.head)}: ${g.why}` };
  if (actionsToRead(view)) {
    if (!actions) return { merge: false, why: 'whether a GitHub Actions run is expected on its head was not read' };
    if (actions.expected && !actions.ran) return { merge: false, why: noActionsWhy(view.head, actions) };
  }
  if (allowNoChecks && !view.checks.some((c) => !isStampStatus(c))) {
    if (!ci) return { merge: false, why: 'whether checks may still appear was not read' };
    if (ci.present) return { merge: false, why: `--allow-no-checks is only for a repository with no checks at all, and ${ci.why}` };
  }
  const tier1 = (view.labels ?? []).some((l) => tier1Labels.includes(l));
  // The owner's findings comment on this very head is a Material verdict, even if its red status never posted, on this
  // pull request or on another from the same branch (the same head reviewed there).
  const commented = materialCommentOn(comments ?? view.comments, { login, head: view.head });
  if (commented) return { merge: false, why: `${short(view.head)} has a findings comment from ${login} with ${commented.material} Material finding(s): fix the findings on the pull request and push` };
  const why = passProblem(review, { login, tier1, base: view.base }) ?? drift;
  if (why) {
    const next = !review ? 'run review-pr.mjs first' : review.materialSeen ? 'fix the findings on the pull request and push' : 'run review-pr.mjs';
    return { merge: false, why: `${short(view.head)} ${why}: ${next}` };
  }
  // The ask-first reasons: this head's pass, and the labels, changed paths and removed files the change has now.
  if (!Array.isArray(ask)) return { merge: false, why: 'whether it is a change the owner asks to approve first was not read' };
  const askFirst = ask.length ? ask.join('; ') : null;
  if (askFirst && !ownerApproved) return { merge: false, askFirst, why: askFirstRefusal(askFirst) };
  return { merge: true, head: view.head, subject: `${view.title} (#${view.number})`, askFirst };
}

/**
 * Why this change needs the owner's yes first → [reason], [] when routine: the one reading (ao/review/ask-reasons.mjs
 * askReasons, which the AO gate uses too) of its labels, changed paths and removed files, with the kinds the pass on
 * its head records as the reviewer's (pr.mjs passAsk). A pass from before that record is one reason more. The risk
 * script's kinds (risk.mjs withRisk, R-RG-1) are added by name from the same one reading of the changed files.
 */
export async function askFirstOf(io, repo, view, review, askTypes = DEFAULT_ASK_TYPES) {
  const { ask, recorded } = passAsk(review, askTypes);
  let files = null;
  let unread = null;
  try { files = await removedAndPaths(io, repo, view.number); } catch (e) { unread = e?.message ?? String(e); }
  const why = withRisk(files?.files ?? null, await askReasons({ cfg: { askTypes }, io, repo, view, stamp: { ask }, files }), unread);
  return recorded ? why : [...why, 'its review was posted before reviews recorded the ask-first kinds'];
}

/** The refusal for an ask-first change merged without the owner's words. */
export const askFirstRefusal = (reason) => `This change needs Joe's yes first (${reason}). Ask him; then re-run with --owner-approved "his words"`;

/** The comment that records the owner's yes on the pull request: his words verbatim (quoted), the date and the head. */
export function approvalComment({ words, head, date, reason }) {
  const quoted = String(words).split('\n').map((l) => `> ${l}`).join('\n');
  return `**Owner approval recorded for an ask-first change** on \`${String(head).slice(0, 12)}\` (${head}), ${date} (merge-pr.mjs --owner-approved).\n\nWhy it needed his yes: ${reason}.\n\nHis words, verbatim:\n\n${quoted}\n`;
}

/** A check as the decision read it: its name and where it stood, nothing that changes with time. */
const checkKey = (c) => JSON.stringify([c?.__typename, c?.name ?? c?.context ?? '', c?.status ?? '', c?.conclusion ?? '', c?.state ?? '']);
const checksKey = (checks) => (checks ?? []).map(checkKey).sort().join('\n');

/**
 * What changed between two readings of a pull request that a merge decision rests on → why | null: its base branch,
 * labels or head, a Material findings comment from the owner's login on the head, and (`checks`) its checks.
 */
function changedSince(was, now, head, login, { checks = false } = {}) {
  if (now.base !== was.base) return `it was retargeted from ${was.base} to ${now.base}`;
  if (!sameLabels(now.labels, was.labels)) return 'its labels changed';
  if (now.head !== head) return `it moved past ${short(head)}`;
  if (materialCommentOn(now.comments, { login, head })) return `${short(head)} got a Material findings comment`;
  if (checks && checksKey(now.checks) !== checksKey(was.checks)) return `the checks on ${short(head)} changed`;
  return null;
}

/** The squash commit's body: which head was reviewed. Named, so no commit message of the branch is carried into main. */
export const mergeBody = (head, askFirst = null) => `Reviewed at ${String(head).slice(0, 12)} (bob/review).${askFirst ? `\n\nAsk-first (${askFirst}): the owner's yes is recorded on the pull request.` : ''}`;

/** The roadmap rows a pull request's description names: each `Row: R-…` line, once. */
export function rowsNamed(body) {
  const ids = [];
  for (const m of String(body ?? '').matchAll(/^[ \t]*Row:[ \t]*(R-[A-Za-z0-9._-]{1,120})[ \t]*$/gim)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
}

const byHand = (repo, n, id, sha) => `node orchestrate/native/review/tick-row-native.mjs <product checkout, main pulled> ${id} --pr ${repo}#${n} --sha ${sha ?? '<merge commit>'}`;

/**
 * After a merge: tick the row the description names, on `into`, as one follow-up commit. Prints one line; never throws.
 * tick: { land, gitUrl, now, run, fs } for tests. → { ticked: bool, id?, why? }
 */
export async function tickAfterMerge({ io, repo, n, into, print, tick = {} }) {
  const { land = landRoadmap, gitUrl, now = () => new Date().toISOString(), run = runScript, fs = nodeFs } = tick;
  let body;
  try { body = await prBody(io, repo, n); } catch (e) {
    print(`No roadmap row ticked: ${e.message}. If it names a row, tick it by hand: ${byHand(repo, n, '<row id>')}`);
    return { ticked: false, why: 'unread' };
  }
  const ids = rowsNamed(body);
  if (!ids.length) { print(`No roadmap row ticked: ${repo}#${n} names none (a "Row: R-…" line in its description).`); return { ticked: false, why: 'none' }; }
  if (ids.length > 1) { print(`No roadmap row ticked: ${repo}#${n} names more than one row (${ids.join(', ')}); tick each by hand: ${byHand(repo, n, '<row id>')}`); return { ticked: false, why: 'many' }; }
  const [id] = ids;
  let sha = null;
  try {
    const r = await io.gh(['pr', 'view', String(n), '--repo', repo, '--json', 'mergeCommit']);
    if (r.code === 0) sha = JSON.parse(r.stdout)?.mergeCommit?.oid ?? null;
  } catch { sha = null; }
  if (!HEX40.test(String(sha ?? ''))) { print(`Row ${id} not ticked: GitHub did not name ${repo}#${n}'s merge commit. Tick it by hand: ${byHand(repo, n, id)}`); return { ticked: false, id, why: 'no-sha' }; }
  let state = null;
  const at = now();
  const files = async (dir) => {
    const m = markRowDone({ repo, number: n, sha, root: dir, rowId: id, now: at, fs, run });
    state = m.state;
    if (m.state === 'no-blueprint') return { ok: false, reason: 'no-blueprint' };
    if (m.state === 'missing' || m.state === 'unreadable') return { ok: false, reason: m.reason };
    if (m.state === 'already') return { ok: true, paths: [] };
    if (m.state === 'bad' || m.state === 'broke') return { ok: false, reason: markProblem(m, id) };
    return { ok: true, paths: m.changed.map((f) => relative(dir, f)), notes: m.notes };
  };
  let l;
  try { l = await land({ repo, base: into, files, message: `Roadmap: ${id} done (${repo}#${n})`, io, ...(gitUrl ? { gitUrl } : {}) }); } catch (e) { l = { ok: false, reason: e.message }; }
  if (state === 'no-blueprint') { print(`No roadmap row ticked: ${repo} ${NO_BLUEPRINT}.`); return { ticked: false, id, why: 'no-blueprint' }; }
  if (!l.ok) { print(`Row ${id} not ticked: ${l.reason}. The merge stands; tick it by hand: ${byHand(repo, n, id, sha)}`); return { ticked: false, id, why: 'failed' }; }
  if (l.already || state === 'already') { print(`Row ${id} was already done for ${repo}#${n}; nothing changed.`); return { ticked: true, id, already: true }; }
  print([`Row ${id} ticked done on ${into}: ${receiptFor(repo, n, sha)} (commit ${short(l.commit)}). Pull ${into} to see it.`, ...(l.notes ?? [])].join('\n'));
  return { ticked: true, id };
}

/**
 * One decision on one reading of the pull request (a readPr view): its head's review, drift, checks and expected
 * Actions run, read here, then mayMerge on them. `into` is the branch it must target, `login` the owner, `message` the
 * head commit's message. mergeOne decides with it, and next/ready.mjs too, so "ready to merge" is the merge's own call.
 * → mayMerge's answer; throws when unread.
 */
export async function decideMerge(io, repo, v, { into, login, message, allowNoChecks = false, ownerApproved = null }) {
  const hex = HEX40.test(v.head ?? '');
  const review = hex ? await latestReview(io, repo, v.head) : null;
  const noChecks = !v.checks.some((c) => !isStampStatus(c));
  const ci = allowNoChecks && noChecks && hex ? await ciPresent(io, repo, { head: v.head, base: v.base }) : null;
  const drift = v.base === into && review && !passProblem(review, { login, base: v.base }) ? await baseDrift(io, repo, { review, base: v.base, head: v.head }) : null;
  const sameRepo = String(v.headOwner ?? '').toLowerCase() === repo.split('/')[0].toLowerCase();
  const actions = hex && v.base === into && actionsToRead(v) ? await actionsExpected(io, repo, { head: v.head, base: v.base, branch: v.branch, sameRepo, headRepo: v.headRepo }) : null;
  const comments = await changeComments(io, repo, v);
  const ask = hex && review ? await askFirstOf(io, repo, v, review) : null;
  return mayMerge(v, { allowNoChecks, base: into, login, review, ci, drift, message, actions, comments, ask, ownerApproved });
}

export async function mergeOne({ io, repo, n, allowNoChecks = false, base = null, ownerApproved = null, print, tick = {} }) {
  let d;
  let view;
  let into;
  let login;
  let message;
  const decide = (v) => decideMerge(io, repo, v, { into, login, message, allowNoChecks, ownerApproved });
  try {
    view = await readPr(io, repo, n);
    const hex = HEX40.test(view.head ?? '');
    let commit;
    [into, login, commit] = await Promise.all([base ?? defaultBranch(io, repo), ownerLogin(io), hex ? headCommit(io, repo, view.head) : null]);
    message = commit?.message ?? null;
    d = await decide(view);
  } catch (e) { print(`Not merged: ${e.message}`); return 1; }
  if (!d.merge) { print(`Not merged: ${repo}#${n}: ${d.why}.`); return 1; }
  // The decision was made on one reading; a retarget, a label change, a new verdict or a check that went red during the
  // reads above would make it about another merge (--match-head-commit covers only the head). So the pull request is
  // read again and the whole decision made again on that reading; then, as the very last call before the merge, it is
  // read once more and must be the reading that was decided on.
  let d2;
  let last;
  try {
    const again = await readPr(io, repo, n);
    const moved = changedSince(view, again, d.head, login);
    if (moved) { print(`Not merged: ${repo}#${n}: ${moved} while it was checked. Run this again.`); return 1; }
    d2 = await decide(again);
    if (!d2.merge) { print(`Not merged: ${repo}#${n}: ${d2.why} (on a second reading, right before the merge). Run this again.`); return 1; }
    last = await readPr(io, repo, n);
    const late = changedSince(again, last, d.head, login, { checks: true });
    if (late) { print(`Not merged: ${repo}#${n}: ${late} just before the merge. Run this again.`); return 1; }
  } catch (e) { print(`Not merged: ${e.message}`); return 1; }
  // An ask-first change: the owner's words are recorded on the pull request before the merge, or nothing merges.
  if (d2.askFirst) {
    const date = (io.now?.() ?? new Date()).toISOString();
    const body = approvalComment({ words: ownerApproved, head: d2.head, date, reason: d2.askFirst });
    const c = await io.gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'], { input: body });
    if (c.code !== 0) { print(`Not merged: ${repo}#${n}: the owner's yes could not be recorded on the pull request (${String(c.stderr).trim().slice(0, 200)}). Run this again.`); return 1; }
  }
  const r = await io.gh(['pr', 'merge', String(n), '--repo', repo, '--squash', '--match-head-commit', d.head, '--subject', d.subject, '--body', mergeBody(d.head, d2.askFirst)]);
  if (r.code !== 0) { print(`Not merged: GitHub refused ${repo}#${n} at ${short(d.head)}: ${String(r.stderr).trim().slice(0, 300)}`); return 1; }
  print(`Merged ${repo}#${n} at ${short(d.head)} (reviewed, checks green${d2.askFirst ? ', the owner\'s yes recorded' : ''}).`);
  await tickAfterMerge({ io, repo, n, into, print, tick });
  return 0;
}

/** Takes `--owner-approved "<words>"` (or `--owner-approved=<words>`) out of the words. → { rest, words } | { error } */
export function takeOwnerApproved(argv, usage) {
  const i = argv.findIndex((a) => a === '--owner-approved' || a.startsWith('--owner-approved='));
  if (i < 0) return { rest: argv, words: null };
  const inline = argv[i].startsWith('--owner-approved=');
  const words = inline ? argv[i].slice('--owner-approved='.length) : argv[i + 1];
  if (typeof words !== 'string' || !words.trim() || words.startsWith('--')) return { error: `--owner-approved needs the owner's own words from the chat, in quotes\n${usage}` };
  if (argv.slice(i + 1).some((a) => a === '--owner-approved' || a.startsWith('--owner-approved='))) return { error: `--owner-approved is given once\n${usage}` };
  return { rest: [...argv.slice(0, i), ...argv.slice(i + (inline ? 1 : 2))], words };
}

export function parseArgs(argv) {
  const usage = 'usage: merge-pr.mjs <owner/repo> <pr-number> [--allow-no-checks] [--base <branch>] [--owner-approved "<the owner\'s words>"]';
  const o = takeOwnerApproved(argv, usage);
  if (o.error) return o;
  const allowNoChecks = o.rest.includes('--allow-no-checks');
  const b = takeBase(o.rest.filter((a) => a !== '--allow-no-checks'), usage);
  if (b.error) return b;
  const t = repoAndPr(b.rest, usage);
  return t.error ? t : { ...t, allowNoChecks, ...(b.base ? { base: b.base } : {}), ...(o.words !== null ? { ownerApproved: o.words } : {}) };
}

export async function main(argv = process.argv.slice(2), { io, print = (l) => console.log(l) } = {}) {
  const o = parseArgs(argv);
  if (o.error) { print(o.error); return 1; }
  if (!io) {
    try { io = realIo(nativeConfig()); } catch (e) { print(`merge-pr: ${e.message}`); return 1; }
  }
  return mergeOne({ io, repo: o.repo, n: o.n, allowNoChecks: o.allowNoChecks, base: o.base ?? null, ownerApproved: o.ownerApproved ?? null, print });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`merge-pr: ${e.message}`); process.exitCode = 1; });
}
