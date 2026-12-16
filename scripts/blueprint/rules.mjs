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
