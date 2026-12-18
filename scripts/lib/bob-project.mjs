// bob-project.mjs — how to recognise the pieces Bob puts into a project for every AI (R-TS-1, D-025, D-041).
//
// One home for the markers and tests that more than one script reads: bob-upgrade.mjs (which pieces are present,
// to update them) and any-ai-check.mjs (whether Claude and Codex start in the project with Bob loaded). The text of
// the blocks themselves stays where it is written: bob-init.sh (the Bob line) and templates/codex-merge-guard.toml.

/** The one marked Bob line in AGENTS.md (bob-init.sh BOB_POINTER_BLOCK): its start and end markers. */
export const AGENTS_POINTER = Object.freeze({ start: "<!-- bob:pointer", end: "<!-- /bob:pointer -->" });

/** The Codex merge guard's marked block in .codex/config.toml (templates/codex-merge-guard.toml). */
export const CODEX_GUARD = Object.freeze({ start: "# >>> Bob merge guard", end: "# <<< Bob merge guard <<<" });

/** Does this CLAUDE.md text import AGENTS.md (a line that is only "@AGENTS.md")? */
export const importsAgents = (text) => /^\s*@(\.\/)?AGENTS\.md\s*$/im.test(text);

/** Does this text hold a whole marked block (start, then end after it)? */
export function hasBlock(text, { start, end }) {
  if (typeof text !== "string") return false;
  const i = text.indexOf(start);
  return i !== -1 && text.indexOf(end, i + start.length) !== -1;
}
