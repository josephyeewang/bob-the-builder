#!/usr/bin/env node
// A ticked lesson becomes a proposed check (roadmap row R-LS-2). The owner ticks a line in a weekly lessons list
// (~/.bob/lessons/<YYYY-MM-DD>.md, "[ ]" → "[x]"). The next lessons run (or this command by hand) opens, for each
// lesson ticked since, ONE pull request that adds a planned roadmap row to the target checkout's Blueprint:
//   module LS · what: the proposed check · done_when: the check catches a repeat of that problem ·
//   status planned, trigger "needs your go: proposed from lesson <id>"
// Once merged, the Blueprint page lists it, as every planned row, under "Needs your go" (section 5c, written by
// scripts/blueprint/render-blueprint.mjs). The pull request's description starts with
// "No row: proposed check from lesson <id>" (it adds a row; it builds none, so the merge ticks nothing).
//
// How, for each newly ticked lesson: a fresh worktree of the target's default branch at
// <target>/.claude/worktrees/lesson-<class>-<date>, Bob's own add-row-native (its path mode, addRowNative, asked for a planned row) on it, the trigger set to
// "needs your go", the Blueprint page rebuilt and checked (a "fact written once" failure already on the default
// branch is reported, not blamed on the row), one commit, a push of branch lesson/<class>-<date> and the pull request
// (gh api). The worktree is removed afterwards. It never merges and never pushes to the default branch.
//
// A lesson is proposed once: ~/.bob/lessons/proposed.json records each class. The entry is written as "opening" just
// before the pull request is asked for and becomes "opened" with its address after. When GitHub answers with an error
// (or not at all), the run first asks whether a pull request for the branch is open: if one is, it is recorded as
// opened; if GitHub says none, the entry is removed; if GitHub can't be asked, the entry stays "opening" and the next
// run names it for the owner to check, never opening a second one. A class already there is not proposed again, from
// any later list. A proposal that fails is not recorded and its local branch is deleted; a retry the same day whose
// branch is already on origin reuses that branch (and its row) instead of failing on it.
//
// Privacy: the lessons list is personal. When the target repository is public, the row and pull request carry only
// the proposed check, the class and the lesson id (never the problem's words or where it was seen), and a proposal
// holding any of the owner's privateWords (~/.bob/lessons.json) is refused, not opened.
//
//   node orchestrate/native/lessons/propose.mjs [--to <checkout>] [--dry-run]
//     --to: the checkout to propose into (default: proposeTo in ~/.bob/lessons.json, else the Bob checkout).
//     --dry-run: say what would be proposed; run no git, gh or add-row step and record nothing.
//   Exit: 0 nothing failed · 1 a proposal failed (said which) · 2 cannot run.

import { readdirSync, readFileSync, realpathSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ghEnv, runCmd } from '../../ao/review/io.mjs';
import { nodeFs } from '../../ao/front-door/config.mjs';
import { readRow, refreshBlueprint, runScript, writeRow } from '../../ao/blueprint/rows.mjs';
import { addRowNative } from '../review/add-row-native.mjs';
import { repoFromRemote } from '../measures/common.mjs';
import { localDay, outDir, readConfig, configFile, expandHome } from './config.mjs';
import { bobFolder } from './group.mjs';
import { tickedLines } from './ticks.mjs';

export const MODULE = 'LS';
export const recordFile = (home) => join(outDir(home), 'proposed.json');
const LIST = /^(\d{4}-\d{2}-\d{2})\.md$/;
const clip = (t, n) => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
export const slug = (c) => String(c).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'lesson';

/** The record of classes already proposed. A missing file is empty; a broken one is an error (never overwritten). */
export function readRecord(home, readFile = (f) => readFileSync(f, 'utf8')) {
  let text;
  try { text = readFile(recordFile(home)); } catch (e) { if (e?.code === 'ENOENT') return { proposed: {} }; throw new Error(`${recordFile(home)} can't be read (${e?.code ?? e?.message})`); }
  let o;
  try { o = JSON.parse(text); } catch { throw new Error(`${recordFile(home)} is not JSON; fix or remove it by hand`); }
  if (!o || typeof o.proposed !== 'object' || Array.isArray(o.proposed)) throw new Error(`${recordFile(home)} has no "proposed" object; fix or remove it by hand`);
  return o;
}

export function saveRecord(home, record) {
  const f = recordFile(home);
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.tmp`, `${JSON.stringify(record, null, 1)}\n`, { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
}

/**
 * Every ticked line in every list in the lessons folder, matched to the group its bundle holds. → { ticked: [{ lesson,
 * day, n, class, group }], skipped: [why] }. A ticked line whose bundle is missing, or whose numbered group has another
 * class, is skipped with its reason: the list was edited, so what was ticked can't be told for sure.
 */
export function findTicked(dir, { readDir = (d) => readdirSync(d), readFile = (f) => readFileSync(f, 'utf8') } = {}) {
  let names;
  try { names = readDir(dir); } catch (e) { if (e?.code === 'ENOENT') return { ticked: [], skipped: [] }; throw e; }
  const ticked = [];
  const skipped = [];
  for (const name of names.filter((n) => LIST.test(n)).sort()) {
    const day = LIST.exec(name)[1];
    const ticks = tickedLines(readFile(join(dir, name)));
    if (!ticks.length) continue;
    let groups;
    try { groups = JSON.parse(readFile(join(dir, `${day}.bundle.json`)))?.result?.groups ?? []; } catch (e) { skipped.push(`${day}: its bundle can't be read (${e?.code ?? e?.message}), so its ticks were not proposed`); continue; }
    for (const t of ticks) {
      const lesson = `${day}#${t.n}`;
      const g = groups[t.n - 1];
      if (!g || g.class !== t.class) { skipped.push(`lesson ${lesson} (\`${t.class}\`): line ${t.n} of the bundle is ${g ? `\`${g.class}\`` : 'missing'}, so the list was edited; not proposed`); continue; }
      ticked.push({ lesson, day, n: t.n, class: t.class, group: g });
    }
  }
  return { ticked, skipped };
}

/** The ticked lessons not proposed yet: the first tick of each class not in the record. */
export function newlyTicked(ticked, record) {
  const seen = new Set(Object.keys(record.proposed ?? {}));
  const out = [];
  for (const t of ticked) { if (seen.has(t.class)) continue; seen.add(t.class); out.push(t); }
  return out;
}

/** The row's words. On a public repository only the check, the class and the lesson id; never the problem's words. */
export function rowFields(t, { isPublic }) {
  const g = t.group;
  const where = [g.layer ? `${g.layer} layer` : null, g.rung ? `rung ${g.rung}` : null].filter(Boolean).join(', ');
  const repeat = isPublic ? `the problem of lesson ${t.lesson} (class ${t.class})` : `"${clip(g.problem, 200)}" (lesson ${t.lesson}, class ${t.class})`;
  return {
    title: clip(g.proposal, 240),
    doneWhen: `the check catches a repeat of ${repeat}${where ? `; it reaches ${where}` : ''}`,
    trigger: `needs your go: proposed from lesson ${t.lesson}`,
  };
}

export function prBody(t, { row, isPublic, fields }) {
  const g = t.group;
  const lines = [`No row: proposed check from lesson ${t.lesson}`, '',
    `Adds the planned roadmap row \`${row}\` (module ${MODULE}, needs your go): ${fields.title}`, '',
    `Done when: ${fields.doneWhen}.`, '',
    `The owner ticked this lesson (class \`${t.class}\`) in the weekly lessons list of ${t.day}. Merging adds the planned row only; building the check is its own card, after your go.`];
  if (!isPublic) lines.push('', `Repeated problem: ${clip(g.problem, 400)} (seen on ${g.occasions} occasions).`);
  lines.push('', 'Opened by orchestrate/native/lessons/propose.mjs.');
  return `${lines.join('\n')}\n`;
}

/** The first privateWord a text holds, or null (any case). */
export const privateHit = (text, words) => (words ?? []).find((w) => String(w).trim() && String(text).toLowerCase().includes(String(w).trim().toLowerCase())) ?? null;

/** The real runner: git as the owner, gh as the owner's own login (no robot token). */
export const realRun = (cmd, args, { cwd, input } = {}) => runCmd(cmd, args, { cwd, input, env: cmd === 'gh' ? ghEnv() : process.env, timeoutMs: 5 * 60_000 });

/** Facts about the target checkout, read before anything is written: its folder, repository, default branch, visibility.
 *  Every git and gh call here runs inside the folder (cwd) with fixed words, so nothing read from a file is on its
 *  command line; gh finds the repository from the folder's own origin. */
export async function target(to, run) {
  const top = await run('git', ['rev-parse', '--show-toplevel'], { cwd: to });
  if (top.code !== 0) return { ok: false, reason: `${to} is not a git checkout` };
  const root = top.stdout.trim();
  const url = await run('git', ['remote', 'get-url', 'origin'], { cwd: root });
  const repo = url.code === 0 ? repoFromRemote(url.stdout) : null;
  if (!repo) return { ok: false, reason: `${root} has no GitHub origin` };
  const head = await run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: root });
  const named = head.code === 0 && head.stdout.trim().startsWith('origin/') ? head.stdout.trim().slice('origin/'.length) : '';
  if (!BRANCH.test(named)) return { ok: false, reason: `${root} does not say which branch is origin's default (origin/HEAD); run \`git remote set-head origin --auto\` there once` };
  const base = named;
  const vis = await run('gh', ['repo', 'view', '--json', 'visibility', '--jq', '.visibility'], { cwd: root });
  // Unknown visibility is treated as public: the cautious reading.
  const isPublic = !(vis.code === 0 && /^(PRIVATE|INTERNAL)$/.test(vis.stdout.trim()));
  return { ok: true, root, repo, base, isPublic };
}

const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;
const must = (r, what) => {
  if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}): ${clip(r.stderr || r.stdout, 300)}`);
  return r;
};

/**
 * One proposal, on a fresh worktree. → { ok: true, branch, row, pr } | { ok: false, reason }
 * refresh: rows.mjs refreshBlueprint (tests pass a fake); fs: the file reader/writer rows.mjs uses; addRow: Bob's own
 * add-row-native (its path mode, addRowNative, called in this process so the lesson's words never go on a command line).
 * Every word from the lessons list goes to git and gh on stdin (the commit message, the pull request as JSON). Only the
 * worktree's add and remove and the branch's removal name a path or the branch (lesson/<kebab class>-<date>); every other
 * call has fixed words. mark(entry | null) writes this class's entry in proposed.json ("opening", then "opened").
 */
/** The open pull request whose head is `branch`, if any. → url | '' (none) | null (GitHub could not be asked) */
async function openPrFor(run, branch, cwd) {
  const r = await run('gh', ['pr', 'list', '--head', branch, '--json', 'url', '--jq', '.[0].url // empty'], { cwd }).catch(() => ({ code: 1 }));
  return r.code === 0 ? String(r.stdout ?? '').trim() : null;
}

/** The row in `wt` that a proposal of this lesson already wrote (its trigger names the lesson), if any. → id | null */
function rowWithTrigger(wt, trigger, fs, listRows) {
  let ids = [];
  try { ids = listRows(wt); } catch { return null; }
  for (const id of ids) {
    const r = readRow(wt, id, fs);
    if (r.ok && r.row.trigger === trigger) return id;
  }
  return null;
}
const rowIds = (wt) => readdirSync(join(wt, 'docs', 'blueprint', 'rows')).filter((n) => n.endsWith('.yaml')).map((n) => n.slice(0, -'.yaml'.length));

export async function proposeOne({ t, tg, run, now, refresh = refreshBlueprint, factTwice = (root) => runScript('fact-twice-check.mjs', [root]), fs = nodeFs, addRow = addRowNative, listRows = rowIds, mark = () => {}, privateWords = [] }) {
  const fields = rowFields(t, tg);
  if (tg.isPublic) {
    const hit = privateHit(`${fields.title} ${fields.doneWhen} ${t.class}`, privateWords);
    if (hit !== null) return { ok: false, reason: `the proposal names one of your private words ("${hit}") and ${tg.repo} is public, so it was not opened; word it again in a lessons list, or open it by hand` };
  }
  const name = `${slug(t.class)}-${localDay(now).replace(/-/g, '')}`;
  const branch = `lesson/${name}`;
  const rel = join('.claude', 'worktrees', `lesson-${name}`); // inside the target checkout (one folder per project)
  const wt = join(tg.root, rel);
  let made = false;
  let done = false;
  let asked = false; // the pull request was asked for and GitHub could not say whether it exists
  try {
    must(await run('git', ['fetch', '-q', 'origin'], { cwd: tg.root }), 'fetching the default branch');
    // A same-day retry: the branch was pushed before. An open pull request for it is recorded as it is; otherwise the
    // pushed branch is reused (its row too, when it has one), never pushed over.
    const onOrigin = (await run('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], { cwd: tg.root })).code === 0;
    if (onOrigin) {
      const open = await openPrFor(run, branch, tg.root);
      if (open) {
        mark({ state: 'opened', lesson: t.lesson, repo: tg.repo, branch, row: null, at: now.toISOString(), pr: open });
        done = true;
        return { ok: true, branch, row: null, pr: open, reused: true };
      }
    }
    must(await run('git', onOrigin ? ['worktree', 'add', '-B', branch, rel, `origin/${branch}`] : ['worktree', 'add', '-b', branch, rel, 'origin/HEAD'], { cwd: tg.root }), 'making a fresh worktree');
    made = true;
    let rowId = onOrigin ? rowWithTrigger(wt, fields.trigger, fs, listRows) : null;
    if (!rowId) {
      // The "fact written once" check as it stands before the row, so a failure already there is not blamed on the row.
      const before = factTwice(wt);
      // A proposed check catches a repeated problem: quality work, a word every project's Blueprint accepts (D-052).
      // Nobody has said go to it yet, so it is asked for as planned (add-row-native's default, building, is for a go given).
      const r = addRow({ root: wt, title: fields.title, plan: '', pass: fields.doneWhen, module: MODULE, owner: 'owner', serves: ['quality'], status: 'planned', now: now.toISOString(), fs });
      if (!r?.ok) throw new Error(`add-row-native refused: ${clip(r?.reason, 300)}`);
      rowId = r.id;
      // The trigger names the lesson it came from (a same-day retry finds the row by it).
      const read = readRow(wt, rowId, fs);
      if (!read.ok) throw new Error(read.reason);
      const w = writeRow(wt, { ...read.row, trigger: fields.trigger }, fs);
      if (!w.ok) throw new Error(`the row ${rowId} can't be rewritten (${w.reason})`);
      const checked = refresh({ root: wt, now: now.toISOString(), factTwiceBefore: before });
      if (!checked.ok) throw new Error(`the Blueprint checks fail with the row: ${checked.problems.join(' ')}`);
      must(await run('git', ['add', '--', 'docs/blueprint'], { cwd: wt }), 'staging the row');
      // The files the page builder refilled outside docs/blueprint/ (a spec's roadmap block, D-060) are staged with the
      // row, as the tick, add-row and Go land them; left out, the committed block would go stale. They are files the
      // repo already tracks, and this fresh worktree holds no other change, so fixed words stage them: no path from a
      // file goes on the command line.
      must(await run('git', ['add', '-u'], { cwd: wt }), 'staging the refilled Blueprint blocks');
      must(await run('git', ['commit', '-q', '-F', '-'], { cwd: wt, input: `Roadmap: proposed check from lesson ${t.lesson} (needs your go)\n\nNo row: proposed check from lesson ${t.lesson}\n` }), 'committing the row');
      must(await run('git', ['push', '-q', '-u', 'origin', 'HEAD'], { cwd: wt }), 'pushing the branch');
    }
    const body = { title: `Proposed check from lesson ${t.lesson}: ${clip(fields.title, 70)}`, head: branch, base: tg.base, body: prBody(t, { row: rowId, isPublic: tg.isPublic, fields }) };
    const entry = { state: 'opening', lesson: t.lesson, repo: tg.repo, branch, row: rowId, at: now.toISOString() };
    mark(entry); // recorded before the ask, so a run that stops now can't open a second one next time
    let pr;
    try { pr = await run('gh', ['api', 'repos/{owner}/{repo}/pulls', '--method', 'POST', '--input', '-'], { cwd: wt, input: JSON.stringify(body) }); } catch (e) { pr = { code: null, stderr: String(e?.message ?? e) }; }
    let url = null;
    if (pr.code === 0) { try { url = JSON.parse(pr.stdout).html_url; } catch { url = null; } }
    if (!url) {
      // GitHub may have opened it even so: look before clearing the entry.
      const open = await openPrFor(run, branch, wt);
      if (open) url = open;
      else if (open === null) { asked = true; throw new Error(`the pull request was asked for, but whether it opened can't be told (${clip(pr.stderr || pr.stdout || 'no answer', 200)}); look for it on GitHub, then mark its entry in proposed.json`); }
      else { mark(null); throw new Error(`opening the pull request failed (exit ${pr.code}): ${clip(pr.stderr || pr.stdout, 300)}`); }
    }
    mark({ ...entry, state: 'opened', pr: url });
    done = true;
    return { ok: true, branch, row: rowId, pr: url };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e), unsure: asked };
  } finally {
    // The worktree goes either way. A failed proposal's local branch goes too, so a retry starts clean (a branch already
    // pushed stays on origin and the retry reuses it).
    if (made) await run('git', ['worktree', 'remove', '--force', rel], { cwd: tg.root });
    if (made && !done) await run('git', ['branch', '-D', branch], { cwd: tg.root });
  }
}

/**
 * Proposes every newly ticked lesson. → { code, lines: [plain sentences], proposed, failed }
 *   to: the checkout (default: settings.proposeTo, else the Bob checkout). dryRun: say only.
 */
export async function proposeTicked({ home = homedir(), to = null, dryRun = false, privateWords = [], run = realRun, now = new Date(), refresh, factTwice, fs, addRow, readDir, readFile } = {}) {
  const lines = [];
  let record;
  try { record = readRecord(home, readFile); } catch (e) { return { code: 2, lines: [`propose: ${e.message}`], proposed: [], failed: [] }; }
  const found = findTicked(outDir(home), { readDir, readFile });
  for (const s of found.skipped) lines.push(`skipped ${s}`);
  for (const [c, e] of Object.entries(record.proposed)) {
    if (e?.state === 'opening') lines.push(`check by hand: lesson ${e.lesson} (\`${c}\`) was being opened on ${String(e.at).slice(0, 10)} (branch ${e.branch}) when a run stopped; see whether its pull request exists on GitHub, then set its "state" in proposed.json to "opened" (or remove the entry to propose it again)`);
  }
  const todo = newlyTicked(found.ticked, record);
  if (!todo.length) { lines.push(`no newly ticked lesson to propose (${found.ticked.length} ticked, ${Object.keys(record.proposed).length} proposed before)`); return { code: 0, lines, proposed: [], failed: [] }; }
  const into = to ?? bobFolder(home);
  if (!into) return { code: 2, lines: [...lines, 'propose: no checkout to propose into: set "proposeTo" in ~/.bob/lessons.json or pass --to'], proposed: [], failed: [] };
  if (dryRun) {
    for (const t of todo) lines.push(`would propose lesson ${t.lesson} (\`${t.class}\`) into ${into}: ${clip(t.group.proposal, 160)}`);
    return { code: 0, lines, proposed: [], failed: [] };
  }
  const tg = await target(into, run);
  if (!tg.ok) return { code: 2, lines: [...lines, `propose: ${tg.reason}`], proposed: [], failed: [] };
  const proposed = [];
  const failed = [];
  for (const t of todo) {
    const mark = (entry) => {
      if (entry) record.proposed[t.class] = entry; else delete record.proposed[t.class];
      saveRecord(home, record);
    };
    const r = await proposeOne({ t, tg, run, now, privateWords, mark, ...(refresh ? { refresh } : {}), ...(factTwice ? { factTwice } : {}), ...(fs ? { fs } : {}), ...(addRow ? { addRow } : {}) });
    if (r.ok) {
      proposed.push({ ...t, ...r });
      lines.push(`proposed lesson ${t.lesson} (\`${t.class}\`): ${r.row ? `row ${r.row}, ` : ''}${r.pr}${r.reused ? ' (it was already open)' : ''}`);
    } else {
      failed.push({ ...t, reason: r.reason });
      lines.push(`could not propose lesson ${t.lesson} (\`${t.class}\`): ${r.reason}${r.unsure ? ' (it stays recorded as "opening": check GitHub before proposing it again)' : ''}`);
    }
  }
  return { code: failed.length ? 1 : 0, lines, proposed, failed };
}

export function parseArgs(argv) {
  const o = { dryRun: false, to: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') o.dryRun = true;
    else if (argv[i] === '--to' && argv[i + 1] && !String(argv[i + 1]).startsWith('--')) { o.to = argv[i + 1]; i += 1; } else throw new Error(`unknown argument ${JSON.stringify(String(argv[i]).slice(0, 40))}\nusage: propose.mjs [--to <checkout>] [--dry-run]`);
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  (async () => {
    const home = homedir();
    let o;
    let cfg;
    try { o = parseArgs(process.argv.slice(2)); cfg = readConfig(configFile(home)); } catch (e) { console.error(`propose: ${e.message}`); return 2; }
    const to = o.to ? resolve(o.to) : cfg.proposeTo ? expandHome(cfg.proposeTo, home) : null;
    const r = await proposeTicked({ home, to, dryRun: o.dryRun, privateWords: cfg.privateWords ?? [] });
    for (const l of r.lines) console.log(l);
    return r.code;
  })().then((c) => { process.exitCode = c; }, (e) => { console.error(`propose: ${e?.message ?? e}`); process.exitCode = 2; });
}
