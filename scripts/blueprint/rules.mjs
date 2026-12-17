// rules.mjs — the Blueprint's small shared rules, in one place: what a date looks like, what an unfilled placeholder
// looks like, the deliberate "no date", the value and size of a roadmap row (D-046), and what a row serves (D-052).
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
