#!/usr/bin/env bash
# selftest-truth.sh — proves the one-truth checks catch what they were written for and pass clean text (D-059; Rule 28's
# discipline, as in selftest-blueprint.sh):
#   • truth-check.mjs fails when .bob/truth.json is missing beside docs/blueprint/, names a path that does not exist,
#     when an instruction file names another file as the status or the product context, and when two documents each
#     call themselves the source of truth; it notes a private path outside the repo without failing;
#   • status-twice-check.mjs holds docs/build-manifest.md strictly in a project with .bob/truth.json.
# Everything runs on made-up products in a temp folder. The last lines read Bob's own repo (Rule 33).
#
# Usage:  bash scripts/blueprint/selftest-truth.sh      (exit 0 = all pass)
# Needs:  bash, node >= 18.

# The fixtures below write literal backticks (Markdown code spans) on purpose.
# shellcheck disable=SC2016
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOB="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/bob-truth-selftest.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
TC="$HERE/truth-check.mjs"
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

# clean <dir>: a product with a Blueprint folder, its page, a spec, and a pointer naming all three.
clean() {
  local d="$1"
  mkdir -p "$d/docs/blueprint" "$d/.bob"
  printf 'product: "made-up"\n' > "$d/docs/blueprint/blueprint.yaml"; printf 'goal: "Help a small team plan."\n' > "$d/docs/blueprint/decided.yaml"
  printf '# Made-up — Blueprint\n\nThis page is the one current view.\n' > "$d/docs/blueprint/BLUEPRINT.md"
  printf '# Product spec\n\nWhat the product does.\n' > "$d/docs/product-spec.md"
  printf '{\n  "blueprint": "docs/blueprint",\n  "page": "docs/blueprint/BLUEPRINT.md",\n  "spec": "docs/product-spec.md",\n  "status": "blueprint"\n}\n' > "$d/.bob/truth.json"
  printf '# Made-up\n\n- The one Blueprint, spec and status: see .bob/truth.json.\n- Read `docs/architecture.md` for the tech stack.\n' > "$d/AGENTS.md"
  printf '# Made-up\n\n## Status\n\nSee [the Blueprint](docs/blueprint/BLUEPRINT.md), the one status page.\n' > "$d/README.md"
}

echo "truth-check.mjs — one Blueprint, one spec, one status home (D-059)"
clean "$TMP/t1"
expect "a clean project passes, naming its Blueprint, page and spec" 0 "one truth — Blueprint docs/blueprint, page docs/blueprint/BLUEPRINT.md, spec docs/product-spec.md" -- node "$TC" "$TMP/t1"
mkdir -p "$TMP/t0"
expect "a project with no Blueprint and no pointer has nothing to check" 0 "nothing to check" -- node "$TC" "$TMP/t0"
# THE Blueprint is always a facts folder; an original page is recorded as "original", never as the Blueprint.
clean "$TMP/tf1"; printf '<h1>Goal</h1>\n' > "$TMP/tf1/docs/overview.html"
printf '{ "blueprint": "docs/overview.html", "page": "docs/overview.html", "spec": null, "status": "blueprint" }\n' > "$TMP/tf1/.bob/truth.json"
expect "planted: blueprint names a page, not a facts folder -> FAILS, saying to record it as the original" 1 '"blueprint" is docs/overview\.html; THE Blueprint is always docs/blueprint.*Record a page, PRD or design' -- node "$TC" "$TMP/tf1"
clean "$TMP/tf2"; mkdir -p "$TMP/tf2/plan"; printf 'notes\n' > "$TMP/tf2/plan/readme.md"; sed -i.bak 's#"blueprint": "docs/blueprint"#"blueprint": "plan"#' "$TMP/tf2/.bob/truth.json"
expect "planted: blueprint names a folder other than docs/blueprint -> FAILS (every Bob tool reads docs/blueprint)" 1 '"blueprint" is plan; THE Blueprint is always docs/blueprint' -- node "$TC" "$TMP/tf2"
clean "$TMP/tf2b"; rm "$TMP/tf2b/docs/blueprint/decided.yaml"
expect "planted: docs/blueprint with no decided.yaml -> FAILS (not a facts folder)" 1 '"blueprint" names docs/blueprint, which is not a Blueprint facts folder \(no decided\.yaml\)' -- node "$TC" "$TMP/tf2b"
clean "$TMP/tf3"; sed -i.bak 's#"blueprint": "docs/blueprint"#"blueprint": "private:product/facts"#' "$TMP/tf3/.bob/truth.json"
expect "planted: a private:<label> facts folder -> FAILS (it would be a second status home)" 1 '"blueprint" is private:product/facts' -- node "$TC" "$TMP/tf3"
clean "$TMP/tf4"; printf '<h1>Goal</h1>\n' > "$TMP/tf4/docs/overview.html"
sed -i.bak 's#"status": "blueprint"#"original": "docs/overview.html", "status": "blueprint"#' "$TMP/tf4/.bob/truth.json"
expect "an adopted original beside the facts folder passes" 0 "one truth — Blueprint docs/blueprint" -- node "$TC" "$TMP/tf4"
printf -- '- Status: `docs/overview.html`\n' >> "$TMP/tf4/AGENTS.md"
expect "planted: AGENTS.md names the original as the status -> FAILS (the original is never the status page)" 1 "names docs/overview\.html as the status" -- node "$TC" "$TMP/tf4"
clean "$TMP/tf5"; sed -i.bak 's#"status": "blueprint"#"original": "docs/gone.html", "status": "blueprint"#' "$TMP/tf5/.bob/truth.json"
expect "planted: an original that does not exist -> FAILS" 1 '"original" names docs/gone\.html, which does not exist' -- node "$TC" "$TMP/tf5"

clean "$TMP/t2"; rm "$TMP/t2/.bob/truth.json"
expect "planted: docs/blueprint/ with no .bob/truth.json -> FAILS" 1 "\.bob/truth\.json: missing" -- node "$TC" "$TMP/t2"

clean "$TMP/t3"; sed -i.bak 's#"docs/product-spec.md"#"docs/old-spec.md"#' "$TMP/t3/.bob/truth.json"
expect "planted: truth.json names a spec that does not exist -> FAILS" 1 '"spec" names docs/old-spec.md, which does not exist' -- node "$TC" "$TMP/t3"

clean "$TMP/t4"; sed -i.bak 's#"status": "blueprint"#"status": "docs/build-manifest.md"#' "$TMP/t4/.bob/truth.json"
expect "planted: truth.json puts status anywhere but the Blueprint -> FAILS" 1 '"status" must be "blueprint"' -- node "$TC" "$TMP/t4"
clean "$TMP/t4b"; printf '{ "blueprint": "docs/blueprint" ' > "$TMP/t4b/.bob/truth.json"
expect "planted: truth.json that is not valid JSON -> FAILS" 1 "not valid JSON" -- node "$TC" "$TMP/t4b"

clean "$TMP/t5"; sed -i.bak 's#"docs/product-spec.md"#"private:specs/no-such-spec.md"#' "$TMP/t5/.bob/truth.json"
expect "a private:<label> path outside the repo is noted, not checked, and does not fail" 0 "outside the repo \(private, not checked here\)" -- node "$TC" "$TMP/t5"
clean "$TMP/t5d"; sed -i.bak 's#"docs/product-spec.md"#"../elsewhere/spec.md"#' "$TMP/t5d/.bob/truth.json"
expect "planted: a plain relative path that leaves the repo -> FAILS (only private:<label> may)" 1 '"spec" names \.\./elsewhere/spec\.md, which is outside the repo' -- node "$TC" "$TMP/t5d"
clean "$TMP/t5e"; rm "$TMP/t5e/docs/product-spec.md"; printf 'product: "made-up"\nas_of: "<YYYY-MM-DD>"\n' > "$TMP/t5e/docs/blueprint/blueprint.yaml"
expect "a fresh project's spec not written yet, Blueprint still unfilled -> a note, not a failure" 0 "not written yet \(NEW Step 1 writes it\)" -- node "$TC" "$TMP/t5e"
printf 'product: "made-up"\nas_of: "2031-01-05"\n' > "$TMP/t5e/docs/blueprint/blueprint.yaml"
expect "... once the Blueprint is filled, a missing spec FAILS" 1 '"spec" names docs/product-spec\.md, which does not exist' -- node "$TC" "$TMP/t5e"
clean "$TMP/t5b"; sed -i.bak 's#"docs/product-spec.md"#"~/private-notes/spec.md"#' "$TMP/t5b/.bob/truth.json"
expect "planted: a home-folder path in truth.json -> FAILS (it would publish a private folder name)" 1 '"spec" is an absolute or home-folder path' -- node "$TC" "$TMP/t5b"
clean "$TMP/t5c"; sed -i.bak 's#"docs/product-spec.md"#"/Users/someone/notes/spec.md"#' "$TMP/t5c/.bob/truth.json"
expect "planted: an absolute path in truth.json -> FAILS" 1 '"spec" is an absolute or home-folder path' -- node "$TC" "$TMP/t5c"

clean "$TMP/t6"; printf '\n- **Status:** `docs/build-manifest.md`\n' >> "$TMP/t6/AGENTS.md"; printf '# Manifest\n' > "$TMP/t6/docs/build-manifest.md"
expect "planted: AGENTS.md names the build manifest as the status -> FAILS" 1 "AGENTS\.md:[0-9]+: names docs/build-manifest\.md as the status" -- node "$TC" "$TMP/t6"
clean "$TMP/t7"; printf '\nCurrent state: see blueprint.yaml and docs/build-manifest.md\n' >> "$TMP/t7/CLAUDE.md"; printf '# Manifest\n' > "$TMP/t7/docs/build-manifest.md"
expect "planted: CLAUDE.md names two current-state homes -> FAILS on the second, not on the Blueprint's own fact file" 1 "CLAUDE\.md:[0-9]+: names docs/build-manifest\.md as the current state" -- node "$TC" "$TMP/t7"
expect "... and a bare Blueprint fact-file name is allowed" 0 "" -- bash -c "! node '$TC' '$TMP/t7' | grep -q 'names blueprint.yaml'"
clean "$TMP/t7b"; printf -- '- HTTP status codes: see `docs/api.md`.\n- The status field of an order: see `docs/orders.md`.\n' >> "$TMP/t7b/AGENTS.md"
expect "the word status inside another term (HTTP status codes, a status field) is not a status claim" 0 "one truth" -- node "$TC" "$TMP/t7b"
clean "$TMP/t7c"; printf -- '- See `docs/notes.md` for status.\n- Status page: `docs/old-status.md`\n' >> "$TMP/t7c/AGENTS.md"
expect "planted: 'for status' naming another file -> FAILS" 1 "AGENTS\.md:[0-9]+: names docs/notes\.md as the status" -- node "$TC" "$TMP/t7c"
expect "planted: 'Status page:' naming another file -> FAILS" 1 "AGENTS\.md:[0-9]+: names docs/old-status\.md as the status" -- node "$TC" "$TMP/t7c"
# A private facts folder is refused (a second status home); only an original or a page may be private.
clean "$TMP/t5f"; sed -i.bak 's#"blueprint": "docs/blueprint"#"blueprint": "private:facts"#' "$TMP/t5f/.bob/truth.json"
expect "planted: blueprint private:x -> FAILS (THE Blueprint is always docs/blueprint)" 1 '"blueprint" is private:facts; THE Blueprint is always docs/blueprint' -- node "$TC" "$TMP/t5f"
clean "$TMP/t5g"; sed -i.bak -e 's#"page": "docs/blueprint/BLUEPRINT.md"#"page": "private:pages/app.html"#' -e 's#"status": "blueprint"#"original": "private:designs/app.html", "status": "blueprint"#' "$TMP/t5g/.bob/truth.json"
expect "original private:x plus page private:y pass, noted as private" 0 '"original": private:designs/app\.html is outside the repo \(private, not checked here\)' -- node "$TC" "$TMP/t5g"
clean "$TMP/t8"; sed -i.bak 's#"docs/product-spec.md"#null#' "$TMP/t8/.bob/truth.json"; printf -- '- Read `docs/product-spec.md` for full product context.\n' >> "$TMP/t8/AGENTS.md"
expect "planted: AGENTS.md sends readers to another spec for product context -> FAILS" 1 "names docs/product-spec\.md as the product context, but \.bob/truth\.json names the spec as none" -- node "$TC" "$TMP/t8"
clean "$TMP/t9"; printf -- '- Read `docs/product-spec.md` for full product context.\n' >> "$TMP/t9/AGENTS.md"
expect "... while naming the spec truth.json names passes" 0 "one truth" -- node "$TC" "$TMP/t9"
clean "$TMP/t10"; printf -- '<!-- truth-check: ok a how-to example, not this project'"'"'s status -->\n- Status: `docs/example.md`\n' >> "$TMP/t10/AGENTS.md"
expect "an escaped line with a reason passes" 0 "one truth" -- node "$TC" "$TMP/t10"
clean "$TMP/t11"; printf -- '- Status: `docs/example.md` <!-- truth-check: ok -->\n' >> "$TMP/t11/AGENTS.md"
expect "an escape with no reason fails" 1 "escape gives no reason" -- node "$TC" "$TMP/t11"
clean "$TMP/t12"; printf '```\nStatus: docs/build-manifest.md\n```\n' >> "$TMP/t12/AGENTS.md"
expect "a status line inside a code block is an example, not a claim" 0 "one truth" -- node "$TC" "$TMP/t12"

clean "$TMP/t13"; mkdir -p "$TMP/t13/docs/planning"
printf '# Hardening roadmap\n\nThis document is the single source of truth.\n' > "$TMP/t13/docs/planning/hardening.md"
printf '<html><body><p>Source of truth when other docs are ambiguous.</p></body></html>\n' > "$TMP/t13/docs/overview.html"
expect "planted: two more documents each call themselves the source of truth -> FAILS, naming them" 1 "3 documents each call themselves the source of truth: docs/blueprint/BLUEPRINT.md:[0-9]+, docs/overview\.html:[0-9]+, docs/planning/hardening\.md:[0-9]+" -- node "$TC" "$TMP/t13"
clean "$TMP/t14"; printf '# Lens catalogue\n\nThis file is the source of truth for what each lens checks.\n' > "$TMP/t14/docs/lenses.md"
printf '# Notes\n\nSource of truth when other docs are ambiguous.\n' > "$TMP/t14/docs/notes.md"
expect "a scoped claim (source of truth for one narrow thing) is not counted; one claimant beside the Blueprint's own page fails" 1 "2 documents .*docs/notes\.md" -- node "$TC" "$TMP/t14"
rm "$TMP/t14/docs/notes.md"
expect "... and with only the Blueprint's own page claiming it, it passes" 0 "one truth" -- node "$TC" "$TMP/t14"

echo "status-twice-check.mjs — the build manifest keeps build notes only, with .bob/truth.json (D-059)"
clean "$TMP/m1"; printf '# Build manifest\n\n## Current phase\nPhase 3 of 7: messaging. The importer is done and the exporter is half built.\n\n## Hot paths\nSMS in, task out.\n' > "$TMP/m1/docs/build-manifest.md"
expect "planted: a phase-status section in the manifest FAILS without --strict" 1 "FAILS — docs/build-manifest\.md keeps 1 status section" -- node "$ST" "$TMP/m1"
expect "... naming the manifest's Current phase heading" 1 "docs/build-manifest\.md:3: \"Current phase\"" -- node "$ST" "$TMP/m1"
clean "$TMP/m2"; printf '# Build manifest\n\n## Current phase\nSee .bob/truth.json for the one Blueprint.\n\n## Hot paths\nSMS in, task out.\n' > "$TMP/m2/docs/build-manifest.md"
expect "a manifest whose phase section points to .bob/truth.json passes" 0 "no status section outside the Blueprint" -- node "$ST" "$TMP/m2"
cp -R "$TMP/m1" "$TMP/m3"; rm "$TMP/m3/.bob/truth.json"
expect "without .bob/truth.json the manifest stays warn-only, as before" 0 "" -- node "$ST" "$TMP/m3"
clean "$TMP/m4"; printf '# Other notes\n\n## Current phase\nPhase 3 of 7: messaging. The importer is done and the exporter is half built.\n' > "$TMP/m4/docs/notes.md"
expect "the manifest's extra labels apply only to the manifest" 0 "no status section outside the Blueprint" -- node "$ST" "$TMP/m4"
clean "$TMP/m5"; printf '# Made-up\n\n## Where we are\nThe one Blueprint, spec and status: see .bob/truth.json.\n' > "$TMP/m5/AGENTS.md"
expect "a status heading pointing to .bob/truth.json is a pointer" 0 "no status section outside the Blueprint" -- node "$ST" "$TMP/m5" --strict

echo "progress.mjs — the Pulse Report's progress line, counted from the Blueprint's rows (D-059)"
PR="$HERE/progress.mjs"
row() { printf 'id: "%s"\nwhat: "%s"\nmilestone: %s\nstatus: %s\n' "$2" "$3" "$4" "$5" > "$1/docs/blueprint/rows/$2.yaml"; }
clean "$TMP/p1"; mkdir -p "$TMP/p1/docs/blueprint/rows"
printf 'product: "made-up"\nmilestones:\n  - id: B1\n    name: "Foundations"\n  - id: B2\n    name: "Messaging"\n' > "$TMP/p1/docs/blueprint/blueprint.yaml"
row "$TMP/p1" R-1 "a" B1 "done"; row "$TMP/p1" R-2 "b" B1 "done"; row "$TMP/p1" R-3 "c" B2 "done"; row "$TMP/p1" R-4 "d" B2 building
row "$TMP/p1" R-5 "e" B2 planned; row "$TMP/p1" R-6 "f" B2 dropped; row "$TMP/p1" R-7 "g" B2 parked; row "$TMP/p1" R-8 "<a short sentence>" B2 planned
row "$TMP/p1" R-9 "h" "" "not done"
expect "counts done rows per milestone, in order; dropped, parked and placeholder rows are out of scope" 0 "^Progress: B1 Foundations ▓▓▓▓▓▓▓ 2/2 · B2 Messaging ▓▓░░░░░ 1/3 · No milestone ░░░░░░░ 0/1 · hardening: not planned yet · evolutions since last hardening: not tracked yet — no rows marked evolution: true \(EVOLVE E1 marks them\) · overall 3/6 rows done \(not complete: hardening is not planned yet\)$" -- node "$PR" "$TMP/p1"
row "$TMP/p1" R-4 "d" B2 "done"
expect "... and moves only when a row does" 0 "B2 Messaging ▓▓▓▓░░░ 2/3 .* overall 4/6 rows done" -- node "$PR" "$TMP/p1"
# Every build row done but no hardening planned: never reads as complete (Step 5a plans the Hardening milestone).
clean "$TMP/p3"; mkdir -p "$TMP/p3/docs/blueprint/rows"
printf 'product: "made-up"\nmilestones:\n  - id: B1\n    name: "Foundations"\n' > "$TMP/p3/docs/blueprint/blueprint.yaml"
row "$TMP/p3" R-1 "a" B1 "done"; row "$TMP/p3" R-2 "b" B1 "done"
expect "planted: all build rows done, no hardening milestone -> 'hardening: not planned yet', not complete" 0 "B1 Foundations ▓▓▓▓▓▓▓ 2/2 · hardening: not planned yet · evolutions since last hardening: not tracked yet — no rows marked evolution: true \(EVOLVE E1 marks them\) · overall 2/2 rows done \(not complete: hardening is not planned yet\)$" -- node "$PR" "$TMP/p3"
printf '  - id: H\n    name: "Hardening"\n' >> "$TMP/p3/docs/blueprint/blueprint.yaml"
for a in a b c d e j f; do row "$TMP/p3" "R-H-$a" "audit $a" H planned; done
expect "with the Hardening milestone and its rows planned, they count, and nothing says not planned" 0 "^Progress: B1 Foundations ▓▓▓▓▓▓▓ 2/2 · H Hardening ░░░░░░░ 0/7 · overall 2/9 rows done$" -- node "$PR" "$TMP/p3"
for a in a b c d e j f; do row "$TMP/p3" "R-H-$a" "audit $a" H "done"; done
expect "... and the build reads complete only once the hardening rows are done" 0 "H Hardening ▓▓▓▓▓▓▓ 7/7 · .*overall 9/9 rows done$" -- node "$PR" "$TMP/p3"
clean "$TMP/p2"
printf '{ "blueprint": "docs/blueprint", "page": "private:pages/app.html", "spec": null, "status": "blueprint" }\n' > "$TMP/p2/.bob/truth.json"
expect "a private page built from the facts: progress still counts docs/blueprint's rows" 0 "no rows yet — the Blueprint has no roadmap rows in scope" -- env -u BOB_NOTES_DIR node "$PR" "$TMP/p2"
clean "$TMP/p4"; mkdir -p "$TMP/p4/docs/blueprint/rows"; printf 'product: "made-up"\nmilestones:\n  - id: H\n    name: "Hardening"\n' > "$TMP/p4/docs/blueprint/blueprint.yaml"
for i in 01 02 03 04 05 06 07 08 09 10 11 12 13; do row "$TMP/p4" "R-$i" "r$i" H "done"; done; row "$TMP/p4" R-14 "r14" H building
expect "13 of 14 rows done: the bar is not full (rounded down)" 0 "H Hardening ▓▓▓▓▓▓░ 13/14" -- node "$PR" "$TMP/p4"
expect "Bob's own progress line is counted from its rows" 0 "^Progress: .*overall [0-9]+/[0-9]+ rows done" -- node "$PR" "$BOB"

# The evolution count (modes/evolve.md): only rows E1 marked evolution: true, sized M or L, done after the latest
# done Hardening row. erow writes an ordinary row (build or hardening, sized: size means amount of work); vrow an
# evolution row.
erow() { printf 'id: "%s"\nwhat: "%s"\nmilestone: %s\nsize: %s\nstatus: %s\ndate: %s\n' "$2" "$3" "$4" "$5" "$6" "$7" > "$1/docs/blueprint/rows/$2.yaml"; }
vrow() { erow "$@"; printf 'evolution: true\n' >> "$1/docs/blueprint/rows/$2.yaml"; }
clean "$TMP/e1"; mkdir -p "$TMP/e1/docs/blueprint/rows"
printf 'product: "made-up"\nmilestones:\n  - id: B1\n    name: "Foundations"\n  - id: H\n    name: "Hardening"\n' > "$TMP/e1/docs/blueprint/blueprint.yaml"
erow "$TMP/e1" R-1 "build" B1 M "done" 2031-01-02; erow "$TMP/e1" R-H1 "security" H S "done" 2031-02-01; vrow "$TMP/e1" R-E0 "older evolution" "" M "done" 2031-01-20
expect "no evolution since the last hardening: 0 of 5" 0 "evolutions since last hardening: 0 of 5" -- node "$PR" "$TMP/e1"
vrow "$TMP/e1" R-E1 "export" "" M "done" 2031-02-10; vrow "$TMP/e1" R-E2 "search" "" L "done" 2031-02-20; vrow "$TMP/e1" R-E3 "typo fix" "" S "done" 2031-02-21
vrow "$TMP/e1" R-E4 "import" "" M building ""
expect "marked Medium and Large rows done after the last hardening count; a Small one and an open one do not (2 of 5)" 0 "evolutions since last hardening: 2 of 5" -- node "$PR" "$TMP/e1"
erow "$TMP/e1" R-B2 "a sized build row" B1 L "done" 2031-02-25; erow "$TMP/e1" R-B3 "another" "" M "done" 2031-02-26
expect "ordinary sized build rows done since then do NOT count (size means amount of work): still 2 of 5" 0 "evolutions since last hardening: 2 of 5$|evolutions since last hardening: 2 of 5 ·" -- node "$PR" "$TMP/e1"
vrow "$TMP/e1" R-E5 "a" "" M "done" 2031-03-01; vrow "$TMP/e1" R-E6 "b" "" M "done" 2031-03-02; vrow "$TMP/e1" R-E7 "c" "" L "done" 2031-03-03
expect "at 5, it says targeted hardening is due" 0 "evolutions since last hardening: 5 of 5 \(targeted hardening due\)" -- node "$PR" "$TMP/e1"
erow "$TMP/e1" R-H2 "spec-code" H S "done" 2031-03-10
expect "a newer done hardening row resets the count" 0 "evolutions since last hardening: 0 of 5" -- node "$PR" "$TMP/e1"
printf 'id: "R-E8"\nwhat: "unclassified"\nstatus: done\ndate: 2031-03-12\nevolution: true\n' > "$TMP/e1/docs/blueprint/rows/R-E8.yaml"
expect "planted: a marked evolution row with no size -> unknown, never a silent zero" 0 "evolutions since last hardening: unknown — evolution row\(s\) with no size or no done date \(R-E8\)" -- node "$PR" "$TMP/e1"
clean "$TMP/e2"; mkdir -p "$TMP/e2/docs/blueprint/rows"; printf 'product: "made-up"\nmilestones:\n  - id: H\n    name: "Hardening"\n' > "$TMP/e2/docs/blueprint/blueprint.yaml"
erow "$TMP/e2" R-H1 "security" H S planned ""; vrow "$TMP/e2" R-E1 "a" "" M "done" 2031-01-01
expect "a Hardening milestone planned but not done, with an evolution marked: counted from the first row" 0 "evolutions since last hardening: 1 of 5 \\(no hardening on record; counted from the first row\\)" -- node "$PR" "$TMP/e2"
clean "$TMP/e7"; mkdir -p "$TMP/e7/docs/blueprint/rows"; printf 'product: "made-up"\nmilestones:\n  - id: H\n    name: "Hardening"\n' > "$TMP/e7/docs/blueprint/blueprint.yaml"
erow "$TMP/e7" R-H1 "security" H S planned ""; erow "$TMP/e7" R-B1 "a build row" "" M "done" 2031-01-01
expect "a Hardening milestone planned but not done, no evolution marked (the build is still running): no count shown" 0 "" -- bash -c "! node '$PR' '$TMP/e7' | grep -q 'evolutions since'"
# No Hardening milestone at all (set up before D-059, or adopted through AUDIT): marked rows count from the first row.
clean "$TMP/e5"; mkdir -p "$TMP/e5/docs/blueprint/rows"; printf 'product: "made-up"\nmilestones: []\n' > "$TMP/e5/docs/blueprint/blueprint.yaml"
vrow "$TMP/e5" R-E1 "a" "" M "done" 2031-01-01; vrow "$TMP/e5" R-E2 "b" "" L "done" 2031-01-02; erow "$TMP/e5" R-B1 "a build row" "" L "done" 2030-12-01
expect "no hardening on record, marked rows: counted from the first row (2 of 5; the sized build row does not count)" 0 "evolutions since last hardening: 2 of 5 \(no hardening on record; counted from the first row\)" -- node "$PR" "$TMP/e5"
clean "$TMP/e6"; mkdir -p "$TMP/e6/docs/blueprint/rows"; printf 'product: "made-up"\nmilestones: []\n' > "$TMP/e6/docs/blueprint/blueprint.yaml"
erow "$TMP/e6" R-B1 "a" "" M "done" 2031-01-01; erow "$TMP/e6" R-B2 "b" "" L "done" 2031-01-02
expect "no row marked evolution: 'not tracked yet', never a number" 0 "evolutions since last hardening: not tracked yet — no rows marked evolution: true \(EVOLVE E1 marks them\)" -- node "$PR" "$TMP/e6"
# A hardening row ticked by hand with no done date: the count is "unknown", never silent.
clean "$TMP/e3"; mkdir -p "$TMP/e3/docs/blueprint/rows"; printf 'product: "made-up"\nmilestones:\n  - id: H\n    name: "Hardening"\n' > "$TMP/e3/docs/blueprint/blueprint.yaml"
erow "$TMP/e3" R-H1 "security" H S "done" 2031-02-01; vrow "$TMP/e3" R-E1 "export" "" M "done" 2031-02-10
printf 'id: "R-H2"\nwhat: "spec-code"\nmilestone: H\nsize: S\nstatus: done\n' > "$TMP/e3/docs/blueprint/rows/R-H2.yaml"
expect "planted: a done hardening row with no date -> 'unknown — hardening row(s) ... done with no date'" 0 "evolutions since last hardening: unknown — hardening row\(s\) R-H2 done with no date" -- node "$PR" "$TMP/e3"
clean "$TMP/e4"; mkdir -p "$TMP/e4/docs/blueprint/rows"; printf 'product: "made-up"\nmilestones:\n  - id: H\n    name: "Hardening"\n' > "$TMP/e4/docs/blueprint/blueprint.yaml"
printf 'id: "R-H1"\nwhat: "security"\nmilestone: H\nsize: S\nstatus: done\n' > "$TMP/e4/docs/blueprint/rows/R-H1.yaml"
expect "... also when it is the only hardening row done (never 'nothing')" 0 "unknown — hardening row\(s\) R-H1 done with no date" -- node "$PR" "$TMP/e4"

# One spec: a second spec-like file with its own goal, mission or vision beside the named spec fails.
clean "$TMP/ts1"; printf '# PRD\n\n## Goal\n\nHelp teams plan in five minutes.\n' > "$TMP/ts1/docs/PRD.md"
expect "planted: a PRD with its own Goal section beside the named spec -> FAILS, 'two specs'" 1 "two specs: docs/product-spec\.md and docs/PRD\.md" -- node "$TC" "$TMP/ts1"
sed -i.bak 's#"status": "blueprint"#"original": "docs/PRD.md", "status": "blueprint"#' "$TMP/ts1/.bob/truth.json"
expect "... recorded as the original (history the facts were filled from), it passes" 0 "one truth" -- node "$TC" "$TMP/ts1"
clean "$TMP/ts2"; printf '# API spec\n\n## Endpoints\n\nGET /tasks\n' > "$TMP/ts2/docs/api-spec.md"; printf '# Inspection\n\n## Goal\n\nCheck the boilers.\n' > "$TMP/ts2/docs/inspection.md"
expect "a spec-like file with no goal section, and a non-spec file with one, pass" 0 "one truth" -- node "$TC" "$TMP/ts2"
clean "$TMP/ts3"; printf '<html><body><h2>Mission</h2><p>Plan the week.</p></body></html>\n' > "$TMP/ts3/docs/product-spec-v2.html"
expect "planted: an HTML spec page with a Mission heading -> FAILS, 'two specs'" 1 "two specs: docs/product-spec\.md and docs/product-spec-v2\.html" -- node "$TC" "$TMP/ts3"

# A pointer saying "the Blueprint is the spec" while docs/product-spec.md exists names the wrong spec.
clean "$TMP/sp1"; sed -i.bak 's#"docs/product-spec.md"#null#' "$TMP/sp1/.bob/truth.json"
expect "planted: spec null while docs/product-spec.md exists -> FAILS, asking to name it" 1 '"spec" is null .*but docs/product-spec\.md exists' -- node "$TC" "$TMP/sp1"

echo "Bob's own repo (Rule 33) — read only"
expect "Bob has one truth: its .bob/truth.json names docs/blueprint/" 0 "one truth — Blueprint docs/blueprint" -- node "$TC" "$BOB"

echo ""
echo "selftest-truth: $PASS passed, $FAIL failed"
[[ "$FAIL" == 0 ]]
