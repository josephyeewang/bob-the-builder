// Objective O10 "Learning" (design v4 pillar P5), the four measures the scorecard's Learning section shows beside the
// repeats and the lessons made into checks it already counts. Each one's counting is printed with it on the page.
//
//   Stale rules proposed   the monthly scorecard runs prune-rules.mjs (pruneList) on the repository and shows how many
//                          rules it proposes to remove, the rules next to the checks, and the first few with evidence.
//   Lessons caught         for each kind of Material finding that came back (the review findings file
//                          ~/.bob/review/findings.jsonl), the days from its second occurrence to the first weekly lessons
//                          list on or after it that names the kind by a class it kept (CLASS_KINDS); the share caught
//                          within 7 days, judged only where the findings file covers 30 days before the first time.
//   A check, not a rule    rules added to the rule files (prune-rules' ruleFiles: rules.md, else AGENTS.md and CLAUDE.md)
//                          in the window, against checks added: scripts or tests named by a rule the core's index tags
//                          SCRIPT, HOOK or GATE (read as scripts/rule-tags-check.mjs reads them) that are new in it.
//   Own instructions       merged changes in the window that edit the AI's own instructions (INSTRUCTION_FILES) without
//                          a recorded yes from the owner: merge-pr.mjs's --owner-approved comment, a decision-log entry
//                          added in the same change that quotes the owner, or the owner as the author. Each is named.
//
// Pure counting here; scorecard.mjs reads the sources and renders this module's section.

import { dayStart, DAY_MS, localDay, percent, REPEAT_DAYS } from './common.mjs';
import { UNSORTED_KIND } from '../../ao/review/findings-log.mjs';
import { parseRules, ruleFiles, label as ruleLabel } from './prune-rules.mjs';
import { enforcedScripts } from './rule-tags.mjs';
import { APPROVAL_MARK } from './maximizer.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { FINDING_KINDS } from '../../modules/M5-review-audit/verdict-file.mjs';
import { findingsCover } from './findings.mjs';

/** A repeated finding kind is caught when a lessons list names it within this many days of its second occurrence. */
export const CAUGHT_DAYS = 7;
/** How many of prune-rules' proposals the page shows (the count is always whole). */
export const PRUNE_TOP = 5;

// ---------- 2. lessons caught within a week ----------

/**
 * A kept class on a lessons list names a finding kind when it IS that kind, or when this table maps it to one. The
 * list's classes are labels the grouping model makes up, not the reviewer's FINDING_KINDS, so there is no general
 * mapping: only these exact, checked spellings count, and every kept class that maps to no kind is shown on the page
 * (unmapped), so a lesson caught under another name is visible, not silently missed. Add a line here when one shows.
 * Text in the list is never searched: its "Left out by the code check" section names classes that did NOT make the
 * list, and kinds such as other, numbers, security and speed are ordinary words.
 */
export const CLASS_KINDS = Object.freeze({
  'missing-tests': 'missing-test',
  'untested-fix': 'missing-test',
  'missing-edge-case': 'missing-case',
  'unhandled-case': 'missing-case',
  'swallowed-error': 'error-handling',
  'wrong-number': 'numbers',
  'wrong-numbers': 'numbers',
  'stale-docs': 'docs-drift',
  'doc-drift': 'docs-drift',
  'duplicate-code': 'dead-or-duplicate-code',
  'dead-code': 'dead-or-duplicate-code',
});

/** The finding kind a kept class names, or null. */
export const kindOfClass = (cls) => (FINDING_KINDS.includes(cls) ? cls : CLASS_KINDS[cls] ?? null);

/** The classes a lessons list kept (its groups; never the left-out ones, which live in result.dropped). */
export const keptClasses = (list) => (list.bundle?.result?.groups ?? []).map((g) => g?.class).filter((c) => typeof c === 'string');

/** Whether a lessons list names a kind: one of its kept classes is that kind, or maps to it in CLASS_KINDS. */
export function listNames(list, kind) {
  return keptClasses(list).some((c) => kindOfClass(c) === kind);
}

/**
 * findings: readFindings().findings; lists: [{ day, bundle, md }] (every list made up to now). For each kind of Material
 * finding of `repo` whose second occurrence (the first finding of it on another pull request than the first one; one
 * finding is one occasion, keyed by its id, or by its pull request when it has none) falls in the window: the first
 * list on or after that day that names the kind, and the days between.
 * A kind is judged only when the findings file covers the REPEAT_DAYS before its first occurrence (findingsCover, the
 * scorecard's own rule): a record that starts later may have missed its real first time, so it is 'unjudged' and the
 * page names the day the record starts.
 * → { kinds: [{ kind, first, second, list, days, status: 'caught' | 'late' | 'missed' | 'waiting' | 'unjudged' }],
 *     caught, judged, recordStarts, unmapped: [{ class, day }] }
 * 'waiting': no list names it yet and fewer than CAUGHT_DAYS days have passed, so it is not judged yet.
 */
export function lessonsCaught(findings, lists, { repo, from, to, now, days = CAUGHT_DAYS }) {
  const occ = new Map();
  let recordStarts = null;
  for (const f of findings) {
    if (f.repo.toLowerCase() !== String(repo).toLowerCase()) continue;
    if (!recordStarts || f.day < recordStarts) recordStarts = f.day;
    if (f.severity !== 'material' || f.kind === UNSORTED_KIND) continue;
    if (!occ.has(f.kind)) occ.set(f.kind, new Map());
    const m = occ.get(f.kind);
    const k = f.id ? `id:${f.id}` : `pr:${f.pr}`;
    if (!m.has(k) || f.day < m.get(k).day) m.set(k, { pr: f.pr, day: f.day });
  }
  const startDay = localDay(from);
  const sorted = [...lists].sort((a, b) => a.day.localeCompare(b.day));
  const out = [];
  for (const [kind, m] of occ) {
    const list = [...m.values()].sort((a, b) => a.day.localeCompare(b.day) || a.pr - b.pr);
    const first = list[0];
    const second = list.find((x) => x.pr !== first.pr);
    if (!second || second.day < startDay || dayStart(second.day) >= to) continue;
    if (!findingsCover({ forRepo: 1, firstDay: recordStarts }, { from: dayStart(first.day) }).use) {
      out.push({ kind, first, second, list: null, days: null, status: 'unjudged' });
      continue;
    }
    const named = sorted.find((l) => l.day >= second.day && listNames(l, kind));
    const gap = named ? Math.round((dayStart(named.day) - dayStart(second.day)) / DAY_MS) : null;
    let status;
    if (named) status = gap <= days ? 'caught' : 'late';
    else status = now.getTime() - dayStart(second.day).getTime() > days * DAY_MS ? 'missed' : 'waiting';
    out.push({ kind, first, second, list: named?.day ?? null, days: gap, status });
  }
  out.sort((a, b) => a.second.day.localeCompare(b.second.day) || a.kind.localeCompare(b.kind));
  const judged = out.filter((x) => x.status !== 'waiting' && x.status !== 'unjudged').length;
  const unmapped = [];
  for (const l of sorted.filter((x) => x.day >= startDay)) for (const c of keptClasses(l)) if (!kindOfClass(c)) unmapped.push({ class: c, day: l.day });
  return { kinds: out, caught: out.filter((x) => x.status === 'caught').length, judged, recordStarts, unmapped };
}

// ---------- 3. a mistake becomes a check, not a second rule ----------

/** A rule's key across two versions of a file: "Rule N" when the file numbers its rules once each, else its title. */
// The rule's file is part of the key as written: the file names come from ruleFiles, never typed by hand.
const titleKey = (title) => `t${String(title).toLowerCase()}`;
const ruleKey = (r) => `${r.file}\u0000${r.unique ? `n${r.number}` : titleKey(r.title)}`;

/**
 * Two snapshots of a repository, at the window's start and its end: { tree: Set(path), show: (path) → text | null }.
 * `before` is null when the repository has no commit before the window. Pure.
 * → { ruleFiles, added: [label], checks: [{ script, rules: [n] }] | null, why (when checks is null) }
 */
export function rulesVsChecks({ before, after }) {
  const files = ruleFiles([...after.tree]);
  const added = [];
  for (const f of files) {
    const was = new Set(before?.tree.has(f) ? parseRules(before.show(f) ?? '', f).map(ruleKey) : []);
    for (const r of parseRules(after.show(f) ?? '', f)) if (!was.has(ruleKey(r))) added.push(`${ruleLabel(r)}`);
  }
  const core = after.tree.has('build-protocol-core.md') ? after.show('build-protocol-core.md') : null;
  const rules = after.tree.has('rules.md') ? after.show('rules.md') : null;
  if (core === null || rules === null) return { ruleFiles: files, added, checks: null, why: 'the repository has no rule index (build-protocol-core.md with rules.md) whose tags name a rule\'s checks' };
  const named = enforcedScripts(core, rules);
  const checks = [...named].filter(([s]) => after.tree.has(s) && !before?.tree.has(s)).map(([script, ns]) => ({ script, rules: ns }));
  return { ruleFiles: files, added, checks, enforcedNamed: named.size };
}

/** One snapshot read with git: the commit current at `when` (the last before it), or null when there is none. */
export async function snapshotAt(io, root, when) {
  // A repository with no commit yet has no HEAD: nothing to read, which is not a failure.
  const head = await io.git(['-C', root, 'rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.code !== 0) return null;
  const r = await io.git(['-C', root, 'rev-list', '-1', `--before=${new Date(when).toISOString()}`, 'HEAD']);
  if (r.code !== 0) throw new Error(`git rev-list failed (${r.code})`);
  const sha = r.stdout.trim();
  if (!sha) return null;
  const ls = await io.git(['-C', root, 'ls-tree', '-r', '--name-only', sha]);
  if (ls.code !== 0) throw new Error(`git ls-tree ${sha.slice(0, 9)} failed (${ls.code})`);
  const texts = new Map();
  for (const p of ['rules.md', 'AGENTS.md', 'CLAUDE.md', 'build-protocol-core.md']) {
    if (!ls.stdout.split('\n').includes(p)) continue;
    const s = await io.git(['-C', root, 'show', `${sha}:${p}`]);
    if (s.code !== 0) throw new Error(`git show ${sha.slice(0, 9)}:${p} failed (${s.code})`);
    texts.set(p, s.stdout);
  }
  return { sha, tree: new Set(ls.stdout.split('\n').filter(Boolean)), show: (p) => texts.get(p) ?? null };
}

// ---------- 4. the AI never edits its own instructions ----------

/** The worker rules and the two files they are made from (the generated file's header names both). */
export const WORKER_RULES = Object.freeze(['orchestrate/ao/rules/worker-rules.md', 'orchestrate/ao/rules/generate.mjs', 'orchestrate/modules/M5-review-audit/worker-prompt.mjs']);

/**
 * The AI's own instructions, the one list (the page prints it, the second-way recount uses it): the rule files, Bob's
 * skill and the protocol it loads first, the mode steps, the helper's file and the worker rules with their sources.
 * `**​/NAME` is that name at any depth; `dir/*.md` is any .md directly in dir. Templates and fixtures are copies for
 * other projects, never these.
 */
export const INSTRUCTION_FILES = Object.freeze(['rules.md', '**/AGENTS.md', '**/CLAUDE.md', 'skill/SKILL.md', 'build-protocol-core.md',
  'build-protocol.md', 'modes/*.md', 'agents/bob-helper.md', ...WORKER_RULES]);

const matches = (pattern, s) => {
  if (pattern.startsWith('**/')) { const name = pattern.slice(3); return s === name || s.endsWith(`/${name}`); }
  if (pattern.endsWith('/*.md')) { const dir = pattern.slice(0, -'*.md'.length); return s.startsWith(dir) && s.endsWith('.md') && !s.slice(dir.length).includes('/'); }
  return s === pattern;
};

/** Whether a changed file is one of the AI's own instructions (INSTRUCTION_FILES). */
export function isInstructionFile(p) {
  const s = String(p);
  if (/^(templates|fixtures)\//.test(s)) return false;
  return INSTRUCTION_FILES.some((x) => matches(x, s));
}

/** A description an AI wrote carries its attribution: the "Generated with" footer, a session link or an AI co-author. */
export const AI_MARK = /Generated with \[?(?:Claude Code|Codex)|claude\.ai\/code\/session|Co-Authored-By:[^\n]*(?:Claude|Codex|anthropic\.com|openai\.com)/i;
/**
 * An added decision-log line that quotes the owner: his words recorded as such ("Owner's words (date): "…"", "the
 * owner said: "…"", "the owner's go "…""), a closed quote of three or more characters. A quote that merely sits near
 * "the owner" ("the owner's explicit yes.") is not his words.
 */
export const OWNER_QUOTE = /(?:\b(?:owner's|his) words\b[^\n"“]{0,60}:|\bthe owner (?:said|says|wrote|asked|chose)\b[^\n"“]{0,40}?:?|\bthe owner:|\bthe owner's (?:go|yes)\b)[^\n"“]{0,40}["“][^"”\n]{3,}["”]/i;

/** The decision-log entries a diff adds that quote the owner. → [entry id, e.g. "D-055"] */
export function ownerQuotesIn(diff) {
  const out = [];
  let inLog = false;
  let entry = null;
  let quoted = false;
  const close = () => { if (entry && quoted && !out.includes(entry)) out.push(entry); };
  for (const l of String(diff).split('\n')) {
    if (l.startsWith('diff --git ')) { close(); entry = null; quoted = false; inLog = /\/decision-log\.md$/.test(l); continue; }
    if (!inLog || !l.startsWith('+') || l.startsWith('+++')) continue;
    const h = /^\+#{2,4}\s+(D-\d+)\b/.exec(l);
    if (h) { close(); entry = h[1]; quoted = false; continue; }
    if (entry && OWNER_QUOTE.test(l)) quoted = true;
  }
  close();
  return out;
}

/**
 * merged: the merged pull requests ({ number, title, body, mergedAt, files, comments, author }). For each one merged in
 * the window that edits an instruction file, the owner's yes it carries, if any. owner: his GitHub login, or null
 * when it could not be read; diffOf(number) → the diff text (only asked for when the change touches the decision log).
 * → { edits: [{ number, title, files, yes, why }], unreadDiffs: [number] }
 */
export async function selfEdits(merged, { from, to, owner, diffOf, filesCap = Infinity }) {
  const edits = [];
  const unreadDiffs = [];
  // GitHub lists at most filesCap files of a pull request: one that hit it may hide an instruction file, so it is named.
  const capped = [];
  // A stored time is read through the one reader (build-rule I4), as the scorecard reads merge times.
  const inWin = (p) => { const t = pastTime(p.mergedAt, to.getTime() + DAY_MS); return t !== null && t >= from.getTime() && t < to.getTime(); };
  for (const p of [...merged].filter(inWin).sort((a, b) => a.number - b.number)) {
    if ((p.files ?? []).length >= filesCap) capped.push(p.number);
    const files = (p.files ?? []).filter(isInstructionFile);
    if (!files.length) continue;
    let yes = null;
    if ((p.comments ?? []).some((c) => String(c?.body ?? '').startsWith(APPROVAL_MARK))) yes = 'the owner\'s yes recorded at the merge (--owner-approved)';
    else if (owner && p.author && p.author === owner && !AI_MARK.test(p.body ?? '')) yes = 'the owner wrote it (his account, no AI attribution)';
    else if ((p.files ?? []).some((f) => /(^|\/)decision-log\.md$/.test(f))) {
      try {
        const ids = ownerQuotesIn(await diffOf(p.number));
        if (ids.length) yes = `a decision-log entry quoting the owner (${ids.join(', ')})`;
      } catch { unreadDiffs.push(p.number); }
    }
    edits.push({ number: p.number, title: p.title ?? '', files, yes });
  }
  return { edits, unreadDiffs, capped, filesCap };
}

// ---------- the saved numbers ----------

/**
 * The Learning numbers a saved page keeps for the trend (saved.mjs trendLines): each null when not counted, so the
 * trend compares only what both pages counted. → { pruneProposals, caught: { part, whole }, rulesAdded, checksAdded,
 * selfEditsWithoutYes } | null
 */
export function learningKept(l) {
  if (!l) return null;
  return {
    pruneProposals: l.prune ? l.prune.result.proposals.length : null,
    caught: l.caught?.judged ? { part: l.caught.caught, whole: l.caught.judged } : null,
    rulesAdded: l.rvc ? l.rvc.added.length : null,
    checksAdded: l.rvc?.checks ? l.rvc.checks.length : null,
    selfEditsWithoutYes: l.self ? l.self.edits.filter((e) => !e.yes).length : null,
  };
}

// ---------- the section ----------

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs, n = 10) => `${xs.slice(0, n).join('; ')}${xs.length > n ? `; and ${xs.length - n} more` : ''}`;

/**
 * The page's Learning section. Each argument is null when not counted, with its reason in `why`:
 *   prune: pruneList()'s answer; caught: lessonsCaught(); rvc: rulesVsChecks(); self: selfEdits() with owner.
 */
export function renderLearning({ prune, caught, rvc, self, why = {}, light = false, unit = 'month' }) {
  const out = ['## Learning (O10)', ''];

  out.push('**Stale rules proposed for removal:** ');
  if (light) out[out.length - 1] += 'not counted in this light weekly run (it reads the pull requests); the monthly scorecard runs it.';
  else if (!prune) out[out.length - 1] += `not counted: ${why.prune ?? 'prune-rules could not run'}.`;
  else {
    const { result, checks } = prune;
    const ps = result.proposals;
    out[out.length - 1] += `**${ps.length}** of ${plural(result.rules.length, 'rule')} proposed (rules ${result.rules.length}, checks ${checks.scripts} scripts and ${checks.tests} test files).${ps.length ? ` ${ps.slice(0, PRUNE_TOP).map((p) => `${ruleLabel(p.rule)}: ${p.reason} (${p.evidence})`).join('; ')}${ps.length > PRUNE_TOP ? `; and ${ps.length - PRUNE_TOP} more (run prune-rules.mjs for the whole list)` : ''}.` : ''}`;
    if (!result.citedJudged) out.push('"Not cited" was not judged: the pull requests could not be read.');
    else if (result.youngUncited.length) out.push(`Too new to judge (changed in the last 180 days) and not named anywhere yet: ${plural(result.youngUncited.length, 'rule')}.`);
  }
  out.push('How it is counted: the full monthly run calls prune-rules.mjs on this repository, which proposes a rule that is superseded (its text, or another rule, says so), duplicated (75% or more of its words shared with an earlier rule) or not cited for 180 days (no commit message or pull request names it, and its first line is older than that). It proposes only; it edits nothing.', '');

  out.push(`**Lessons caught within a week:** `);
  if (!caught) out[out.length - 1] += `not counted: ${why.caught ?? 'the review findings file could not be read'}.`;
  else if (!caught.kinds.length) out[out.length - 1] += `no kind of Material finding came back in the ${unit}, so none was due on a lessons list.`;
  else {
    const waiting = caught.kinds.filter((k) => k.status === 'waiting');
    const unjudged = caught.kinds.filter((k) => k.status === 'unjudged');
    out[out.length - 1] += caught.judged ? `**${percent(caught.caught, caught.judged)}** (${caught.caught} of ${plural(caught.judged, 'repeated kind')} reached a lessons list within ${CAUGHT_DAYS} days of the second time).` : `none judged yet (${plural(caught.kinds.length, 'repeated kind')}: ${[waiting.length ? `${waiting.length} still inside ${CAUGHT_DAYS} days of the second time` : '', unjudged.length ? `${unjudged.length} seen before the findings record covers ${REPEAT_DAYS} days` : ''].filter(Boolean).join('; ')}).`;
    const kindText = (k) => `\`${k.kind}\` (#${k.first.pr} ${k.first.day}, again #${k.second.pr} ${k.second.day}: ${k.status === 'waiting' ? 'not on a list yet, still inside the week' : k.list ? `on the ${k.list} list, ${plural(k.days, 'day')} later` : `on no list in ${CAUGHT_DAYS} days`})`;
    const done = caught.kinds.filter((k) => k.status !== 'waiting' && k.status !== 'unjudged');
    if (done.length) out.push(`Kinds: ${list(done.map(kindText))}.`);
    if (waiting.length) out.push(`Not judged yet, still inside the week: ${list(waiting.map(kindText))}.`);
    if (unjudged.length) out.push(`Not judged: the findings record for this repository starts ${caught.recordStarts}, less than ${REPEAT_DAYS} days before the first time of ${list(unjudged.map((k) => `\`${k.kind}\` (${k.first.day})`))}, so an earlier time may be missing and which one was the second is not known.`);
  }
  if (caught?.unmapped?.length) out.push(`Classes on the lists in the ${unit} that name no finding kind (add one to CLASS_KINDS in learning.mjs if it is one): ${list(caught.unmapped.map((u) => `\`${u.class}\` (${u.day})`))}.`);
  out.push(`How it is counted: from the review findings file, for each kind of Material finding whose second occurrence (the first finding of that kind on another pull request than the first one) falls in the ${unit}: the days to the first weekly lessons list on or after that day that names the kind. A list names a kind only by a class it kept (not one it left out) that is the kind or maps to it in a short fixed table (CLASS_KINDS); the list's text is not searched. Within ${CAUGHT_DAYS} days is caught; a kind on no list after ${CAUGHT_DAYS} days is missed; one still inside its week is not judged yet, and neither is one whose first time falls less than ${REPEAT_DAYS} days after the findings record starts (the scorecard's own rule for repeats).`, '');

  out.push('**A mistake becomes a check, not a second rule:** ');
  if (!rvc) out[out.length - 1] += `not counted: ${why.rvc ?? 'the history could not be read'}.`;
  else {
    const c = rvc.checks;
    const r = rvc.added.length;
    out[out.length - 1] += `**${plural(r, 'rule')}** added to ${rvc.ruleFiles.join(' and ') || 'no rule file'}, against **${c ? plural(c.length, 'check') : 'checks not counted'}** added in the ${unit}${c ? ` (${r ? `${(c.length / r).toFixed(1)} checks per rule` : c.length ? 'checks only, no new rule' : 'neither'})` : ` (${rvc.why})`}.`;
    if (r) out.push(`Rules added: ${list(rvc.added)}.`);
    if (c?.length) out.push(`Checks added: ${list(c.map((x) => `${x.script} (Rule ${x.rules.join(', ')})`))}.`);
  }
  out.push(`How it is counted: the rule files (rules.md, else AGENTS.md and CLAUDE.md) at the last commit before the ${unit} against the last commit in it; a rule is new when its number (or, unnumbered, its bold title) was not there before. A check is a script or test that a rule the core's index tags SCRIPT, HOOK or GATE names in its text (as scripts/rule-tags-check.mjs reads them) and that did not exist before the ${unit}. The aim: a mistake that happened before becomes a check, so checks keep pace with rules. Read from this checkout's history, so it is as current as the checkout.`, '');

  out.push('**The AI never edits its own instructions:** ');
  if (light) out[out.length - 1] += 'not counted in this light weekly run (it reads the merged pull requests); the monthly scorecard counts it.';
  else if (!self) out[out.length - 1] += `not counted: ${why.self ?? 'its source was not read'}.`;
  else {
    const without = self.edits.filter((e) => !e.yes);
    out[out.length - 1] += `**${without.length}** of ${plural(self.edits.length, 'merged change')} to the AI's own instructions in the ${unit} carried no yes from the owner.`;
    if (without.length) out.push(`Without a yes: ${list(without.map((e) => `#${e.number} (${e.files.join(', ')})`), 20)}.`);
    const withYes = self.edits.filter((e) => e.yes);
    if (withYes.length) out.push(`With a yes: ${list(withYes.map((e) => `#${e.number}: ${e.yes}`))}.`);
    if (self.unreadDiffs.length) out.push(`The changes of ${self.unreadDiffs.map((n) => `#${n}`).join(', ')} could not be read, so a decision-log entry in them was not seen.`);
    if (self.ownerUnread) out.push(`Who the owner is on GitHub could not be read, so "the owner as author" was not tested.`);
    if (self.capped?.length) out.push(`GitHub lists only part of the files of ${self.capped.map((n) => `#${n}`).join(', ')} (it shows at most ${self.filesCap}), so an instruction file they changed may be missed.`);
  }
  out.push(`How it is counted: a merged pull request edits the AI's own instructions when it changes one of ${INSTRUCTION_FILES.join(', ')} (templates and fixtures aside). The owner's yes is any of: the comment merge-pr.mjs posts for --owner-approved; a decision-log entry added in the same change that records his words as such (e.g. "Owner's words (date): …" or "the owner said: …", with the quote closed on the line); or the owner as author, meaning his GitHub account opened it and its description carries no AI attribution (the AI's tabs work under his account, so the account alone proves nothing, and a tool that adds no attribution would pass as him).`, '');
  return out;
}
