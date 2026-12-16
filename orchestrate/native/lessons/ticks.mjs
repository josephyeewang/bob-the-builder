// The one reader of the owner's ticks in a weekly lessons list (~/.bob/lessons/<YYYY-MM-DD>.md). lessons.mjs writes
// each repeated problem as a numbered line "N. [ ] <problem> — ... `<class>`"; the owner ticks it by changing "[ ]" to
// "[x]" (or "[X]"). Both the proposer (propose.mjs) and the scorecard (measures/scorecard.mjs) read ticks here.

const TICKED = /^\s*(\d+)\.\s+\[[xX]\].*`([^`]+)`\s*$/gm;

/** The ticked lines of a list: [{ n (the line's number), class }]. */
export function tickedLines(md) {
  return [...String(md ?? '').matchAll(TICKED)].map((m) => ({ n: Number(m[1]), class: m[2] }));
}

/** The class names on ticked lines. */
export const tickedClasses = (md) => new Set(tickedLines(md).map((t) => t.class));
