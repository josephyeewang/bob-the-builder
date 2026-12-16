#!/usr/bin/env node
// What was in flight, and how to pick it up (R-SK-2). Run at session start, above all after a Mac restart, which closes
// every tab. It reads and reports; it restarts nothing itself. It is thin on purpose: Claude Code already brings its
// own sessions back (its agent view lists each as failed or needing input, and `claude respawn` or `claude attach`
// restarts it), so this keeps no record of sessions and reads none of Claude's files. It lists only what Claude doesn't:
//
//   node orchestrate/native/next/restart.mjs <repo-path> [--json] [--handoff <file>]
//
//   - your open pull requests in the checkout's GitHub repository (authored by the login gh runs as), each with its
//     checks (green, running or failed) and its bob/review result as GitHub shows it on the head;
//   - worktrees under <repo>/.claude/worktrees with uncommitted changes, or with commits on no remote branch: work a
//     cleanup could lose;
//   - one line telling the front door to run Claude's own restart (`claude agents`, then respawn or attach);
//   - the tabs you may want to reopen, from <repo>/.bob/tabs.md (a markdown table with name, role, AI, folder and
//     start-line columns), each with its role and start line, for a tab that is not among Claude's running sessions.
//     They are never counted as work in flight: every project's file lists at least its front door;
//   - with --handoff <file>, that saved handoff note's first heading block (at most 20 lines). Bob names no default
//     handoff location: where a note lives is the project's own choice.
// It ends "Nothing in flight." when there is no open pull request and no worktree at risk, and "Couldn't check
// everything: <why>" instead when GitHub or the worktree list could not be read. GitHub that can't be read is
// said plainly, and the local parts still stand. Exit 0 with a report; 1 for a wrong argument.

import { realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checksGreen, json } from '../../ao/gate/github.mjs';
import { realIo } from '../../ao/review/io.mjs';
import { ownerLogin, reviewState } from '../review/pr.mjs';
import { parseArgs, githubRepo, reason, realFs, GH_GIT, NO_REMOTE } from './common.mjs';

const USAGE = 'usage: node orchestrate/native/next/restart.mjs <repo-path> [--json] [--handoff <file>]';
const str = (v) => (v === null || v === undefined ? '' : String(v));
export const HANDOFF_LINES = 20;
const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Your open pull requests, with checks and review. → { reachable, why, repo, prs: [{ number, title, branch, draft, checks, review, url }] } */
export async function myPrs(io, root) {
  const out = { reachable: false, why: null, repo: null, prs: [] };
  try {
    out.repo = await githubRepo(io, root);
    if (!out.repo) { out.why = NO_REMOTE; return out; }
    const login = await ownerLogin(io);
    const list = json(await io.gh(['pr', 'list', '--repo', out.repo, '--state', 'open', '--author', login, '--limit', '100', '--json', 'number,title,headRefName,isDraft,statusCheckRollup,url']), `list ${login}'s open pull requests in ${out.repo}`);
    out.prs = (Array.isArray(list) ? list : []).map((p) => {
      const checks = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [];
      const g = checksGreen(checks);
      const rs = reviewState(checks);
      return {
        number: p.number, title: str(p.title), branch: str(p.headRefName), draft: p.isDraft === true, url: str(p.url),
        checks: g.green ? 'green' : g.why,
        review: rs === 'SUCCESS' ? 'passed' : rs === 'FAILURE' || rs === 'ERROR' ? 'failed' : rs ? rs.toLowerCase() : 'not reviewed',
      };
    });
    out.reachable = true;
  } catch (e) { out.why = reason(e); }
  return out;
}

/** git worktree list --porcelain → [{ path, branch, head, prunable }] */
export function parseWorktrees(text) {
  const out = [];
  let cur = null;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9), branch: null, head: null, prunable: false }; out.push(cur); }
    else if (!cur) continue;
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  return out;
}

/**
 * Worktrees under <root>/.claude/worktrees at risk of loss. → { why, atRisk: [{ path, branch, uncommitted, unpushed,
 * why? }], safe: n }. A worktree whose state can't be read counts as at risk, with the reason.
 */
export async function riskyWorktrees(io, root, fs = realFs) {
  const out = { why: null, atRisk: [], safe: 0 };
  const r = await io.git(['-C', root, 'worktree', 'list', '--porcelain']);
  if (r.code !== 0) { out.why = `git could not list the worktrees (${str(r.stderr).trim().slice(0, 200) || `exit ${r.code}`})`; return out; }
  const under = fs.real(join(root, '.claude', 'worktrees'));
  for (const w of parseWorktrees(r.stdout)) {
    if (!inside(fs.real(w.path), under) && !inside(w.path, join(root, '.claude', 'worktrees'))) continue;
    if (w.prunable || !fs.isDir(w.path)) { out.atRisk.push({ path: w.path, branch: w.branch, uncommitted: 0, unpushed: 0, why: 'its folder is gone (git still lists it)' }); continue; }
    const st = await io.git(['-C', w.path, 'status', '--porcelain']);
    const ahead = await io.git(['-C', w.path, 'rev-list', '--count', 'HEAD', '--not', '--remotes']);
    if (st.code !== 0 || ahead.code !== 0) { out.atRisk.push({ path: w.path, branch: w.branch, uncommitted: 0, unpushed: 0, why: 'git could not read it' }); continue; }
    const uncommitted = str(st.stdout).split('\n').filter((l) => l.trim()).length;
    const unpushed = Number(str(ahead.stdout).trim()) || 0;
    if (uncommitted || unpushed) out.atRisk.push({ path: w.path, branch: w.branch, uncommitted, unpushed });
    else out.safe += 1;
  }
  return out;
}

// Claude Code's own restart for its sessions (checked against `claude --help` on 2.1: `agents` lists them, `respawn
// <id>|--all` restarts one or all, `attach <id|name>` opens one that waits on a prompt). Bob keeps no list of its own.
export const NATIVE_RESTART = 'Claude sessions: run `claude agents` to see them; restart a failed one with `claude respawn <id>` (or `claude respawn --all`), and open one that needs input with `claude attach <id|name>`.';

// A cell's code marks come off in matched pairs, so "`claude` in the project folder, then `/bob`" reads as words, not
// as one span from the first mark to the last.
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim().replace(/`([^`]*)`/g, '$1'));
/** The tabs table in .bob/tabs.md → [{ name, role, ai, folder, start }]; columns found by their header words. */
export function parseTabs(text) {
  const lines = String(text).split('\n').filter((l) => l.trim().startsWith('|'));
  if (lines.length < 2) return [];
  const head = cells(lines[0]).map((h) => h.toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h));
  const at = { name: col(/name|tab/), role: col(/role/), ai: col(/^ai\b|model|assistant/), folder: col(/folder|dir|path/), start: col(/start/) };
  return lines.slice(1).filter((l) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(l)).map((l) => {
    const c = cells(l);
    const get = (i) => (i >= 0 ? str(c[i]) : '');
    return { name: get(at.name), role: get(at.role), ai: get(at.ai), folder: get(at.folder), start: get(at.start) };
  }).filter((t) => t.name || t.start);
}

/** The first heading block of a handoff note: from its first heading to the next, at most HANDOFF_LINES lines. */
export function firstHeadingBlock(text) {
  const lines = String(text).split('\n');
  const first = lines.findIndex((l) => /^#{1,6}\s/.test(l));
  if (first < 0) return lines.slice(0, HANDOFF_LINES).join('\n').trimEnd();
  const out = [lines[first]];
  for (const l of lines.slice(first + 1)) {
    if (/^#{1,6}\s/.test(l) || out.length >= HANDOFF_LINES) break;
    out.push(l);
  }
  return out.join('\n').trimEnd();
}

/** The whole report. io: { gh, git, now }. → report object (render() words it). */
export async function restart({ root, io, fs = realFs, handoff = null }) {
  const github = await myPrs(io, root);
  const worktrees = await riskyWorktrees(io, root, fs);
  const tabsFile = join(root, '.bob', 'tabs.md');
  let tabs = [];
  let tabsWhy = null;
  if (fs.exists(tabsFile)) { try { tabs = parseTabs(fs.read(tabsFile)); } catch (e) { tabsWhy = reason(e); } }
  let note = null;
  if (handoff) {
    if (!fs.exists(handoff)) note = { path: handoff, text: null, why: 'no file there' };
    else { try { note = { path: handoff, text: firstHeadingBlock(fs.read(handoff)) }; } catch (e) { note = { path: handoff, text: null, why: reason(e) }; } }
  }
  // Only open pull requests and worktrees at risk are work in flight. tabs.md always lists at least the front door
  // (the template's first row), so its tabs are ones you may want to reopen, never work in flight.
  const nothing = !github.prs.length && !worktrees.atRisk.length;
  // What could not be read: then finding nothing is not "nothing in flight".
  const unchecked = [github.reachable ? null : `GitHub (${github.why ?? 'not reachable'})`, worktrees.why ? `worktrees (${worktrees.why})` : null].filter(Boolean);
  return { repo: github.repo, github, worktrees, native: NATIVE_RESTART, tabs, tabsWhy, handoff: note, nothing, unchecked };
}

/** The report in plain lines. */
export function render(r) {
  const L = [`What was in flight in ${r.repo ?? 'this checkout'}`, ''];
  L.push('YOUR OPEN PULL REQUESTS');
  if (!r.github.reachable) L.push(`  GitHub not reachable${r.github.why ? ` (${r.github.why})` : ''}.`);
  else if (!r.github.prs.length) L.push('  none');
  for (const p of r.github.prs) L.push(`  #${p.number} ${p.title}${p.draft ? ' (draft)' : ''} · checks: ${p.checks} · review: ${p.review}`);
  L.push('');

  L.push('WORKTREES THAT COULD LOSE WORK');
  if (r.worktrees.why) L.push(`  ${r.worktrees.why}`);
  else if (!r.worktrees.atRisk.length) L.push('  none');
  for (const w of r.worktrees.atRisk) {
    const parts = w.why ? [w.why] : [w.uncommitted ? `${w.uncommitted} uncommitted change(s)` : '', w.unpushed ? `${w.unpushed} commit(s) on no remote branch` : ''].filter(Boolean);
    L.push(`  ${w.path}${w.branch ? ` (${w.branch})` : ''}: ${parts.join(', ')}`);
  }
  if (r.worktrees.safe) L.push(`  (${r.worktrees.safe} other worktree(s) are committed and pushed)`);
  L.push('');

  L.push('CLAUDE SESSIONS', `  ${r.native}`, '');

  if (r.tabs.length || r.tabsWhy) {
    L.push('TABS YOU MAY WANT TO REOPEN (.bob/tabs.md): start any that `claude agents` does not list');
    if (r.tabsWhy) L.push(`  .bob/tabs.md could not be read (${r.tabsWhy})`);
    for (const t of r.tabs) L.push(`  ${t.name}${t.role ? ` (${t.role}${t.ai ? `, ${t.ai}` : ''})` : ''}${t.folder ? ` in ${t.folder}` : ''}: ${t.start || 'no start line'}`);
    L.push('');
  }

  if (r.handoff) {
    L.push(`LAST HANDOFF (${r.handoff.path})`);
    if (r.handoff.text === null) L.push(`  ${r.handoff.why}`);
    else for (const l of r.handoff.text.split('\n')) L.push(`  ${l}`);
    L.push('');
  }

  if (r.unchecked.length) L.push(`Couldn't check everything: ${r.unchecked.join('; ')}.`);
  else if (r.nothing) L.push('Nothing in flight.');
  return L;
}

export async function main(argv = process.argv.slice(2), { io, fs = realFs, print = (l) => console.log(l) } = {}) {
  const o = parseArgs(argv, USAGE, { values: ['--handoff'] });
  if (o.error) { print(o.error); return 1; }
  if (!fs.isDir(o.root)) { print(`restart: ${o.root} is not a folder\n${USAGE}`); return 1; }
  if (!io) io = realIo(GH_GIT);
  const report = await restart({ root: o.root, io, fs, handoff: o.values['--handoff'] ?? null });
  if (o.json) print(JSON.stringify(report, null, 2));
  else render(report).forEach((l) => print(l));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`restart: ${e.message}`); process.exitCode = 1; });
}
