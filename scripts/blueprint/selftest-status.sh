#!/usr/bin/env bash
# selftest-status.sh — proves the two "one status home" checks catch what they were written for and pass clean text
# (Rule 28's discipline, as in selftest-blueprint.sh):
#   • as-of-check.mjs warns, without blocking, while the Blueprint is still Bob's blank template;
#   • status-twice-check.mjs finds status sections kept outside the Blueprint, lets short pointers and escaped
#     sections through, warns by default and fails with --strict.
# Everything runs on made-up products in a temp folder. The last lines read Bob's own docs (Rule 33) in --strict.
#
# Usage:  bash scripts/blueprint/selftest-status.sh      (exit 0 = all pass)
# Needs:  bash, node >= 18.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOB="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/bob-status-selftest.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
AC="$HERE/as-of-check.mjs"
ST="$HERE/status-twice-check.mjs"
PASS=0; FAIL=0

# expect <name> <wanted-exit> <grep-pattern-or-empty> -- <command...>
expect() {
  local name="$1" want="$2" pattern="$3"; shift 4
  local out code
  set +e; out="$("$@" 2>&1)"; code=$?; set -e
  if [[ "$code" == "$want" ]] && { [[ -z "$pattern" ]] || grep -qE -- "$pattern" <<<"$out"; }; then
    echo "  PASS  $name"; PASS=$((PASS + 1))
  else
    echo "  FAIL  $name (exit $code, wanted $want; pattern: ${pattern:-none})"
    # shellcheck disable=SC2001
    sed 's/^/        | /' <<<"$out"
    FAIL=$((FAIL + 1))
  fi
}
# refuse <name> <pattern> -- <command...>: the command exits 0 and its output does NOT hold the pattern.
refuse() {
  local name="$1" pattern="$2"; shift 3
  local out code
  set +e; out="$("$@" 2>&1)"; code=$?; set -e
  if [[ "$code" == 0 ]] && ! grep -qE -- "$pattern" <<<"$out"; then
    echo "  PASS  $name"; PASS=$((PASS + 1))
  else
    echo "  FAIL  $name (exit $code; must not show: $pattern)"
    # shellcheck disable=SC2001
    sed 's/^/        | /' <<<"$out"
    FAIL=$((FAIL + 1))
  fi
}

# blank <dir>: a product whose Blueprint is exactly Bob's template, as bob-init leaves it.
blank() { mkdir -p "$1/docs"; cp -R "$BOB/templates/blueprint-roadmap" "$1/docs/blueprint"; }

echo "as-of-check.mjs — a Blueprint still on the template is named, never blocked"
blank "$TMP/b1"
expect "template Blueprint → WARNING naming both signs, exit 0" 0 "WARNING \(does not block\) — Blueprint not filled in yet: as_of is still the placeholder; the only roadmap row is the template's example \(R-M1-1\)" -- node "$AC" "$TMP/b1"
expect "... and the old skip line is still printed" 0 "placeholder.*skipped" -- node "$AC" "$TMP/b1"
expect "... and on GitHub Actions, a warning note" 0 "^::warning title=Blueprint not filled in yet::Blueprint not filled in yet: " -- env GITHUB_ACTIONS=true node "$AC" "$TMP/b1"
expect "... --strict does not make a blank Blueprint fail" 0 "not filled in yet" -- node "$AC" "$TMP/b1" --strict
refuse "... off GitHub Actions, no workflow note" "^::warning" -- env -u GITHUB_ACTIONS node "$AC" "$TMP/b1"
blank "$TMP/b2"; sed -i.bak 's/^as_of: .*/as_of: "2031-01-15"/' "$TMP/b2/docs/blueprint/blueprint.yaml"
expect "as_of filled, only the template's example row → still warned, naming the row" 0 "not filled in yet: the only roadmap row is the template's example \(R-M1-1\)\." -- node "$AC" "$TMP/b2"
blank "$TMP/b3"; sed -i.bak 's/^as_of: .*/as_of: "2031-01-15"/' "$TMP/b3/docs/blueprint/blueprint.yaml"
sed -i.bak 's/^what: .*/what: "Ship the first screen"/' "$TMP/b3/docs/blueprint/rows/R-M1-1.yaml"; rm -f "$TMP/b3/docs/blueprint/rows/"*.bak
refuse "filled as_of and a real row → no not-filled warning" "not filled in yet" -- node "$AC" "$TMP/b3"
blank "$TMP/b4"; sed -i.bak 's/^id: .*/id: "R-50%"/' "$TMP/b4/docs/blueprint/rows/R-M1-1.yaml"; rm -f "$TMP/b4/docs/blueprint/rows/"*.bak
expect "a % in the note is escaped as %25 for GitHub" 0 "^::warning title=Blueprint not filled in yet::.*\(R-50%25\)" -- env GITHUB_ACTIONS=true node "$AC" "$TMP/b4"
# The stale note: a filled-in Blueprint whose as_of is far behind a commit on a branch named with a %.
blank "$TMP/b5"; sed -i.bak 's/^as_of: .*/as_of: "2031-01-01"/' "$TMP/b5/docs/blueprint/blueprint.yaml"
sed -i.bak 's/^what: .*/what: "Ship the first screen"/' "$TMP/b5/docs/blueprint/rows/R-M1-1.yaml"; rm -f "$TMP/b5/docs/blueprint/"*.bak "$TMP/b5/docs/blueprint/rows/"*.bak
(cd "$TMP/b5" && git init -q -b main && git add -A && GIT_COMMITTER_DATE=2031-03-01T12:00:00Z GIT_AUTHOR_DATE=2031-03-01T12:00:00Z git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm init && git branch "rel%1") >/dev/null 2>&1
expect "the stale note escapes a % in its text as %25" 0 "^::warning title=Blueprint as-of date is stale::.*newest change on rel%251 " -- env GITHUB_ACTIONS=true node "$AC" "$TMP/b5" --ref "rel%1"
refuse "... and leaves no raw % behind in the note" "^::warning title=Blueprint as-of date is stale::.*rel%1 " -- env GITHUB_ACTIONS=true node "$AC" "$TMP/b5" --ref "rel%1"
expect "the note escape turns %, CR and LF into %25, %0D and %0A" 0 '^"a%25b%0D%0Ac"$' -- node -e 'import(process.argv[1]).then((m) => console.log(JSON.stringify(m.escapeNote("a%b\r\nc"))))' "$HERE/rules.mjs"
blank "$TMP/b6"; printf 'id: R-M1-1\nwhat: x\n\tbad: tab\n' > "$TMP/b6/docs/blueprint/rows/R-M1-1.yaml"
expect "a row that does not parse is left to schema-check: the as-of check still runs and warns" 0 "not filled in yet: as_of is still the placeholder\." -- node "$AC" "$TMP/b6"
expect "the note escape is written once, in rules.mjs, and imported by all three checks" 0 "" -- bash -c "cd '$HERE' && ! grep -l 'escapeNote = ' as-of-check.mjs fact-twice-check.mjs status-twice-check.mjs && for f in as-of-check.mjs fact-twice-check.mjs status-twice-check.mjs; do grep -qE \"^import .*escapeNote.* from './rules\\.mjs';\" \"\$f\" || { echo \"\$f does not import it\"; exit 1; }; done"
refuse "Bob's own Blueprint is filled in (no not-filled warning)" "not filled in yet" -- node "$AC" "$BOB"

echo "status-twice-check.mjs — status lives only on the Blueprint"
# clean <dir>: a product with a filled-in Blueprint and documents that point at it.
clean() {
  local d="$1"
  mkdir -p "$d/docs/blueprint/history" "$d/docs/guides"
  printf 'product: "Made-up"\nas_of: "2031-01-15"\nhandwritten: []\n' > "$d/docs/blueprint/blueprint.yaml"
  printf '# Made-up\n\n## Where we are\nSee [the Blueprint](docs/blueprint/BLUEPRINT.md).\n\n## How to run\nnpm start\n' > "$d/AGENTS.md"
  # shellcheck disable=SC2016  # the backticks are literal markdown, written on purpose
  printf '# Made-up\n\nA tool.\n\n```md\n## Next steps\n- an example inside a code block\n- not a section\n- at all\n- really\n```\n' > "$d/README.md"
  printf '# Guide\n\n<!-- frozen -->\n## Current status\nOld history, kept as it was.\nmore\nmore\nmore\n<!-- /frozen -->\n' > "$d/docs/guides/guide.md"
  # The Blueprint's own folder is never read: its page and history are where status belongs.
  printf '# Page\n\n## Current status\nline\nline\nline\nline\n' > "$d/docs/blueprint/BLUEPRINT.md"
  printf '## Open items\nline\nline\nline\nline\n' > "$d/docs/blueprint/history/old.md"
}
clean "$TMP/s0"
expect "clean product: pointer, code-block example, frozen history and docs/blueprint/ all pass" 0 "no status section outside the Blueprint \(3 hand-written file" -- node "$ST" "$TMP/s0"
expect "clean product passes --strict too" 0 "no status section" -- node "$ST" "$TMP/s0" --strict

clean "$TMP/s1"
printf '# Made-up\n\n## Where we are\nThe import works.\nThe export is half done.\nNext: the login page.\n\n## How to run\nnpm start\n' > "$TMP/s1/AGENTS.md"
expect "a status section in AGENTS.md → warned as path:line with its heading, exit 0" 0 "^  AGENTS\.md:3: \"Where we are\" restates status outside the Blueprint \(it does not link to blueprint/BLUEPRINT\.md\)" -- node "$ST" "$TMP/s1"
expect "... the summary says it does not block" 0 "warning \(does not block\) — 1 status section" -- node "$ST" "$TMP/s1"
expect "... --strict exits 1" 1 "^  AGENTS\.md:3: " -- node "$ST" "$TMP/s1" --strict
expect "... on GitHub Actions, a warning note on the file and line" 0 "^::warning file=AGENTS\.md,line=3,title=Status written outside the Blueprint::" -- env GITHUB_ACTIONS=true node "$ST" "$TMP/s1"

clean "$TMP/s2"
printf '# Made-up\n\n## Current status\nSee [the Blueprint](docs/blueprint/BLUEPRINT.md).\nThe import works.\nThe export is half done.\nNext: the login page.\n' > "$TMP/s2/AGENTS.md"
expect "a section that links but runs past 3 lines is not a pointer" 1 "AGENTS\.md:3: .*has 4 lines \(a pointer has at most 3\)" -- node "$ST" "$TMP/s2" --strict
clean "$TMP/s3"
{ printf '# Made-up\n\n## Next steps\nSee [the Blueprint](docs/blueprint/BLUEPRINT.md);'; for _ in $(seq 1 70); do printf ' word'; done; printf '\n'; } > "$TMP/s3/AGENTS.md"
expect "one long line that links is not a pointer either (more than 60 words)" 1 "AGENTS\.md:3: .*runs to [0-9]+ words \(a pointer has at most 60\)" -- node "$ST" "$TMP/s3" --strict
clean "$TMP/s4"
printf '# Made-up\n\n## Open items\n\n### The import\nhalf done\n\n### The export\nnot started\n' > "$TMP/s4/AGENTS.md"
expect "subheadings under a status heading are part of its section" 1 "AGENTS\.md:3: \"Open items\"" -- node "$ST" "$TMP/s4" --strict
clean "$TMP/s5"
# shellcheck disable=SC1112  # the curly apostrophe is the case under test
printf '# Made-up\n\n## What’s Next for the editor\n- one\n- two\n- three\n- four\n' > "$TMP/s5/CLAUDE.md"
printf '## WHATS NEXT\none\ntwo\nthree\nfour\n' > "$TMP/s5/docs/guides/later.md"
expect "any case, curly or no apostrophe; CLAUDE.md and docs/ subfolders are read" 1 "CLAUDE\.md:3: \"What’s Next for the editor\"" -- node "$ST" "$TMP/s5" --strict
expect "... docs/guides/later.md too" 1 "docs/guides/later\.md:1: \"WHATS NEXT\"" -- node "$ST" "$TMP/s5" --strict

clean "$TMP/s6"
printf '# Made-up\n\n## Next steps for a new reader\n<!-- status-twice: ok a how-to for readers, not project status -->\nRead the guide.\nThen run it.\nThen change it.\nThen ship it.\n' > "$TMP/s6/AGENTS.md"
expect "the escape with a reason lets a section through" 0 "no status section outside the Blueprint" -- node "$ST" "$TMP/s6" --strict
clean "$TMP/s7"
printf '# Made-up\n\n## Next steps\n<!-- status-twice: ok -->\nRead the guide.\n' > "$TMP/s7/AGENTS.md"
expect "an escape with no reason is reported" 1 "AGENTS\.md:3: .*escape gives no reason" -- node "$ST" "$TMP/s7" --strict
clean "$TMP/s8"
printf '# Made-up\n\n## Next steps\nRead the guide.\n<!-- status-twice: ok not first -->\nThen run it.\n' > "$TMP/s8/AGENTS.md"
expect "an escape that is not right under the heading does not count" 1 "AGENTS\.md:3: \"Next steps\"" -- node "$ST" "$TMP/s8" --strict

clean "$TMP/s9"
printf '# Made-up\n\nIntro.\n\n**Current status:** the import works, the export is half done,\nand the login page is next.\n\n**Next steps:** see [the Blueprint](docs/blueprint/BLUEPRINT.md).\n\n<!-- status-twice: ok an example of the label -->\n**Open items** in a template look like this list.\n' > "$TMP/s9/README.md"
expect "a bold status lead-in paragraph is a section too" 1 "README\.md:5: \"Current status\"" -- node "$ST" "$TMP/s9" --strict
refuse "... a short bold pointer passes, and an escape above a lead-in counts" "README\.md:(8|11):" -- node "$ST" "$TMP/s9"

clean "$TMP/s10"
mkdir -p "$TMP/s10/notes"; printf '# Handoff\n\n## Current continuation\nPick up the export.\n' > "$TMP/s10/notes/handoff.md"
sed -i.bak 's|^handwritten: .*|handwritten: [notes/handoff.md, notes/gone.md]|' "$TMP/s10/docs/blueprint/blueprint.yaml"
expect "a handoff note listed under handwritten: is read" 1 "notes/handoff\.md:3: \"Current continuation\"" -- node "$ST" "$TMP/s10" --strict
expect "... and a listed path that is missing is named in a warning" 1 "warning \(does not block\) — 1 path\(s\) gave nothing to check: notes/gone\.md \(handwritten: not found\)" -- node "$ST" "$TMP/s10" --strict
clean "$TMP/s11"
mkdir -p "$TMP/s11/extra"; printf '## Open items\none\ntwo\nthree\nfour\n' > "$TMP/s11/extra/plan.md"
refuse "a folder outside the fixed list is not read unless named" "extra/plan" -- node "$ST" "$TMP/s11"
expect "... --also names it" 1 "extra/plan\.md:1: \"Open items\"" -- node "$ST" "$TMP/s11" --also extra --strict

clean "$TMP/s17"; rm "$TMP/s17/docs/blueprint/BLUEPRINT.md"
expect "a pointer to a Blueprint page that was never built → a warning naming the file, exit 0" 0 "warning \(does not block\) — AGENTS\.md links to docs/blueprint/BLUEPRINT\.md, which does not exist yet" -- node "$ST" "$TMP/s17"
expect "... still exit 0 with --strict (a missing page is not a status copy)" 0 "does not exist yet" -- node "$ST" "$TMP/s17" --strict
expect "... and on GitHub Actions, a warning note" 0 "^::warning title=Blueprint page missing::AGENTS\.md links" -- env GITHUB_ACTIONS=true node "$ST" "$TMP/s17"
refuse "with the page built, no missing-page warning" "does not exist yet" -- node "$ST" "$TMP/s0"

mkdir -p "$TMP/s12"
expect "no document at all → a warning that it proves nothing, exit 0" 0 "no hand-written file was read" -- node "$ST" "$TMP/s12"
expect "an unknown option is a setup error" 2 "unknown option --nope" -- node "$ST" "$TMP/s0" --nope
expect "a path outside the product is a setup error" 2 "path outside the product" -- node "$ST" "$TMP/s0" --also ../elsewhere

# A bare "Status" label: a long status paragraph counts, a short decision field does not.
clean "$TMP/s13"; mkdir -p "$TMP/s13/orchestrate"
# The review's case: the status paragraph orchestrate/README.md carried before it became a pointer, word for word
# (the line above it is only filler for the test; what ORCHESTRATE is has one home, orchestrate/README.md).
cat > "$TMP/s13/orchestrate/README.md" <<'EOF'
# Bob ORCHESTRATE

This folder holds ORCHESTRATE's code, every module except M8. M8, the Blueprint & Roadmap, is Bob's `templates/blueprint-roadmap/` and `scripts/blueprint/`.

**Status (D-041; dates and the roadmap: [the Blueprint](../docs/blueprint/BLUEPRINT.md)): ORCHESTRATE is Bob's Rule 34, on by default in the owner's own Claude Code and Codex tabs.** It builds on the native tools (helpers, worktrees, background runs, alerts, tab-to-tab messages) and adds only what they lack: the review before merge and the roadmap tick, in `native/`. The usage slow-down and phone or email alerts are dropped by the owner (D-050); the slow-down's code was removed. A second AI's card path (Codex) is parked until Codex can stop a run's leftover programs itself (PR #710, closed unmerged, branch kept). The earlier engine (`modules/` M2, M4, M6, M9–M13, `setup/`, `wiring/`) and the AO layer (`ao/`, apart from the rules, reviewer and roadmap pieces `native/` reuses) are parked: kept, not run.

## Rules for this folder
- **Code:** plain Node.
EOF
expect "the old ORCHESTRATE status paragraph is caught (a long bold Status lead-in)" 1 "orchestrate/README\.md:5: \"Status \(D-041; dates and the roadmap: \[the Blueprint\]\).*runs to [0-9]+ words" -- node "$ST" "$TMP/s13" --also orchestrate --strict
printf '# Decision 7\n\n**Status:** accepted\n\n## Status\nAccepted.\n\n## Project status\nAccepted, then replaced by decision 9.\n' > "$TMP/s13/docs/guides/decision-7.md"
printf '# Made-up\n\n**Status:** the import works. The export is half done.\n\n## Status\nThe import works and the export is half done, and the login page comes after that.\n' > "$TMP/s13/docs/guides/notes.md"
refuse "a short Status field (a decision's 'accepted') passes, as a lead-in or a heading" "decision-7\.md" -- node "$ST" "$TMP/s13" --also orchestrate
# shellcheck disable=SC2016  # the backticks are literal markdown, written on purpose
printf '# Codes\n\n## Status codes\nEach phase is marked built, stubbed or left for later, and this list says which mark means what.\n\n**`status=behind`** means the copy is older than the source, and it is told to update.\n' > "$TMP/s13/docs/guides/codes.md"
refuse "... and a label that only starts with the word (Status codes, status=behind) is not a status label" "codes\.md" -- node "$ST" "$TMP/s13" --also orchestrate
expect "a bold Status lead-in of two sentences counts" 1 "docs/guides/notes\.md:3: \"Status\"" -- node "$ST" "$TMP/s13" --strict
expect "a Status heading whose text runs past 12 words counts" 1 "docs/guides/notes\.md:5: \"Status\"" -- node "$ST" "$TMP/s13" --strict
# A bold lead-in right under a heading, and a lead-in inside a status heading's own section.
clean "$TMP/s14"
printf '# Made-up\n\n## Overview\n**Next steps:** the import, then the export.\n\n## Where we are\n**Open items:** the import, then the export.\nAnd the login page.\n' > "$TMP/s14/AGENTS.md"
expect "a bold lead-in on the line right under a heading is read" 1 "AGENTS\.md:4: \"Next steps\"" -- node "$ST" "$TMP/s14" --strict
expect "a lead-in inside a status heading's section is reported once, as that section" 0 "^1$" -- bash -c "node '$ST' '$TMP/s14' | grep -c '^  AGENTS\.md:[0-9]*: \"\(Where we are\|Open items\)\"'"
expect "... under the heading's line" 0 "AGENTS\.md:6: \"Where we are\"" -- node "$ST" "$TMP/s14"
clean "$TMP/s15"
printf '# Made-up\n\n## Overview\n<!-- status-twice: ok the label in an example -->\n**Next steps:** the import, then the export.\n' > "$TMP/s15/AGENTS.md"
expect "an escape between a heading and a lead-in still counts" 0 "no status section outside the Blueprint" -- node "$ST" "$TMP/s15" --strict
# A linked folder is not followed.
clean "$TMP/s16"; mkdir -p "$TMP/elsewhere"; printf '## Open items\none\ntwo\nthree\nfour\n' > "$TMP/elsewhere/plan.md"
ln -s "$TMP/elsewhere" "$TMP/s16/docs/linked"
expect "a linked folder under docs/ is not followed" 0 "no status section outside the Blueprint" -- node "$ST" "$TMP/s16" --strict

echo "Bob's own documents (Rule 33) — read only, --strict"
expect "Bob keeps no status section outside its Blueprint" 0 "no status section outside the Blueprint" -- node "$ST" "$BOB" --strict --also build-protocol.md --also build-protocol-core.md --also rules.md --also modes --also orchestrate/README.md --also orchestrate/front-door.md

echo ""
echo "selftest-status: $PASS passed, $FAIL failed"
[[ "$FAIL" == 0 ]]
