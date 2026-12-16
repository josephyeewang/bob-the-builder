// rules.mjs — the Blueprint's small shared rules, in one place: what a date looks like, what an unfilled placeholder
// looks like, the deliberate "no date", and the value and size of a roadmap row (D-046).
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

// A milestone with no date on purpose writes estimate: none, and says in its condition what would set the date.
export const NO_DATE = 'none';

// A row's optional value (how much finishing it matters) and size (how much work it is). The page ranks open rows by
// value divided by the size's weight.
export const VALUE = /^[1-5]$/;
export const SIZE_WEIGHT = Object.freeze({ S: 1, M: 2, L: 4 });

// GitHub reads %, CR and LF in a workflow note's text as its own codes, so a check escapes them before printing a
// ::warning:: note. One copy, imported by every check that prints one.
export const escapeNote = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

// What a row's status means for the owner: `planned` is not approved yet (it needs the owner's go); `building` is
// approved, ready or in progress. The closed statuses never show as due, late or ready.
export const CLOSED = Object.freeze(['done', 'dropped', 'not done', 'parked']);

// A row's optional `after:` lists the row ids it waits on; it is ready only when every one of them is done. Read here
// once, so the page builder and any script that looks for ready work agree on what the field holds.
export const afterOf = (row) => (row && Array.isArray(row.after) ? row.after.map((x) => String(x).trim()).filter(Boolean) : []);

// Done and dropped rows whose newest date (the row's date, or a YYYY-MM-DD inside a receipt) is more than this many
// days before the as-of day fold into one "older rows" line per module, so the page stays short as a project ages.
export const OLDER_THAN_DAYS = 30;
