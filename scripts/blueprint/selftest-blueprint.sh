#!/usr/bin/env bash
# selftest-blueprint.sh — proves each Blueprint check catches the defect it was written for, and passes clean text
# (Rule 28's discipline, as in selftest-gate-scripts.sh). Everything runs on a generic made-up product in a temp
# folder; nothing in the Bob repo or your projects is touched. The last section reads Bob's own docs/blueprint/
# (Rule 33: Bob dogfoods its Blueprint) and checks it the same way, still writing only to the temp folder.
#
# Usage:  bash scripts/blueprint/selftest-blueprint.sh      (exit 0 = all pass)
# Needs:  bash, node >= 18.

# The fixtures below write literal backticks (Markdown code spans) on purpose.
# shellcheck disable=SC2016
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/bob-blueprint-selftest.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
# Setup and UPGRADE also look for an original Blueprint in the shared notes folder (D-059): point that at an empty
# folder, so a real one on this computer never changes a result.
export BOB_NOTES_DIR="$TMP/no-shared-notes"
PASS=0; FAIL=0

# judge <name> <wanted-exit> <grep-pattern-or-empty> <exit> <output>: count and print one result. LAST_OUT keeps the
# output for a caller that prints it.
judge() {
  local name="$1" want="$2" pattern="$3" code="$4" out="$5"
  if [[ "$code" == "$want" ]] && { [[ -z "$pattern" ]] || grep -qE -- "$pattern" <<<"$out"; }; then
    echo "  PASS  $name"; PASS=$((PASS + 1))
  else
    echo "  FAIL  $name (exit $code, wanted $want; pattern: ${pattern:-none})"
    # shellcheck disable=SC2001
    sed 's/^/        | /' <<<"$out"
    FAIL=$((FAIL + 1))
  fi
}

# expect <name> <wanted-exit> <grep-pattern-or-empty> -- <command...>
expect() {
  local name="$1" want="$2" pattern="$3"; shift 4
  local out code
  set +e; out="$("$@" 2>&1)"; code=$?; set -e
  judge "$name" "$want" "$pattern" "$code" "$out"
}

# expect_shown: like expect, running the command once, then printing its own output under the result, so a check that
# passes while it warns (the as-of check) is seen in the log, not hidden by a PASS. Lines are indented, so a planted
# fixture's GitHub warning note stays text; with ANNOTATE=1 (Bob's own check) a "::" line is passed through unindented,
# so GitHub shows it as a note on the run.
expect_shown() {
  local name="$1" want="$2" pattern="$3"; shift 4
  local out code
  set +e; out="$("$@" 2>&1)"; code=$?; set -e
  judge "$name" "$want" "$pattern" "$code" "$out"
  shown_lines "$out"
}
shown_lines() {
  # shellcheck disable=SC2001
  if [[ "${ANNOTATE:-}" == 1 ]]; then sed -e '/^::/!s/^/        > /' <<<"$1"; else sed -e 's/^/        > /' <<<"$1"; fi
}
export -f shown_lines

# A clean made-up product: fact files plus chapters full of text that must NOT fail.
product() {
  local d="$1"
  mkdir -p "$d/docs/blueprint/rows" "$d/docs/blueprint/cards" "$d/docs/blueprint/history" "$d/docs/domains"
  cat > "$d/docs/blueprint/decided.yaml" <<'EOF'
goal: "Help a small team plan its week in five minutes."
for_whom: "Small teams without a project manager."
objectives:
  - id: O1
    name: Fast
    promise: "Planning the week takes under five minutes."
    target: "5 minutes"
    measured_by: "median time from opening to saved plan"
not_doing:
  - what: "Time tracking"
    why: "Not the pain"
    revisit_if: "Three customers ask"
rules:
  - id: RU1
    name: Never guess
    text: "Never show an estimate the team did not enter."
capabilities_adopted: [C1]
EOF
  cat > "$d/docs/blueprint/blueprint.yaml" <<'EOF'
product: Weekplan
as_of: "2031-03-02"   # a made-up year, so the test never collides with real dates
summary:
  risk: "The editor row may slip past the first milestone."
  read: "On track for a first saved plan, if the editor lands."
steps:
  - n: "1"
    name: Type the week
    owner: M1
    supports: [M2]
  - n: "2"
    name: Save the plan
    owner: M2
    supports: []
chapters:
  - name: Product
    path: docs/product-spec.md
  - name: Market
    path: docs/market.md
  - name: Module specs
    path: docs/domains/
milestones:
  - id: B1
    name: First plan saved
    estimate: "2031-03-20"
    condition: "if the editor row merges"
    slips:
      - date: "2031-03-01"
        from: "2031-03-12"
        to: "2031-03-20"
        reason: "editor took longer"
modules:
  - id: M1
    name: Editor
    plane: Do
    role: "Where the week is typed"
    parts:
      - name: Typing
        light: green
        line: "types and saves"
      - name: Dragging
        light: amber
        line: "drag is half built"
    stage:
      usable_on: "2031-03-15"
      green_on: "2031-03-20"
      reads_from: []
      done_test: "yes"
  - id: M2
    name: Store
    plane: Keep
    role: "Keeps every saved plan"
    parts: []
    stage:
      usable_on:
      green_on:
      reads_from: [M1]
      done_test: "no"
capabilities:
  - id: C1
    name: Drag to reschedule
    module: M1
    maturity: proposed
    row: R-M1-1
competitors:
  - id: K1
    name: BigBoard
    group: boards
    one_liner: "A shared wall of cards for large teams."
    last_checked: "2031-02-20"
    recheck_by: "2031-05-20"
research: []
handwritten: []
EOF
  cat > "$d/docs/blueprint/exit-tests.yaml" <<'EOF'
exit_tests:
  - milestone: B1
    test: tests/exit/b1.sh
    passes_when: "a plan is saved and reopened unchanged"
EOF
  cat > "$d/docs/blueprint/rows/R-M1-1.yaml" <<'EOF'
id: R-M1-1
what: "Drag a task to another day"
module: M1
milestone: B1
capability: C1
owner: lead
date: "2031-03-15"
trigger:
done_when: "meets O1's target"
status: planned
receipts: []
EOF
  cat > "$d/docs/product-spec.md" <<'EOF'
> **Chapter of the Blueprint** (as of 2031-03-02): short facts live there; this page holds depth.

# Product

The first milestone is B1; its date is on the roadmap, not here.
We decided this on 2030-11-04, long before the plan existed (older than any date the data holds).
See the research note `research/2031-03-01-interviews.md` and [the board](https://example.com/2031-03-20/plan).

> "Never show an estimate the team did not enter." — the rule as the founder wrote it, quoted.

The founder put it as “Planning the week takes under five minutes.” in the first interview.

<!-- frozen -->
Old plan, kept as written: B1 was due 2031-03-12.
<!-- /frozen -->


Dates use the form <YYYY-MM-DD> in the data files.

> The founder's note from the kick-off: B1 by 2031-03-20, no later.

Chapter of the Blueprint, re-checked 2031-03-02 (an unquoted banner line).
Drafts sit in the folder plans/2031-03-20 until they merge.
The [interview notes](notes/plan.md#2031-03-20) and the [shared plan](https://example.com/plan?due=2031-03-20) say more.
A bare link works too: https://example.com/board?due=2031-03-20
EOF
  cat > "$d/docs/market.md" <<'EOF'
> **Chapter of the Blueprint**: short facts live there; this page holds depth.

# Market

BigBoard is the closest competitor; its one-liner is in the fact list (K1).
EOF
  echo "# Editor (M1)" > "$d/docs/domains/M1.md"
  echo "History: B1 moved on 2031-03-01." > "$d/docs/blueprint/history/2031-03.md"
}

# plant <name> <file-relative-to-product> <line> : a copy of the clean product with one line appended
plant() {
  local name="$1" file="$2" line="$3" d="$TMP/$1"
  product "$d"
  printf '%s\n' "$line" >> "$d/$file"
  echo "$d"
}

CHECK="$HERE/fact-twice-check.mjs"
echo "fact-twice-check.mjs — owned fact written once"
product "$TMP/clean"
expect "clean product passes (banner, quotes, frozen, old date, file names, links, placeholder)" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/clean"
expect "planted ISO date fails"              1 'date "2031-03-20"'        -- node "$CHECK" "$(plant iso docs/product-spec.md 'B1 should land on 2031-03-20.')"
expect "planted stale copy of a moved date fails" 1 'date "2031-03-12"'   -- node "$CHECK" "$(plant stale docs/product-spec.md 'B1 lands 2031-03-12.')"
expect "planted day-month-year date fails"   1 '"20 Mar 2031"'             -- node "$CHECK" "$(plant dmy docs/market.md 'We ship on 20 Mar 2031.')"
expect "planted month-day-year date fails"   1 '"March 20, 2031"'          -- node "$CHECK" "$(plant mdy docs/market.md 'We ship on March 20, 2031.')"
expect "planted year-less date fails"        1 '"15 Mar" \(2031-03-15\)'   -- node "$CHECK" "$(plant yearless docs/domains/M1.md 'Dragging lands ~Sat 15 Mar.')"
expect "planted full month name fails"       1 '"20 March 2031"'           -- node "$CHECK" "$(plant fullmonth docs/market.md 'We ship on 20 March 2031.')"
expect "a word that starts like a month is not a date" 0 "no owned fact typed twice" -- node "$CHECK" "$(plant monthword docs/product-spec.md 'Weigh the 15 Marches and the 20 Market tests.')"
expect "planted rule sentence fails"         1 'rule RU1 re-typed'         -- node "$CHECK" "$(plant rule docs/product-spec.md 'Rule: never show an estimate the team did not enter.')"
expect "planted objective promise fails"     1 "objective O1's promise"    -- node "$CHECK" "$(plant promise docs/product-spec.md 'Our goal: planning the week takes under **five minutes**.')"
expect "planted competitor one-liner fails"  1 "competitor K1's one-liner" -- node "$CHECK" "$(plant comp docs/market.md 'BigBoard: a shared wall of cards for large teams')"
expect "planted capability-list row fails"   1 'capability C1 re-typed'    -- node "$CHECK" "$(plant cap docs/product-spec.md '| Drag to reschedule | M1 | proposed |')"
expect "planted date in a card fails"        1 'cards/M1.md:1: date'       -- node "$CHECK" "$(plant card docs/blueprint/cards/M1.md 'Usable on 2031-03-20.')"
d_gen="$(plant genblock docs/market.md '<!-- generated -->')"; printf '%s\n' 'A shared wall of cards for large teams.' 'Due 2031-03-20.' '<!-- /generated -->' >> "$d_gen/docs/market.md"
expect "planted generated block in a chapter is reported" 1 'a "generated" block in a hand-written file' -- node "$CHECK" "$d_gen"
expect "facts inside a planted generated block still fail" 1 "competitor K1's one-liner" -- node "$CHECK" "$d_gen"
expect "dates inside a planted generated block still fail" 1 'date "2031-03-20"' -- node "$CHECK" "$d_gen"
# A date inside the banner line must NOT fail, even when it equals an owned date (the brief's "must not fail" case).
expect "planted banner date does not fail"   0 "no owned fact typed twice" -- node "$CHECK" "$(plant banner docs/market.md '> **Chapter of the Blueprint** (B1 due 2031-03-20)')"
expect "unquoted banner date does not fail"  0 "no owned fact typed twice" -- node "$CHECK" "$(plant banner2 docs/market.md 'Chapter of the Blueprint, checked 2031-03-20.')"
# A listed path that gives nothing to read: the check must say so (a warning; it still passes).
expect "clean product: no nothing-to-read warning" 0 "" -- bash -c '! node "$1" "$2" | grep -q "warning"' _ "$CHECK" "$TMP/clean"
product "$TMP/nochap"; rm "$TMP/nochap/docs/market.md"
expect "planted missing chapter is named in a warning, and passes" 0 "warning \(does not block\).* 1 path.*docs/market\.md \(chapters: not found\)" -- node "$CHECK" "$TMP/nochap"
expect "... and on GitHub it is a warning note on the run" 0 "^::warning title=Blueprint documents not checked::.*docs/market\.md" -- env GITHUB_ACTIONS=true node "$CHECK" "$TMP/nochap"
product "$TMP/nohand"; sed -i.bak 's|^handwritten: .*|handwritten: [docs/gone.md]|' "$TMP/nohand/docs/blueprint/blueprint.yaml"
expect "planted missing handwritten file is named in a warning" 0 "warning \(does not block\).*docs/gone\.md \(handwritten: not found\)" -- node "$CHECK" "$TMP/nohand"
product "$TMP/emptydir"; rm -r "$TMP/emptydir/docs/domains"; mkdir "$TMP/emptydir/docs/domains"; printf 'x\n' > "$TMP/emptydir/docs/plan.txt"
sed -i.bak 's|^handwritten: .*|handwritten: [docs/plan.txt]|' "$TMP/emptydir/docs/blueprint/blueprint.yaml"
expect "planted empty folder and non-.md file are both named in the warning" 0 "warning \(does not block\).* 2 path.*docs/domains/ \(chapters: no \.md file to read\), docs/plan\.txt \(handwritten: no \.md file to read\)" -- node "$CHECK" "$TMP/emptydir"
product "$TMP/nolist"; rm -r "$TMP/nolist/docs/blueprint/cards"
awk '/^chapters:/{print "chapters: []"; skip=1; next} skip && /^[^ ]/{skip=0} !skip' "$TMP/nolist/docs/blueprint/blueprint.yaml" > "$TMP/nolist.yaml"; mv "$TMP/nolist.yaml" "$TMP/nolist/docs/blueprint/blueprint.yaml"
expect "no documents listed at all: the check says it proves nothing yet" 0 "warning \(does not block\).*no hand-written file was read" -- node "$CHECK" "$TMP/nolist"
product "$TMP/pct"; sed -i.bak 's|^handwritten: .*|handwritten: ["docs/50%0A.md"]|' "$TMP/pct/docs/blueprint/blueprint.yaml"
expect "a % in a listed path is escaped in the GitHub note" 0 "^::warning .*docs/50%250A\.md" -- env GITHUB_ACTIONS=true node "$CHECK" "$TMP/pct"
printf '%s\n' 'We ship on 2031-03-20.' >> "$TMP/nochap/docs/product-spec.md"
expect "a missing chapter doesn't hide a finding in another one" 1 'date "2031-03-20"' -- node "$CHECK" "$TMP/nochap"
mkdir -p "$TMP/nodata"
expect "no fact files is a setup error"      2 "missing docs/blueprint/blueprint.yaml" -- node "$CHECK" "$TMP/nodata"
product "$TMP/badyaml"; printf 'extra: &anchor x\n' >> "$TMP/badyaml/docs/blueprint/blueprint.yaml"
expect "unsupported YAML is a setup error, with its line" 2 "blueprint.yaml:[0-9]+: anchors" -- node "$CHECK" "$TMP/badyaml"

echo "schema-check.mjs — the fact files keep their shape"
SC="$HERE/schema-check.mjs"
expect "clean product has its shape" 0 "every fact file has its shape" -- node "$SC" "$TMP/clean"
mkdir -p "$TMP/tpl/docs"; cp -R "$HERE/../../templates/blueprint-roadmap" "$TMP/tpl/docs/blueprint"
expect "the template itself has its shape" 0 "every fact file has its shape" -- node "$SC" "$TMP/tpl"
expect "the template passes the fact-twice check" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/tpl"
product "$TMP/s1"; sed -i.bak '/done_when:/d' "$TMP/s1/docs/blueprint/rows/R-M1-1.yaml"
expect "planted row missing its done-when fails" 1 'R-M1-1.yaml: missing "done_when"' -- node "$SC" "$TMP/s1"
product "$TMP/s2"; sed -i.bak '/last_checked:/d' "$TMP/s2/docs/blueprint/blueprint.yaml"
expect "planted competitor missing its last-checked date fails" 1 'competitors\[0\] \(K1\): missing "last_checked"' -- node "$SC" "$TMP/s2"
product "$TMP/s3"; sed -i.bak 's/estimate: "2031-03-20"/estimate: "20 March"/' "$TMP/s3/docs/blueprint/blueprint.yaml"
expect "planted date not written YYYY-MM-DD fails" 1 '"estimate" must be a date' -- node "$SC" "$TMP/s3"
product "$TMP/s4"; printf 'colour: red\n' >> "$TMP/s4/docs/blueprint/rows/R-M1-1.yaml"
expect "planted unknown field fails" 1 'unknown field "colour"' -- node "$SC" "$TMP/s4"
product "$TMP/s5"; mv "$TMP/s5/docs/blueprint/rows/R-M1-1.yaml" "$TMP/s5/docs/blueprint/rows/R-M1-2.yaml"
expect "planted row whose id differs from its file name fails" 1 'must match its file name' -- node "$SC" "$TMP/s5"
product "$TMP/s6"; sed -i.bak -e 's/^date: .*/date:/' "$TMP/s6/docs/blueprint/rows/R-M1-1.yaml"
expect "planted row with neither date nor trigger fails" 1 'needs a date or a named trigger' -- node "$SC" "$TMP/s6"
# serves: (D-052). The clean product's row is planned with no serves, and its decided.yaml has no rows_must_serve.
expect "a planted open row with no serves is only a warning by default" 0 'warning: docs/blueprint/rows/R-M1-1.yaml: a planned row that serves no objective is a side quest' -- node "$SC" "$TMP/clean"
product "$TMP/s7"; printf 'serves: [O1, O9]\n' >> "$TMP/s7/docs/blueprint/rows/R-M1-1.yaml"
expect "planted unknown serves id fails" 1 '"serves" names "O9", which is not an objective id' -- node "$SC" "$TMP/s7"
product "$TMP/s8"; printf 'serves: O1\n' >> "$TMP/s8/docs/blueprint/rows/R-M1-1.yaml"
expect "planted serves that is not a list fails" 1 '"serves" must be a list' -- node "$SC" "$TMP/s8"
product "$TMP/s9"; printf 'rows_must_serve: true\n' >> "$TMP/s9/docs/blueprint/decided.yaml"; sed -i.bak 's/^status: planned/status: building/' "$TMP/s9/docs/blueprint/rows/R-M1-1.yaml"
expect "with rows_must_serve, a building row with no serves fails" 1 'a building row that serves no objective is a side quest.*rows_must_serve: true' -- node "$SC" "$TMP/s9"
product "$TMP/s10"; printf 'rows_must_serve: true\n' >> "$TMP/s10/docs/blueprint/decided.yaml"; sed -i.bak 's/^status: planned/status: done/' "$TMP/s10/docs/blueprint/rows/R-M1-1.yaml"
expect "with rows_must_serve, a done row with no serves passes" 0 'every fact file has its shape' -- node "$SC" "$TMP/s10"
product "$TMP/s11"; printf 'rows_must_serve: true\n' >> "$TMP/s11/docs/blueprint/decided.yaml"; printf 'serves: [O1, safety, quality]\n' >> "$TMP/s11/docs/blueprint/rows/R-M1-1.yaml"
expect "with rows_must_serve, an open row serving an objective and safety passes, with no warning" 0 '^schema-check: every fact file has its shape' -- node "$SC" "$TMP/s11"
expect "... and says nothing about side quests" 0 '' -- bash -c '! node "$1" "$2" | grep -q "side quest"' _ "$SC" "$TMP/s11"
product "$TMP/s12"; printf 'rows_must_serve: yes\n' >> "$TMP/s12/docs/blueprint/decided.yaml"
expect "planted rows_must_serve that is not true or false fails" 1 '"rows_must_serve" must be true or false' -- node "$SC" "$TMP/s12"
# The ladder and its conflicts (D-057): optional; a ladder rung must be an objective id or safety, quality, once each.
# ladder <product> <second rung> <how line or empty>
ladder() { printf 'ladder:\n  - id: safety\n    why: "Nothing later can undo it"\n  - id: %s\n  - id: quality\nconflicts:\n  - between: "Speed vs review"\n    wins: "quality"\n%s' "$2" "$3" >> "$1/docs/blueprint/decided.yaml"; }
HOW='    how: "reviewed until clean"
'
product "$TMP/s13"; ladder "$TMP/s13" O1 "$HOW"
expect "a ladder of objectives and safety, quality, with a conflict, passes" 0 'every fact file has its shape' -- node "$SC" "$TMP/s13"
product "$TMP/s14"; ladder "$TMP/s14" O9 "$HOW"
expect "planted ladder rung that is no objective fails" 1 'ladder\[1\]: "O9" is not an objective id' -- node "$SC" "$TMP/s14"
product "$TMP/s15"; ladder "$TMP/s15" safety "$HOW"
expect "planted ladder rung listed twice fails" 1 'ladder\[1\]: "safety" is on the ladder twice' -- node "$SC" "$TMP/s15"
product "$TMP/s16"; ladder "$TMP/s16" O1 ''
expect "planted conflict missing its how fails" 1 'conflicts\[0\]: missing "how"' -- node "$SC" "$TMP/s16"
# The goal stays the owner's (D-058). goal_source: where the owner said the goal; strict_goal; objective kinds.
echo "  the goal cites the owner's words (D-058)"
goalsrc() { mkdir -p "$1/docs"; printf '# Spec\n\n## Mission\n\nOur mission, as the founder put it.\nOwner'"'"'s words (2031-01-05, kick-off): "help a small TEAM plan its week in five minutes."\n\n## Other\n\nThe editor must be fast.\n' > "$1/docs/spec.md"; printf 'goal_source: "%s"\n' "$2" >> "$1/docs/blueprint/decided.yaml"; }
expect "a filled goal with no goal_source only warns by default" 0 'warning: docs/blueprint/decided.yaml: the goal cites no source' -- node "$SC" "$TMP/clean"
product "$TMP/g1"; printf 'strict_goal: true\n' >> "$TMP/g1/docs/blueprint/decided.yaml"
expect "planted: with strict_goal, a goal with no goal_source fails" 1 'the goal cites no source.*strict_goal: true' -- node "$SC" "$TMP/g1"
product "$TMP/g2"; goalsrc "$TMP/g2" "docs/spec.md#mission"; printf 'strict_goal: true\n' >> "$TMP/g2/docs/blueprint/decided.yaml"
expect "a goal_source whose section has an owner's-words line quoting the goal (other case) passes, strict" 0 'every fact file has its shape' -- node "$SC" "$TMP/g2"
expect "... with no warning about the goal" 0 '' -- bash -c '! node "$1" "$2" | grep -q "cites no source"' _ "$SC" "$TMP/g2"
product "$TMP/g3"; goalsrc "$TMP/g3" "docs/spec.md#other"; printf 'strict_goal: true\n' >> "$TMP/g3/docs/blueprint/decided.yaml"
expect "planted: under strict_goal, a goal_source section not holding the goal fails" 1 'the goal is not in its source, docs/spec.md#other' -- node "$SC" "$TMP/g3"
product "$TMP/g4"; goalsrc "$TMP/g4" "docs/spec.md#other"
expect "... and fails without strict_goal too (a wrong citation is worse than none)" 1 'the goal is not in its source' -- node "$SC" "$TMP/g4"
product "$TMP/g5"; goalsrc "$TMP/g5" "docs/missing.md"
expect "planted goal_source naming no file fails" 1 'goal_source "docs/missing.md" names no file' -- node "$SC" "$TMP/g5"
product "$TMP/g6"; goalsrc "$TMP/g6" "docs/spec.md#nowhere"
expect "planted goal_source anchor with no heading fails" 1 'has no heading "nowhere"' -- node "$SC" "$TMP/g6"
product "$TMP/g7"; goalsrc "$TMP/g7" "docs/spec.md"
expect "a goal_source with no anchor is searched whole" 0 'every fact file has its shape' -- node "$SC" "$TMP/g7"
product "$TMP/g7b"; goalsrc "$TMP/g7b" "docs/spec.md#mission"; awk '/^goal: /{print "goal: \"plan its week\""; next} {print}' "$TMP/g7b/docs/blueprint/decided.yaml" > "$TMP/g7b.yaml" && mv "$TMP/g7b.yaml" "$TMP/g7b/docs/blueprint/decided.yaml"
expect "planted goal that is only a fragment of the source's sentence fails" 1 'the goal is not in its source' -- node "$SC" "$TMP/g7b"
product "$TMP/g7c"; mkdir -p "$TMP/g7c/docs"; printf '# Back end\n\n## Goal\n\nHelp a small team plan its week in five minutes.\n' > "$TMP/g7c/docs/backend.md"; printf 'goal_source: "docs/backend.md#goal"\n' >> "$TMP/g7c/docs/blueprint/decided.yaml"
expect "planted goal_source whose section states the goal in plain prose, not an owner's-words quote, fails" 1 "no owner's-words line there" -- node "$SC" "$TMP/g7c"
# Only the strict form counts (D-058): a line starting Owner's words (<date>): "...". Looser attributions are refused.
G1S="Help a small team plan its week in five minutes."
srcdoc() { mkdir -p "$1/docs"; printf '# Back end\n\n## Goal\n\n%s\n' "$2" > "$1/docs/backend.md"; printf 'goal_source: "docs/backend.md#goal"\n' >> "$1/docs/blueprint/decided.yaml"; }
product "$TMP/g7d"; srcdoc "$TMP/g7d" "In his words: \"$G1S\""
expect "planted source 'In his words: \"...\"' is not the owner's words -> fails" 1 "no owner's-words line there" -- node "$SC" "$TMP/g7d"
product "$TMP/g7e"; srcdoc "$TMP/g7e" "Built with the owner's go; target: \"$G1S\""
expect "planted source 'Built with the owner's go; target: \"...\"' -> fails" 1 "no owner's-words line there" -- node "$SC" "$TMP/g7e"
product "$TMP/g7f"; srcdoc "$TMP/g7f" "In the review the owner said the plan should read \"$G1S\""
expect "planted source 'the owner said ... \"...\"' -> fails" 1 "no owner's-words line there" -- node "$SC" "$TMP/g7f"
product "$TMP/g7g"; srcdoc "$TMP/g7g" "Owner's words (2031-01-05): \"Help a small team plan its
week in five minutes.\""
expect "an owner's-words quote wrapped across two lines of one paragraph passes" 0 'every fact file has its shape' -- node "$SC" "$TMP/g7g"
# Anchors match exactly: #D-1 never lands on D-10 above it; #goal never on "Non-goals".
product "$TMP/g7h"; printf '# Decisions\n\n### D-10: Later\n\nOwner'"'"'s words (2031-02-01): "ship weekly."\n\n### D-1: The goal\n\nOwner'"'"'s words (2031-01-05): "%s"\n' "$G1S" > "$TMP/g7h/decision-log.md"; printf 'goal_source: "decision-log.md#D-1"\n' >> "$TMP/g7h/docs/blueprint/decided.yaml"
expect "#D-1 names D-1, not the D-10 above it" 0 'every fact file has its shape' -- node "$SC" "$TMP/g7h"
product "$TMP/g7i"; mkdir -p "$TMP/g7i/docs"; printf '# Spec\n\n## Non-goals\n\nTime tracking.\n\n## Goal\n\nOwner'"'"'s words (2031-01-05): "%s"\n' "$G1S" > "$TMP/g7i/docs/spec.md"; printf 'goal_source: "docs/spec.md#goal"\n' >> "$TMP/g7i/docs/blueprint/decided.yaml"
expect "#goal names Goal, not the Non-goals heading above it" 0 'every fact file has its shape' -- node "$SC" "$TMP/g7i"
product "$TMP/g8"; printf 'strict_goal: maybe\n' >> "$TMP/g8/docs/blueprint/decided.yaml"
expect "planted strict_goal that is not true or false fails" 1 '"strict_goal" must be true or false' -- node "$SC" "$TMP/g8"
echo "  no placeholder goal once work is open (D-058)"
product "$TMP/g9"; sed -i.bak 's/^goal: .*/goal: "<one sentence: what the product is for>"/' "$TMP/g9/docs/blueprint/decided.yaml"
expect "planted placeholder goal with a planned row fails" 1 "the goal is still the template's placeholder while 1 row\\(s\\) are planned or building \\(R-M1-1\\)" -- node "$SC" "$TMP/g9"
product "$TMP/g10"; sed -i.bak 's/^goal: .*/goal: "<one sentence>"/' "$TMP/g10/docs/blueprint/decided.yaml"; sed -i.bak 's/^status: planned/status: done/' "$TMP/g10/docs/blueprint/rows/R-M1-1.yaml"
expect "a placeholder goal with no open row passes" 0 'every fact file has its shape' -- node "$SC" "$TMP/g10"
echo "  outcome vs how (D-058)"
# awk, not sed: a "\n" in a sed replacement is a literal "n" on macOS's sed.
kind() { awk -v k="$2" '{print} /^    measured_by: /{print "    kind: " k}' "$1/docs/blueprint/decided.yaml" > "$1/decided.tmp" && mv "$1/decided.tmp" "$1/docs/blueprint/decided.yaml"; }
product "$TMP/g11"; kind "$TMP/g11" engineering
expect "planted: only engineering objectives fails" 1 'every objective is kind: engineering; at least one must be an outcome' -- node "$SC" "$TMP/g11"
product "$TMP/g12"; kind "$TMP/g12" tech
expect "planted unknown objective kind fails" 1 'kind "tech" is not one of outcome, engineering' -- node "$SC" "$TMP/g12"
# g13: an outcome objective and an engineering one.
product "$TMP/g13"; awk '{print} /^    measured_by: /{print "    kind: outcome\n  - id: O2\n    name: Faithful\n    promise: \"Every saved plan reopens exactly as it was typed.\"\n    target: \"0 lost edits\"\n    measured_by: \"reopen test\"\n    kind: engineering"}' "$TMP/g13/docs/blueprint/decided.yaml" > "$TMP/g13.yaml" && mv "$TMP/g13.yaml" "$TMP/g13/docs/blueprint/decided.yaml"
expect "an outcome objective beside an engineering one passes" 0 'every fact file has its shape' -- node "$SC" "$TMP/g13"

echo "template links — every link in Bob's chapter and card templates resolves in a product laid out as the README says"
LT="$TMP/links"; product "$LT"
cp "$HERE/../../templates/blueprint-roadmap/chapters/"*.md "$LT/docs/"
cp "$HERE/../../templates/blueprint-roadmap/module-card.md" "$LT/docs/blueprint/cards/M1.md"
# Competitor cards live inside the Market chapter (README), so the sample card sits in docs/ beside it.
cp "$HERE/../../templates/blueprint-roadmap/competitor-card.md" "$LT/docs/competitor-card.md"
node "$HERE/render-blueprint.mjs" "$LT" --commit abc1234 --now 2031-03-02T09:00:00Z --built-at 2031-03-02T09:00:00Z --out "$LT/.pages" >/dev/null
# The second argument lists anchors a later Blueprint row builds; remove each one when its row lands
# (s-2b: the market section, R-0BR-09).
links_ok() {
  node --input-type=module -e '
    import fs from "node:fs"; import path from "node:path";
    const root = process.argv[1]; const pending = new Set((process.argv[2] || "").split(" ").filter(Boolean));
    const files = [...fs.readdirSync(path.join(root, "docs")).filter((n) => n.endsWith(".md")).map((n) => path.join(root, "docs", n)),
                   ...fs.readdirSync(path.join(root, "docs/blueprint/cards")).map((n) => path.join(root, "docs/blueprint/cards", n))];
    let bad = 0;
    const page = path.join(root, "docs/blueprint/BLUEPRINT.md");
    const fail = (f, t, why) => { console.log(`${why}: ${path.relative(root, f)} -> ${t}`); bad++; };
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      // inline links, with or without <angle brackets> or a "title", and reference definitions ([r]: target)
      const targets = [...[...text.matchAll(/\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]),
                       ...[...text.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)].map((m) => m[1])];
      for (let t of targets) {
        if (/^<[a-z-]+>$/.test(t)) continue;               // a placeholder such as <path>, filled in by the product
        t = t.replace(/^<(.*)>$/, "$1");
        const [target, anchor] = t.split("#");
        if (/^[a-z]+:/i.test(target)) continue;
        const abs = target ? path.resolve(path.dirname(f), target) : f;
        if (path.relative(root, abs).startsWith("..")) { fail(f, t, "outside the product"); continue; }
        if (!fs.existsSync(abs)) { fail(f, t, "missing file"); continue; }
        if (!fs.statSync(abs).isFile()) { fail(f, t, "not a file"); continue; }
        // an anchor a later row builds is allowed only on the Blueprint page itself
        if (anchor && !(pending.has(anchor) && abs === page) && !new RegExp(`id="${anchor}"`).test(fs.readFileSync(abs, "utf8"))) {
          fail(f, t, "missing anchor");
        }
      }
    }
    console.log(bad ? `${bad} broken link(s)` : "all template links resolve"); process.exit(bad ? 1 : 0);
  ' "$1" "s-2b"
}
expect "every chapter and card template link resolves after a render" 0 "all template links resolve" -- links_ok "$LT"
printf '%s\n' 'See [the plan](../blueprint/BLUEPRINT.md#s-5c).' >> "$LT/docs/market.md"
expect "planted broken link is caught" 1 "missing file: docs/market.md" -- links_ok "$LT"
# Each planted case runs on a fresh copy of the good product, so one case can't hide another.
plant_link() { rm -rf "$LT.p"; cp -R "$LT" "$LT.p"; printf '%s\n' "$2" >> "$LT.p/$1"; }
plant_link docs/competitor-card.md 'See [K1](../blueprint/BLUEPRINT.md#s-2b).'
expect "planted broken link in the competitor card is caught" 1 "missing file: docs/competitor-card.md" -- links_ok "$LT.p"
plant_link docs/market.md 'See [x](../../../../../../../../etc/hosts).'
expect "planted link leaving the product is caught" 1 "outside the product" -- links_ok "$LT.p"
plant_link docs/market.md 'See [x](blueprint).'
expect "planted link to a folder is caught" 1 "not a file" -- links_ok "$LT.p"
plant_link docs/market.md 'See [x](nope.md "a title").'
expect "planted broken link with a title is caught" 1 "missing file: docs/market.md -> nope.md" -- links_ok "$LT.p"
plant_link docs/market.md 'See [x](<nope.md>).'
expect "planted broken link in angle brackets is caught" 1 "missing file: docs/market.md -> nope.md" -- links_ok "$LT.p"
plant_link docs/market.md '[r]: nope.md'
expect "planted broken reference link is caught" 1 "missing file: docs/market.md -> nope.md" -- links_ok "$LT.p"
plant_link docs/market.md 'See [x](blueprint/decided.yaml#s-2b).'
expect "a pending anchor counts only on the Blueprint page" 1 "missing anchor" -- links_ok "$LT.p"

echo "yaml-lite.mjs — the strict reader"
YL="$HERE/yaml-lite.mjs"
yl() { node --input-type=module -e "import {parseYaml} from '$YL'; console.log(JSON.stringify(parseYaml(process.argv[1], 't.yaml')))" "$1"; }
expect "lists of maps, flow lists, quotes, comments" 0 '^\{"a":\[\{"id":"x","n":"1 # not a comment"\},\{"id":"y","n":null\}\],"b":\["p","q r"\],"c":\[\]\}$' -- yl $'a:\n  - id: x   # comment\n    n: "1 # not a comment"\n  - id: y\n    n:\nb: [p, "q r"]\nc: []'
expect "block text keeps its lines" 0 '"t":"one\\ntwo\\n"' -- yl $'t: |\n  one\n  two\n'
expect "a tab for indentation is refused" 1 "t.yaml:2: tab" -- yl $'a:\n\tb: 1'
expect "a flow map is refused"            1 "flow maps"     -- yl 'a: {b: 1}'
expect "a duplicate key is refused"       1 'duplicate key "a"' -- yl $'a: 1\na: 2'

echo "render-blueprint.mjs — the page builder (phone view and rich page)"
RB="$HERE/render-blueprint.mjs"
NOW="2031-03-02T12:00:00Z"
render() { local d="$1"; shift; node "$RB" "$d" --commit abc1234def --now "$NOW" --out "$d/pages" "$@"; }
product "$TMP/r1"
expect "clean product renders" 0 "wrote docs/blueprint/BLUEPRINT.md" -- render "$TMP/r1"
PV="$TMP/r1/docs/blueprint/BLUEPRINT.md"
expect "phone view header: as of [date], built from [commit]" 0 'As of 2031-03-02, built from `abc1234def`' -- cat "$PV"
expect "phone view draws the map as mermaid text" 0 '^flowchart TB' -- cat "$PV"
expect "phone view folds with <details>" 0 '^<details><summary>8 · More detail</summary>' -- cat "$PV"
expect "summary generated (counts per light, target dates)" 0 'Overall health.*Amber 1 · ○ Red 0 · ◌ Not scored 1' -- cat "$PV"
expect "judgment fields rendered from blueprint.yaml summary" 0 'Biggest risk:\*\* The editor row may slip' -- cat "$PV"
expect "no summary.waiting → the summary counts the planned row and names no outside list" 0 'Waiting on you:\*\* 1, listed in \[5d\]\(#s-5d\)$' -- cat "$PV"
# awk, not sed: a "\n" in a sed replacement is a literal "n" on macOS's sed.
product "$TMP/rw"; awk '{print} /^  read: /{print "  waiting: \"the team board'"'"'s Asks column\""}' "$TMP/rw/docs/blueprint/blueprint.yaml" > "$TMP/rw.yaml" && mv "$TMP/rw.yaml" "$TMP/rw/docs/blueprint/blueprint.yaml"; render "$TMP/rw" >/dev/null
expect "summary.waiting still names where the live list is" 0 "Waiting on you:\*\* 1, listed in \[5d\]\(#s-5d\); live list: the team board's Asks column$" -- cat "$TMP/rw/docs/blueprint/BLUEPRINT.md"
expect "summary.waiting shows on the rich page too" 0 "live list: the team board&#39;s Asks column|live list: the team board's Asks column" -- cat "$TMP/rw/pages/index.html"
expect "an open row with no serves is listed as a side quest under Needs your go" 0 '^\*\*Side quests: need your yes:\*\* Drag a task to another day `R-M1-1` \(planned\)$' -- cat "$PV"
expect "... and is named only there, so the page stays short" 0 '' -- bash -c '! grep -q "R-M1-1\` (serves" "$1"' _ "$PV"
expect "... on the rich page too" 0 '<b>Side quests: need your yes:</b> Drag a task to another day' -- cat "$TMP/r1/pages/index.html"
expect "... and on the deck" 0 'Side quests: need your yes' -- cat "$TMP/r1/docs/blueprint/BLUEPRINT-deck.html"
# The live re-check of shown numbers (D-066): one summary line, read from blueprint.yaml's numbers_check and the newest
# report the product's own check saved. The Blueprint runs no check; it says what the product's check last reported.
NCL='^- \*\*Live re-check of shown numbers:\*\*'
expect "no numbers_check: the summary says it is not declared yet" 0 "$NCL not declared yet\." -- cat "$PV"
expect "... and the deck's cover stays quiet about it" 0 '' -- bash -c '! grep -q "Live re-check of shown numbers" "$1"' _ "$TMP/r1/docs/blueprint/BLUEPRINT-deck.html"
# numbers <dir> <applies> [extra line]: a clean product with a numbers_check block.
numbers() { product "$1"; printf 'numbers_check:\n  applies: "%s"\n%s' "$2" "${3:-}" >> "$1/docs/blueprint/blueprint.yaml"; }
# report <dir> <day> <json>: one saved report of the product's check, in the default folder.
report() { mkdir -p "$1/audit-artifacts"; printf '%s\n' "$3" > "$1/audit-artifacts/L37-perpetual-data-fidelity-crawler-$2.json"; }
numbers "$TMP/n-no" no $'  why: "It shows no numbers."\n'; render "$TMP/n-no" >/dev/null
expect "applies no: the summary gives the why" 0 "$NCL not needed: It shows no numbers\\.$" -- cat "$TMP/n-no/docs/blueprint/BLUEPRINT.md"
numbers "$TMP/n-nowhy" no
expect "applies no with no why fails the schema check" 1 'numbers_check with applies: "no" needs a "why"' -- node "$SC" "$TMP/n-nowhy"
numbers "$TMP/n-maybe" maybe
expect "applies must be yes or no" 1 'numbers_check "applies" must be "yes" or "no", not "maybe"' -- node "$SC" "$TMP/n-maybe"
numbers "$TMP/n-out" yes $'  reports: "../elsewhere"\n'
expect "a reports folder outside the product fails the schema check" 1 'numbers_check "reports" must be a folder inside the product' -- node "$SC" "$TMP/n-out"
product "$TMP/n-ph"; printf 'numbers_check:\n  applies: "<yes or no: does this product show numbers people act on>"\n  why: "<when no: why not, in one line>"\n' >> "$TMP/n-ph/docs/blueprint/blueprint.yaml"; render "$TMP/n-ph" >/dev/null
expect "the template's placeholders pass, and read as not declared" 0 "$NCL not declared yet\." -- cat "$TMP/n-ph/docs/blueprint/BLUEPRINT.md"
numbers "$TMP/n-none" yes; render "$TMP/n-none" >/dev/null
expect "applies yes and no saved report: no run is known" 0 "$NCL no run is known: no report saved in audit-artifacts/" -- cat "$TMP/n-none/docs/blueprint/BLUEPRINT.md"
expect "... which the deck's cover says too" 0 'Live re-check of shown numbers</[a-z0-9]+><p>no run is known' -- cat "$TMP/n-none/docs/blueprint/BLUEPRINT-deck.html"
numbers "$TMP/n-ran" yes
report "$TMP/n-ran" 2031-02-20 '{"executed_against_live_data": true, "confirmed_defects": 3, "hypotheses_tested": 9}'
report "$TMP/n-ran" 2031-03-01 '{"executed_against_live_data": true, "confirmed_defects": 1, "hypotheses_tested": 6, "could_not_verify_live": 2}'
printf 'not a report\n' > "$TMP/n-ran/audit-artifacts/L37-coverage-ledger.json"
render "$TMP/n-ran" >/dev/null
expect "a saved report: when it last ran and what it found, from the newest one" 0 "$NCL last ran Sat 1 Mar 2031 · checked against the live source · 1 confirmed defect · 6 checks run · 2 could not be verified live$" -- cat "$TMP/n-ran/docs/blueprint/BLUEPRINT.md"
expect "... on the rich page too" 0 '<b>Live re-check of shown numbers:</b> last ran Sat 1 Mar 2031 · checked against the live source' -- cat "$TMP/n-ran/pages/index.html"
numbers "$TMP/n-dry" yes; report "$TMP/n-dry" 2031-03-01 '{"executed_against_live_data": false, "hypotheses_tested": 4}'; render "$TMP/n-dry" >/dev/null
expect "a run that never reached the live source is not passed off as a re-check" 0 "$NCL last ran Sat 1 Mar 2031 · did NOT reach the live source, so nothing was re-checked · confirmed defects: not stated in the report · 4 checks run, none against the live source · could not be verified live: not stated in the report$" -- cat "$TMP/n-dry/docs/blueprint/BLUEPRINT.md"
numbers "$TMP/n-mute" yes; report "$TMP/n-mute" 2031-03-01 '{"executed_against_live_data": "yes", "confirmed_defects": 0, "hypotheses_tested": 2, "could_not_verify_live": 0}'; render "$TMP/n-mute" >/dev/null
expect "a report that does not state the live flag as true or false is not read either way" 0 "$NCL last ran Sat 1 Mar 2031 · whether it reached the live source: not stated in the report, so no re-check is shown · 0 confirmed defects · 2 checks run$" -- cat "$TMP/n-mute/docs/blueprint/BLUEPRINT.md"
numbers "$TMP/n-old" yes; report "$TMP/n-old" 2031-02-01 '{"executed_against_live_data": true, "confirmed_defects": 0, "hypotheses_tested": "5", "could_not_verify_live": 0}'; render "$TMP/n-old" >/dev/null
expect "a last run over 14 days before the as-of day is marked overdue; a count that is not a number is not stated" 0 "$NCL last ran Sat 1 Feb 2031 \(overdue: 29 days before this page's as-of day; over 14 is overdue\) · checked against the live source · 0 confirmed defects · checks run: not stated in the report$" -- cat "$TMP/n-old/docs/blueprint/BLUEPRINT.md"
numbers "$TMP/n-bad" yes; report "$TMP/n-bad" 2031-03-01 '{"confirmed_defects": 0'; render "$TMP/n-bad" >/dev/null
expect "an unreadable newest report is said, never read as a clean run" 0 "$NCL the newest report, audit-artifacts/L37-perpetual-data-fidelity-crawler-2031-03-01\\.json, could not be read" -- cat "$TMP/n-bad/docs/blueprint/BLUEPRINT.md"
numbers "$TMP/n-dir" yes $'  reports: "ops/checks/"\n'; mkdir -p "$TMP/n-dir/ops/checks"; printf '{"executed_against_live_data": true, "confirmed_defects": 0, "hypotheses_tested": 1, "could_not_verify_live": 0}\n' > "$TMP/n-dir/ops/checks/L37-perpetual-data-fidelity-crawler-2031-03-02.json"; render "$TMP/n-dir" >/dev/null
expect "reports: names another folder inside the product (a four-count report is enough)" 0 "$NCL last ran Sun 2 Mar 2031 · checked against the live source · 0 confirmed defects · 1 check run$" -- cat "$TMP/n-dir/docs/blueprint/BLUEPRINT.md"
product "$TMP/rs"; printf 'serves: [O1, safety]\n' >> "$TMP/rs/docs/blueprint/rows/R-M1-1.yaml"; render "$TMP/rs" >/dev/null
expect "an open row's serves ids show on its line" 0 '^\*\*Not yet sized:\*\* Drag a task to another day `R-M1-1` \(serves O1, safety\)$' -- cat "$TMP/rs/docs/blueprint/BLUEPRINT.md"
expect "... on the rich page too" 0 'R-M1-1</code> \(serves O1, safety\)' -- cat "$TMP/rs/pages/index.html"
expect "... and a row that serves something is no side quest" 0 '' -- bash -c '! grep -q "Side quests" "$1" "$2"' _ "$TMP/rs/docs/blueprint/BLUEPRINT.md" "$TMP/rs/docs/blueprint/BLUEPRINT-deck.html"
# The ladder (D-057) shows under Objectives on the page, and on its own deck sheet; a product without one shows neither.
render "$TMP/s13" >/dev/null
expect "the ladder's order shows under Objectives, objectives by id and name" 0 '^\*\*When two objectives pull against each other, the higher one wins:\*\* Safety > O1 Fast > Quality\.' -- cat "$TMP/s13/docs/blueprint/BLUEPRINT.md"
expect "... each rung's why in its table" 0 '^\| 1 \| Safety \| Nothing later can undo it \|$' -- cat "$TMP/s13/docs/blueprint/BLUEPRINT.md"
expect "... and the conflicts table" 0 '^\| Speed vs review \| quality \| reviewed until clean \|$' -- cat "$TMP/s13/docs/blueprint/BLUEPRINT.md"
expect "... on the rich page too" 0 'Safety &gt; O1 Fast &gt; Quality' -- cat "$TMP/s13/pages/index.html"
expect "... and on its own deck sheet" 0 '<h2>When objectives conflict</h2>' -- cat "$TMP/s13/docs/blueprint/BLUEPRINT-deck.html"
expect "a product with no ladder shows none" 0 '' -- bash -c '! grep -q "pull against each other\|When objectives conflict" "$1" "$2" "$3"' _ "$PV" "$TMP/r1/pages/index.html" "$TMP/r1/docs/blueprint/BLUEPRINT-deck.html"
# Outcome vs how (D-058): engineering objectives show under "How we get there", below the goal, never in its table.
render "$TMP/g13" >/dev/null
GP="$TMP/g13/docs/blueprint/BLUEPRINT.md"
expect "an engineering objective shows under \"How we get there\", below the outcome table" 0 '' -- bash -c 'awk "/^## 2 · Objectives/{o=1} o&&/^\\| \`O1\`/{a=NR} o&&/^### How we get there/{h=NR} o&&/^\\| \`O2\`/{b=NR} END{exit !(a&&h&&b&&a<h&&h<b)}" "$1"' _ "$GP"
expect "... on the rich page too" 0 '<h3>How we get there</h3>' -- cat "$TMP/g13/pages/index.html"
expect "... and on the deck" 0 'How we get there' -- cat "$TMP/g13/docs/blueprint/BLUEPRINT-deck.html"
expect "a product with only outcome objectives shows no \"How we get there\"" 0 '' -- bash -c '! grep -q "How we get there" "$1" "$2" "$3"' _ "$PV" "$TMP/r1/pages/index.html" "$TMP/r1/docs/blueprint/BLUEPRINT-deck.html"
# A second overall goal in hand-written text warns (fact-twice-check, D-058), never blocks.
product "$TMP/g14"; printf '\nThe overall goal: a high-fidelity planning engine.\n' >> "$TMP/g14/docs/market.md"; printf '# Weekplan\n\n**Product goal:** a fast editor.\n' > "$TMP/g14/README.md"
expect "planted second overall goal in a chapter warns, never blocks" 0 'warning \(does not block\) — docs/market.md:[0-9]+: states an overall goal' -- node "$CHECK" "$TMP/g14"
expect "... in the root README too" 0 'warning \(does not block\) — README.md:3: states an overall goal' -- node "$CHECK" "$TMP/g14"
product "$TMP/g15"; printf '\nThe overall goal: help a small team plan its week in five minutes.\n' >> "$TMP/g15/docs/market.md"
expect "a line restating the goal itself does not warn" 0 '' -- bash -c '! node "$1" "$2" | grep -q "states an overall goal"' _ "$CHECK" "$TMP/g15"
expect "product name comes from blueprint.yaml, not the folder" 0 '^# Weekplan: Blueprint & Roadmap$' -- cat "$PV"
expect "map light = the worst part (green + amber → amber)" 0 '<br/>Where the week is typed<br/>◐ Amber"\]$' -- cat "$PV"
expect "module with no parts is not scored" 0 '<br/>Keeps every saved plan<br/>◌ Not scored"\]$' -- cat "$PV"
expect "map draws the loop path from the steps" 0 '^  n0 -->\|"1 · Type the week"\| n1$' -- cat "$PV"
expect "card head: owns step n" 0 '^### `M1` · \*\*Editor\*\* · Do · ◐ Amber · owns step 1$' -- cat "$PV"
expect "card field 0: step strip, takes in, hands on" 0 '\(a\) The step strip:\*\* ◯ 1 Type the week · ● 2 Save the plan' -- cat "$PV"
expect "card field 0: takes in from the previous step's owner" 0 'Takes in:\*\* Type the week, from `M1`, at step 2' -- cat "$PV"
expect "card field 5: parts table" 0 '^\| Dragging \| ◐ Amber \| drag is half built \|$' -- cat "$PV"
expect "card field 7: usable on / green on from the stage" 0 'Usable on:\*\* Sat 15 Mar 2031 · \*\*Green on:\*\* Thu 20 Mar 2031' -- cat "$PV"
expect "stage table generated" 0 '^\| `M1` Editor \| Sat 15 Mar 2031 \| Thu 20 Mar 2031 \| nothing \| yes \| `R-M1-1` \| Dragging \|$' -- cat "$PV"
expect "rows sit under their milestone" 0 '^<details><summary>Rows under B1 \(1\)</summary>$' -- cat "$PV"
expect "plan generated (milestone, estimate, slip)" 0 'Estimate:\*\* Thu 20 Mar 2031, if the editor row merges' -- cat "$PV"
expect "card 'Next' field generated from the row file" 0 '`Sat 15 Mar 2031:` Drag a task to another day `R-M1-1`' -- cat "$PV"
expect "capability index generated" 0 '^\| `C1` \| Drag to reschedule \| `M1` \| proposed \(adopted\) \| `R-M1-1` \| planned \|$' -- cat "$PV"
expect "rich page and history page written" 0 "" -- test -s "$TMP/r1/pages/index.html" -a -s "$TMP/r1/pages/history.html"
expect "rich page stamp: built from main at [commit], [time]" 0 'built from main at <code>abc1234def</code>, 2031-03-02 12:00 UTC' -- cat "$TMP/r1/pages/index.html" "$TMP/r1/pages/history.html"
expect "fresh stamp (now) keeps the header unred" 0 '<html lang="en" class="fresh">' -- cat "$TMP/r1/pages/index.html"
expect "fresh build: the served HTML has no red notice" 0 "" -- bash -c '! grep -q "<p id=\"stale-note\"" "$1"' _ "$TMP/r1/pages/index.html"
expect "fresh build, scripts off: a neutral freshness note" 0 "<noscript><p class=\"neutral\">Freshness can't be checked here" -- cat "$TMP/r1/pages/index.html"
# byte-identical: render twice, compare every output
cp "$PV" "$TMP/r1-pv1"; cp "$TMP/r1/pages/index.html" "$TMP/r1-ix1"; cp "$TMP/r1/pages/history.html" "$TMP/r1-hi1"
render "$TMP/r1" >/dev/null
expect "same input twice → byte-identical phone view" 0 "" -- cmp "$TMP/r1-pv1" "$PV"
expect "same input twice → byte-identical rich page" 0 "" -- cmp "$TMP/r1-ix1" "$TMP/r1/pages/index.html"
expect "same input twice → byte-identical history page" 0 "" -- cmp "$TMP/r1-hi1" "$TMP/r1/pages/history.html"
expect "no wall clock without --now: two builds a second apart match" 0 "" -- bash -c 'node "$1" "$2" --commit abc1234 --out "$3/a" >/dev/null && sleep 1 && node "$1" "$2" --commit abc1234 --out "$3/b" >/dev/null && cmp "$3/a/index.html" "$3/b/index.html"' _ "$RB" "$TMP/r1" "$TMP/r1nc"
expect "no build time given → header red (fail safe)" 0 '<html lang="en" class="stale">' -- cat "$TMP/r1nc/a/index.html"
# planted: a stamp over 2 hours old turns the header red, on both pages; 1 hour old does not
product "$TMP/r2"; render "$TMP/r2" --built-at "2031-03-02T09:59:00Z" >/dev/null
expect "planted old build stamp (2 h 1 min) → red header on the rich page" 0 '<html lang="en" class="stale">' -- cat "$TMP/r2/pages/index.html"
expect "planted old build stamp → red header on the history page" 0 '<html lang="en" class="stale">' -- cat "$TMP/r2/pages/history.html"
expect "planted old build stamp → the red note is shown" 0 '<p id="stale-note">' -- cat "$TMP/r2/pages/index.html"
render "$TMP/r2" --built-at "2031-03-02T11:00:00Z" >/dev/null
expect "a 1-hour-old stamp stays unred" 0 '<html lang="en" class="fresh">' -- cat "$TMP/r2/pages/index.html"
# planted: markup and a <script> tag in the data render as plain text
product "$TMP/r3"
sed -i.bak 's|^what: .*|what: "<script>alert(1)</script><b>bold</b> \| [x](javascript:alert(2))"|' "$TMP/r3/docs/blueprint/rows/R-M1-1.yaml"
sed -i.bak 's|^    role: .*|    role: "<img src=x onerror=alert(3)> \\" quote `tick` #hash"|' "$TMP/r3/docs/blueprint/blueprint.yaml"
render "$TMP/r3" >/dev/null
for f in pages/index.html pages/history.html docs/blueprint/BLUEPRINT.md; do
  expect "planted <script> and tags in data stay text in $f" 0 "" -- bash -c '! grep -qiE "<script>alert|<img src|<b>bold" "$1"' _ "$TMP/r3/$f"
done
expect "planted <script> is escaped, visible text, on the rich page" 0 '&lt;script&gt;alert\(1\)&lt;/script&gt;&lt;b&gt;bold&lt;/b&gt;' -- cat "$TMP/r3/pages/index.html"
expect "the rich page holds exactly one script, the builder's own" 0 '^1$' -- bash -c 'grep -o "<script" "$1" | wc -l | tr -d " "' _ "$TMP/r3/pages/index.html"
expect "the page's own script is pinned by the page's security policy" 0 "script-src 'sha256-" -- cat "$TMP/r3/pages/index.html"
expect "planted markup is escaped in the phone view" 0 '&lt;script&gt;alert\(1\)&lt;/script&gt;' -- cat "$TMP/r3/docs/blueprint/BLUEPRINT.md"
expect "planted quote and tag stay inside the mermaid label" 0 'n0\["<code>M1</code> · <b>Editor</b><br/>#lt;img src=x onerror=alert\(3\)#gt; #quot; quote #96;tick#96; #35;hash<br/>' -- cat "$TMP/r3/docs/blueprint/BLUEPRINT.md"
expect "no outside scripts, fonts or stylesheets" 0 "" -- bash -c '! grep -qiE "<(script|link|img)[^>]+(src|href)=|@import|url\(" "$1" "$2"' _ "$TMP/r1/pages/index.html" "$TMP/r1/pages/history.html"
expect "dark mode tokens come from visual-devices.md" 0 'prefers-color-scheme: dark' -- cat "$TMP/r1/pages/index.html"
# planted: invalid data → exit 2, nothing written
product "$TMP/r4"; sed -i.bak '/done_when:/d' "$TMP/r4/docs/blueprint/rows/R-M1-1.yaml"
expect "planted invalid data (row missing done-when) → exit 2" 2 'missing "done_when"' -- render "$TMP/r4"
expect "invalid data writes no phone view" 0 "" -- test ! -e "$TMP/r4/docs/blueprint/BLUEPRINT.md"
product "$TMP/r6"; sed -i.bak 's/light: amber/light: red/' "$TMP/r6/docs/blueprint/blueprint.yaml"; render "$TMP/r6" >/dev/null
expect "planted red part → the module turns red" 0 '<br/>Where the week is typed<br/>○ Red"\]$' -- cat "$TMP/r6/docs/blueprint/BLUEPRINT.md"
product "$TMP/r7"; sed -i.bak 's/light: amber/light: purple/' "$TMP/r7/docs/blueprint/blueprint.yaml"
expect "planted unknown light word → exit 2" 2 'light "purple" is not one of green, amber, red' -- render "$TMP/r7"
product "$TMP/r8"; sed -i.bak '/^product:/d' "$TMP/r8/docs/blueprint/blueprint.yaml"
expect "planted missing product name → exit 2" 2 'missing "product"' -- render "$TMP/r8"
product "$TMP/r9"; sed -i.bak '/^  read:/d' "$TMP/r9/docs/blueprint/blueprint.yaml"
expect "planted summary missing its one-line read → exit 2" 2 'summary: missing "read"' -- render "$TMP/r9"
product "$TMP/r10"; sed -i.bak 's/usable_on: "2031-03-15"/usable_on: "15 March"/' "$TMP/r10/docs/blueprint/blueprint.yaml"
expect "planted stage date not YYYY-MM-DD → exit 2" 2 '"usable_on" must be a date' -- render "$TMP/r10"
product "$TMP/r11"; sed -i.bak 's/^milestone: B1/milestone:/' "$TMP/r11/docs/blueprint/rows/R-M1-1.yaml"; render "$TMP/r11" >/dev/null
expect "a row under no milestone is still shown" 0 '^#### Rows under no milestone$' -- cat "$TMP/r11/docs/blueprint/BLUEPRINT.md"
product "$TMP/f1"; sed -i.bak 's/usable_on: "2031-03-15"/usable_on: "2031-03-16"/' "$TMP/f1/docs/blueprint/blueprint.yaml"
printf 'Usable from 2031-03-16.\n' >> "$TMP/f1/docs/domains/M1.md"
expect "a stage date (owned only by modules[].stage) re-typed in a chapter fails the fact-twice check" 1 'date "2031-03-16"' -- node "$CHECK" "$TMP/f1"
product "$TMP/r5"; printf 'extra: &anchor x\n' >> "$TMP/r5/docs/blueprint/blueprint.yaml"
expect "planted unsupported YAML → exit 2" 2 "anchors" -- render "$TMP/r5"
expect "a bad --now is a setup error" 2 "must be an ISO time" -- node "$RB" "$TMP/r1" --now yesterday --out "$TMP/r1/pages"
expect "the template itself renders" 0 "wrote docs/blueprint/BLUEPRINT.md" -- node "$RB" "$TMP/tpl" --commit 0000000 --now "$NOW" --out "$TMP/tpl/pages"
expect "the template's milestone placeholder renders as no date yet, never a literal <YYYY-MM-DD>" 0 'Estimate:\*\* no date yet: .* \(estimate not filled in\)$' -- cat "$TMP/tpl/docs/blueprint/BLUEPRINT.md"
expect "... and no literal date placeholder is left in the milestone lines" 0 "" -- bash -c '! grep -E "Estimate:|Target dates" "$1" | grep -q "YYYY-MM-DD"' _ "$TMP/tpl/docs/blueprint/BLUEPRINT.md"

echo "value and size: the ranked Next list (D-046)"
# addrow <product> <id> <date-or-empty> <value-or-empty> <size-or-empty> [status] [why]
addrow() {
  local d="$1" id="$2" date="$3" value="$4" size="$5" status="${6:-planned}" why="${7:-}"
  { printf 'id: %s\nwhat: "Row %s"\nmodule: M1\nmilestone: B1\ncapability:\nowner: lead\n' "$id" "$id"
    if [[ -n "$date" ]]; then printf 'date: "%s"\ntrigger:\n' "$date"; else printf 'date:\ntrigger: "when the store lands"\n'; fi
    printf 'done_when: "it works"\n'
    if [[ -n "$value" ]]; then printf 'value: %s\n' "$value"; fi
    if [[ -n "$size" ]]; then printf 'size: %s\n' "$size"; fi
    printf 'status: %s\n' "$status"
    if [[ -n "$why" ]]; then printf 'why: "%s"\n' "$why"; fi
    printf 'receipts: []\n'; } > "$d/docs/blueprint/rows/$id.yaml"
}
product "$TMP/v1"
addrow "$TMP/v1" R-A "2031-04-01" 4 L      # 4/4 = 1.0
addrow "$TMP/v1" R-B "2031-04-03" 3 S      # 3/1 = 3.0
addrow "$TMP/v1" R-C "2031-04-02" 2 S      # 2/1 = 2.0, ties R-D on score, earlier date
addrow "$TMP/v1" R-D "2031-04-05" 4 M      # 4/2 = 2.0
addrow "$TMP/v1" R-E "" 5 S "done"         # done: not listed
addrow "$TMP/v1" R-F "" "" ""              # not sized
addrow "$TMP/v1" R-G "2031-04-04" 5 ""     # value without size: not sized
expect "value and size pass the schema check" 0 "every fact file has its shape" -- node "$SC" "$TMP/v1"
render "$TMP/v1" >/dev/null
VPV="$TMP/v1/docs/blueprint/BLUEPRINT.md"
expect "the ranked list is generated" 0 '^### Next, by value for size$' -- cat "$VPV"
expect "the best value for size comes first" 0 '^1\. Row R-B `R-B` · value 3, size S · Thu 3 Apr 2031$' -- cat "$VPV"
expect "the full order: R-B, R-C, R-D, R-A (a tie goes to the earlier date)" 0 '^R-B R-C R-D R-A$' -- bash -c 'grep -oE "^[0-9]+\. Row R-[A-Z]" "$1" | sed "s/.*Row //" | tr "\n" " " | sed "s/ $//"' _ "$VPV"
expect "done rows are not in the ranked list" 0 "" -- bash -c '! grep -qE "^[0-9]+\. Row R-E" "$1"' _ "$VPV"
expect "rows without both fields are listed after, as not yet sized" 0 '^\*\*Not yet sized:\*\* Drag a task to another day `R-M1-1`, Row R-G `R-G`, Row R-F `R-F`$' -- cat "$VPV"
expect "the ranked list is on the rich page too" 0 '<h3 id="s-5c-next">Next, by value for size</h3>' -- cat "$TMP/v1/pages/index.html"
product "$TMP/v2"; addrow "$TMP/v2" R-X "2031-04-01" 6 S
expect "planted value 6 → schema check fails" 1 'value "6" is not a whole number from 1 to 5' -- node "$SC" "$TMP/v2"
product "$TMP/v3"; addrow "$TMP/v3" R-X "2031-04-01" 3 XL
expect "planted size XL → schema check fails" 1 'size "XL" is not one of S, M, L' -- node "$SC" "$TMP/v3"

echo "parked rows, milestones with no date, the history link (D-046)"
product "$TMP/p1"; addrow "$TMP/p1" R-P "2031-02-01" "" "" parked "the owner paused it"
expect "a parked row with a why passes the schema check" 0 "every fact file has its shape" -- node "$SC" "$TMP/p1"
render "$TMP/p1" >/dev/null
expect "a parked row shows Parked: <why> on its module card" 0 '^- `Parked:` Row R-P \(the owner paused it\) `R-P`$' -- cat "$TMP/p1/docs/blueprint/BLUEPRINT.md"
expect "a parked row shows Parked: <why> in its status column" 0 '\| Parked: the owner paused it \|' -- cat "$TMP/p1/docs/blueprint/BLUEPRINT.md"
expect "a parked row's past date never shows as due" 0 "" -- bash -c '! grep -q "Sat 1 Feb 2031" "$1"' _ "$TMP/p1/docs/blueprint/BLUEPRINT.md"
expect "a parked row is not in the Now/Next/Later strip or the ranked list" 0 "" -- bash -c '! grep -E "^\*\*Now:\*\*|^\*\*Not yet sized:\*\*" "$1" | grep -q "R-P"' _ "$TMP/p1/docs/blueprint/BLUEPRINT.md"
product "$TMP/d1"; addrow "$TMP/d1" R-D "2031-02-01" "" "" dropped "the owner dropped it"
render "$TMP/d1" >/dev/null
expect "a dropped row shows Dropped: <why> on its module card, not as a dated step (D-050)" 0 '^- `Dropped:` Row R-D \(the owner dropped it\) `R-D`$' -- cat "$TMP/d1/docs/blueprint/BLUEPRINT.md"
expect "a dropped row's date never shows as a step on its card" 0 "" -- bash -c '! grep -q "^- \`Sat 1 Feb 2031:\` Row R-D" "$1"' _ "$TMP/d1/docs/blueprint/BLUEPRINT.md"
product "$TMP/p2"; addrow "$TMP/p2" R-P "2031-02-01" "" "" parked
expect "planted parked row with no why → schema check fails" 1 'a parked row needs a "why"' -- node "$SC" "$TMP/p2"
product "$TMP/n1"; sed -i.bak 's/^    estimate: "2031-03-20"/    estimate: none/' "$TMP/n1/docs/blueprint/blueprint.yaml"
expect "estimate: none (no date on purpose) passes the schema check" 0 "every fact file has its shape" -- node "$SC" "$TMP/n1"
render "$TMP/n1" >/dev/null
expect "estimate: none renders as no date yet: <condition>" 0 '^- \*\*Estimate:\*\* no date yet: if the editor row merges$' -- cat "$TMP/n1/docs/blueprint/BLUEPRINT.md"
expect "... in the summary's target dates too" 0 'Target dates for "done":\*\* B1 First plan saved no date yet: if the editor row merges$' -- cat "$TMP/n1/docs/blueprint/BLUEPRINT.md"
product "$TMP/n2"; sed -i.bak -e 's/^    estimate: "2031-03-20"/    estimate: none/' -e '/^    condition: /d' "$TMP/n2/docs/blueprint/blueprint.yaml"
expect "planted estimate: none with no condition → schema check fails" 1 '"estimate: none" needs a condition' -- node "$SC" "$TMP/n2"
product "$TMP/n3"; sed -i.bak 's/^    estimate: "2031-03-20"/    estimate: "soon"/' "$TMP/n3/docs/blueprint/blueprint.yaml"
expect "planted estimate that is neither a date, none, nor a placeholder → schema check fails" 1 '"estimate" must be a date' -- node "$SC" "$TMP/n3"
expect "the history link shows when history/ exists" 0 '\[History & evidence\]\(history/\)' -- cat "$PV"
product "$TMP/h1"; rm -rf "$TMP/h1/docs/blueprint/history"; render "$TMP/h1" >/dev/null
expect "no history/ → no dead History & evidence link" 0 "" -- bash -c '! grep -q "(history/)" "$1"' _ "$TMP/h1/docs/blueprint/BLUEPRINT.md"

echo "one status home: ready vs needs your go, waiting on you, late rows, older rows fold, page weight"
# The made-up product's as-of day is 2031-03-02. Extra fields go on the end of a row written by addrow.
rowline() { printf '%s\n' "$3" >> "$1/docs/blueprint/rows/$2.yaml"; }
product "$TMP/q1"
addrow "$TMP/q1" R-R1 "2031-04-01" 3 S building                # ready: 3/1, after R-H2's 4/1
addrow "$TMP/q1" R-L1 "2031-02-20" 1 L building                # ready and late (before the as-of day): ranks first though 1/4
addrow "$TMP/q1" R-L2 "2031-02-21" "" "" building              # late and unsized: still numbered, after the sized late row
addrow "$TMP/q1" R-H1 "2031-04-02" 5 S building; rowline "$TMP/q1" R-H1 'after: [R-P1]'       # held: R-P1 is only planned
addrow "$TMP/q1" R-H2 "2031-04-02" 4 S building; rowline "$TMP/q1" R-H2 'after: [R-D1]'       # ready: R-D1 is done
addrow "$TMP/q1" R-W1 "2031-04-03" 5 S building; rowline "$TMP/q1" R-W1 'waiting_on_owner: "the payment account login"'
addrow "$TMP/q1" R-P1 "2031-04-05" 2 M planned                 # needs your go
addrow "$TMP/q1" R-D1 "2031-02-25" "" "" "done"                  # done 5 days before: shown, never late
addrow "$TMP/q1" R-K1 "2031-02-01" "" "" parked "on hold"      # parked: never late
addrow "$TMP/q1" R-X1 "2031-04-06" "" "" "done"; rowline "$TMP/q1" R-X1 'waiting_on_owner: "an old ask"'  # done: never waiting
addrow "$TMP/q1" R-O1 "2031-01-15" "" "" "done"                  # 46 days before: folds into older rows
addrow "$TMP/q1" R-O2 "2031-01-15" "" "" dropped "superseded"  # dropped and old: folds too
addrow "$TMP/q1" R-O3 "2031-01-15" "" "" "done"; sed -i.bak 's/^receipts: \[\]/receipts: ["#12 merged 2031-02-27"]/' "$TMP/q1/docs/blueprint/rows/R-O3.yaml"  # a newer receipt date keeps it shown
addrow "$TMP/q1" R-O4 "2031-01-30" "" "" "done"                  # exactly 31 days before: folds (more than 30)
addrow "$TMP/q1" R-O5 "2031-01-31" "" "" "done"                  # exactly 30 days before: stays
rm -f "$TMP"/q1/docs/blueprint/rows/*.bak
expect "after: and waiting_on_owner pass the schema check" 0 "every fact file has its shape" -- node "$SC" "$TMP/q1"
render "$TMP/q1" >/dev/null
QPV="$TMP/q1/docs/blueprint/BLUEPRINT.md"; QIX="$TMP/q1/pages/index.html"; QHI="$TMP/q1/pages/history.html"
section() { awk -v a="$2" -v b="$3" '$0 ~ a {on=1} on && $0 ~ b && $0 !~ a {exit} on' "$1"; }
export -f section
expect "Next splits into Ready to build and Needs your go" 0 '^#### Ready to build$' -- cat "$QPV"
expect "... with Needs your go after it" 0 '^#### Needs your go$' -- cat "$QPV"
expect "Ready order: late rows first (sized, then unsized), then value for size" 0 '^R-L1 R-L2 R-H2 R-R1$' -- bash -c 'section "$1" "^#### Ready to build" "^#### Needs your go" | grep -oE "^[0-9]+\. .*\`R-[A-Z0-9]+\`" | grep -oE "R-[A-Z0-9]+\`" | tr -d "\`" | tr "\n" " " | sed "s/ $//"' _ "$QPV"
expect "a late row is marked late and keeps its date" 0 '^1\. \*\*Late\*\* · Row R-L1 `R-L1` · value 1, size L · Thu 20 Feb 2031$' -- cat "$QPV"
expect "a late unsized row is numbered, marked not yet sized" 0 '^2\. \*\*Late\*\* · Row R-L2 `R-L2` · not yet sized · Fri 21 Feb 2031$' -- cat "$QPV"
expect "a row whose after: rows are not all done is held, naming them" 0 'Held, not ready yet:\*\* .*Row R-H1 `R-H1` \(after R-P1\)' -- cat "$QPV"
expect "a row waiting on the owner is held, naming the ask" 0 'Held, not ready yet:\*\* .*Row R-W1 `R-W1` \(waits on you: the payment account login\)' -- cat "$QPV"
expect "planned rows are under Needs your go, not Ready" 0 '^R-P1$' -- bash -c 'section "$1" "^#### Needs your go" "^### Milestones" | grep -oE "^[0-9]+\. Row R-[A-Z0-9]+" | sed "s/.*Row //" | tr "\n" " " | sed "s/ $//"' _ "$QPV"
expect "... the unsized planned row too" 0 '^\*\*Not yet sized:\*\* Drag a task to another day `R-M1-1`$' -- bash -c 'section "$1" "^#### Needs your go" "^### Milestones"' _ "$QPV"
expect "the summary lists the late rows" 0 '^- \*\*Late:\*\* Row R-L1 `R-L1`, due Thu 20 Feb 2031 · Row R-L2 `R-L2`, due Fri 21 Feb 2031$' -- cat "$QPV"
expect "done, parked and future rows are never late" 0 "" -- bash -c '! grep -E "\*\*Late\*\* · Row R-(D1|K1|R1|O)" "$1"' _ "$QPV"
expect "Waiting on you lists every planned row and every waiting_on_owner row, nothing finished" 0 '^R-W1 R-P1 R-M1-1$' -- bash -c 'section "$1" "^## 5d" "^## 5e" | grep -oE "^- .*\`R-[A-Z0-9-]+\`" | grep -oE "R-[A-Z0-9-]+\`" | tr -d "\`" | tr "\n" " " | sed "s/ $//"' _ "$QPV"
expect "Waiting on you shows what the owner must give" 0 '^- Row R-W1 `R-W1` · the payment account login$' -- cat "$QPV"
expect "Waiting on you shows a planned row as needing your go" 0 '^- Row R-P1 `R-P1` · needs your go to start' -- cat "$QPV"
expect "the summary counts what waits on you" 0 'Waiting on you:\*\* 3, listed in \[5d\]\(#s-5d\)$' -- cat "$QPV"
expect "an old done row folds into one line on its module card" 0 '^- `3 older rows` done or dropped more than 30 days before the as-of day: \[Older rows\]\(#s-older\)$' -- cat "$QPV"
expect "a folded row is gone from its card's dated steps" 0 "" -- bash -c '! grep -qE "^- \`(Done Wed 15 Jan 2031:|Dropped:).*\`R-O[12]\`" "$1"' _ "$QPV"
expect "the older-rows listing holds exactly the folded rows" 0 '^R-O1 R-O2 R-O4$' -- bash -c 'section "$1" "^## Older rows" "^---$" | grep -oE "^\| \`R-[A-Z0-9]+\`" | tr -d "|\` " | tr "\n" " " | sed "s/ $//"' _ "$QPV"
expect "a receipt dated inside the window keeps a row shown; so does exactly 30 days" 0 "" -- bash -c 'grep -q "R-O3" <(section "$1" "^## 3.n" "^## 3.c") && grep -q "R-O5" <(section "$1" "^## 3.n" "^## 3.c")' _ "$QPV"
expect "the milestone fold counts shown rows and points to the older ones" 0 '^Plus 3 under \[Older rows\]\(#s-older\)\.$' -- cat "$QPV"
expect "the older-rows section has no appendix letter (H is the history page's questions appendix)" 0 '^## Older rows$' -- cat "$QPV"
expect "the footer gives the page weight: lines, rows shown, rows collapsed" 0 '^_Page weight: [0-9]+ lines, 13 rows shown, 3 collapsed\._$' -- cat "$QPV"
expect "the weight's line count is the file's own" 0 '^ok$' -- bash -c 'n=$(wc -l < "$1" | tr -d " "); grep -q "^_Page weight: $n lines," "$1" && echo ok' _ "$QPV"
expect "nothing is deleted from the fact files" 0 "" -- test -e "$TMP/q1/docs/blueprint/rows/R-O1.yaml"
expect "rich page: the Ready to build heading" 0 '<h4 id="s-5c-ready">Ready to build</h4>' -- cat "$QIX"
expect "rich page: the Needs your go heading" 0 '<h4 id="s-5c-go">Needs your go</h4>' -- cat "$QIX"
expect "rich page: the late row is marked and first" 0 '<ol><li><b class="late">Late</b> · Row R-L1' -- cat "$QIX"
expect "rich page: Waiting on you lists the owner's ask" 0 '<li>Row R-W1 <code class="rcpt">R-W1</code> · the payment account login</li>' -- cat "$QIX"
expect "rich page: the card's older-rows line links the history page" 0 '<code>3 older rows</code> done or dropped more than 30 days before the as-of day: <a href="history.html#app-older">' -- cat "$QIX"
expect "rich page footer gives the same page weight" 0 'Page weight: [0-9]+ lines, 13 rows shown, 3 collapsed \(the phone view\)' -- cat "$QIX"
expect "history page lists the older rows" 0 '<h2 id="app-older">Older rows</h2>.*<summary>Older rows \(3\)</summary>' -- bash -c 'tr -d "\n" < "$1"' _ "$QHI"
product "$TMP/q2"; addrow "$TMP/q2" R-A1 "2031-04-01" 3 S building; rowline "$TMP/q2" R-A1 'after: [R-NONE]'
expect "planted after: naming no row file → schema check fails" 1 '"after" names R-NONE, which has no row file' -- node "$SC" "$TMP/q2"
product "$TMP/q3"; addrow "$TMP/q3" R-A1 "2031-04-01" 3 S building; rowline "$TMP/q3" R-A1 'after: R-M1-1'
expect "planted after: written as text, not a list → schema check fails" 1 '"after" must be a list of row ids' -- node "$SC" "$TMP/q3"
product "$TMP/q4"; addrow "$TMP/q4" R-A1 "2031-04-01" 3 S building; rowline "$TMP/q4" R-A1 'after: [R-A1]'
expect "planted after: naming the row itself → schema check fails" 1 '"after" names the row itself' -- node "$SC" "$TMP/q4"
product "$TMP/q6"; addrow "$TMP/q6" R-B1 "" 3 S building; addrow "$TMP/q6" R-U1 "" 2 S planned; render "$TMP/q6" >/dev/null
expect "an undated building row is under Now and not under Later; Later holds the undated planned row" 0 '^ok$' -- bash -c 'l=$(grep "^\*\*Now:\*\*" "$1"); now=${l%%· \*\*Next:\*\**}; later=${l##*\*\*Later:\*\*}; [[ $now == *R-B1* && $later != *R-B1* && $later == *R-U1* && $now != *R-U1* ]] && echo ok' _ "$TMP/q6/docs/blueprint/BLUEPRINT.md"
expect "... the same on the rich page" 0 '^ok$' -- bash -c 'l=$(tr -d "\n" < "$1"); l=${l#*<div><b>Later</b>}; l=${l%%</div>*}; [[ $l != *R-B1* && $l == *R-U1* ]] && echo ok' _ "$TMP/q6/pages/index.html"
expect "a card labels an undated building row as being built, not After that" 0 '^- `Building · No date:` Row R-B1 \(when: when the store lands\) `R-B1`$' -- cat "$TMP/q6/docs/blueprint/BLUEPRINT.md"
expect "... and keeps After that for the undated planned row" 0 '^- `After that · No date yet:` Row R-U1 \(when: when the store lands\) `R-U1`$' -- cat "$TMP/q6/docs/blueprint/BLUEPRINT.md"
product "$TMP/q7"; addrow "$TMP/q7" R-Z1 "2031-04-01" "" "" dropped "not needed"
addrow "$TMP/q7" R-S1 "2031-04-02" 3 S building; rowline "$TMP/q7" R-S1 'after: [R-Z1]'
expect "after: naming a dropped row passes the schema check, with a warning" 0 'warning: .*R-S1.yaml: "after" names R-Z1, which is dropped' -- node "$SC" "$TMP/q7"
render "$TMP/q7" >/dev/null
expect "a row waiting on a dropped row is held, saying it needs your call" 0 'Held, not ready yet:\*\* Row R-S1 `R-S1` \(waits on R-Z1, which is dropped — needs your call\)$' -- cat "$TMP/q7/docs/blueprint/BLUEPRINT.md"
expect "... and is listed under Waiting on you" 0 '^- Row R-S1 `R-S1` · waits on R-Z1, which is dropped — needs your call$' -- cat "$TMP/q7/docs/blueprint/BLUEPRINT.md"
product "$TMP/q5"; render "$TMP/q5" >/dev/null
expect "a product with no building row says nothing is ready, and folds nothing" 0 '^Nothing is ready to build\.$' -- cat "$TMP/q5/docs/blueprint/BLUEPRINT.md"
expect "... and its footer says 0 collapsed" 0 '^_Page weight: [0-9]+ lines, 1 rows shown, 0 collapsed\._$' -- cat "$TMP/q5/docs/blueprint/BLUEPRINT.md"

echo "schema-check.mjs — a done row carries its done date (D-059)"
product "$TMP/dd1"; sed -i.bak -e 's/^status: .*/status: done/' -e 's/^date: .*/date:/' -e 's/^trigger:.*/trigger: "when B1 starts"/' "$TMP/dd1/docs/blueprint/rows/R-M1-1.yaml"
expect "planted: a done row with no date -> a warning (does not fail)" 0 'warning: docs/blueprint/rows/R-M1-1\.yaml: a done row with no done date' -- node "$SC" "$TMP/dd1"
sed -i.bak -e 's/^date:.*/date: "2031-03-02"/' "$TMP/dd1/docs/blueprint/rows/R-M1-1.yaml"
expect "... and with its done date, no warning" 0 "" -- bash -c "! node '$SC' '$TMP/dd1' | grep -q 'no done date'"
printf 'evolution: true\n' >> "$TMP/dd1/docs/blueprint/rows/R-M1-1.yaml"
expect "the EVOLVE marker evolution: true is a known row field" 0 "every fact file has its shape" -- node "$SC" "$TMP/dd1"
sed -i.bak 's/^evolution: true/evolution: maybe/' "$TMP/dd1/docs/blueprint/rows/R-M1-1.yaml"
expect "planted: evolution: maybe -> FAILS (true or false only)" 1 '"evolution" must be true or false' -- node "$SC" "$TMP/dd1"

echo "goal-change-check.mjs — a change to the goal carries the owner's words (D-058)"
GC="$HERE/goal-change-check.mjs"
GR="$TMP/goalrepo"; product "$GR"; printf '# Decision log\n' > "$GR/decision-log.md"
gq() { git -C "$1" -c user.name=t -c user.email=t@example.com "${@:2}" >/dev/null 2>&1; }
setgoal() { awk -v g="$2" '/^goal: /{print "goal: \"" g "\""; next} {print}' "$1/docs/blueprint/decided.yaml" > "$1/decided.tmp" && mv "$1/decided.tmp" "$1/docs/blueprint/decided.yaml"; }
gq "$GR" init -q -b main; gq "$GR" add -A; gq "$GR" commit -qm base
expect "no change to the goal passes" 0 'the goal and its goal_source are unchanged' -- node "$GC" "$GR" --base HEAD
src() { awk -v v="$2" '/^goal_source: /{next} {print} END{print "goal_source: \"" v "\""}' "$1/docs/blueprint/decided.yaml" > "$1/decided.tmp" && mv "$1/decided.tmp" "$1/docs/blueprint/decided.yaml"; }
NEWGOAL="A high-fidelity planning engine."
gq "$GR" checkout -qb drift; setgoal "$GR" "$NEWGOAL"; gq "$GR" commit -qam drift
expect "planted goal change with no decision entry -> REFUSED" 1 "REFUSED: this change rewrites the Blueprint's goal" -- node "$GC" "$GR" --base main
printf '\n### D-001: Rename the export button\n\nOwner'"'"'s words (2031-03-02): "call it Download."\n' >> "$GR/decision-log.md"; src "$GR" "decision-log.md#D-001"; gq "$GR" commit -qam "unrelated owner quote, cited"
expect "planted goal change citing an owner quote about something else -> REFUSED, naming it" 1 "D-001 quotes the owner, but not the goal sentence" -- node "$GC" "$GR" --base main
printf '\n### D-002: A new goal\n\nOwner'"'"'s words (2031-03-02): "rewrite the page." The goal is now: %s\n' "$NEWGOAL" >> "$GR/decision-log.md"; src "$GR" "decision-log.md#D-002"; gq "$GR" commit -qam "goal after the closing quote"
expect "planted owner's line with the goal written after its closing quote -> REFUSED" 1 "no owner's-words line in goal_source decision-log.md#D-002 holds the goal sentence" -- node "$GC" "$GR" --base main
printf '\n### D-003: The new direction\n\nOwner'"'"'s words (2031-03-02): "the goal is now: %s"\n' "$NEWGOAL" >> "$GR/decision-log.md"; src "$GR" "decision-log.md#D-003"; gq "$GR" commit -qam "owner's words holding the goal"
expect "an owner's-words quote holding the new goal sentence, added and cited, passes" 0 "decision-log.md#D-003 holds it in the owner's words \(a line this change adds\)" -- node "$GC" "$GR" --base main
expect "without --base it finds main and compares with it" 0 "D-003 holds it in the owner's words" -- env -u GITHUB_BASE_REF node "$GC" "$GR"
gq "$GR" checkout -q main
expect "on main with nothing to compare -> cannot run (2), not a pass" 2 'no base to compare with' -- env -u GITHUB_BASE_REF node "$GC" "$GR"
# A first fill over the placeholder meets the same rule. The base holds a back-end document stating its own goal, and
# an older decision entry quoting the owner's goal.
G1="Help a small team plan its week in five minutes."
GF="$TMP/goalfirst"; product "$GF"; setgoal "$GF" "<one sentence>"
printf '# Decision log\n\n### D-001: The goal\n\nOwner'"'"'s words (2031-01-05): "%s"\n' "$G1" > "$GF/decision-log.md"
printf '# Back end\n\n## Goal\n\nThe engine must reach high fidelity on every source.\n' > "$GF/docs/backend.md"
gq "$GF" init -q -b main; gq "$GF" add -A; gq "$GF" commit -qm base
gq "$GF" checkout -qb bare; setgoal "$GF" "$G1"; gq "$GF" commit -qam fill
expect "planted first fill with no goal_source -> REFUSED" 1 "writes the Blueprint's goal for the first time, but it names no goal_source" -- node "$GC" "$GF" --base main
gq "$GF" checkout -q main; gq "$GF" checkout -qb promote; setgoal "$GF" "The engine must reach high fidelity on every source."; src "$GF" "docs/backend.md#goal"; gq "$GF" commit -qam "promote the back end's goal"
expect "planted promotion replay: a back-end document's existing sentence as the goal, cited -> REFUSED" 1 "no owner's-words line in goal_source docs/backend.md#goal" -- node "$GC" "$GF" --base main
gq "$GF" checkout -q main; gq "$GF" checkout -qb newsec; setgoal "$GF" "Plan the week as a team."
printf '\n### D-002: The goal\n\nThe goal: Plan the week as a team.\n' >> "$GF/decision-log.md"; src "$GF" "decision-log.md#D-002"; gq "$GF" commit -qam "new section stating the goal, no owner's words"
expect "planted new section stating the goal with no owner's words, cited -> REFUSED" 1 "no owner's-words line in goal_source decision-log.md#D-002" -- node "$GC" "$GF" --base main
gq "$GF" checkout -q main; gq "$GF" checkout -qb older; setgoal "$GF" "$G1"; src "$GF" "decision-log.md#D-001"; gq "$GF" commit -qam "fill, citing an older owner's-words quote"
expect "a first fill citing an older owner's-words quote holding the goal passes" 0 "decision-log.md#D-001 holds it in the owner's words \(a line older than this change\)" -- node "$GC" "$GF" --base main
expect "... and the schema check finds the goal in that quote" 0 'every fact file has its shape' -- node "$SC" "$GF"
gq "$GF" checkout -q main; gq "$GF" checkout -qb hiswords; setgoal "$GF" "The engine must reach high fidelity on every source."
printf '\nIn his words: "The engine must reach high fidelity on every source."\n' >> "$GF/docs/backend.md"; src "$GF" "docs/backend.md#goal"; gq "$GF" commit -qam "promotion dressed as a quote"
expect "planted promotion with 'In his words: \"...\"' in the back-end document -> REFUSED" 1 "no owner's-words line in goal_source docs/backend.md#goal" -- node "$GC" "$GF" --base main
# A Blueprint in a subfolder of the repository is read from there, never skipped as "no goal".
GS="$TMP/goalsub"; mkdir -p "$GS"; product "$GS/app"; gq "$GS" init -q -b main; gq "$GS" add -A; gq "$GS" commit -qm base
gq "$GS" checkout -qb drift; setgoal "$GS/app" "A high-fidelity planning engine."; gq "$GS" commit -qam drift
expect "planted goal change in a subfolder Blueprint -> REFUSED, not a silent pass" 1 "REFUSED: this change rewrites the Blueprint's goal" -- node "$GC" "$GS/app" --base main
expect "run from the repository root, where no decided.yaml is, it cannot run (2)" 2 'no docs/blueprint/decided.yaml at HEAD' -- node "$GC" "$GS" --base main

echo "/bob UPGRADE: an existing goal with no goal_source is shown beside the spec's mission line; the owner picks (D-058)"
UG="$TMP/upgoal"; product "$UG"; printf '\nOur mission: help teams stop planning in meetings.\n' >> "$UG/docs/product-spec.md"; git -C "$UG" init -q
UG_OUT="$(cd "$UG" && node "$HERE/../bob-upgrade.mjs" --today 2031-01-01 2>&1)"
expect "UPGRADE names the goal with no source and shows the current goal" 0 'Current goal \(docs/blueprint/decided.yaml\): Help a small team plan its week in five minutes\.' -- printf '%s\n' "$UG_OUT"
expect "... beside the chapter's mission line" 0 'docs/product-spec.md:[0-9]+: Our mission: help teams stop planning in meetings\.' -- printf '%s\n' "$UG_OUT"
expect "... asks the owner and never picks" 0 'never pick one for them' -- printf '%s\n' "$UG_OUT"
expect "... and leaves decided.yaml untouched" 0 '' -- bash -c '! grep -q goal_source "$1"' _ "$UG/docs/blueprint/decided.yaml"
UP="$TMP/upplace"; product "$UP"; awk '/^goal: /{print "goal: \"<one sentence>\""; next} {print}' "$UP/docs/blueprint/decided.yaml" > "$UP/d.tmp" && mv "$UP/d.tmp" "$UP/docs/blueprint/decided.yaml"; git -C "$UP" init -q
UP_OUT="$(cd "$UP" && node "$HERE/../bob-upgrade.mjs" --today 2031-01-01 2>&1)"
expect "UPGRADE warns when a placeholder goal sits beside open rows, naming them" 0 "goal is still the template's placeholder while rows are open" -- printf '%s\n' "$UP_OUT"
expect "... and gives the owner the next step" 0 'name the goal in your own words' -- printf '%s\n' "$UP_OUT"

echo "run through a linked folder (macOS temp folders are links)"
ln -s "$HERE" "$TMP/linked-scripts"
product "$TMP/l1"; sed -i.bak '/done_when:/d' "$TMP/l1/docs/blueprint/rows/R-M1-1.yaml"
expect "schema-check run through a linked path still checks (planted missing field fails)" 1 'missing "done_when"' -- node "$TMP/linked-scripts/schema-check.mjs" "$TMP/l1"
product "$TMP/l2"; printf 'Usable from 2031-03-15.\n' >> "$TMP/l2/docs/domains/M1.md"
expect "fact-twice-check run through a linked path still checks" 1 'date "2031-03-15"' -- node "$TMP/linked-scripts/fact-twice-check.mjs" "$TMP/l2"
product "$TMP/l3"
expect "render-blueprint run through a linked path still writes the page" 0 "wrote docs/blueprint/BLUEPRINT.md" -- node "$TMP/linked-scripts/render-blueprint.mjs" "$TMP/l3" --commit abc1234 --now "$NOW" --out "$TMP/l3/pages"
expect "as-of-check run through a linked path still checks" 0 "as-of-check: " -- node "$TMP/linked-scripts/as-of-check.mjs" "$TMP/l3"

echo "as-of-check.mjs — the never-stale check (D-046)"
AC="$HERE/as-of-check.mjs"
# gitrepo <product> <commit date>: one commit on main, dated as given. A throwaway repo's own settings.
gitrepo() {
  git -C "$1" init -q -b main && git -C "$1" add -A \
    && GIT_COMMITTER_DATE="$2T12:00:00Z" GIT_AUTHOR_DATE="$2T12:00:00Z" git -C "$1" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm init
}
product "$TMP/a1"; gitrepo "$TMP/a1" 2031-03-09
expect "as_of 7 days behind the newest merge → fresh" 0 "within 7 days" -- node "$AC" "$TMP/a1"
product "$TMP/a2"; gitrepo "$TMP/a2" 2031-03-10
expect_shown "planted as_of 8 days behind → the warning is printed, exit 0 (never blocks)" 0 "warning \(does not block\).*8 days older" -- node "$AC" "$TMP/a2"
expect "... and in GitHub Actions, a warning note" 0 "^::warning title=Blueprint as-of date is stale::" -- env GITHUB_ACTIONS=true node "$AC" "$TMP/a2"
expect_shown "... and --strict makes it fail" 1 "STALE" -- node "$AC" "$TMP/a2" --strict
expect "--days changes the allowed gap" 0 "within 8 days" -- node "$AC" "$TMP/a2" --days 8
expect "--ref picks the branch to compare with" 0 "newest change on main" -- node "$AC" "$TMP/a2" --ref main
product "$TMP/a3"; sed -i.bak 's/^as_of: .*/as_of: "<YYYY-MM-DD: when the judgment fields were last reviewed>"/' "$TMP/a3/docs/blueprint/blueprint.yaml"; gitrepo "$TMP/a3" 2031-12-01
expect "as_of still the placeholder → skipped, saying so" 0 "placeholder.*skipped" -- node "$AC" "$TMP/a3"
product "$TMP/a4"
expect "outside git → skipped, saying so" 0 "no git history.*skipped" -- node "$AC" "$TMP/a4"
expect "a bad option is a setup error" 2 "unknown option" -- node "$AC" "$TMP/a1" --nope
expect "an explicit --ref that does not exist is a setup error, never a quiet skip" 2 "--ref no-such-branch is not a branch or commit" -- node "$AC" "$TMP/a1" --ref no-such-branch
expect "an explicit --ref outside git is a setup error" 2 "not in a git repository" -- node "$AC" "$TMP/a4" --ref main
expect "the rendered fixture still passes the fact-twice check" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/r1"

echo "one home per fact: Blueprint blocks and restated sections (fact-twice-check.mjs, D-060)"
# truth <product>: the project says the Blueprint is its one truth, which makes a restated section fail.
truth() { mkdir -p "$1/.bob"; printf '{"blueprint": "docs/blueprint", "page": "docs/blueprint/BLUEPRINT.md", "spec": "docs/product-spec.md", "status": "blueprint"}\n' > "$1/.bob/truth.json"; }
# The false alarm that pushed a real spec out of the checks: a label's number before "may" read as a date.
expect "\"Product 2 may\" is not a date" 0 "no owned fact typed twice" -- node "$CHECK" "$(plant may1 docs/product-spec.md 'Product 2 may ship after the editor, and Phase 3 May work waits on it.')"
expect "... while a real year-less date still fails" 1 'date "15 May" \(2031-05-15\)' -- node "$CHECK" "$(plant may2 docs/product-spec.md 'The editor lands 15 May.')"
expect "... and a lower-case month with its year is still a date" 1 'date "20 march 2031"' -- node "$CHECK" "$(plant may3 docs/product-spec.md 'We ship on 20 march 2031.')"
# A reworded goal in the root README: the wording is new, so only its shape gives it away.
product "$TMP/h1"; printf '# Weekplan\n\n## Our mission\n\nWe make weekly planning quick for small groups.\n' > "$TMP/h1/README.md"
expect "a reworded goal in README warns while the project has no .bob/truth.json" 0 '^  README.md:3: "Our mission" states the goal or mission' -- node "$CHECK" "$TMP/h1"
expect "... saying why it only warns" 0 'warning \(does not block; no .bob/truth.json yet' -- node "$CHECK" "$TMP/h1"
truth "$TMP/h1"
expect "... and fails once it has one" 1 'README.md:3: "Our mission" states the goal or mission outside the Blueprint' -- node "$CHECK" "$TMP/h1"
expect "... unless --warn-shape keeps it a warning" 0 'warning \(does not block; --warn-shape\)' -- node "$CHECK" "$TMP/h1" --warn-shape
product "$TMP/h2"; truth "$TMP/h2"; printf '# Weekplan\n\n## Goal\n\nThe goal and objectives: [the Blueprint](docs/blueprint/BLUEPRINT.md#s-2).\n' > "$TMP/h2/README.md"
expect "a short pointer to the Blueprint passes" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/h2"
product "$TMP/h3"; truth "$TMP/h3"; printf '# Weekplan\n\n## Goal\n\nSee [the Blueprint](docs/blueprint/BLUEPRINT.md#s-2).\nIt is quick.\nIt is shared.\nIt is calm.\n' > "$TMP/h3/README.md"
expect "a pointer longer than 3 lines fails" 1 'README.md:3: "Goal" .*has 4 lines' -- node "$CHECK" "$TMP/h3"
product "$TMP/h4"; truth "$TMP/h4"; mkdir -p "$TMP/h4/docs"; printf '# Build manifest\n\n## Roadmap (first draft)\n<!-- fact-twice: ok the first plan, kept as written -->\nThe editor, then the store.\n\n## Milestones\n<!-- fact-twice: ok -->\nThe store.\n' > "$TMP/h4/docs/build-manifest.md"
expect "the history opt-out with a reason passes; one with no reason fails" 1 'build-manifest.md:7: "Milestones" .*gives no reason' -- node "$CHECK" "$TMP/h4"
expect "... and the reasoned one is not reported" 0 '' -- bash -c '! node "$1" "$2" | grep -q "build-manifest.md:3"' _ "$CHECK" "$TMP/h4"
product "$TMP/h5"; truth "$TMP/h5"; mkdir -p "$TMP/h5/docs"; printf '# State\n\nStatus as of last week: the editor is half done.\n\n| Phase | Status |\n|---|---|\n| 1 | done |\n' > "$TMP/h5/docs/PROJECT-STATE.md"; printf '# Agents\n\n**Goal:** a planner teams love.\n\n```\n## Roadmap\n```\n' > "$TMP/h5/AGENTS.md"
expect "a \"Status as of\" line fails" 1 'PROJECT-STATE.md:3: .*states a "Status as of" header' -- node "$CHECK" "$TMP/h5"
expect "a phase table fails" 1 'PROJECT-STATE.md:5: .*states a roadmap or phase table' -- node "$CHECK" "$TMP/h5"
expect "a bold goal label in AGENTS.md fails" 1 'AGENTS.md:3: "Goal" states the goal or mission' -- node "$CHECK" "$TMP/h5"
expect "a heading inside a code block is an example, not a section" 0 '' -- bash -c '! node "$1" "$2" | grep -q "AGENTS.md:6"' _ "$CHECK" "$TMP/h5"
product "$TMP/h6"; truth "$TMP/h6"; printf '# Weekplan\n\n- **Success metrics** (how we know it works) are listed on the page.\n' > "$TMP/h6/README.md"
expect "a bold topic word in running text (no colon) is not a section" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/h6"
# Generated blocks: the page builder fills them; a stale one fails like a stale saved page.
product "$TMP/h7"; truth "$TMP/h7"; printf '\n## The goal\n\n<!-- blueprint:goal -->\n**The goal:** Help a team plan its month.\n<!-- /blueprint:goal -->\n\n<!-- blueprint:roadmap -->\n<!-- /blueprint:roadmap -->\n' >> "$TMP/h7/docs/product-spec.md"
expect "a stale generated block fails" 1 'product-spec.md:[0-9]+: the blueprint:goal block differs from a fresh fill' -- node "$CHECK" "$TMP/h7"
expect "render-blueprint refills the blocks" 0 "^render-blueprint: refilled Blueprint blocks in: docs/product-spec.md$" -- render "$TMP/h7"
expect "... with the goal from decided.yaml" 0 '^\*\*The goal:\*\* Help a small team plan its week in five minutes\.$' -- cat "$TMP/h7/docs/product-spec.md"
expect "... and the open rows" 0 '^\| R-M1-1 \| Drag a task to another day \| planned \| 2031-03-15 \|$' -- cat "$TMP/h7/docs/product-spec.md"
expect "... after which the check passes: the block's goal and date are not copies, and its section is the block" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/h7"
cp "$TMP/h7/docs/product-spec.md" "$TMP/h7-spec1"; render "$TMP/h7" >/dev/null
expect "a second render leaves the filled file byte-identical" 0 "" -- cmp "$TMP/h7-spec1" "$TMP/h7/docs/product-spec.md"
product "$TMP/h8"; printf '\n<!-- blueprint:goal -->\nx\n\n<!-- blueprint:vision -->\n' >> "$TMP/h8/docs/market.md"
expect "an unclosed block fails" 1 'market.md:[0-9]+: blueprint:goal is not closed' -- node "$CHECK" "$TMP/h8"
expect "an unknown block kind fails" 1 'unknown block "blueprint:vision"' -- node "$CHECK" "$TMP/h8"
# The template's product chapter shows the goal, objectives and not-doing through blocks.
product "$TMP/h9"; truth "$TMP/h9"; cp "$HERE/../../templates/blueprint-roadmap/chapters/product-spec.md" "$TMP/h9/docs/product-spec.md"
expect "the template's product chapter, copied into a product with a goal, is stale until rendered" 1 'the blueprint:goal block differs' -- node "$CHECK" "$TMP/h9"
render "$TMP/h9" >/dev/null
expect "... and passes, strict, once rendered" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/h9"
expect "... showing the objectives" 0 '^- \*\*O1 Fast:\*\* Planning the week takes under five minutes\. \(target: 5 minutes\)$' -- cat "$TMP/h9/docs/product-spec.md"
mkdir -p "$TMP/tpl2/docs"; cp -R "$HERE/../../templates/blueprint-roadmap" "$TMP/tpl2/docs/blueprint"; cp "$HERE/../../templates/blueprint-roadmap/chapters/product-spec.md" "$TMP/tpl2/docs/product-spec.md"; truth "$TMP/tpl2"
expect "the template's own chapter matches a fill of the template's facts" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/tpl2"
# Build notes the protocol keeps in the manifest are not status (Step 5a/5b): the capability matrix (keyed by capability,
# with a Phase column), the deviation tracker (keyed by phase, no status column) and each phase's own detail section.
product "$TMP/h10"; truth "$TMP/h10"; mkdir -p "$TMP/h10/docs"
{ printf '# Build manifest\n\n## Capability traceability matrix\n\n'; sed -n '/^| # | Capability | Phase/,/^$/p' "$HERE/../../build-protocol.md"
  printf '\n## Deviation tracker\n\n| Phase | Deviations Found | Deviations Fixed | Trend |\n|---|---|---|---|\n| 1 | 3 | 3 | down |\n\n'
  printf '### Phase 1: Foundations\n\nThe store and the editor; the hot path was tested at the gate.\nTwo deviations, both fixed.\nOne deferred item.\nOne decision logged.\n\n'
  printf '## Success-metric instrumentation map\n\n- Weekly planners: event plan_saved, wired in phase 2.\n'; } > "$TMP/h10/docs/build-manifest.md"
cat "$HERE/../../templates/capability-traceability-matrix.md" > "$TMP/h10/docs/matrix.md"; sed -i.bak 's|^handwritten: .*|handwritten: [docs/matrix.md]|' "$TMP/h10/docs/blueprint/blueprint.yaml"
expect "build notes pass, strict: the matrix (template and as the protocol shows it), the deviation tracker, a phase's own section" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/h10"
# A grouping heading over per-phase build-note sections ("## Phases", "## Milestones") is judged by its own text only.
product "$TMP/h13"; truth "$TMP/h13"; mkdir -p "$TMP/h13/docs"
printf '# Build manifest\n\n## Phases\n\n### Phase 1: Foundations\n\nThe store and the editor.\nTwo deviations, both fixed.\nOne deferred item.\nOne decision logged.\n\n### Phase 2: Messaging\n\nInbound texts become tasks.\nThe hot path held.\nNo deviations.\nOne decision logged.\n' > "$TMP/h13/docs/build-manifest.md"
expect "a grouping heading with no text of its own over per-phase sections passes, strict" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/h13"
product "$TMP/h14"; truth "$TMP/h14"; mkdir -p "$TMP/h14/docs"
printf '# Build manifest\n\n## Milestones\n\nB1 lands first, then B2.\nB2 waits on the store.\nB3 is the launch.\nThen hardening.\n\n### Phase 1: Foundations\n\nThe store.\n' > "$TMP/h14/docs/build-manifest.md"
expect "... while a grouping heading's own text that restates the plan still fails" 1 'build-manifest.md:3: "Milestones" states a roadmap or phase plan' -- node "$CHECK" "$TMP/h14"
# A plan-term parent is judged over its whole section: the copied plan's usual layout is a bare "## Roadmap" over its slots.
product "$TMP/h15"; truth "$TMP/h15"; printf '# Weekplan\n\n## Roadmap\n\n### Now\n\nThe editor.\n\n### Next\n\nThe store.\n' > "$TMP/h15/README.md"
expect "a bare \"## Roadmap\" over Now / Next subsections fails" 1 'README.md:3: "Roadmap" states a roadmap or phase plan' -- node "$CHECK" "$TMP/h15"
product "$TMP/h16"; truth "$TMP/h16"; printf '# Weekplan\n\n## Objectives\n\n### Speed\n\nPlans in five minutes.\n\n### Reach\n\nEvery small team.\n' > "$TMP/h16/README.md"
expect "a bare \"## Objectives\" over its subsections fails" 1 'README.md:3: "Objectives" states an objectives list' -- node "$CHECK" "$TMP/h16"
product "$TMP/h17"; truth "$TMP/h17"; mkdir -p "$TMP/h17/docs"; printf '# Build manifest\n\n## Phases\n\n### Now\n\nThe editor.\n\n### Q2 2027\n\nThe store.\n' > "$TMP/h17/docs/build-manifest.md"
expect "a bare \"## Phases\" over plan slots (Now, a quarter) fails on the slots" 1 'build-manifest.md:5: "Now" states a roadmap or phase plan' -- node "$CHECK" "$TMP/h17"
expect "... the quarter too" 1 'build-manifest.md:9: "Q2 2027" states a roadmap or phase plan' -- node "$CHECK" "$TMP/h17"
# Both checks accept the same pointers (truth.mjs pointerLinks): the one pointer line naming .bob/truth.json passes.
product "$TMP/h18"; truth "$TMP/h18"; printf '# Weekplan\n\n## Next steps\n\nThe one Blueprint, spec and status: see .bob/truth.json.\n' > "$TMP/h18/README.md"
expect "a status-like heading whose body is the one pointer line to .bob/truth.json passes fact-twice, strict" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/h18"
expect "... and status-twice, strict" 0 "no status section outside the Blueprint" -- node "$HERE/status-twice-check.mjs" "$TMP/h18" --strict
# A hyphenated compound is not a label ending: "Next-day delivery" is a feature, not the next step.
product "$TMP/h19"; truth "$TMP/h19"; printf '# Weekplan\n\n## Next-day delivery\n\nOrders placed by noon.\nShip the same day.\nArrive the next morning.\nTracked end to end.\n\n## Plan-level limits\n\nFree plans keep ten tasks.\nPaid plans keep all.\nLimits show in settings.\nUpgrades are instant.\n\n## Goal-setting\n\nEach team names one aim.\nIt shows on the board.\nIt resets each week.\nNobody else sees it.\n' > "$TMP/h19/README.md"
expect "hyphenated compounds (Next-day, Plan-level, Goal-setting) are not plan or goal labels" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/h19"
product "$TMP/h20"; truth "$TMP/h20"; printf '# Weekplan\n\n## Roadmap - 2027\n\nThe editor first.\nThen the store.\nThen sharing.\nThen launch.\n' > "$TMP/h20/README.md"
expect "... while a spaced dash still ends a label (\"Roadmap - 2027\")" 1 'README.md:3: "Roadmap - 2027" states a roadmap or phase plan' -- node "$CHECK" "$TMP/h20"
# Headings are read by their last words, so any lead words, emoji or a trailing year still name the fact (D-060).
n=0
for head in "Goals and objectives" "Development roadmap" "Implementation plan" "🚀 Roadmap" "Roadmap 2027" "The plan"; do
  n=$((n + 1)); product "$TMP/hw$n"; truth "$TMP/hw$n"
  printf '# Weekplan\n\n## %s\n\nThe editor first.\nThen the store.\nThen sharing.\nThen launch.\n' "$head" > "$TMP/hw$n/README.md"
  expect "a heading ending in a plan or fact term fails: \"$head\"" 1 "README.md:3: \"$head\" states" -- node "$CHECK" "$TMP/hw$n"
done
product "$TMP/hw7"; truth "$TMP/hw7"; printf '# Weekplan\n\n## Business plan pricing\n\nFree for two.\nPaid for more.\nBilled monthly.\nCancel any time.\n\n## Health plan\n<!-- fact-twice: ok the employee health plan, not the product plan -->\nDental included.\nVision included.\nNo deductible.\nFamily cover.\n\n## Health plan B\n\nDental only.\nNo vision.\nA deductible.\nSingle cover.\n\n- **Rollback plan:** turn the flag off.\n\n## Observability plan\n\nLogs to the console.\nMetrics to a dashboard.\nTraces sampled.\nAlerts to the phone.\n\n**Status:** accepted\n' > "$TMP/hw7/README.md"
expect "guards: a label ending elsewhere (Business plan pricing), a plan that is not the product's (Health plan, opted out or not) and build notes (Rollback plan, Observability plan, Status: accepted) pass" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/hw7"
# A bold label's section runs to the next heading or label, so a label, a blank line, then a pointer or a block passes.
product "$TMP/hw8"; truth "$TMP/hw8"; printf '# Weekplan\n\n**Roadmap:**\n\nSee [the Blueprint](docs/blueprint/BLUEPRINT.md#s-5c).\n\n**Goal:**\n\n<!-- blueprint:goal -->\n**The goal:** Help a small team plan its week in five minutes.\n<!-- /blueprint:goal -->\n' > "$TMP/hw8/README.md"
expect "a bold label, a blank line, then a pointer or a generated block passes" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/hw8"
# Scope: restated sections are read only outside the Blueprint (root files, the build manifest, PROJECT-STATE and the
# spec .bob/truth.json names). The Blueprint's own chapters and cards are read word for word only.
product "$TMP/hs1"; truth "$TMP/hs1"; printf '\n## Roadmap\n\nThe editor first.\nThen the store.\nThen sharing.\nThen launch.\n' >> "$TMP/hs1/docs/market.md"
printf '## 7 · Next\n\nThe next rows are on [the page](../BLUEPRINT.md#s-5c).\nThey are ranked there.\nBy value for size.\nLate rows first.\n' > "$TMP/hs1/docs/blueprint/cards/M1.md"
expect "a Blueprint chapter (Market) or card is not read for restated sections" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/hs1"
product "$TMP/hs2"; truth "$TMP/hs2"; printf '\n## Roadmap\n\nThe editor first.\nThen the store.\nThen sharing.\nThen launch.\n' >> "$TMP/hs2/docs/product-spec.md"
expect "... while the spec .bob/truth.json names is" 1 'docs/product-spec.md:[0-9]+: "Roadmap" states a roadmap or phase plan' -- node "$CHECK" "$TMP/hs2"
product "$TMP/hs3"; truth "$TMP/hs3"; printf '# Weekplan\n\n## Phase plan\n\nPhase 1 the editor.\nPhase 2 the store.\nPhase 3 sharing.\nPhase 4 launch.\n' > "$TMP/hs3/README.md"
expect "\"Phase plan\" is a plan phrase" 1 'README.md:3: "Phase plan" states a roadmap or phase plan' -- node "$CHECK" "$TMP/hs3"
# A one-line label with its own text ends at the first blank line; a bare label takes what follows.
product "$TMP/hs4"; truth "$TMP/hs4"; printf '# Weekplan\n\n**Roadmap:** see [the Blueprint](docs/blueprint/BLUEPRINT.md#s-5c).\n\nWeekplan is a small planner.\nIt runs in the browser.\nIt keeps one week.\nIt shares with the team.\n' > "$TMP/hs4/README.md"
expect "a one-line label pointer is judged alone, not with the paragraphs after it" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/hs4"
product "$TMP/hs5"; truth "$TMP/hs5"; printf '# Weekplan\n\n**Roadmap:** the editor, then the store, then sharing.\n\nWeekplan is a small planner.\n' > "$TMP/hs5/README.md"
expect "... while a one-line label that restates the plan fails" 1 'README.md:3: "Roadmap" states a roadmap or phase plan' -- node "$CHECK" "$TMP/hs5"
# "Status as of" counts at the start of a line, or in a heading or label; never mid-sentence.
product "$TMP/hs6"; truth "$TMP/hs6"; printf '# Weekplan\n\nWe keep no copy: the page shows the status as of its last build.\n' > "$TMP/hs6/README.md"
expect "\"status as of\" mid-sentence is not a header" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/hs6"
product "$TMP/hs7"; truth "$TMP/hs7"; printf '# Weekplan\n\n- **Status as of Monday:** the editor is half done.\n' > "$TMP/hs7/README.md"
expect "... while a list item opening with it is" 1 'README.md:3: .*states a "Status as of" header' -- node "$CHECK" "$TMP/hs7"
# A label's section takes the list, table or block that continues it, even after a blank line, but not the ordinary
# paragraphs after that.
product "$TMP/hl1"; truth "$TMP/hl1"; printf '# Weekplan\n\n**Objectives:** see [the Blueprint](docs/blueprint/BLUEPRINT.md#s-2).\n\n- Plans in five minutes.\n- Every week saved.\n- Calm teams.\n' > "$TMP/hl1/README.md"
expect "a label pointer, a blank line, then a reworded list fails" 1 'README.md:3: "Objectives" .*has 4 lines' -- node "$CHECK" "$TMP/hl1"
product "$TMP/hl2"; truth "$TMP/hl2"; printf '# Weekplan\n\n**Goal:**\n\n<!-- blueprint:goal -->\n**The goal:** Help a small team plan its week in five minutes.\n<!-- /blueprint:goal -->\n\nWeekplan is a small planner.\nIt runs in the browser.\nIt keeps one week.\nIt shares with the team.\n' > "$TMP/hl2/README.md"
expect "a bare label, a generated block, then ordinary paragraphs passes (the paragraphs are not part of it)" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$TMP/hl2"
product "$TMP/h11"; truth "$TMP/h11"; printf '# Weekplan\n\n**Objectives:** see [the Blueprint](docs/blueprint/BLUEPRINT.md#s-2).\n- Plans in five minutes.\n- Every week saved.\n- Calm teams.\n' > "$TMP/h11/README.md"
expect "a bold label's section takes the list under it: a pointer line over a reworded list fails" 1 'README.md:3: "Objectives" .*has 4 lines' -- node "$CHECK" "$TMP/h11"
product "$TMP/h12"; printf '\n```\n<!-- blueprint:goal -->\nan example\n<!-- /blueprint:goal -->\n```\n' >> "$TMP/h12/docs/market.md"
expect "a block shown inside a code example is neither judged nor filled" 0 "no owned fact typed twice" -- node "$CHECK" "$TMP/h12"
render "$TMP/h12" >/dev/null
expect "... and render leaves it as written" 0 '^an example$' -- cat "$TMP/h12/docs/market.md"
expect "a year-less date after a prose word that is not a label still fails" 1 'date "15 May" \(2031-05-15\)' -- node "$CHECK" "$(plant may4 docs/product-spec.md 'The beta release 15 May is the plan.')"

echo "Bob's own Blueprint (Rule 33) — this repo's docs/blueprint/, read only"
# CI runs this file, so these lines are where Bob's own Blueprint is checked on every change. Nothing in the repo
# is written: the render runs on a copy in the temp folder.
BOB="$(cd "$HERE/../.." && pwd)"
expect "Bob's fact files have their shape" 0 "every fact file has its shape" -- node "$SC" "$BOB"
# Bob has .bob/truth.json, so restated sections (D-060) fail here as in any project with one; its lines are shown.
BOB_FACT_LOG="$(ANNOTATE=1 expect_shown "Bob's chapters type no owned fact twice, restated sections included (strict; its lines follow)" 0 "no owned fact typed twice.*strict" -- node "$CHECK" "$BOB"; echo "PASS=$PASS FAIL=$FAIL")"
eval "$(tail -1 <<<"$BOB_FACT_LOG")"
sed '$d' <<<"$BOB_FACT_LOG"
# Bob itself, in CI on a pull request: a change to Bob's own goal carries the owner's words (D-058). Run locally, there
# is no pull request to judge, so it is skipped.
if [[ -n "${GITHUB_BASE_REF:-}" ]]; then
  expect "Bob's own pull request: a goal change carries the owner's words" 0 "" -- node "$HERE/goal-change-check.mjs" "$BOB"
else
  echo "  SKIP  Bob's own pull request goal check (no GITHUB_BASE_REF: not a pull request run)"
fi
# The never-stale check on Bob itself: it warns (exit 0) and never blocks. Its own line is printed under the result
# whatever it says, so a stale as-of date shows in CI's log (and, on GitHub, as a warning note on the run).
BOB_ASOF_LOG="$(ANNOTATE=1 expect_shown "Bob's as-of date is checked against the newest merge (warns, never blocks; its line follows)" 0 "^as-of-check: " -- node "$HERE/as-of-check.mjs" "$BOB"; echo "PASS=$PASS FAIL=$FAIL")"
# The block above ran in a subshell so its output could be checked; carry its counts back and print it.
eval "$(tail -1 <<<"$BOB_ASOF_LOG")"
sed '$d' <<<"$BOB_ASOF_LOG"
expect "the self-test log carries Bob's own as-of line, under its result" 0 "^        > as-of-check: " -- printf '%s\n' "$BOB_ASOF_LOG"
expect "with ANNOTATE=1 a ::warning line passes through unindented; other lines stay indented" 0 "^::warning title=t::m$" -- bash -c 'out="$(ANNOTATE=1 shown_lines "$(printf "::warning title=t::m\nplain\n")")"; grep -q "^        > plain$" <<<"$out" && printf "%s\n" "$out"'
expect "without ANNOTATE a ::warning line stays indented text" 0 "^        > ::warning title=t::m$" -- bash -c 'shown_lines "$(printf "::warning title=t::m\n")"'
OWN="$TMP/own"; mkdir -p "$OWN/docs"; cp -R "$BOB/docs/blueprint" "$OWN/docs/blueprint"
# The copy's page is removed first, so the comparison below can only see a page this build wrote.
rm -f "$OWN/docs/blueprint/BLUEPRINT.md"
OWN_SHA="$(grep -oE 'built from `[0-9a-f]+`' "$BOB/docs/blueprint/BLUEPRINT.md" | head -1 | tr -d '`' | sed 's/built from //')"
# The saved page names the commit it was built from; rebuilt from today's fact files at that name, it must come out
# byte for byte the same. A hand edit, or a fact file changed without a rebuild, fails here: rebuild with
# node scripts/blueprint/render-blueprint.mjs . --out "$(mktemp -d)" and commit docs/blueprint/BLUEPRINT.md.
expect "Bob's saved BLUEPRINT.md names its commit" 0 "" -- test -n "$OWN_SHA"
expect "Bob's fact files build a page" 0 "wrote docs/blueprint/BLUEPRINT.md" -- node "$RB" "$OWN" --commit "${OWN_SHA:-0000000}" --now "$NOW" --out "$OWN/pages"
expect "Bob's saved BLUEPRINT.md matches a fresh build of its fact files" 0 "" -- cmp "$BOB/docs/blueprint/BLUEPRINT.md" "$OWN/docs/blueprint/BLUEPRINT.md"

# The deck: its own self-test, run from here so CI covers it, including "Bob's saved deck matches a fresh build".
expect "the deck's self-test passes, Bob's saved deck included (selftest-deck.sh)" 0 "selftest-deck: [0-9]+ passed, 0 failed" -- bash "$HERE/selftest-deck.sh"

echo ""
echo "selftest-blueprint: $PASS passed, $FAIL failed"
[[ "$FAIL" == 0 ]]
# The "one status home" checks, then the one-truth checks (D-059, Bob's own .bob/truth.json included). One && list, so
# its exit is the script's: the guard is needed because macOS bash 3.2 does not stop on a failed [[ ]] under set -e.
[[ "$FAIL" == 0 ]] && bash "$HERE/selftest-status.sh" && bash "$HERE/selftest-truth.sh"
