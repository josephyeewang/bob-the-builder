#!/usr/bin/env node
// Lessons become checks (roadmap step 6): once a week, gather the owner's corrections, review findings and repeat
// fixes (gather.mjs), group the repeats with a fresh model (group.mjs), and write ONE short list the owner ticks:
// each line is a repeated problem and a proposed check that would catch it automatically.
//
//   node orchestrate/native/lessons/lessons.mjs [--since 7d] [--repo owner/repo]... [--dir <repo folder>]...
//        [--extra <file or glob>]... [--skip memory|github|commits|extra]... [--model opus] [--effort high]
//
// Writes ~/.bob/lessons/<YYYY-MM-DD>.md (and the bundle it was made from, <YYYY-MM-DD>.bundle.json) and prints the
// path. It never changes any instructions, rules, memory or settings.
// Then, for each line the owner ticked in an earlier list and not proposed yet, it opens one pull request proposing a
// planned roadmap row for that check (propose.mjs: a fresh worktree of the target checkout, never its default branch,
// never a merge); the results are added under "Proposed checks" at the end of the new list. --dry-run only says what
// it would propose; --no-propose skips the step.
// Exit: 0 = written, every source read at least in part (a source read in part, such as one memory note that could
//       not be opened, is named in the list's Sources section and in the log, and is not a failure) · 1 = written, but
//       a source could not be read at all, or the grouping or a proposal failed (the list says which) · 2 = nothing
//       written (a bad option or settings file, or the list could not be saved).

import { appendFileSync, chmodSync, lstatSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { localDay, outDir, settings as readSettings } from './config.mjs';
import { gather } from './gather.mjs';
import { bobFolder, group, knownChecks as listChecks, ORCHESTRATE } from './group.mjs';
import { proposeTicked } from './propose.mjs';

const POINTERS_SHOWN = 6;
const STATUS_WORDS = { read: 'read', partial: 'read in part', missing: 'missing', failed: 'FAILED' };
const LAYER_WORDS = { global: 'global', bob: 'Bob', project: 'project' };

function pointersOf(g, byId) {
  const ps = [...new Set(g.evidence.map((id) => byId.get(id).pointer))];
  const shown = ps.slice(0, POINTERS_SHOWN).join('; ');
  return ps.length > POINTERS_SHOWN ? `${shown}; and ${ps.length - POINTERS_SHOWN} more` : shown;
}

/** The list the owner reads. */
export function render({ bundle, result, groupError = null, day }) {
  const byId = new Map(bundle.items.map((i) => [i.id, i]));
  const out = [`# Repeated problems, ${bundle.since} to ${day}`, '',
    'Tick the lines you want (change [ ] to [x]). A tick opens a proposed change (a pull request) on the next run; nothing merges without your go.', ''];
  if (groupError) out.push(`**The grouping failed: ${groupError}.** Nothing below was judged; the gathered items are in the bundle next to this file.`, '');
  else if (!bundle.items.length) out.push('Nothing was gathered, so there was nothing to group (see the sources below).', '');
  else if (!result.groups.length) out.push(`No problem came up twice on separate occasions among the ${bundle.items.length} items gathered.`, '');
  result?.groups?.forEach((g, i) => {
    const where = [g.layer ? `${LAYER_WORDS[g.layer]} layer` : 'layer not named', g.rung ? `rung ${g.rung}` : 'rung not named'].join(', ');
    const has = g.existing ? ` — already has a check: ${g.existing.path}${g.existing.confirmed ? '' : ' (not in the list of known checks; confirm it exists)'}` : '';
    const r31 = g.rule31 ? ' — this class came back after two fixes, so Rule 31 needs rung 3 or 4' : '';
    out.push(`${i + 1}. [ ] ${g.problem} — seen on ${g.occasions} occasions (${pointersOf(g, byId)}) — proposed check: ${g.proposal} (${where})${has}${r31} \`${g.class}\``);
  });
  if (result?.groups?.length) out.push('');
  out.push('## Sources', '');
  for (const s of bundle.sources) out.push(`- ${s.name}: ${STATUS_WORDS[s.status] ?? s.status}, ${s.items} item${s.items === 1 ? '' : 's'}${s.detail ? ` (${s.detail})` : ''}`);
  if (result?.noKnownChecks === 'broken-link') out.push('', 'Bob\'s own checks could not be listed: the skill link ~/.claude/skills/bob exists but points to nothing, so "already has a check" was not judged.');
  else if (result?.noKnownChecks === 'no-link') out.push('', 'Bob\'s own checks could not be listed: the skill link ~/.claude/skills/bob is missing, so "already has a check" was not judged.');
  else if (result?.noKnownChecks) out.push('', 'No checks were found in the Bob folder (~/.claude/skills/bob/..), so "already has a check" was not judged.');
  if (result?.dropped?.length) {
    out.push('', '## Left out by the code check', '');
    for (const d of result.dropped) out.push(`- \`${d.class}\`: ${d.why}`);
  }
  return `${out.join('\n')}\n`;
}

/** Refuses a folder inside the Bob checkout: the list is personal and must never land in the (public) repository. */
export function outsideRepo(dir, folders = [bobFolder(), ORCHESTRATE]) {
  let a = dir;
  try { a = realpathSync(dir); } catch { /* not made yet */ }
  for (const f of folders.filter(Boolean)) {
    let b = f;
    try { b = realpathSync(f); } catch { /* as given */ }
    const rel = relative(b, a);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error(`${dir} is inside the Bob folder; the lessons list is personal and is written only to ~/.bob/lessons`);
  }
}

const save = (file, text) => { writeFileSync(`${file}.tmp`, text, { mode: 0o600 }); renameSync(`${file}.tmp`, file); chmodSync(file, 0o600); };

export async function run({ argv = [], home = homedir(), io = null, now = new Date(), fs, knownChecks = null, readFile, propose = proposeTicked, print = console.log, warn = console.error } = {}) {
  let s;
  try { s = readSettings({ argv, home, readFile, now }); } catch (e) { warn(`lessons: ${e.message}`); return 2; }
  const theIo = io ?? realIo({ ghPath: 'gh', gitPath: 'git', claudePath: 'claude' });
  const bundle = await gather({ settings: s, io: theIo, fs, now });
  let result = { groups: [], dropped: [] };
  let groupError = null;
  const root = bobFolder(home);
  const known = knownChecks ?? listChecks(root);
  try { result = await group({ bundle, settings: s, io: theIo, knownChecks: known }); } catch (e) { groupError = String(e?.message ?? e).slice(0, 300); }
  if (!known.length) {
    let link = false;
    try { lstatSync(join(home, '.claude', 'skills', 'bob')); link = true; } catch { /* no link at all */ }
    result = { ...result, noKnownChecks: root ? 'none-found' : link ? 'broken-link' : 'no-link' };
  }
  const day = localDay(now);
  const dir = outDir(home);
  const file = join(dir, `${day}.md`);
  try {
    outsideRepo(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    save(join(dir, `${day}.bundle.json`), `${JSON.stringify({ ...bundle, result, ...(groupError ? { groupError } : {}) }, null, 1)}\n`);
    save(file, render({ bundle, result, groupError, day }));
  } catch (e) { warn(`lessons: could not save the list: ${e.message}`); return 2; }
  print(file);
  let proposeFailed = false;
  if (s.propose) {
    // The lists ticked so far (this one has no ticks yet) → one proposed check each, recorded so it is proposed once.
    let p;
    try { p = await propose({ home, to: s.proposeTo, dryRun: s.dryRun, privateWords: s.privateWords, now }); } catch (e) { p = { code: 2, lines: [`propose: ${e?.message ?? e}`] }; }
    proposeFailed = p.code !== 0;
    // stdout stays the list's path alone; what the proposer did goes to the log and into the list.
    for (const l of p.lines) warn(`lessons: ${l}`);
    const said = p.lines.filter((l) => !l.startsWith('no newly ticked'));
    if (said.length) try { appendFileSync(file, `\n## Proposed checks${s.dryRun ? ' (dry run: nothing opened)' : ''}\n\n${said.map((l) => `- ${l}`).join('\n')}\n`); } catch (e) { warn(`lessons: could not add the proposals to the list: ${e.message}`); }
  }
  // A source read in part is named (here and in the list's Sources section) but does not fail the run: one unreadable
  // note would otherwise turn the weekly job red every week. A source not read at all still does.
  const notWhole = bundle.sources.filter((x) => x.status === 'failed' || x.status === 'partial');
  for (const x of notWhole) warn(`lessons: ${x.name} ${STATUS_WORDS[x.status]}: ${x.detail ?? ''}`);
  if (groupError) warn(`lessons: the grouping failed: ${groupError}`);
  const failed = notWhole.filter((x) => x.status === 'failed');
  return failed.length || groupError || proposeFailed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`lessons: ${e?.message ?? e}`); process.exitCode = 2; });
}
