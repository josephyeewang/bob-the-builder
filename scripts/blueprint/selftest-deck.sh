#!/usr/bin/env bash
# selftest-deck.sh — proves render-deck.mjs draws each sheet only when its data exists, numbers the sheets without a
# gap, keeps the mono font out of the main text, escapes the data, and gives byte-identical output for the same input
# (Rule 28's discipline, as in selftest-blueprint.sh). Everything runs on a made-up product in a temp folder. The last
# section rebuilds Bob's own deck (Rule 33) into the temp folder and fails if docs/blueprint/BLUEPRINT-deck.html
# differs: the saved deck is generated, never edited by hand.
#
# Usage:  bash scripts/blueprint/selftest-deck.sh      (exit 0 = all pass)
# Needs:  bash, node >= 18.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOB="$(cd "$HERE/../.." && pwd)"
DECK="$HERE/render-deck.mjs"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/bob-deck-selftest.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
PASS=0; FAIL=0

ok()  { echo "  PASS  $1"; PASS=$((PASS + 1)); }
# shellcheck disable=SC2001
bad() { echo "  FAIL  $1"; [[ -n "${2:-}" ]] && sed 's/^/        | /' <<<"$2"; FAIL=$((FAIL + 1)); }

# expect <name> <wanted-exit> <grep-pattern-or-empty> -- <command...>
expect() {
  local name="$1" want="$2" pattern="$3"; shift 4
  local out code
  set +e; out="$("$@" 2>&1)"; code=$?; set -e
  if [[ "$code" == "$want" ]] && { [[ -z "$pattern" ]] || grep -qE -- "$pattern" <<<"$out"; }; then ok "$name"
  else bad "$name (exit $code, wanted $want; pattern: ${pattern:-none})" "$out"; fi
}

# The deck checker: prints the sheet names in order, then fails (exit 1) on a numbering gap, a mono font outside the
# header row and title block, or a tag browsers draw in mono.
cat >"$TMP/check.mjs" <<'EOF'
import fs from 'node:fs';
const html = fs.readFileSync(process.argv[2], 'utf8');
const problems = [];
const ids = [...html.matchAll(/<section class="sheet" id="p-(\d+)">/g)].map((x) => Number(x[1]));
const hdr = [...html.matchAll(/<span>P\. (\d+)<\/span>/g)].map((x) => Number(x[1]));
const sec = [...html.matchAll(/<span>§ (\d+) — [^<]*<\/span>/g)].map((x) => Number(x[1]));
const tb = [...html.matchAll(/<p>No\.<\/p>(\d+) \/ (\d+)<\/div>/g)].map((x) => [Number(x[1]), Number(x[2])]);
const names = [...html.matchAll(/<div><p>Sheet<\/p>([^<]*)<\/div>/g)].map((x) => x[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
const n = ids.length;
const want = Array.from({ length: n }, (_, i) => i + 1).join(',');
if (!n) problems.push('no sheets');
for (const [label, got] of [['section ids', ids], ['P. numbers', hdr], ['§ numbers', sec], ['title-block numbers', tb.map((x) => x[0])]]) {
  if (got.join(',') !== want) problems.push(`${label} are not 1..${n} in order: ${got.join(',')}`);
}
if (tb.some((x) => x[1] !== n)) problems.push(`a title block's total is not ${n}`);
if (names.length !== n) problems.push(`${names.length} title blocks name a sheet, for ${n} sheets`);
// Mono only in .hdr and .titleblock: every CSS rule that names a mono font must be one of theirs.
const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const MONO = /monospace|JetBrains|Menlo|Consolas|Courier/i;
let monoRules = 0;
for (const r of css.replace(/@import[^;]*;/g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  if (!MONO.test(r[2])) continue;
  monoRules++;
  const sels = r[1].trim().replace(/^@media[^{]*/, '').split(',').map((s) => s.trim());
  if (!sels.every((s) => /^\.(hdr|titleblock)(\b|$)/.test(s))) problems.push(`mono font in main text: ${r[1].trim()}`);
}
if (monoRules !== 2) problems.push(`expected mono in exactly 2 rules (.hdr, .titleblock), found ${monoRules}`);
const body = html.slice(html.indexOf('</style>'));
if (/<(code|pre|kbd|samp|tt)[\s>]/i.test(body)) problems.push('a tag browsers draw in mono (code, pre, kbd, samp, tt) is in the page');
if (/style="[^"]*font-family/i.test(body) || /font-family="[^"]*mono/i.test(body) || /class="m"/.test(body)) problems.push('an inline mono font is in the page');
if (/<script/i.test(html)) problems.push('the deck has a script');
console.log(names.join('\n'));
if (problems.length) { console.log(problems.map((p) => `PROBLEM: ${p}`).join('\n')); process.exit(1); }
EOF

# blank <file> <key>: empty one top-level list in a fact file (everything up to the next top-level key).
cat >"$TMP/blank.mjs" <<'EOF'
import fs from 'node:fs';
const [file, key] = process.argv.slice(2);
const lines = fs.readFileSync(file, 'utf8').split('\n');
const at = lines.findIndex((l) => l.startsWith(`${key}:`));
if (at < 0) { console.error(`no ${key}: in ${file}`); process.exit(2); }
let end = at + 1;
while (end < lines.length && (lines[end] === '' || /^[ #]/.test(lines[end]))) end++;
lines.splice(at, end - at, `${key}: []`);
fs.writeFileSync(file, lines.join('\n'));
EOF
blank() { node "$TMP/blank.mjs" "$@"; }

# A made-up product with every kind of data, so every sheet is drawn.
full() {
  local d="$1"
  mkdir -p "$d/docs/blueprint/rows"
  cat >"$d/docs/blueprint/decided.yaml" <<'EOF'
goal: "Help a field researcher keep tidy notes offline."
for_whom: "Researchers who work without a signal."
objectives:
  - id: O1
    name: Sync
    promise: "Notes reach the server within a day of signal."
    target: "99%"
    measured_by: "sync log"
not_doing:
  - what: "A web editor"
    why: "the phone is where notes are taken"
    revisit_if: "users ask for it twice"
rules:
  - id: RU1
    name: Offline first
    text: "Every feature works with no signal."
capabilities_adopted: []
EOF
  cat >"$d/docs/blueprint/exit-tests.yaml" <<'EOF'
exit_tests:
  - milestone: B1
    test: tests/exit/b1.sh
    passes_when: "a note taken offline reaches the server"
EOF
  cat >"$d/docs/blueprint/blueprint.yaml" <<'EOF'
product: Tidepool
as_of: "2031-03-10"
summary:
  risk: "Sync conflicts lose a note."
  read: "Capture works; sync is next."
  waiting: "the project's status page"
chapters:
  - name: Product
    path: docs/product-spec.md
milestones:
  - id: B1
    name: "Offline sync"
    estimate: "2031-04-01"
    condition: "the sync service is up"
    slips: []
steps:
  - n: "1"
    name: Capture a note
    owner: M1
    supports: []
  - n: "2"
    name: Sync it
    owner: M2
    supports: [M1]
modules:
  - id: M1
    name: Capture
    plane: Phone
    role: "Takes notes offline"
    parts:
      - name: Editor
        light: green
        line: "works offline"
    stage:
      usable_on:
      green_on:
      reads_from: []
      done_test: "yes"
  - id: M2
    name: Sync
    plane: Server
    role: "Moves notes to the server"
    parts:
      - name: Conflict merge
        light: red
        line: "loses a note on conflict"
    stage:
      usable_on:
      green_on:
      reads_from: [M1]
      done_test: "no"
capabilities:
  - id: C1
    name: "Offline capture"
    module: M1
    maturity: proposed
    row: R-M1-1
  - id: C2
    name: "Conflict-free sync"
    module: M2
    maturity: proposed
    row: R-M2-1
competitors:
  - id: K1
    name: "Paper Notes"
    group: "Note apps"
    one_liner: "A general notes app"
    last_checked: "2031-03-01"
    recheck_by: "2031-06-01"
    does: [C1]
    partly: []
  - id: K2
    name: "Field Kit"
    group: "Field tools"
    one_liner: "A data-collection kit"
    last_checked: "2031-03-01"
    recheck_by: "2031-06-01"
    does: []
    partly: [C2]
research:
  - date: "2031-02-01"
    finding: "Most conflicts come from two phones editing one note"
    informs: M2
    path: docs/research/conflicts.md
handwritten: []
EOF
  cat >"$d/docs/blueprint/rows/R-M1-1.yaml" <<'EOF'
id: R-M1-1
what: "Capture notes offline"
module: M1
milestone: B1
capability: C1
owner: "lead"
date: "2031-02-20"
trigger:
done_when: "a note saves with no signal"
value: "5"
size: "S"
status: done
receipts: []
EOF
  cat >"$d/docs/blueprint/rows/R-M2-1.yaml" <<'EOF'
id: R-M2-1
what: "Merge conflicting edits <script>alert(1)</script>"
module: M2
milestone: B1
capability: C2
owner: "lead"
date: "2031-03-01"
trigger:
done_when: "two edits to one note both survive"
value: "4"
size: "M"
status: building
receipts: []
EOF
  cat >"$d/docs/blueprint/rows/R-M2-2.yaml" <<'EOF'
id: R-M2-2
what: "Show sync status"
module: M2
milestone: B1
owner: "lead"
date:
trigger: "after conflict merge"
done_when: "the phone shows when it last synced"
status: planned
receipts: []
EOF
  cat >"$d/docs/blueprint/rows/R-M2-3.yaml" <<'EOF'
id: R-M2-3
what: "Retry a failed sync"
module: M2
milestone: B1
owner: "lead"
date:
trigger: "after conflict merge"
done_when: "a failed sync retries by itself"
after: [R-M2-1]
status: building
receipts: []
EOF
  cat >"$d/docs/blueprint/rows/R-M1-0.yaml" <<'EOF'
id: R-M1-0
what: "Pick the editor"
module: M1
milestone: B1
owner: "lead"
date: "2031-01-05"
trigger:
done_when: "an editor is chosen"
status: done
receipts: []
EOF
  cat >"$d/docs/blueprint/scoping.yaml" <<'EOF'
ask: "A notes app that never loses a note taken offline."
journey:
  - n: "1"
    name: Take a note
    you_do: "Type or dictate"
    leaves: "A note on the phone"
    stops_if: "Storage is full"
  - n: "2"
    name: Get signal
    you_do: "Nothing"
    leaves: "A synced note"
    stops_if: "Two edits conflict"
build_from:
  - name: "An open notes editor"
    takes: "The editor and its file format"
    license: MIT
    lacks: "Sync"
fixes:
  - what: "Keep both sides of a conflict"
    kind: fix
    why: "the editor keeps only the last"
  - what: "A sync status line"
    kind: add
mistakes:
  - what: "Last write wins silently"
    source: "two editors reviewed"
    harm: "A note is lost"
    guard: "A two-phone conflict test"
structure:
  - id: P1
    name: Phone store
    line: "Notes on the phone"
    feeds: [P2]
  - id: P2
    name: Sync queue
    line: "Waits for signal"
    feeds: [P3]
  - id: P3
    name: Server
    line: "The copy of record"
    feeds: []
questions:
  - id: Q1
    question: "Keep both versions of a conflict?"
    pick: "Yes"
    why: "losing a note is the worst outcome"
EOF
}

FULL_SHEETS="Cover
Where we are
What's next
Waiting on you
Journey
Build from
Fixes and additions
Mistakes to avoid
Structure
Questions for you
The loop
Modules map
Roadmap by module
Objectives and rules
Not doing
Competitors
Gap matrix
Research and sources
Exit tests"

render() { node "$DECK" "$1" --out "$2" >/dev/null; }
sheets_of() { node "$TMP/check.mjs" "$1"; }

echo "render-deck.mjs: every sheet is drawn when its data exists"
full "$TMP/full"
expect "renders the full made-up product" 0 "19 sheets" -- node "$DECK" "$TMP/full" --out "$TMP/full.html"
set +e; got="$(sheets_of "$TMP/full.html" 2>&1)"; code=$?; set -e
if [[ "$code" == 0 && "$got" == "$FULL_SHEETS" ]]; then ok "all 19 sheets, in order, numbered 1 to 19 with no gap, mono only in the header row and title block"
else bad "full deck's sheets or checks" "$got"; fi
expect "the default output path is docs/blueprint/BLUEPRINT-deck.html" 0 "BLUEPRINT-deck.html" -- node "$DECK" "$TMP/full"
if cmp -s "$TMP/full.html" "$TMP/full/docs/blueprint/BLUEPRINT-deck.html"; then ok "same input, byte-identical output (two runs, two paths)"
else bad "two runs on the same input differ"; fi
(cd "$TMP" && node "$DECK" full --out "$TMP/full-cwd.html" >/dev/null)
if cmp -s "$TMP/full.html" "$TMP/full-cwd.html"; then ok "byte-identical when run from another folder"; else bad "output depends on the folder it runs from"; fi
if grep -q '&lt;script&gt;alert(1)&lt;/script&gt;' "$TMP/full.html" && ! grep -q '<script>alert' "$TMP/full.html"; then ok "data is escaped: a <script> in a row stays text"
else bad "a <script> in a row's text was not escaped"; fi
if grep -q '<mark>late</mark>' "$TMP/full.html"; then ok "a building row past its date is marked late"; else bad "the late row is not marked"; fi
if grep -q '<span class="big">1</span><span class="small">needs your go' "$TMP/full.html"; then ok "where we are counts the one planned row as needing your go"; else bad "the needs-your-go count is wrong"; fi
if grep -q 'Held, not ready yet.*Retry a failed sync.*after R-M2-1' "$TMP/full.html"; then ok "a building row waiting on an unfinished row is held, with what it waits on"; else bad "the held row is not shown"; fi
if grep -q 'Show sync status</b></td><td>M2 · Sync</td><td>needs your go to start' "$TMP/full.html"; then ok "waiting on you lists the planned row and asks for your go"; else bad "the planned row is not under waiting on you"; fi
if grep -q '1 older row, closed more than 30 days' "$TMP/full.html" && ! grep -q 'Pick the editor' "$TMP/full.html"; then ok "a row closed long ago folds into its module's older-rows line"; else bad "the older row is not folded"; fi
if grep -q '<svg' "$TMP/full.html" && [[ "$(grep -o '<svg' "$TMP/full.html" | wc -l | tr -d ' ')" == 3 ]]; then ok "the journey, structure and loop are SVG diagrams"
else bad "expected 3 SVG diagrams (journey, structure, loop)"; fi

echo "render-deck.mjs: a sheet with no data is left out"
# Each case copies the full product, removes one kind of data, and lists the sheets that must disappear.
without() {
  local name="$1" gone="$2" edit="$3"
  local d="$TMP/case-$RANDOM$RANDOM"
  cp -R "$TMP/full" "$d"
  (cd "$d/docs/blueprint" && eval "$edit")
  local out
  set +e; render "$d" "$d.html"; out="$(sheets_of "$d.html" 2>&1)"; local code=$?; set -e
  local expect_list
  expect_list="$(grep -vxF -f <(printf '%s\n' "$gone") <<<"$FULL_SHEETS")"
  if [[ "$code" == 0 && "$out" == "$expect_list" ]]; then ok "$name"
  else bad "$name" "$out"; fi
}
without "no scoping.yaml: no scoping sheets" $'Journey\nBuild from\nFixes and additions\nMistakes to avoid\nStructure\nQuestions for you' 'rm scoping.yaml'
without "scoping ask still the placeholder: no scoping sheets" $'Journey\nBuild from\nFixes and additions\nMistakes to avoid\nStructure\nQuestions for you' "sed -i.bak 's/^ask: .*/ask: \"<the ask in one line>\"/' scoping.yaml && rm scoping.yaml.bak"
without "the template's own scoping.yaml draws nothing" $'Journey\nBuild from\nFixes and additions\nMistakes to avoid\nStructure\nQuestions for you' "cp '$BOB/templates/blueprint-roadmap/scoping.yaml' scoping.yaml"
without "an empty scoping list leaves out only its sheet" 'Mistakes to avoid' 'blank scoping.yaml mistakes'
without "no rows: no status, next or roadmap sheets" $'Where we are\nWhat\x27s next\nRoadmap by module' 'rm rows/*.yaml'
without "no waiting line and nothing needing a go: no waiting sheet" 'Waiting on you' "sed -i.bak '/^  waiting:/d' blueprint.yaml && rm blueprint.yaml.bak && sed -i.bak 's/^status: planned/status: building/' rows/R-M2-2.yaml && rm rows/R-M2-2.yaml.bak"
without "no competitors: no landscape sheets" $'Competitors\nGap matrix' 'blank blueprint.yaml competitors'
without "competitors with no coverage stated: no gap matrix" 'Gap matrix' "sed -i.bak -e 's/does: \\[C1\\]/does: []/' -e 's/partly: \\[C2\\]/partly: []/' blueprint.yaml && rm blueprint.yaml.bak"
without "no research: no research sheet" 'Research and sources' 'blank blueprint.yaml research'
without "no exit tests: no exit-test sheet" 'Exit tests' "printf 'exit_tests: []\\n' > exit-tests.yaml"
without "no steps: no loop sheet" 'The loop' 'blank blueprint.yaml steps'
without "no rules and no objectives: no objectives sheet" 'Objectives and rules' 'blank decided.yaml objectives && blank decided.yaml rules'
without "nothing ruled out: no not-doing sheet" 'Not doing' 'blank decided.yaml not_doing'

echo "the checker itself catches what it is for"
sed 's|</style>|.lab{font-family:"JetBrains Mono",monospace}</style>|' "$TMP/full.html" >"$TMP/planted-mono.html"
expect "a planted mono font in the main text fails" 1 "mono font in main text: \.lab" -- node "$TMP/check.mjs" "$TMP/planted-mono.html"
sed 's|<span>P\. 03</span>|<span>P. 04</span>|' "$TMP/full.html" >"$TMP/planted-gap.html"
expect "a planted numbering gap fails" 1 "P\. numbers are not 1\.\." -- node "$TMP/check.mjs" "$TMP/planted-gap.html"
sed 's|<b>Capture notes offline</b>|<code>Capture notes offline</code>|' "$TMP/full.html" >"$TMP/planted-code.html"
expect "a planted <code> tag fails" 1 "tag browsers draw in mono" -- node "$TMP/check.mjs" "$TMP/planted-code.html"

echo "the schema check reads the optional scoping file"
# Scoping never blocks the roadmap tools: an item with a problem is warned about and left off the deck; only a
# malformed file (the wrong type at the top level, an unknown top-level field) fails.
cp -R "$TMP/full" "$TMP/badscope"
sed -i.bak 's/kind: add/kind: maybe/' "$TMP/badscope/docs/blueprint/scoping.yaml"
expect "a fix whose kind is not fix or add: a warning, not a failure" 0 'warning: .*fixes\[1\]: kind "maybe" is not fix or add; the deck leaves this item out' -- node "$HERE/schema-check.mjs" "$TMP/badscope"
render "$TMP/badscope" "$TMP/badscope.html"
if grep -q 'Keep both sides of a conflict' "$TMP/badscope.html" && ! grep -q 'A sync status line' "$TMP/badscope.html"; then ok "... and the deck leaves that item out, keeping the rest"
else bad "the deck drew the fix with a bad kind, or dropped the good one"; fi
cp -R "$TMP/full" "$TMP/nolicense"
sed -i.bak '/^    license: MIT$/d' "$TMP/nolicense/docs/blueprint/scoping.yaml"
expect "a written source with no license: a warning, not a failure" 0 'warning: .*build_from\[0\]: missing "license"; the deck leaves this item out' -- node "$HERE/schema-check.mjs" "$TMP/nolicense"
expect "... the page builder still runs (so tick and add-row do)" 0 "render-blueprint: wrote" -- node "$HERE/render-blueprint.mjs" "$TMP/nolicense" --out "$TMP/nolicense-pages"
set +e; got="$(sheets_of "$TMP/nolicense/docs/blueprint/BLUEPRINT-deck.html" 2>&1)"; set -e
if [[ "$got" == "$(grep -vxF 'Build from' <<<"$FULL_SHEETS")" ]]; then ok "... and its only source is left out, so the build-from sheet goes"; else bad "the deck drew a source with a missing license" "$got"; fi
expect "add-row works with that half-filled scoping.yaml" 0 "" -- node "$BOB/orchestrate/native/review/add-row-native.mjs" "$TMP/nolicense" --title "Export notes" --done-when "a note exports" --module M1 --now 2031-03-10T09:00:00Z
expect "... and the new row is on both pages" 0 "Export notes" -- grep -h "Export notes" "$TMP/nolicense/docs/blueprint/BLUEPRINT.md" "$TMP/nolicense/docs/blueprint/BLUEPRINT-deck.html"
cp -R "$TMP/full" "$TMP/listscope"
sed -i.bak 's/^journey:$/journey: "one line, not a list"/; /^  - n: /,/^build_from:/{/^build_from:/!d;}' "$TMP/listscope/docs/blueprint/scoping.yaml"
expect "a scoping list that is not a list fails" 1 '"journey" must be a list' -- node "$HERE/schema-check.mjs" "$TMP/listscope"
expect "the deck refuses data that fails the schema check" 2 "fail schema-check" -- node "$DECK" "$TMP/listscope" --out "$TMP/listscope.html"
cp -R "$TMP/full" "$TMP/oddscope"
printf 'extra: "x"\n' >>"$TMP/oddscope/docs/blueprint/scoping.yaml"
expect "an unknown field in scoping.yaml fails" 1 'unknown field "extra"' -- node "$HERE/schema-check.mjs" "$TMP/oddscope"
expect "the full made-up product passes the schema check" 0 "every fact file has its shape" -- node "$HERE/schema-check.mjs" "$TMP/full"

cp -R "$TMP/full" "$TMP/badcover"
sed -i.bak 's/does: \[C1\]/does: [C9]/' "$TMP/badcover/docs/blueprint/blueprint.yaml"
expect "a competitor's does naming no capability fails" 1 '"does" names "C9", which is not a capability ID' -- node "$HERE/schema-check.mjs" "$TMP/badcover"
cp -R "$TMP/full" "$TMP/scalarcover"
sed -i.bak 's/partly: \[C2\]/partly: C2/' "$TMP/scalarcover/docs/blueprint/blueprint.yaml"
expect "a competitor's partly that is not a list fails" 1 '"partly" must be a list of capability IDs' -- node "$HERE/schema-check.mjs" "$TMP/scalarcover"
cp -R "$TMP/full" "$TMP/placekind"
sed -i.bak 's/kind: add/kind: "<fix or add>"/' "$TMP/placekind/docs/blueprint/scoping.yaml"
expect "a written fix whose kind is still the placeholder: a warning" 0 'warning: .*kind "<fix or add>" is not fix or add' -- node "$HERE/schema-check.mjs" "$TMP/placekind"
# The natural order: the ask filled in first, a fix still the template's placeholders. It is skipped, not failed.
cp -R "$TMP/full" "$TMP/halfscope"
# (awk, not sed: a newline in sed's replacement text is GNU-only.)
awk '{ print } /^fixes:$/ { print "  - what: \"<what we fix or add>\""; print "    kind: \"<fix or add>\""; print "    why: \"<why>\"" }' \
  "$TMP/full/docs/blueprint/scoping.yaml" >"$TMP/halfscope/docs/blueprint/scoping.yaml"
expect "the placeholder fix is in the file" 0 'kind: "<fix or add>"' -- cat "$TMP/halfscope/docs/blueprint/scoping.yaml"
expect "a fix still all placeholders is skipped: the schema check passes" 0 "every fact file has its shape" -- node "$HERE/schema-check.mjs" "$TMP/halfscope"
render "$TMP/halfscope" "$TMP/halfscope.html"
if [[ "$(sheets_of "$TMP/halfscope.html" 2>&1)" == "$FULL_SHEETS" ]] && ! grep -q 'what we fix or add' "$TMP/halfscope.html"; then ok "... and the deck skips it too: same sheets, no placeholder text"
else bad "a placeholder fix was not skipped by the deck" "$(sheets_of "$TMP/halfscope.html" 2>&1; grep -o 'what we fix or add' "$TMP/halfscope.html")"; fi

echo "the structure diagram places loops and long chains"
# layout <deck>: the structure diagram's boxes → "columns=N rows=N dashed=N overlaps=N" (rows = distinct box tops).
cat >"$TMP/layout.mjs" <<'EOF'
import fs from 'node:fs';
const html = fs.readFileSync(process.argv[2], 'utf8');
const svg = (html.match(/<svg[^>]*aria-label="The main parts and what each feeds"[\s\S]*?<\/svg>/) || [''])[0];
const boxes = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map((m) => m.slice(1, 5).map(Number));
let overlaps = 0;
for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
  const [ax, ay, aw, ah] = boxes[i], [bx, by, bw, bh] = boxes[j];
  if (ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah) overlaps++;
}
const n = (xs) => new Set(xs).size;
// Every y a line or path reaches must lie inside the viewBox, or the browser clips it away.
const H = Number((svg.match(/viewBox="0 0 [\d.]+ ([\d.]+)"/) || [])[1]);
const ys = [];
for (const m of svg.matchAll(/<line [^>]*y1="([\d.-]+)"[^>]*y2="([\d.-]+)"/g)) ys.push(Number(m[1]), Number(m[2]));
for (const m of svg.matchAll(/<path d="M[\d.-]+ ([\d.-]+)((?: [VH][\d.-]+)*)"/g)) {
  ys.push(Number(m[1]));
  for (const v of m[2].matchAll(/V([\d.-]+)/g)) ys.push(Number(v[1]));
}
const outside = ys.filter((y) => !(y >= 0 && y <= H)).length;
console.log(`boxes=${boxes.length} columns=${n(boxes.map((b) => b[0]))} rows=${n(boxes.map((b) => b[1]))} dashed=${(svg.match(/stroke-dasharray/g) || []).length} overlaps=${overlaps} outside=${outside}`);
EOF
# structure <dir> <file>: replace the fixture's structure list with the parts in <file>.
structure() {
  node "$TMP/blank.mjs" "$1/docs/blueprint/scoping.yaml" structure
  sed -i.bak '/^structure: \[\]$/d' "$1/docs/blueprint/scoping.yaml"
  cat "$2" >>"$1/docs/blueprint/scoping.yaml"
}
cp -R "$TMP/full" "$TMP/loop3"
printf 'structure:\n  - id: P1\n    name: "Take"\n    feeds: [P2]\n  - id: P2\n    name: "Keep"\n    feeds: [P3]\n  - id: P3\n    name: "Send"\n    feeds: [P1]\n' >"$TMP/loop3.structure"
structure "$TMP/loop3" "$TMP/loop3.structure"
render "$TMP/loop3" "$TMP/loop3.html"
expect "a 3-part loop P1 to P2 to P3 to P1: three columns, one row, one dashed edge inside the drawing, no overlap" 0 "^boxes=3 columns=3 rows=1 dashed=1 overlaps=0 outside=0$" -- node "$TMP/layout.mjs" "$TMP/loop3.html"
cp -R "$TMP/full" "$TMP/loopall"
printf 'structure:\n  - id: P1\n    name: "Take"\n    feeds: [P2]\n  - id: P2\n    name: "Keep"\n    feeds: [P1, P3]\n  - id: P3\n    name: "Send"\n    feeds: [P2]\n' >"$TMP/loopall.structure"
structure "$TMP/loopall" "$TMP/loopall.structure"
render "$TMP/loopall" "$TMP/loopall.html"
expect "every part fed (the walk starts at the first part): still three columns, two dashed edges inside the drawing" 0 "^boxes=3 columns=3 rows=1 dashed=2 overlaps=0 outside=0$" -- node "$TMP/layout.mjs" "$TMP/loopall.html"
cp -R "$TMP/full" "$TMP/longchain"
{
  echo 'structure:'
  for i in $(seq 1 14); do printf '  - id: P%s\n    name: "Part number %s"\n    line: "Step %s"\n    feeds: [P%s]\n' "$i" "$i" "$i" "$((i + 1))"; done
  printf '  - id: P15\n    name: "Last part"\n    line: "Then back"\n    feeds: [P1]\n'
} >"$TMP/longchain.structure"
structure "$TMP/longchain" "$TMP/longchain.structure"
render "$TMP/longchain" "$TMP/longchain.html"
expect "a 15-part looping chain spreads over 5 columns and 3 bands, one dashed edge inside the drawing, no overlap" 0 "^boxes=15 columns=5 rows=3 dashed=1 overlaps=0 outside=0$" -- node "$TMP/layout.mjs" "$TMP/longchain.html"
narrowest="$(grep -o '<rect x="[^"]*" y="[^"]*" width="[^"]*"' "$TMP/longchain.html" | sed 's/.*width="//; s/"//' | sort -n | head -1)"
if [[ -n "$narrowest" ]] && awk -v w="$narrowest" 'BEGIN { exit !(w >= 150) }' && [[ "$(sheets_of "$TMP/longchain.html" 2>&1)" == "$FULL_SHEETS" ]]; then ok "a 15-part chain with a loop back keeps boxes at least 150 wide (narrowest $narrowest)"
else bad "the structure diagram broke on a long chain" "narrowest box: ${narrowest:-none}"; fi

echo "a fresh project's deck draws no template text"
mkdir -p "$TMP/fresh/docs"
cp -R "$BOB/templates/blueprint-roadmap" "$TMP/fresh/docs/blueprint"
sed -i.bak 's/^product: .*/product: "Fresh"/' "$TMP/fresh/docs/blueprint/blueprint.yaml"
expect "the copied template passes the schema check" 0 "every fact file has its shape" -- node "$HERE/schema-check.mjs" "$TMP/fresh"
render "$TMP/fresh" "$TMP/fresh.html"
set +e; got="$(sheets_of "$TMP/fresh.html" 2>&1)"; code=$?; set -e
if [[ "$code" == 0 && "$got" == "Cover" ]]; then ok "the copied template draws the cover only"; else bad "the copied template drew more than the cover" "$got"; fi
if ! grep -q '&lt;' "$TMP/fresh.html"; then ok "no placeholder text in angle brackets on any sheet"; else bad "placeholder text reached the deck" "$(grep -o '&lt;[^&]*&gt;' "$TMP/fresh.html" | head -5)"; fi
if grep -q 'Sync it</b></td><td>M2 · Sync</td><td>M1 · Capture' "$TMP/full.html" && grep -q '<b>Sync queue</b></td><td>Waits for signal</td><td>P3' "$TMP/full.html"; then ok "the loop and structure diagrams come with a table of their steps and parts"
else bad "a diagram's table is missing"; fi

echo "one builder: render-blueprint.mjs writes the deck too"
cp -R "$TMP/full" "$TMP/onebuild"
rm "$TMP/onebuild/docs/blueprint/BLUEPRINT-deck.html"
expect "the page builder names the deck it wrote" 0 "BLUEPRINT-deck.html \(19 sheets\)" -- node "$HERE/render-blueprint.mjs" "$TMP/onebuild" --out "$TMP/onebuild-pages"
if cmp -s "$TMP/full.html" "$TMP/onebuild/docs/blueprint/BLUEPRINT-deck.html"; then ok "... byte-identical to the deck render-deck.mjs draws"
else bad "the page builder's deck differs from render-deck.mjs's"; fi

echo "deck-check.mjs: the saved deck matches its fact files (warns, never blocks)"
# Without GITHUB_ACTIONS, so the planted stale decks print no warning notes on the CI run itself.
DCN=(env -u GITHUB_ACTIONS node "$HERE/deck-check.mjs")
expect "a fresh deck is in step" 0 "matches the fact files" -- "${DCN[@]}" "$TMP/onebuild"
cp -R "$TMP/onebuild" "$TMP/dc-facts"
printf '# a hand edit\n' >>"$TMP/dc-facts/docs/blueprint/decided.yaml"
expect "a fact file changed without a rebuild: warns, exit 0" 0 "warning \(does not block\).*fact files in docs/blueprint/ changed" -- "${DCN[@]}" "$TMP/dc-facts"
expect "... and fails with --strict" 1 "STALE" -- "${DCN[@]}" "$TMP/dc-facts" --strict
cp -R "$TMP/onebuild" "$TMP/dc-row"
printf '# a hand edit\n' >>"$TMP/dc-row/docs/blueprint/rows/R-M2-2.yaml"
expect "a row changed without a rebuild: warns" 0 "fact files in docs/blueprint/ changed" -- "${DCN[@]}" "$TMP/dc-row"
cp -R "$TMP/onebuild" "$TMP/dc-hand"
sed -i.bak 's|<title>|<title>Edited |' "$TMP/dc-hand/docs/blueprint/BLUEPRINT-deck.html"
expect "the deck edited by hand: warns" 0 "was edited by hand" -- "${DCN[@]}" "$TMP/dc-hand"
cp -R "$TMP/onebuild" "$TMP/dc-old"
sed -i.bak '/<meta name="bob-deck"/d' "$TMP/dc-old/docs/blueprint/BLUEPRINT-deck.html"
expect "a deck with no fingerprint (an older Bob drew it): warns" 0 "has no fingerprint" -- "${DCN[@]}" "$TMP/dc-old"
cp -R "$TMP/onebuild" "$TMP/dc-crlf"
for f in "$TMP"/dc-crlf/docs/blueprint/*.yaml "$TMP"/dc-crlf/docs/blueprint/rows/*.yaml; do awk '{ printf "%s\r\n", $0 }' "$f" >"$f.crlf" && mv "$f.crlf" "$f"; done
expect "a checkout with CRLF line endings is still in step" 0 "matches the fact files" -- "${DCN[@]}" "$TMP/dc-crlf"
expect "no deck yet: skipped, saying so" 0 "no docs/blueprint/BLUEPRINT-deck.html yet.*skipped" -- "${DCN[@]}" "$TMP/fresh"
expect "no docs/blueprint/: skipped, saying so" 0 "no docs/blueprint/.*skipped" -- "${DCN[@]}" "$TMP"
expect "Bob's own saved deck is in step with Bob's fact files" 0 "matches the fact files" -- "${DCN[@]}" "$BOB"

echo "Bob's own deck (Rule 33)"
expect "Bob's Blueprint renders as a deck" 0 "sheets" -- node "$DECK" "$BOB" --out "$TMP/bob.html"
expect "Bob's deck passes the deck checks" 0 "" -- node "$TMP/check.mjs" "$TMP/bob.html"
if cmp -s "$TMP/bob.html" "$BOB/docs/blueprint/BLUEPRINT-deck.html"; then ok "docs/blueprint/BLUEPRINT-deck.html is current: rebuilt, it is byte-identical"
else bad "docs/blueprint/BLUEPRINT-deck.html is stale or hand-edited: run node scripts/blueprint/render-blueprint.mjs ."; fi

echo
echo "selftest-deck: $PASS passed, $FAIL failed"
[[ "$FAIL" == 0 ]]
