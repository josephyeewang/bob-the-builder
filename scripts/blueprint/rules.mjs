// rules.mjs — the Blueprint's small shared rules, in one place: what a date looks like, what an unfilled placeholder
// looks like, the deliberate "no date", the value and size of a roadmap row (D-046), what a row serves (D-052), what a
// pointer to the Blueprint is, and the generated blocks a spec shows the Blueprint's facts with (D-060).
//
// schema-check.mjs checks the fact files with them, render-blueprint.mjs ranks and words the page with them,
// fact-twice-check.mjs finds the owned dates with them, and as-of-check.mjs reads the as-of date with them; those two and
// status-twice-check.mjs escape their GitHub notes with escapeNote. It is its own file, with no imports, so each check that a project
// copies needs only this file beside it (and yaml-lite.mjs), never another check: /bob UPGRADE lists it as a piece every
// Blueprint check needs, so a project that takes one check gets the rules it reads.

// A full date, written YYYY-MM-DD.
export const ISO = /^\d{4}-\d{2}-\d{2}$/;

// A field nobody has filled in yet: the template's text in angle brackets, such as "<YYYY-MM-DD>".
export const isPlaceholder = (v) => typeof v === 'string' && /^\s*<.*>\s*$/.test(v);
// A scoping list item someone has written: at least one text field that is neither a placeholder nor a bare number or
// ID (P1, Q2, 3), which the template already fills in. An item that is not filled is skipped: the deck does not draw
// it and the schema check does not judge it, so a half-filled scoping file never blocks the Blueprint.
export const isFilledItem = (item) => !!item && typeof item === 'object' && Object.values(item).some((v) => typeof v === 'string'
  && v.trim() && !isPlaceholder(v) && !/^(P|Q)\d+$|^\d+$/.test(v.trim()));

// A milestone with no date on purpose writes estimate: none, and says in its condition what would set the date.
export const NO_DATE = 'none';

// A row's optional value (how much finishing it matters) and size (how much work it is). The page ranks open rows by
// value divided by the size's weight.
export const VALUE = /^[1-5]$/;
export const SIZE_WEIGHT = Object.freeze({ S: 1, M: 2, L: 4 });

// GitHub reads %, CR and LF in a workflow note's text as its own codes, so a check escapes them before printing a
// ::warning:: note. One copy, imported by every check that prints one.
export const escapeNote = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

// The ranking of rows, written once: the page's Next lists and orchestrate's ready.mjs both sort with it.
const str = (v) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const byId = (a, b) => (str(a.id) < str(b.id) ? -1 : str(a.id) > str(b.id) ? 1 : 0);
// A real calendar day written YYYY-MM-DD.
export const isDay = (s) => typeof s === 'string' && ISO.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
// Earlier date first, then by ID.
export const byDateThenId = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : byId(a, b));
// Dated rows first, earliest first; undated rows after them; then by ID.
export const byDateUndatedLast = (a, b) => {
  const da = isDay(a.date), db = isDay(b.date);
  if (da !== db) return da ? -1 : 1;
  return da ? byDateThenId(a, b) : byId(a, b);
};
// Value for size: a row's value (1-5) divided by its size's weight. Bigger is better value for the effort.
export const sizeOf = (r) => { const z = str(r.size).trim(); return z in SIZE_WEIGHT ? z : null; };
export const valueOf = (r) => { const v = str(r.value).trim(); return VALUE.test(v) ? Number(v) : null; };
export const scoreOf = (r) => (sizeOf(r) && valueOf(r) ? valueOf(r) / SIZE_WEIGHT[sizeOf(r)] : null);
// Late rows first (r.late is 1 or 0, set by the caller against its own "today"), then sized rows by score, then rows
// not yet sized; ties go to the earlier date, then the ID.
export const byValueForSize = (a, b) => (b.late - a.late) || ((scoreOf(b) !== null) - (scoreOf(a) !== null))
  || ((scoreOf(b) || 0) - (scoreOf(a) || 0)) || byDateUndatedLast(a, b);

// What a row's status means for the owner: `planned` is not approved yet (it needs the owner's go); `building` is
// approved, ready or in progress. The closed statuses never show as due, late or ready.
export const CLOSED = Object.freeze(['done', 'dropped', 'not done', 'parked']);

// A row's optional `after:` lists the row ids it waits on; it is ready only when every one of them is done. Read here
// once, so the page builder and any script that looks for ready work agree on what the field holds.
export const afterOf = (row) => (row && Array.isArray(row.after) ? row.after.map((x) => String(x).trim()).filter(Boolean) : []);

// A row's optional `files:` lists the files (or folders, ending in /) its card may touch, so ready work can be split
// into helpers that run side by side only when no two share a file (Rule 35, "Shape the work"; next/ready.mjs).
export const filesOf = (row) => (row && Array.isArray(row.files) ? row.files.map((x) => String(x).trim().replace(/^\.\//, '')).filter(Boolean) : []);

// A row's optional `serves:` lists what it is for: objective ids from decided.yaml (O1, O2, ...) and/or the words
// below, for light safety and quality work. An open row (planned or building) that serves nothing is a side quest: the
// page lists it under "Side quests: need your yes", and schema-check.mjs warns, or fails when decided.yaml sets
// rows_must_serve: true (D-052).
export const SERVES_WORDS = Object.freeze(['safety', 'quality']);
export const servesOf = (row) => (row && Array.isArray(row.serves) ? row.serves.map((x) => String(x).trim()).filter(Boolean) : []);
export const OPEN_STATUS = Object.freeze(['planned', 'building']);
export const isSideQuest = (row) => !!row && OPEN_STATUS.includes(String(row.status ?? '').trim()) && servesOf(row).length === 0;
// decided.yaml's switch: Bob's reader keeps every value as text, so `true` arrives as "true".
export const mustServe = (decided) => !!decided && String(decided.rows_must_serve ?? '').trim() === 'true';

// Done and dropped rows whose newest date (the row's date, or a YYYY-MM-DD inside a receipt) is more than this many
// days before the as-of day fold into one "older rows" line per module, so the page stays short as a project ages.
export const OLDER_THAN_DAYS = 30;

// ── The goal stays the owner's (D-058) ──────────────────────────────────────────────────────────────────────────────
// An objective's optional kind: an outcome is something the product achieves for the people it serves; engineering is
// a quality of how it is built (fast, high fidelity, well tested). Absent means outcome, so every Blueprint written
// before kinds existed reads as before. The page shows engineering objectives under "How we get there", never as the
// goal, and schema-check.mjs needs at least one outcome objective.
export const OBJECTIVE_KINDS = Object.freeze(['outcome', 'engineering']);
export const isEngineering = (o) => !!o && str(o.kind).trim() === 'engineering';

// decided.yaml's switch: with strict_goal: true, a filled goal with no goal_source fails the schema check; without it,
// the check only warns. Bob's template ships it on, so a Blueprint made by a Bob version with this check is strict.
export const strictGoal = (decided) => !!decided && String(decided.strict_goal ?? '').trim() === 'true';

// Text compared for "the source holds the goal": markdown marks, blockquote markers and curly quotes dropped, every run
// of whitespace one space, case ignored, a final full stop dropped.
export const goalText = (s) => String(s ?? '').replace(/^[ \t]*>+[ \t]?/gm, '').replace(/[*_`~]/g, '')
  .replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.;:!?]+$/, '');

// Whether a text holds the goal as whole sentences: the goal (as goalText reads both) must start where a sentence starts
// (the text's start, or after . ! ? : ; a quote mark, a bracket or a dash) and end where one ends (the text's end, or
// a sentence mark, quote mark or bracket, then a space). A fragment ("plan its week") is not the goal.
// Each paragraph (split at blank lines and headings, which end a sentence too) is read on its own.
export function holdsGoal(text, goal) {
  const g = goalText(goal);
  if (!g) return false;
  const paragraphs = String(text ?? '').split(/\r?\n(?:[ \t>]*\r?\n)+|^#{1,6}[ \t].*$/m);
  return paragraphs.some((p) => {
    const t = goalText(p);
    for (let i = t.indexOf(g); i >= 0; i = t.indexOf(g, i + 1)) {
      const before = t.slice(0, i).trimEnd();
      const after = t.slice(i + g.length);
      if ((before === '' || /[.!?:;"'(\[—–-]$/.test(before)) && (after === '' || /^[.!?;:"')\]]+(?:\s|$)/.test(after))) return true;
    }
    return false;
  });
}

// goal_source is "path" or "path#anchor", relative to the product root. → { path, anchor } (anchor may be ''), or null
// when it is absent or still the template's placeholder.
export const goalSourceOf = (decided) => {
  const s = str(decided?.goal_source).trim();
  if (!s || isPlaceholder(s)) return null;
  const i = s.indexOf('#');
  return i < 0 ? { path: s, anchor: '' } : { path: s.slice(0, i), anchor: s.slice(i + 1) };
};

// The part of a markdown file an anchor names, matched exactly, never as a substring: the heading whose text is the
// anchor, or starts with the anchor and a colon (#D-001 names "### D-001: The goal", never D-0010), or whose
// GitHub-style slug is the anchor (#non-goals names "Non-goals", and #goal never does). It runs to the next heading of
// the same or a higher level. No anchor: the whole file. → the text, or null when no heading matches.
const slug = (h) => h.toLowerCase().replace(/[^\w\- ]+/g, '').trim().replace(/ /g, '-');
export function sectionOf(text, anchor) {
  if (!anchor) return String(text);
  const lines = String(text).split(/\r?\n/);
  const want = anchor.toLowerCase();
  const head = (l) => /^(#{1,6})\s+(.*)$/.exec(l);
  const at = lines.findIndex((l) => {
    const h = head(l);
    if (!h) return false;
    const t = h[2].replace(/\s+#+\s*$/, '').trim().toLowerCase();
    return t === want || t.startsWith(`${want}:`) || slug(t) === want;
  });
  if (at < 0) return null;
  const level = head(lines[at])[1].length;
  const end = lines.findIndex((l, i) => i > at && head(l) && head(l)[1].length <= level);
  return lines.slice(at, end < 0 ? lines.length : end).join('\n');
}

/**
 * An added decision-log line that quotes the owner: his words recorded as such ("Owner's words (date): "…"", "the
 * owner said: "…"", "the owner's go "…""), a closed quote of three or more characters. A quote that merely sits near
 * "the owner" ("the owner's explicit yes.") is not his words. One copy: orchestrate's Learning measure
 * (orchestrate/native/measures/learning.mjs) and goal-change-check.mjs both read it from here.
 */
export const OWNER_QUOTE = /(?:\b(?:owner's|his) words\b[^\n"“]{0,60}:|\bthe owner (?:said|says|wrote|asked|chose)\b[^\n"“]{0,40}?:?|\bthe owner:|\bthe owner's (?:go|yes)\b)[^\n"“]{0,40}["“][^"”\n]{3,}["”]/i;

/**
 * The decision-log entries a diff adds (any file named decision-log.md): for each new "## D-<n>" heading, its id, its
 * heading line, its added text, and whether a line of it quotes the owner. → [{ id, heading, text, quoted }]
 */
export function addedEntries(diff) {
  const out = [];
  let inLog = false;
  let entry = null;
  for (const l of String(diff).split('\n')) {
    if (l.startsWith('diff --git ')) { entry = null; inLog = /\/decision-log\.md$/.test(l); continue; }
    if (!inLog || !l.startsWith('+') || l.startsWith('+++')) continue;
    const h = /^\+#{2,4}\s+(D-\d+)\b(.*)$/.exec(l);
    if (h) { entry = { id: h[1], heading: h[2], text: '', quoted: false }; out.push(entry); continue; }
    if (!entry) continue;
    entry.text += `${l.slice(1)}\n`;
    if (OWNER_QUOTE.test(l)) entry.quoted = true;
  }
  return out;
}

// The goal's recogniser (D-058), strict and separate from OWNER_QUOTE above (which stays loose for the Learning measure).
// Only the one recorded form counts: a line that starts with Owner's words (<a date>): and then a quoted passage, as
// `Owner's words (2031-01-05): "..."` (a leading list mark, blockquote mark or bold marks around the label are allowed).
// The passage runs to its closing quote mark, across wrapped lines within the same paragraph. "In his words", "the
// owner said ..." and a quote after "the owner's go" are not this form. → the quoted passages of a text.
const OWNER_WORDS_START = /^\s*(?:[-*>]\s+)?(?:\*\*|__)?Owner['’]s words \(([^)\n]*\d[^)\n]*)\):(?:\*\*|__)?\s*["“]([^"”]{3,})["”]/;
export function ownerWordsPassages(text) {
  const out = [];
  const paragraphs = String(text ?? '').split(/\r?\n[ \t>]*\r?\n/);
  for (const p of paragraphs) {
    const lines = p.split(/\r?\n/);
    lines.forEach((l, i) => {
      if (!/^\s*(?:[-*>]\s+)?(?:\*\*|__)?Owner['’]s words \(/.test(l)) return;
      const rest = lines.slice(i).map((x, j) => (j ? x.replace(/^\s*>?\s?/, '') : x)).join(' ');
      const m = OWNER_WORDS_START.exec(rest);
      if (m) out.push(m[2].replace(/\s+/g, ' ').trim());
    });
  }
  return out;
}

// The goal's one rule (D-058): the owner's-words passages of a text that hold the goal as whole sentences.
export const ownerLinesHoldingGoal = (text, goal) => ownerWordsPassages(text).filter((q) => holdsGoal(q, goal));

/** The decision-log entries a diff adds that quote the owner. → [entry id, e.g. "D-055"] */
export const ownerQuotesIn = (diff) => [...new Set(addedEntries(diff).filter((e) => e.quoted).map((e) => e.id))];

// ── A pointer to the Blueprint (D-043, D-060) ────────────────────────────────────────────────────────────────────────
// A section outside the Blueprint that only points at it: at most POINTER_MAX_LINES non-empty lines and
// POINTER_MAX_WORDS words, linking to the page. status-twice-check.mjs (a status section) and fact-twice-check.mjs (a
// goal, objectives, modules or roadmap section) both judge with it, so the two agree on what a pointer is.
export const POINTER_LINK = 'blueprint/BLUEPRINT.md';
export const POINTER_MAX_LINES = 3;
// One long line can restate as much as a page, so a pointer is also short: at most this many words.
export const POINTER_MAX_WORDS = 60;
// A section's text as read: its lines joined, link targets and *_` marks dropped. Both word limits count with it.
export const plainText = (body) => body.join(' ').replace(/\]\([^)]*\)/g, ']').replace(/[*_`]/g, '');
export const wordCount = (body) => plainText(body).split(/\s+/).filter(Boolean).length;
// → null when `body` (a section's non-empty lines, trimmed) is a pointer, else why it is not. `extraLinks`: other texts
// a pointer may link to instead (the status check reads them from the project's truth file, D-059).
export function pointerProblem(body, extraLinks = []) {
  const words = wordCount(body);
  if (!body.some((l) => l.includes(POINTER_LINK) || extraLinks.some((x) => l.includes(x)))) return `it does not link to ${POINTER_LINK}`;
  if (body.length > POINTER_MAX_LINES) return `it links to ${POINTER_LINK} but has ${body.length} lines (a pointer has at most ${POINTER_MAX_LINES})`;
  if (words > POINTER_MAX_WORDS) return `it links to ${POINTER_LINK} but runs to ${words} words (a pointer has at most ${POINTER_MAX_WORDS})`;
  return null;
}

// ── Generated blocks: a spec SHOWS the Blueprint's facts, never copies them (D-060) ──────────────────────────────────
// A hand-written chapter may hold a marked region the page builder fills from the fact files:
//   <!-- blueprint:goal -->            decided.yaml goal
//   <!-- blueprint:objectives -->      decided.yaml objectives (id, name, promise, target)
//   <!-- blueprint:not-doing -->       decided.yaml not_doing
//   <!-- blueprint:modules -->         blueprint.yaml modules (id, name, role)
//   <!-- blueprint:roadmap -->         the open rows (planned, building) from rows/*.yaml
// each closed by <!-- /blueprint:<kind> --> on its own line. render-blueprint.mjs rewrites what sits between the two
// markers; fact-twice-check.mjs fails a block whose text differs from a fresh fill, the same way a saved page must match
// a fresh build. Edit the fact file and re-render; never edit inside a block.
export const BLOCK_KINDS = Object.freeze(['goal', 'objectives', 'not-doing', 'modules', 'roadmap']);
// The files beyond the chapters, cards and handwritten list that are read (fact-twice-check.mjs) and filled
// (render-blueprint.mjs): the root files every assistant reads first, and the status files older Bob projects keep.
export const BLOCK_ROOT_FILES = Object.freeze(['README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/build-manifest.md', 'docs/PROJECT-STATE.md']);
const BLOCK_OPEN = /^\s*<!--\s*blueprint:([a-z-]+)\s*-->\s*$/;
const BLOCK_CLOSE = /^\s*<!--\s*\/blueprint:([a-z-]+)\s*-->\s*$/;
const cell = (v) => str(v).replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim();
const realText = (v) => { const t = cell(v); return t && !isPlaceholder(t) ? t : ''; };
const notYet = (what, file) => `_Not written yet: ${what} in docs/blueprint/${file}._`;
// → the markdown a block of this kind shows, from the parsed fact files { decided, blueprint, rows }.
export function blockBody(kind, facts) {
  const decided = facts?.decided || {}, blueprint = facts?.blueprint || {};
  const rows = Array.isArray(facts?.rows) ? facts.rows : [];
  const arr = (v) => (Array.isArray(v) ? v : []);
  if (kind === 'goal') {
    const g = realText(decided.goal);
    return g ? `**The goal:** ${g}` : notYet('the goal lives', 'decided.yaml');
  }
  if (kind === 'objectives') {
    const os = arr(decided.objectives).filter((o) => realText(o?.promise));
    if (!os.length) return notYet('the objectives live', 'decided.yaml');
    return os.map((o) => {
      const target = realText(o.target);
      const name = realText(o.name);
      return `- **${cell(o.id)}${name ? ` ${name}` : ''}:** ${realText(o.promise)}${target ? ` (target: ${target})` : ''}`;
    }).join('\n');
  }
  if (kind === 'not-doing') {
    const ns = arr(decided.not_doing).filter((n) => realText(n?.what));
    if (!ns.length) return notYet('"not doing" lives', 'decided.yaml');
    return ns.map((n) => {
      const why = realText(n.why), again = realText(n.revisit_if);
      return `- **${realText(n.what)}**${why ? `: ${why}` : ''}${again ? ` (revisit if: ${again})` : ''}`;
    }).join('\n');
  }
  if (kind === 'modules') {
    const ms = arr(blueprint.modules).filter((m) => realText(m?.name));
    if (!ms.length) return notYet('the modules live', 'blueprint.yaml');
    return ms.map((m) => { const role = realText(m.role); return `- **${cell(m.id)} ${realText(m.name)}**${role ? `: ${role}` : ''}`; }).join('\n');
  }
  if (kind === 'roadmap') {
    const open = rows.filter((r) => r && OPEN_STATUS.includes(str(r.status).trim()) && realText(r.what)).sort(byDateUndatedLast);
    if (!open.length) return '_No open roadmap row yet: each row lives in its own file in docs/blueprint/rows/._';
    const when = (r) => (isDay(r.date) ? r.date : realText(r.trigger) ? `when: ${realText(r.trigger)}` : '');
    return ['| ID | What | Status | Date or trigger |', '|---|---|---|---|',
      ...open.map((r) => `| ${cell(r.id)} | ${realText(r.what)} | ${cell(r.status)} | ${when(r)} |`)].join('\n');
  }
  return null;
}

// The blocks in a text. → { blocks: [{ kind, open, close, body }] (0-based line numbers of the markers; body is the
// lines between, joined), problems: [{ line, why }] } for an unknown kind, a block never closed, or a stray close.
export function findBlocks(text) {
  const lines = String(text).split(/\r?\n/);
  const blocks = [], problems = [];
  let cur = null;
  let fence = null; // a block shown inside a ``` or ~~~ code example is an example: never filled, never judged
  lines.forEach((l, i) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(l);
    if (f) { if (fence === null) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return; }
    if (fence !== null) return;
    const o = BLOCK_OPEN.exec(l), c = BLOCK_CLOSE.exec(l);
    if (o) {
      if (cur) problems.push({ line: cur.open + 1, why: `blueprint:${cur.kind} is not closed before the next block opens` });
      if (!BLOCK_KINDS.includes(o[1])) { problems.push({ line: i + 1, why: `unknown block "blueprint:${o[1]}" (known: ${BLOCK_KINDS.join(', ')})` }); cur = null; return; }
      cur = { kind: o[1], open: i };
    } else if (c) {
      if (!cur || c[1] !== cur.kind) { problems.push({ line: i + 1, why: `<!-- /blueprint:${c[1]} --> closes no open blueprint:${c[1]} block` }); return; }
      blocks.push({ ...cur, close: i, body: lines.slice(cur.open + 1, i).join('\n') });
      cur = null;
    }
  });
  if (cur) problems.push({ line: cur.open + 1, why: `blueprint:${cur.kind} is never closed (add <!-- /blueprint:${cur.kind} --> on its own line)` });
  return { blocks, problems };
}

// "Diff confined to Blueprint blocks", the tick checks' test, lives in orchestrate/native/review/blocks-judge.mjs, a file
// with no imports that a product copies beside after-merge-check.mjs, so the code that judges a push never comes from it.
// Its parser is a small copy of findBlocks above; blocks-judge.test.mjs keeps the two in step.

// The text with every block refilled from the fact files (blocks with problems are left as they are).
export function fillBlocks(text, facts) {
  const { blocks } = findBlocks(text);
  if (!blocks.length) return String(text);
  const nl = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text).split(/\r?\n/);
  for (const b of [...blocks].reverse()) lines.splice(b.open + 1, b.close - b.open - 1, ...blockBody(b.kind, facts).split('\n'));
  return lines.join(nl);
}

// ── the live re-check of shown numbers (D-066) ─────────────────────────────────────────────────────────────────────
// blueprint.yaml's optional numbers_check block says whether the product shows numbers people act on (applies: "yes"
// or "no", with a why for "no") and, optionally, the folder its own check saves a report in per run. schema-check.mjs
// judges the block with these; numbers-check.mjs reads the reports and words the page's line.
export const NUMBERS_DEFAULT_DIR = 'audit-artifacts';
export const NUMBERS_OVERDUE_DAYS = 14; // a last run more than this many days before the as-of day is marked overdue
// A field's text; a template placeholder ("<yes or no>") counts as not written yet.
export const numbersText = (v) => (typeof v === 'string' && !isPlaceholder(v) ? v.trim() : '');
// The reports folder as written, or the default. Null when it is not a plain folder inside the product (an absolute
// path, or one that climbs out with ".."): the reader then looks nowhere, and the schema check fails the fact file.
export function reportsDirOf(numbersCheck) {
  const raw = numbersText(numbersCheck?.reports) || NUMBERS_DEFAULT_DIR;
  const clean = raw.replace(/\/+$/, '');
  if (!clean || /^([\\/~]|[A-Za-z]:)/.test(clean) || clean.split(/[\\/]/).some((p) => p === '..' || p === '')) return null;
  return clean;
}
// What is wrong with a numbers_check block, as schema-check findings (none when it is fine, absent or still the
// template's placeholders).
export function numbersCheckFindings(numbersCheck, where) {
  const out = [];
  if (numbersCheck === undefined || numbersCheck === null || typeof numbersCheck !== 'object' || Array.isArray(numbersCheck)) return out; // absent, or the shape check says so
  const applies = numbersText(numbersCheck.applies);
  if (applies && !['yes', 'no'].includes(applies)) out.push(`${where}: numbers_check "applies" must be "yes" or "no", not "${applies}"`);
  if (applies === 'no' && !numbersText(numbersCheck.why)) out.push(`${where}: numbers_check with applies: "no" needs a "why" (the page shows it)`);
  if (reportsDirOf(numbersCheck) === null) out.push(`${where}: numbers_check "reports" must be a folder inside the product, like ${NUMBERS_DEFAULT_DIR}, not "${numbersText(numbersCheck.reports)}"`);
  return out;
}
