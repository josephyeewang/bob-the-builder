#!/usr/bin/env node
// When the owner says "go" on a card, add its roadmap row: the front door (the main tab) runs this once per card and
// puts the row id in the helper's brief; the helper writes `Row: <id>` in its pull request's description, and
// merge-pr.mjs ticks the row after the merge (orchestrate/front-door.md sections 2 and 6; Rule 35: every card carries
// a `Row:` line).
//
// The row is one file, docs/blueprint/rows/<id>.yaml, in the template's shape (templates/blueprint-roadmap/rows/), written
// with rows.mjs's own writer and checks (ROW_FIELDS, rowProblems, writeRow): no date, and status `building` with a
// trigger naming the go. `building` is what the owner's go means (templates/blueprint-roadmap/README.md, "What a row's
// status means"): the Blueprint page lists the row under "Ready to build" and ready.mjs offers it again if its helper
// dies. A row nobody has said go to yet (lessons/propose.mjs's proposed check) is asked for as `planned`
// (--status planned, or status: 'planned'): it shows under "Needs your go". Its id is R-<module>-<n>, the template's
// scheme (R-M1-1), n one past the highest such row of that module. Then
// the Blueprint page is rebuilt and its checks run (rows.mjs refreshBlueprint: render-blueprint.mjs runs schema-check.mjs
// first, then fact-twice-check.mjs); a check the row breaks takes the row out again.
//
//   node orchestrate/native/review/add-row-native.mjs <repo-path> --title <what> --done-when <done when> --module <id>
//        [--plan <plain-words plan>] [--owner <who>] [--milestone <id>] [--serves <ids>] [--status building|planned]
//        [--now <ISO time>] [--json]
//     --status: building (the default: the owner said go) or planned (not approved yet; it needs the owner's go).
//     --serves: what the row is for, comma-separated objective ids from decided.yaml and/or safety, quality (e.g.
//     O8,safety). A row that serves nothing is a side quest; where decided.yaml sets rows_must_serve: true the
//     Blueprint check refuses it, so the row is taken out again (D-052).
//     Writes the row in that checkout; committing it is the caller's (straight to main is allowed for these files:
//     after-merge-check.yml TICK_PATHS).
//   node orchestrate/native/review/add-row-native.mjs --land <owner/repo> --title ... (same flags, no repo path)
//     Adds the row on a fresh copy of the default branch and pushes it there as you (ao/blueprint/land-roadmap.mjs),
//     so the row is on main before the helper branches off it. Pull main afterwards to see it. A building row added
//     this way is stamped as just started on this Mac (~/.bob/next/started.json), so ready.mjs does not offer it again
//     before its helper's first change; the stamp stops holding after 30 minutes (next/common.mjs).
//   Exit: 0 added · 1 refused · 2 usage error
//
// The plan in plain words has no field of its own in a row: it is kept in `what`, after the title ("<title>: <plan>").

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_NAME, nodeFs } from '../../ao/front-door/config.mjs';
import { blueprintDir, blueprintModules, hasBlueprint, pagePaths, readFlags, refreshBlueprint, runScript, writeRow } from '../../ao/blueprint/rows.mjs';

const MODULE = /^[A-Za-z0-9._-]{1,60}$/;
const refuse = (reason) => ({ ok: false, reason, text: `No row added: ${reason}.` });
export const NO_BLUEPRINT = 'has no Blueprint (docs/blueprint/blueprint.yaml), so there is no roadmap to add a row to. Run /bob UPGRADE in that project first';

/** The next free id for a module: R-<module>-<n>, n one past the highest R-<module>-<integer> row there. */
export function nextRowId(root, module, fs = nodeFs) {
  const prefix = `R-${module}-`;
  let top = 0;
  for (const f of fs.list(path.join(blueprintDir(root), 'rows'))) {
    if (!f.startsWith(prefix) || !f.endsWith('.yaml')) continue;
    const n = f.slice(prefix.length, -'.yaml'.length);
    if (/^\d{1,9}$/.test(n)) top = Math.max(top, Number(n));
  }
  return `${prefix}${top + 1}`;
}

// The two statuses a new row may have. building: made on the owner's go (the default). planned: not approved yet.
export const GO_STATUS = 'building';
export const NEW_ROW_STATUS = Object.freeze([GO_STATUS, 'planned']);

/**
 * The row as written: the template's fields, and a status and trigger that agree. building (the default): the owner
 * said go, and the trigger names that go. planned: nobody has said go yet, and the trigger says so.
 */
export function rowFor({ id, title, plan, pass, module, owner, milestone = null, serves = [], status = GO_STATUS, now }) {
  const what = plan && String(plan).trim() ? `${String(title).trim()}: ${String(plan).trim()}` : String(title ?? '').trim();
  // A planned row's trigger names no date: the scorecard reads the first date in a done row's trigger as the day of
  // the go (measures/maximizer.mjs goDay), and the day a row was proposed is not one.
  const trigger = status === GO_STATUS ? `the owner said go on ${now.slice(0, 10)}` : 'needs your go';
  return { id, what, module, milestone: milestone || null, capability: null, owner, date: null, trigger, done_when: String(pass ?? '').trim(), serves: servesList(serves), status, receipts: [] };
}

/** --serves as given ("O8,safety" or a list) → a clean list of ids. */
export const servesList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);

/**
 * Adds one row to the Blueprint at `root`: `building` (made on the owner's go) unless `status` says `planned`.
 * → { ok: true, id, status, changed: [files], text, notes } | { ok: false, reason, text }
 * `commit` names the commit the page is built at (none: the checkout's own HEAD).
 */
export function addRowNative({ root, title, plan = '', pass, module, owner, milestone = null, serves = [], status = GO_STATUS, now, commit = null, fs = nodeFs, run = runScript }) {
  if (!NEW_ROW_STATUS.includes(status)) return refuse(`a new row is ${NEW_ROW_STATUS.join(' or ')} (--status), not "${String(status).slice(0, 40)}"`);
  if (!hasBlueprint(root, fs)) return refuse(`${root} ${NO_BLUEPRINT}`);
  if (!String(title ?? '').trim()) return refuse('a row needs a title (--title)');
  if (!String(pass ?? '').trim()) return refuse('a row needs a pass test (--done-when): what must be true for it to be done');
  if (!MODULE.test(String(module ?? ''))) return refuse('a row needs the module it belongs to (--module, an id such as M1)');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(String(now ?? ''))) return refuse('the time must be an ISO time');
  const modules = blueprintModules(root, fs);
  if (modules === null) return refuse('docs/blueprint/blueprint.yaml can\'t be read');
  if (modules.length && !modules.includes(module)) return refuse(`the Blueprint has no module ${module} (it has ${modules.join(', ')})`);
  const id = nextRowId(root, module, fs);
  const row = rowFor({ id, title, plan, pass, module, owner: String(owner ?? '').trim() || 'owner', milestone, serves, status, now });
  const before = run('fact-twice-check.mjs', [root]);
  const w = writeRow(root, row, fs);
  if (!w.ok) return refuse(`the row ${id} can't be written (${w.reason})`);
  const checked = refreshBlueprint({ root, commit, now, run, factTwiceBefore: before });
  if (!checked.ok) {
    fs.remove(w.path);
    refreshBlueprint({ root, commit, now, run });
    return refuse(`adding row ${id} broke a Blueprint check, so it was taken out again: ${checked.problems.join(' ')}`);
  }
  const changed = [w.path, ...pagePaths(root), ...checked.refilled];
  const next = status === GO_STATUS ? `Put "Row: ${id}" in the helper's brief; its pull request's description carries that line.` : 'It needs the owner\'s go before anyone builds it.';
  return { ok: true, id, status, changed, notes: checked.notes, text: [`Row ${id} added (${status}): ${row.what}. ${next}`, ...checked.notes].join('\n') };
}

/**
 * The same, on a fresh copy of the base branch, pushed there as the owner (land-roadmap.mjs). `land` is its landRoadmap.
 * started({ repo, row, at }): called once a `building` row has landed, to stamp it as just started (next/common.mjs
 * stampStarted): the front door starts its helper next, and until that helper changes a file ready.mjs could not tell
 * the row from one nobody is building. A stamp that can't be written never undoes the row; the text says so.
 */
export async function addRowLanded({ repo, base = null, io, land, gitUrl, now, started = null, ...row }) {
  if (!REPO_NAME.test(String(repo ?? ''))) return refuse(`"${String(repo).slice(0, 80)}" names no repository (write it owner/name)`);
  if (!MODULE.test(String(row.module ?? ''))) return refuse('a row needs the module it belongs to (--module, an id such as M1)');
  const status = row.status ?? GO_STATUS;
  if (!NEW_ROW_STATUS.includes(status)) return refuse(`a new row is ${NEW_ROW_STATUS.join(' or ')} (--status), not "${String(status).slice(0, 40)}"`);
  let added = null;
  const files = async (dir, { head }) => {
    const r = addRowNative({ ...row, root: dir, now, commit: head.slice(0, 12) });
    if (!r.ok) return { ok: false, reason: r.reason };
    added = r;
    return { ok: true, paths: r.changed.map((f) => path.relative(dir, f)), notes: r.notes };
  };
  const into = base ?? await defaultBranchOf(io, repo);
  if (!into) return refuse(`the default branch of ${repo} can't be read`);
  const l = await land({ repo, base: into, files, message: `Roadmap: add a ${status} row to module ${row.module}`, io, ...(gitUrl ? { gitUrl } : {}) });
  if (!l.ok) return refuse(l.reason);
  let note = '';
  if (started && status === GO_STATUS) {
    try { started({ repo, row: added.id, at: new Date(now) }); } catch (e) { note = ` (It could not be marked as just started, ${String(e?.message ?? e).slice(0, 120)}: ready.mjs may offer it again before its helper's first change.)`; }
  }
  return { ok: true, id: added.id, commit: l.commit, text: `${added.text.split('\n')[0]} It is on ${into} (commit ${String(l.commit).slice(0, 7)}); pull ${into} to see it.${note}` };
}

async function defaultBranchOf(io, repo) {
  const r = await io.gh(['api', `repos/${repo}`]);
  if (r.code !== 0) return null;
  try { return JSON.parse(r.stdout)?.default_branch ?? null; } catch { return null; }
}

export function parseArgs(argv) {
  const o = readFlags(argv, {
    start: { json: false },
    values: { '--title': 'title', '--plan': 'plan', '--done-when': 'pass', '--module': 'module', '--owner': 'owner', '--milestone': 'milestone', '--serves': 'serves', '--status': 'status', '--now': 'now', '--land': 'land', '--base': 'base' },
    switches: { '--json': ['json', true] },
    positional: true,
  });
  if (o.error) return o;
  if (o.land ? o.pos.length !== 0 : o.pos.length !== 1) return { error: o.land ? 'with --land, name no repo path' : 'name the repo path (or --land <owner/repo>)' };
  [o.root] = o.pos;
  for (const [k, flag] of [['title', '--title'], ['pass', '--done-when'], ['module', '--module']]) if (!o[k]) return { error: `${flag} is needed` };
  return o;
}

const USAGE = 'usage: add-row-native.mjs <repo-path> | --land <owner/repo> [--base <branch>]  --title <what> --done-when <done when> --module <id> [--plan <words>] [--owner <who>] [--milestone <id>] [--serves <O1,safety>] [--status building|planned] [--now <ISO>] [--json]';

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.error) { console.error(`add-row-native: ${o.error}\n${USAGE}`); process.exit(2); }
  const now = o.now ?? new Date().toISOString();
  const row = { title: o.title, plan: o.plan, pass: o.pass, module: o.module, owner: o.owner, milestone: o.milestone, serves: servesList(o.serves), ...(o.status ? { status: o.status } : {}) };
  let r;
  if (o.land) {
    const [{ realIo }, { nativeConfig }, { landRoadmap }, { stampStarted, startedFile }, { homedir }] = await Promise.all([import('../../ao/review/io.mjs'), import('./config.mjs'), import('../../ao/blueprint/land-roadmap.mjs'), import('../next/common.mjs'), import('node:os')]);
    r = await addRowLanded({ ...row, repo: o.land, base: o.base ?? null, io: realIo(nativeConfig()), land: landRoadmap, now, started: (s) => stampStarted({ ...s, file: startedFile(homedir()) }) });
  } else r = addRowNative({ ...row, root: path.resolve(o.root), now });
  console.log(o.json ? JSON.stringify(r) : r.text);
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
