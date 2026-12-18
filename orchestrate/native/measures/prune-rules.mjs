#!/usr/bin/env node
// Stale rules are pruned (design v4 §1.2 P5.4): list the rules of a project that may be ready to go, one line per rule
// with the reason and the evidence, next to the count of rules and the count of checks. It is a proposal list only:
// it never edits a rule file, never commits and never posts anywhere. The owner decides; removing a rule is its own
// reviewed change.
//
//   node orchestrate/native/measures/prune-rules.mjs [--dir <repo folder>] [--file <rule file>]... [--repo owner/repo]
//        [--days 180]
//
// Rule files: each --file (relative to --dir), else rules.md if the folder has one, else AGENTS.md and CLAUDE.md.
// A RULE is a top-level list item, numbered or bulleted, whose text starts in bold (`12. **Title.** ...`,
// `31. \`SCRIPT\` — **Title** ...`, `- **Title** ...`: the first bold span begins within 60 characters and is the
// title); everything up to the next rule or heading is its text. Code blocks are skipped. When a file has numbered
// rules, only those count (its bold bullets are notes and sub-points).
//
// The three reasons:
//   superseded  its own text says it was superseded, replaced, retired or overruled by a named rule or decision
//               ("superseded by Rule 33", "replaced by D-040"), or another rule says it supersedes or replaces it
//               ("replaces Rule 13").
//   duplicated  its words are near-identical to an earlier rule's (75% or more of the two rules' distinct words are
//               shared, each rule having at least 8 such words; short words and common words are left out).
//   not cited   no commit message in the folder's history and no pull request title or description updated in the last
//               --days days names it, and its first line was last changed more than --days days ago (git blame). A rule
//               is named by "Rule N" (when the file numbers its rules once each; "Rules 30 and 31" names both) or by its
//               bold title (when the title has 3 or more words). A rule changed more recently is too new to judge: it
//               is counted, and the ones not named anywhere yet are listed apart, but not proposed.
// If the pull requests could not be read, "not cited" is not judged at all (a missing source is not evidence that a
// rule went unused); a folder with no GitHub remote is judged on commit messages alone, and the list says so.
//
// Exit: 0 = list printed, every source read · 1 = list printed, but a source failed (it says which) · 2 = cannot run.

import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realIo } from '../../ao/review/io.mjs';
import { json } from '../../ao/gate/github.mjs';
import { addDays, DAY_MS, localDay, parseOptions, repoOf, SEARCH_CAP, searchAll } from './common.mjs';

export const USAGE = 'usage: prune-rules.mjs [--dir <repo folder>] [--file <rule file>]... [--repo owner/repo] [--days 180]';
export const DEFAULT_DAYS = 180;
export const DUPLICATE_SHARE = 0.75;
export const DUPLICATE_MIN_WORDS = 8;
const SPEC = { dir: 'one', file: 'list', repo: 'one', days: 'one' };

// ---------- reading rules ----------

// A rule starts in bold: the first **bold** span begins within the item's first 60 characters (so a tag before it,
// as in "31. `SCRIPT` — **Title**", is allowed), and that span is its title.
const BOLD = /\*\*(.+?)\*\*/;
const BOLD_NEAR_START = 60;
const NUMBERED = /^(\d+)\.\s+(.*)$/;
const BULLET = /^[-*]\s+(.*)$/;
const startsBold = (body) => { const m = BOLD.exec(body); return m && m.index <= BOLD_NEAR_START ? m : null; };

/** A rule's bold title, without a trailing "(v2.27)" tag or end punctuation. */
export const cleanTitle = (t) => String(t).replace(/\s*\((?:v[\d.]+|[^)]*\d{4}[^)]*)\)\s*/gi, ' ').replace(/[\s.:;—–-]+$/, '').trim();

/**
 * The rules in one file's text. → [{ file, line, number, heading, title, text }] in file order (line counts from 1).
 */
export function parseRules(text, file) {
  const rules = [];
  let heading = '';
  let fence = false;
  let cur = null;
  const end = () => { if (cur) { cur.text = cur.text.trim(); rules.push(cur); cur = null; } };
  String(text).split('\n').forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; return; }
    if (fence) return;
    const h = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (h) { end(); heading = h[2].trim(); return; }
    const n = NUMBERED.exec(raw);
    const b = n ? null : BULLET.exec(raw);
    const bold = n || b ? startsBold(n ? n[2] : b[1]) : null;
    if (bold) {
      end();
      cur = { file, line: i + 1, number: n ? Number(n[1]) : null, heading, title: cleanTitle(bold[1]), text: n ? n[2] : b[1] };
      return;
    }
    if (cur) cur.text += `\n${raw}`;
  });
  end();
  // A file that numbers its rules uses bold bullets for notes and sub-points, so then only the numbered items are rules.
  if (rules.some((r) => r.number !== null)) rules.splice(0, rules.length, ...rules.filter((r) => r.number !== null));
  // A rule's id: "Rule N" when the file numbers its rules once each; otherwise the heading and number, or the title.
  const nums = rules.filter((r) => r.number !== null).map((r) => r.number);
  const unique = nums.length === new Set(nums).size;
  for (const r of rules) {
    r.unique = r.number !== null && unique;
    r.id = r.unique ? `Rule ${r.number}` : r.number !== null ? `${r.heading || 'list'} ${r.number}` : r.title;
  }
  return rules;
}

const STOP = new Set('the and for with that this are was were not but you your they them their its into from than then when what which who will would should could has have had any all each every one two can may must also only just more most such very off out our ours his her him she there here been being does did doing done how why per via'.split(' '));
/** The distinct words that carry a rule's meaning: lower case, 3+ letters, common words left out. */
export function words(text) {
  const t = String(text).toLowerCase().replace(/`[^`]*`/g, ' ').replace(/[*_~>#[\]()]/g, ' ');
  return new Set((t.match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)));
}

/** The share of two word sets' combined distinct words that both hold (Jaccard). */
export function overlapShare(a, b) {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both += 1;
  return both / (a.size + b.size - both);
}

/** Pairs of near-identical rules: the later rule is the duplicate of the earlier. → [{ rule, of, share }] */
export function duplicates(rules) {
  const ws = rules.map((r) => words(r.text));
  const out = [];
  for (let j = 0; j < rules.length; j += 1) {
    if (ws[j].size < DUPLICATE_MIN_WORDS) continue;
    for (let i = 0; i < j; i += 1) {
      if (ws[i].size < DUPLICATE_MIN_WORDS) continue;
      const share = overlapShare(ws[i], ws[j]);
      if (share >= DUPLICATE_SHARE) { out.push({ rule: rules[j], of: rules[i], share }); break; }
    }
  }
  return out;
}

const SUPERSEDED_BY = /\b(superseded|replaced|retired|overruled|obsoleted)\s+(?:by|in)\s+((?:Rule|Principle)\s+\d+[a-z]?|D-\d+)/i;
const SUPERSEDES = /\b(supersedes|replaces|retires|overrules)\s+Rule\s+(\d+)/gi;
const stripCode = (t) => String(t).replace(/`[^`]*`/g, ' ');

/** Rules whose text, or another rule's text, says they were superseded. → [{ rule, by, quote, where }] */
export function superseded(rules) {
  const out = [];
  const seen = new Set();
  for (const r of rules) {
    const m = SUPERSEDED_BY.exec(stripCode(r.text));
    if (m) { out.push({ rule: r, by: m[2], quote: m[0], where: 'its own text' }); seen.add(r); }
  }
  for (const a of rules) {
    for (const m of stripCode(a.text).matchAll(SUPERSEDES)) {
      const target = rules.find((r) => r.file === a.file && r.unique && r.number === Number(m[2]) && r !== a);
      if (target && !seen.has(target)) { out.push({ rule: target, by: a.id, quote: m[0], where: label(a) }); seen.add(target); }
    }
  }
  return out;
}

/** The rule numbers a text cites as "Rule N" or "Rules 30, 31 and 33". */
export function citedNumbers(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/\bRules?\s+(\d+(?:[a-z]|\([a-z0-9]+\))?(?:\s*(?:,|&|\/|\band\b|\bor\b)\s*\d+(?:[a-z]|\([a-z0-9]+\))?)*)/gi)) {
    for (const n of m[1].match(/\d+/g)) out.add(Number(n));
  }
  return out;
}

/** Whether a text names a rule: "Rule N" for a uniquely numbered rule, or its bold title of 3+ words. */
export function names(rule, text, nums = citedNumbers(text)) {
  if (rule.unique && nums.has(rule.number)) return true;
  const t = rule.title.toLowerCase();
  return t.split(/\s+/).length >= 3 && String(text).toLowerCase().includes(t);
}

/** How a rule can be named, in words: '"Rule 12" or its title'. */
export function citeWords(r) {
  const parts = [];
  if (r.unique) parts.push(`"Rule ${r.number}"`);
  if (r.title.split(/\s+/).length >= 3) parts.push('its title');
  return parts.join(' or ') || 'it (it has no number used once and no title of 3 or more words, so it can never be named; consider giving it one)';
}

// ---------- reading the repository ----------

/** Each line's last-change time (ms) in a file, from git blame. → Map(line → ms), or throws. */
export async function blameTimes(io, dir, file) {
  const r = await io.git(['-C', dir, 'blame', '-w', '-C', '--line-porcelain', '--', file]);
  if (r.code !== 0) throw new Error(`git blame ${file} failed (${r.code}): ${String(r.stderr).trim().slice(0, 200)}`);
  const times = new Map();
  let t = null;
  let line = 0;
  for (const l of r.stdout.split('\n')) {
    const h = /^[0-9a-f]{40} \d+ (\d+)/.exec(l);
    if (h) { line = Number(h[1]); continue; }
    const c = /^committer-time (\d+)/.exec(l);
    if (c) { t = Number(c[1]) * 1000; times.set(line, t); }
  }
  return times;
}

/** Commit messages in the window. → [text] */
export async function commitMessages(io, dir, sinceDay) {
  const r = await io.git(['-C', dir, 'log', `--since=${sinceDay}`, '--format=%s%n%b%x1e']);
  if (r.code !== 0) throw new Error(`git log failed (${r.code}): ${String(r.stderr).trim().slice(0, 200)}`);
  return r.stdout.split('\x1e').map((s) => s.trim()).filter(Boolean);
}

/** Pull request titles and descriptions updated from `sinceDay` to `toDay` (both included). → { texts, partial } */
export async function prTexts(io, repo, sinceDay, toDay) {
  const what = `list the pull requests of ${repo}`;
  const { list, partial } = await searchAll(async (range) => json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'all', '--search', `updated:${range}`, '--limit', String(SEARCH_CAP), '--json', 'number,title,body']), what), sinceDay, toDay);
  return { texts: list.map((p) => `${p.title ?? ''}\n${p.body ?? ''}`), partial };
}

const SCRIPT_EXT = /\.(mjs|cjs|js|ts|sh|py|rb)$/;
export const isTest = (p) => /(^|\/)[^/]*[._](test|spec)\.[a-z]+$/.test(p) || /(^|\/)test_[^/]*\.py$/.test(p);
/** The checks a repository holds: test files anywhere, and scripts under any scripts/ folder (tests not counted twice). */
export function countChecks(paths) {
  let tests = 0;
  let scripts = 0;
  for (const p of paths) {
    if (isTest(p)) tests += 1;
    else if (/(^|\/)scripts\//.test(p) && SCRIPT_EXT.test(p)) scripts += 1;
  }
  return { tests, scripts };
}

// ---------- the list ----------

/**
 * Judge the rules. Pure: every outside reading is handed in.
 *   files: [{ file, text, times: Map | null }]; messages: [text]; prs: { texts } | null (null = could not be read,
 *   so "not cited" is not judged); noRepo: true when the folder has no GitHub repository; now: Date; days.
 * → { rules, proposals: [{ rule, reason, evidence }], young: [rule], youngUncited: [rule], citedJudged: bool }
 */
export function judge({ files, messages, prs, noRepo = false, now, days = DEFAULT_DAYS }) {
  const rules = files.flatMap((f) => parseRules(f.text, f.file).map((r) => ({ ...r, changed: f.times?.get(r.line) ?? null })));
  const proposals = [];
  const add = (rule, reason, evidence) => {
    const p = proposals.find((x) => x.rule === rule);
    if (p) { p.reason += `; ${reason}`; p.evidence += `; ${evidence}`; } else proposals.push({ rule, reason, evidence });
  };
  for (const s of superseded(rules)) add(s.rule, 'superseded', `${s.where} reads "${s.quote}"`);
  for (const d of duplicates(rules)) add(d.rule, 'duplicated', `${Math.round(d.share * 100)}% of its words are shared with ${label(d.of)}`);
  const citedJudged = prs !== null || noRepo;
  const young = [];
  const youngUncited = [];
  if (citedJudged) {
    const texts = [...messages, ...(prs?.texts ?? [])].map((t) => ({ t, nums: citedNumbers(t) }));
    const cutoff = now.getTime() - days * DAY_MS;
    for (const r of rules) {
      const cited = texts.some(({ t, nums }) => names(r, t, nums));
      if (r.changed === null || r.changed > cutoff) { young.push(r); if (!cited) youngUncited.push(r); continue; }
      if (!cited) add(r, `not cited for ${days} days`, `last changed ${localDay(new Date(r.changed))}; no commit message${noRepo ? '' : ' or pull request'} since ${localDay(new Date(cutoff))} names ${citeWords(r)}`);
    }
  }
  return { rules, proposals, young, youngUncited, citedJudged };
}

const clip = (s, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const label = (r) => `${r.file} ${r.id}${r.title && r.id !== r.title ? ` "${clip(r.title)}"` : ''}`;

export function render({ dir, day, result, checks, sources, days = DEFAULT_DAYS }) {
  const { rules, proposals, young, youngUncited, citedJudged } = result;
  const perFile = [...new Set(rules.map((r) => r.file))].map((f) => `${f} ${rules.filter((r) => r.file === f).length}`).join(', ');
  const out = [`# Rules that may be ready to remove: ${dir}, ${day}`, '',
    'Proposals only. Nothing here edits a rule file; removing a rule is its own reviewed change.', '',
    `Rules: ${rules.length}${perFile ? ` (${perFile})` : ''} · checks: ${checks.scripts} scripts, ${checks.tests} test files`, ''];
  if (!proposals.length) out.push('No rule is superseded, duplicated or uncited by the tests below.', '');
  proposals.forEach((p, i) => out.push(`${i + 1}. ${label(p.rule)} (line ${p.rule.line}) — ${p.reason} — ${p.evidence}`));
  if (proposals.length) out.push('');
  if (!citedJudged) out.push(`"Not cited" was not judged: the pull requests could not be read, and a source that failed is not evidence a rule went unused.`, '');
  else if (young.length) {
    out.push(`${young.length} rule${young.length === 1 ? ' was' : 's were'} changed in the last ${days} days, too new for the "not cited" test.${youngUncited.length ? ` Not named anywhere yet (shown, not proposed): ${youngUncited.map((r) => r.id).join(', ')}.` : ''}`, '');
  }
  out.push('## What was read', '');
  for (const s of sources) out.push(`- ${s}`);
  return `${out.join('\n')}\n`;
}

// ---------- the command ----------

/** The rule files a folder's rules live in, as prune-rules and the scorecard read them: rules.md when tracked, else
 *  AGENTS.md and CLAUDE.md (those tracked). */
/** The code of pruneList's error when the folder has no rule file: nothing to judge, which the scorecard says plainly. */
export const NO_RULE_FILE = 'NO_RULE_FILE';
export const ruleFiles = (tracked) => (tracked.includes('rules.md') ? ['rules.md'] : ['AGENTS.md', 'CLAUDE.md'].filter((f) => tracked.includes(f)));

/**
 * Read a repository and judge its rules: what the command prints, and what the monthly scorecard's Learning section
 * shows. Throws a plain reason when it cannot run at all (not a git repository, no rule file, an unreadable rule file
 * or commit history). → { dir, result, checks, sources, failed }
 */
export async function pruneList({ io, dir, files: named = null, repo = null, now = new Date(), days = DEFAULT_DAYS, readFile = (f) => readFileSync(f, 'utf8') }) {
  const top = await io.git(['-C', dir, 'rev-parse', '--show-toplevel']);
  if (top.code !== 0) throw new Error(`${dir} is not a git repository`);
  const ls = await io.git(['-C', dir, 'ls-files']);
  if (ls.code !== 0) throw new Error(`git ls-files failed in ${dir}`);
  const tracked = ls.stdout.split('\n').filter(Boolean);
  const names0 = named ?? ruleFiles(tracked);
  if (!names0.length) throw Object.assign(new Error(`no rule file named, and ${dir} has no rules.md, AGENTS.md or CLAUDE.md`), { code: NO_RULE_FILE });
  const sources = [];
  let failed = false;
  const files = [];
  for (const name of names0) {
    const rel = isAbsolute(name) ? relative(dir, name) : name;
    let text;
    try { text = readFile(join(dir, rel)); } catch (e) { throw new Error(`can't read ${rel} (${e?.code ?? e?.message})`); }
    let times = null;
    try { times = await blameTimes(io, dir, rel); } catch (e) { failed = true; sources.push(`${rel}: its history could not be read (${e.message}), so its rules are treated as too new to judge`); }
    files.push({ file: rel, text, times });
  }
  const sinceDay = localDay(addDays(now, -days));
  const messages = await commitMessages(io, dir, sinceDay);
  sources.push(`commit messages since ${sinceDay}: ${messages.length}`);
  const theRepo = repo ?? await repoOf(io, dir);
  let prs = null;
  if (!theRepo) sources.push('pull requests: none read (the folder has no GitHub remote), so "not cited" uses commit messages alone');
  else {
    try {
      prs = await prTexts(io, theRepo, sinceDay, localDay(addDays(now, 1)));
      sources.push(`pull requests in ${theRepo} updated since ${sinceDay}: ${prs.texts.length}${prs.partial ? ` (read in part: one day held ${SEARCH_CAP} or more, more than GitHub's search returns, so "not cited" was not judged)` : ''}`);
      if (prs.partial) { prs = null; failed = true; }
    } catch (e) { failed = true; sources.push(`pull requests in ${theRepo}: FAILED (${e.message})`); }
  }
  const result = judge({ files, messages, prs, noRepo: !theRepo, now, days });
  for (const f of files) sources.unshift(`${f.file}: ${result.rules.filter((r) => r.file === f.file).length} rules`);
  return { dir, result, checks: countChecks(tracked), sources, failed };
}

export async function run({ argv = [], io = null, now = new Date(), readFile = (f) => readFileSync(f, 'utf8'), print = console.log, warn = console.error } = {}) {
  let o;
  try { o = parseOptions(argv, SPEC, USAGE); } catch (e) { warn(`prune-rules: ${e.message}`); return 2; }
  const days = o.days === undefined ? DEFAULT_DAYS : Number(o.days);
  if (!Number.isInteger(days) || days < 1) { warn('prune-rules: --days needs a whole number of days, like 180'); return 2; }
  const theIo = io ?? realIo({ ghPath: 'gh', gitPath: 'git', claudePath: 'claude' });
  const dir = resolve(o.dir ?? '.');
  let got;
  try { got = await pruneList({ io: theIo, dir, files: o.file ?? null, repo: o.repo ?? null, now, days, readFile }); } catch (e) { warn(`prune-rules: ${e.message}`); return 2; }
  print(render({ dir, day: localDay(now), result: got.result, checks: got.checks, sources: got.sources, days }).trimEnd());
  return got.failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { console.error(`prune-rules: ${e?.message ?? e}`); process.exitCode = 2; });
}
