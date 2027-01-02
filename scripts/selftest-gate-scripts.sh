#!/usr/bin/env bash
# selftest-gate-scripts.sh — regression tests for Bob's mechanical checkers:
#   D-016: prove-test-fails.mjs · check-bar.mjs · lane-check.mjs
#   D-017: hooks/block-no-verify.js · hooks/config-protection.js · coverage-check.py ·
#          spec-audit.py's leftover-placeholder check · templates/run-claim.mjs
#   D-018: hooks/merge-guard.mjs (its own node:test suite, incl. a bob-init scaffold + mutation proof) ·
#          doc-pointers-check.mjs · audit-ledger-check.mjs · templates/loop-check.mjs
#   D-019: bob-upgrade.mjs (/bob UPGRADE, on fixture projects scaffolded from an older Bob) · hooks/warn-only.mjs
#   D-020: bob-upgrade.mjs (own-version detection, green-gate test command, damaged list, pointer target) ·
#          doc-pointers-check.mjs short paths · config-protection.js's required-checks advice · commit-sweep.sh
#   D-036: templates/wired.test.mjs (Phase Gate 17)
#   R-3-16, R-3-17: skill-size/test-skill-size.sh · skill-review-check.mjs (skill size and review)
#   R-3-25: find-polluter.sh (which test leaves a file behind)
#   L1089: coherence-check.sh grep -q race + class guard · spec-audit.py joined headings · method-file pointers
#   D-043: the Blueprint in every project — bob-init, /bob UPGRADE (adds it, never overwrites it), lib/install-blueprint.mjs
#   D-045: decision-entry-check.mjs (a rule change carries a decision; on Bob's own pull request in CI too)
#   D-048: test-summary.mjs (its node:test suite) and its /bob UPGRADE piece
#   R-SK-3: any-ai-check.mjs (its node:test suite: Claude and Codex start in a Bob project with Bob loaded)
#
# Rule 28's discipline applied to Bob's own checkers: each check is run against the defect it
# was written for (must catch it) AND against a clean case (must pass it). Everything happens in
# throw-away git repos under a temp folder; nothing in the Bob repo or your projects is touched.
#
# Usage:  bash scripts/selftest-gate-scripts.sh      (exit 0 = all pass)
# Needs:  bash, git, node >= 18, python3.

# The test fixtures below write literal backticks (Markdown code spans) on purpose.
# shellcheck disable=SC2016
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/bob-selftest.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
# Setup and UPGRADE also look for an original Blueprint in the shared notes folder (D-059): point that at an empty
# folder, so a real one on this computer never changes a result.
export BOB_NOTES_DIR="$TMP/no-shared-notes"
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
    # Prefixing every line of a multi-line string reads more clearly with sed.
    # shellcheck disable=SC2001
    sed 's/^/        | /' <<<"$out"
    FAIL=$((FAIL + 1))
  fi
}

newrepo() {
  local dir="$1"; mkdir -p "$dir"
  git -C "$dir" init -q -b main
  git -C "$dir" config user.email selftest@example.com
  git -C "$dir" config user.name selftest
  git -C "$dir" config commit.gpgsign false
  git -C "$dir" config core.hooksPath /dev/null   # don't run the machine's global hooks in scratch repos
}

# ── 1. prove-test-fails.mjs ──────────────────────────────────────────────────
echo "prove-test-fails.mjs"
R="$TMP/prove"; newrepo "$R"
# A tiny module whose fix (lines 2-4) clamps a negative quantity to zero.
cat > "$R/qty.mjs" <<'EOF'
export function qty(n) {
  if (n < 0) {
    return 0;
  }
  return n;
}
EOF
cat > "$R/good.test.mjs" <<'EOF'
import { qty } from './qty.mjs';
if (qty(-5) !== 0) { console.error('qty(-5) should be 0'); process.exit(1); }
EOF
cat > "$R/weak.test.mjs" <<'EOF'
import { qty } from './qty.mjs';
if (qty(3) !== 3) process.exit(1);   // never exercises the fix
EOF
git -C "$R" add -A && git -C "$R" commit -qm "fix: clamp negative qty"
SHA="$(git -C "$R" rev-parse HEAD)"
P="$HERE/prove-test-fails.mjs"

expect "a real test of the fix is PROVEN" 0 "verdict: +PROVEN" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "node good.test.mjs" --fix qty.mjs:2-4
expect "receipt carries the full commit hash" 0 "commit: +$SHA" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "node good.test.mjs" --fix qty.mjs:2-4
expect "a test that ignores the fix is NOT PROVEN" 1 "stays green with the fix removed" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "node weak.test.mjs" --fix qty.mjs:2-4
expect "a test that fails even with the fix is NOT PROVEN" 1 "fails even with the fix in place" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "exit 1" --fix qty.mjs:2-4
expect "no test command -> refused (closes pullboard's no-test gap)" 2 "every fix item must name the test" -- \
  node "$P" --repo "$R" --commit "$SHA" --fix qty.mjs:2-4
expect "test command not found -> cannot run (not a fake FAIL)" 2 "could not start" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "no-such-command-xyz" --fix qty.mjs:2-4
expect "line range past end of file -> refused" 2 "no lines 2-99" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "node good.test.mjs" --fix qty.mjs:2-99
expect "path escaping the repo -> refused" 2 "inside the repo" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "true" --fix ../x.mjs:1-1
expect "builder's own session -> refused" 2 "builder's session" -- \
  env CLAUDE_SESSION_ID=abc node "$P" --repo "$R" --commit "$SHA" --test "true" --fix qty.mjs:2-4 --builder-session abc
# Works at the named commit, not the working tree: break the fix in a later uncommitted edit.
printf 'export function qty(n) { return n; }\n' > "$R/qty.mjs"
expect "runs at the exact commit, ignoring uncommitted edits" 0 "verdict: +PROVEN" -- \
  node "$P" --repo "$R" --commit "$SHA" --test "node good.test.mjs" --fix qty.mjs:2-4
git -C "$R" checkout -q -- qty.mjs
expect "scratch copies are cleaned up" 0 "" -- \
  bash -c "[ \"\$(git -C '$R' worktree list | wc -l | tr -d ' ')\" = 1 ]"

# ── 2. check-bar.mjs ─────────────────────────────────────────────────────────
echo "check-bar.mjs"
B="$HERE/check-bar.mjs"; RP="$TMP/report.md"
cat > "$RP" <<'EOF'
## Phase 1 Report
### [A] Acceptance Bar
<!-- bar:start -->
- orders import end-to-end
- totals reconcile to the source file
<!-- bar:end -->
bar-sha256: UNSET

### [A] Built
- notes that mention "bar changed because" elsewhere must not count as a change record
EOF
expect "unstamped bar -> refused at the gate" 1 "never stamped" -- node "$B" "$RP"
expect "stamp at phase start" 0 "stamped" -- node "$B" --stamp "$RP"
expect "second stamp -> refused" 1 "already stamped" -- node "$B" --stamp "$RP"
expect "unchanged bar -> OK" 0 "OK .*unchanged since phase start" -- node "$B" "$RP"
# Whitespace-only edits are not a change.
sed -i.bak 's/^- orders import end-to-end$/- orders import end-to-end   /' "$RP" && rm -f "$RP.bak"
expect "trailing-space edit is not a change" 0 "OK" -- node "$B" "$RP"
# The defect it exists for: a done-criterion quietly weakened mid-phase.
sed -i.bak 's/totals reconcile to the source file/totals look about right/' "$RP" && rm -f "$RP.bak"
expect "silently moved bar -> REFUSED" 1 "REFUSED .*changed since" -- node "$B" "$RP"
expect "--change with no reason -> refused" 2 "needs a reason" -- node "$B" --change "" "$RP"
expect "--change records a dated explanation" 0 "bar changed because source file has rounding" -- \
  node "$B" --change "source file has rounding; exact match impossible" "$RP"
expect "explained change -> OK" 0 "OK .*1 explained change" -- node "$B" "$RP"
printf '%s\n' "- 2026-10-27 bar changed because  → bar-sha256: $(printf 'a%.0s' {1..64})" > "$TMP/line"
awk -v l="$(cat "$TMP/line")" '/^bar-sha256:/{print; print l; next}1' "$RP" > "$RP.new" && mv "$RP.new" "$RP"
expect "change line with no reason -> refused" 1 "REFUSED" -- node "$B" "$RP"

# ── 3. lane-check.mjs ────────────────────────────────────────────────────────
echo "lane-check.mjs"
L="$HERE/lane-check.mjs"; LR="$TMP/lanes"; newrepo "$LR"; mkdir -p "$LR/docs"
cat > "$LR/docs/lanes.md" <<'EOF'
# Lanes
| lane   | branch prefixes | owns                                         |
|--------|-----------------|----------------------------------------------|
| web    | web/, ui/       | apps/web/, packages/ui/                      |
| api    | api/            | services/api/, contracts/api.yaml            |
| data   | data/           | pipelines/**/*.sql, services/api/schema.sql  |
| shared | -               | docs/, README.md, *.lock                     |
EOF
run_lane() { (cd "$LR" && node "$L" "$@"); }
expect "in-lane files -> OK" 0 "OK" -- run_lane --branch web/login --files apps/web/a.tsx packages/ui/b.tsx docs/x.md
expect "out-of-lane file -> WARN, exit 0" 0 "services/api/x.ts \(api's\)" -- run_lane --branch web/login --files apps/web/a.tsx services/api/x.ts
expect "out-of-lane file -> ENFORCE, exit 1" 1 "Blocked" -- run_lane --enforce --branch web/login --files services/api/x.ts
expect "single-owner file beats folder owner" 1 "services/api/schema.sql \(data's\)" -- run_lane --enforce --branch api/v2 --files services/api/schema.sql
expect "glob owner matches nested path" 0 "OK" -- run_lane --enforce --branch data/x --files pipelines/daily/orders.sql
expect "shared paths open to every lane" 0 "OK" -- run_lane --enforce --branch api/v2 --files README.md package.lock docs/a/b.md
expect "unowned file is the coordinator's" 1 "scripts/x.sh \(coordinator's\)" -- run_lane --enforce --branch api/v2 --files scripts/x.sh
expect "branch with no lane prefix = coordinator" 0 "coordinator" -- run_lane --enforce --branch main --files services/api/x.ts
expect "longest branch prefix wins" 0 "OK" -- run_lane --enforce --branch ui/x --files packages/ui/a.ts
# Staged files (the pre-commit path), on a real branch.
git -C "$LR" checkout -q -b web/feature
mkdir -p "$LR/apps/web" "$LR/services/api"; echo a > "$LR/apps/web/a.ts"; echo b > "$LR/services/api/b.ts"
git -C "$LR" add apps services
expect "reads staged files + current branch" 1 "services/api/b.ts \(api's\)" -- run_lane --enforce
printf 'lane\tbranch prefixes\towns\nweb\tweb/\tapps/web/\n' > "$TMP/lanes.tsv"
expect "TSV register works" 1 "services/api/b.ts \(coordinator's\)" -- run_lane --enforce --register "$TMP/lanes.tsv"
expect "missing register in WARN mode -> note, exit 0" 0 "no lane register" -- run_lane --register "$TMP/none.md"
expect "missing register in ENFORCE mode -> exit 2" 2 "no lane register" -- run_lane --enforce --register "$TMP/none.md"

# ── 4. Guard hooks (D-017, from ECC) ─────────────────────────────────────────
# Cases from the 2026-10-27 bake-off (9 must block, 5 must pass) + Bob's core.hooksPath addition.
# ECC's own suites (819 + 16 tests) were also run against these exact files; see D-017.
echo "hooks/block-no-verify.js"
NV="$HERE/hooks/block-no-verify.js"
bash_hook() { node -e 'process.stdout.write(JSON.stringify({tool_name:"Bash",tool_input:{command:process.argv[1]}}))' "$1" | node "$NV" >/dev/null; }
while IFS='|' read -r want cmd; do
  [[ -z "$want" ]] && continue
  code=0; [[ "$want" == BLOCK ]] && code=2
  expect "$want: $cmd" "$code" "" -- bash_hook "$cmd"
done <<'CASES'
BLOCK|git commit --no-verify -m "wip"
BLOCK|git commit -n -m "wip"
BLOCK|git -c core.hooksPath=/dev/null commit -m "wip"
BLOCK|git push --no-verify
BLOCK|cd repo && git commit -am fix --no-verify
BLOCK|bash -c 'git commit --no-verify -m x'
BLOCK|git -C /tmp/x commit --no-verify -m x
BLOCK|GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m x
BLOCK|git config core.hooksPath /dev/null && git commit -m x
BLOCK|git config --global core.hooksPath /dev/null
BLOCK|git config --global --unset core.hooksPath
BLOCK|git config set core.hooksPath /tmp/x
BLOCK|bash -c 'git -C repo config core.HooksPath ""'
BLOCK|git config --local include.path ../other.cfg
BLOCK|HUSKY=0 git commit -m x
BLOCK|LEFTHOOK=0 git push
BLOCK|SKIP=gitleaks git commit -m x
BLOCK|export HUSKY=0; git commit -m x
ALLOW|HUSKY=0 npm install
ALLOW|git commit -m "docs: explain why we never use --no-verify"
ALLOW|git log --grep=no-verify
ALLOW|echo "--no-verify is banned"
ALLOW|git commit -m "normal commit"
ALLOW|git status
ALLOW|git config --get core.hooksPath
ALLOW|git config core.hooksPath
ALLOW|git config user.name "Sam Lee"
CASES
expect "block message reaches Claude on stderr" 2 "Git hooks must not be bypassed" -- bash_hook "git commit --no-verify -m x"

echo "hooks/config-protection.js"
CP="$HERE/hooks/config-protection.js"; CPD="$TMP/cp"; mkdir -p "$CPD"
echo '{}' > "$CPD/.eslintrc.json"; : > "$CPD/.eslintignore"; echo '{}' > "$CPD/tsconfig.json"
edit_hook() { node -e 'process.stdout.write(JSON.stringify({tool_name:"Edit",tool_input:{file_path:process.argv[1]}}))' "$1" | node "$CP" >/dev/null; }
expect "editing an existing lint config -> BLOCKED" 2 "BLOCKED: Modifying .eslintrc.json" -- edit_hook "$CPD/.eslintrc.json"
# A case variant is the SAME file on a case-insensitive disk (macOS default) and a NEW file on
# Linux, so the right answer depends on the disk: block the existing file, allow a new one.
if [ -e "$CPD/.ESLINTRC.JSON" ]; then
  expect "case variant of an existing config (case-insensitive disk) -> BLOCKED" 2 "BLOCKED" -- edit_hook "$CPD/.ESLINTRC.JSON"
else
  expect "case variant of an existing config (case-sensitive disk: a new file) -> allowed" 0 "" -- edit_hook "$CPD/.ESLINTRC.JSON"
fi
expect "editing an existing ignore list -> BLOCKED" 2 "BLOCKED" -- edit_hook "$CPD/.eslintignore"
expect "creating a lint config for the first time -> allowed" 0 "" -- edit_hook "$CPD/biome.json"
expect "ordinary source file -> allowed" 0 "" -- edit_hook "$CPD/src/app.ts"
expect "tsconfig.json is NOT covered (known gap, documented in 6b)" 0 "" -- edit_hook "$CPD/tsconfig.json"
mkdir -p "$CPD/.claude"; echo '{"required":[]}' > "$CPD/.claude/required-checks.json"
expect "the merge guard's list -> BLOCKED, with the right advice for that file (D-020)" 2 "owner's decision, not Claude's" -- edit_hook "$CPD/.claude/required-checks.json"
expect "... and it says how to reset it" 2 "cp ~/.claude/skills/bob/../templates/required-checks.json .claude/required-checks.json" -- edit_hook "$CPD/.claude/required-checks.json"
no_lint_advice() { ! grep -q "Fix the source code" <<<"$(edit_hook "$CPD/.claude/required-checks.json" 2>&1)"; }
expect "... and never tells Claude to fix the source code" 0 "" -- no_lint_advice

# ── 5. coverage-check.py (D-017) ─────────────────────────────────────────────
echo "coverage-check.py"
CC="$HERE/coverage-check.py"; CR="$TMP/cov"; mkdir -p "$CR"
cat > "$CR/good.json" <<'JSON'
{"units":[
 {"id":"U1","state":"covered","source":"observed","files":["api/orders.ts"],"checks":["owner check on GET /orders/:id"]},
 {"id":"U2","state":"deferred","reason":"budget ran out after wave 2"},
 {"id":"U3","state":"blocked","files":["infra/proxy.conf"],"checks":["header pass-through"],"missing_fact":"does the hosting proxy strip X-Forwarded-For?"},
 {"id":"U4","state":"out_of_scope","reason":"marketing site is a separate repo"}],
 "findings":[{"id":"F1","verdict":"needs_checking","missing_fact":"proxy header policy","safe_check":"owner reads the proxy setting"},
             {"id":"F2","verdict":"confirmed","severity":"Major"}],
 "statement":{"planned":4,"covered":1,"candidate":0,"blocked":1,"deferred":1,"out_of_scope":1}}
JSON
expect "a sound record -> OK" 0 "4 units, 0 problem" -- python3 "$CC" "$CR/good.json"
mut() { python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); exec(sys.argv[2]); json.dump(r,open(sys.argv[3],"w"))' "$CR/good.json" "$1" "$CR/$2.json"; }
mut 'r["units"][0]["files"]=[]' cov_noev
expect "covered with no files -> FAIL" 1 "'covered' needs both" -- python3 "$CC" "$CR/cov_noev.json"
mut 'del r["units"][0]["source"]' cov_nosrc
expect "covered with no source -> FAIL" 1 "needs source" -- python3 "$CC" "$CR/cov_nosrc.json"
mut 'r["units"][1]["reason"]=""' def_noreason
expect "deferred with no reason -> FAIL" 1 "'deferred' needs a reason" -- python3 "$CC" "$CR/def_noreason.json"
mut 'r["units"][1]["checks"]=["half-read the router"]' def_ev
expect "deferred hiding partial evidence -> FAIL" 1 "partial work belongs in 'blocked'" -- python3 "$CC" "$CR/def_ev.json"
mut 'r["units"][2]["missing_fact"]=""' blk
expect "blocked without the missing fact -> FAIL" 1 "must name the missing fact" -- python3 "$CC" "$CR/blk.json"
mut 'r["units"][1]["state"]="planned"; r["units"][1]["reason"]=""; r["statement"]["deferred"]=0' left
expect "unit left 'planned' at close -> FAIL" 1 "still 'planned' at close" -- python3 "$CC" "$CR/left.json"
expect "...but allowed mid-run with --draft" 0 "0 problem" -- python3 "$CC" "$CR/left.json" --draft
mut 'r["findings"][0]["severity"]="Minor"' nc_sev
expect "'needs checking' with a severity -> FAIL" 1 "must carry no severity" -- python3 "$CC" "$CR/nc_sev.json"
mut 'r["statement"]["covered"]=4' stmt
expect "statement counts that don't add up -> FAIL" 1 "covered = 4, the units say 1" -- python3 "$CC" "$CR/stmt.json"
mut 'del r["statement"]' nostmt
expect "no closing statement -> FAIL" 1 "no closing statement" -- python3 "$CC" "$CR/nostmt.json"
mut 'r["units"][1]["id"]="U1"' dup
expect "repeated unit id -> FAIL" 1 "id used twice" -- python3 "$CC" "$CR/dup.json"
expect "unreadable file -> exit 2" 2 "cannot read" -- python3 "$CC" "$CR/none.json"

# ── 6. spec-audit.py leftover-placeholder check (D-017) ──────────────────────
echo "spec-audit.py (check 8)"
SA="$HERE/spec-audit.py"; SP="$TMP/spec.md"
cat > "$SP" <<'SPEC'
# Spec
## Scope
- Orders import from the shop's CSV export.
- The retry budget is TBD pending benchmarks.
- Use `TODO` comments sparingly in code.
SPEC
expect "TBD inside a sentence + quoted TODO -> not flagged" 0 "ok  none" -- python3 "$SA" "$SP"
cat >> "$SP" <<'SPEC'
- TBD: who can see another user's orders
| Refunds | TODO |
- Max file size ???
```
TODO in a code block is fine
```
SPEC
expect "TBD opening a line -> flagged" 1 "spec.md:6: - TBD" -- python3 "$SA" "$SP"
expect "TODO opening a table cell -> flagged" 1 "spec.md:7:" -- python3 "$SA" "$SP"
expect "??? anywhere -> flagged" 1 "spec.md:8:" -- python3 "$SA" "$SP"
expect "fenced code is skipped (exactly 3 hits)" 1 "3 leftover placeholder" -- python3 "$SA" "$SP"

# ── 7. templates/run-claim.mjs (D-017, from ai-employees) ───────────────────
echo "run-claim.mjs"
RC="$HERE/../templates/run-claim.mjs"; mkdir -p "$TMP/rc"
expect "its own self-test (crash expiry, resume, simultaneous fire)" 0 "selftest PASS" -- node "$RC" --selftest
expect "first claim for a period -> go" 0 '"allowed":true' -- node "$RC" claim --job nightly --period 2026-10-27 --budget-minutes 5 --root "$TMP/rc"
expect "second claim, same period, while live -> stop (exit 3)" 3 "another claim is active" -- node "$RC" claim --job nightly --period 2026-10-27 --budget-minutes 5 --root "$TMP/rc"
expect "a refused run is not shown the owner's token" 1 "" -- bash -c "node '$RC' claim --job nightly --period 2026-10-27 --budget-minutes 5 --root '$TMP/rc' | grep -q token"
expect "claim without a period -> refused" 1 "needs --period" -- node "$RC" claim --job nightly --budget-minutes 5 --root "$TMP/rc"

# ── 8. hooks/merge-guard.mjs (D-018) ─────────────────────────────────────────
echo "merge-guard.mjs"
expect "its node:test suite (block/allow table, two stages, scaffolded hook, mutation proof)" 0 "# fail 0" -- \
  node --test --test-reporter=tap "$HERE/hooks/merge-guard.test.mjs"

# ── 9. doc-pointers-check.mjs (D-018) ────────────────────────────────────────
echo "doc-pointers-check.mjs"
DP="$HERE/doc-pointers-check.mjs"; D="$TMP/dp"; mkdir -p "$D/docs"
printf '# Plan\n\n## 1. Scope\n\n## 2. Order of work\n' > "$D/docs/plan.md"
printf '| D-001 | 2026-10-01 | first |\n- **Date:** 2026-10-20\n' > "$D/docs/decision-log.md"
printf '# Manifest\nStatus as of: 2026-10-15\n' > "$D/docs/build-manifest.md"
printf '# Project\n- Plan: `docs/plan.md` — read §2 of docs/plan.md first.\n- Log: `decision-log.md`\n' > "$D/AGENTS.md"
expect "pointers that resolve -> pass" 0 "3 pointer\(s\) checked, 0 broken" -- node "$DP" --root "$D"
printf -- '- Old: docs/retired-plan.md\n' >> "$D/AGENTS.md"
expect "a path that no longer exists -> FAIL" 1 "docs/retired-plan.md, which does not exist" -- node "$DP" --root "$D"
printf 'docs/retired-plan.md\n' > "$D/.bob-optional-pointers"
expect "... unless listed in .bob-optional-pointers" 0 "doc-pointers-check: OK" -- node "$DP" --root "$D"
printf -- '- See §7 of docs/plan.md\n' >> "$D/AGENTS.md"
expect "a renumbered section -> warning only, not a failure (D-020)" 0 "⚠ AGENTS.md cites §7 of docs/plan.md, and no heading there starts with 7" -- node "$DP" --root "$D"
printf -- '- See §4 of docs/gone-log.md\n' > "$D/SECT.md"
expect "a section cited in a file that does not exist -> FAIL" 1 "§4 of docs/gone-log.md, and docs/gone-log.md does not exist" -- node "$DP" --root "$D" --files SECT.md
printf -- '- See §4 of `decision-log.md`\n' > "$D/SECT.md"
expect "a section cited by a bare file name found in docs/ -> the file counts as found" 0 "doc-pointers-check: OK" -- node "$DP" --root "$D" --files SECT.md
# short paths: resolved by a unique match on the end of a real path (D-020)
mkdir -p "$D/supabase/functions/send-email" "$D/a/shared" "$D/b/shared" "$D/node_modules/pkg/send-sms"
: > "$D/supabase/functions/send-email/index.ts"; : > "$D/a/shared/util.ts"; : > "$D/b/shared/util.ts"; : > "$D/node_modules/pkg/send-sms/index.ts"
printf -- '- The handler is in `send-email/index.ts`.\n' > "$D/SHORT.md"
expect "a short path that matches exactly one real file -> found" 0 "1 pointer\(s\) checked, 0 broken" -- node "$DP" --root "$D" --files SHORT.md
printf -- '- The helper is in `shared/util.ts`.\n' > "$D/SHORT.md"
expect "a short path that matches two files -> warning, not failure" 0 "⚠ SHORT.md points at shared/util.ts, which matches 2 files" -- node "$DP" --root "$D" --files SHORT.md
printf -- '- The handler is in `send-fax/index.ts`.\n' > "$D/SHORT.md"
expect "a short path that matches nothing -> FAIL" 1 "SHORT.md points at send-fax/index.ts, which does not exist" -- node "$DP" --root "$D" --files SHORT.md
printf -- '- The handler is in `send-sms/index.ts`.\n' > "$D/SHORT.md"
expect "a match only inside node_modules does not count -> FAIL" 1 "points at send-sms/index.ts, which does not exist" -- node "$DP" --root "$D" --files SHORT.md
rm -rf "$D/SECT.md" "$D/SHORT.md" "$D/supabase" "$D/a" "$D/b" "$D/node_modules"
printf '# Project\n- `nowhere-at-all.md`\n' > "$D/CLAUDE.md"
expect "a bare name found nowhere -> warning only (may live in another install)" 0 "⚠ CLAUDE.md names .nowhere-at-all.md." -- node "$DP" --root "$D"
printf '# Project\n- docs/specs/missing.md\n' > "$D/CLAUDE.md"
expect "CLAUDE.md is checked too (a missing path) -> FAIL" 1 "CLAUDE.md points at docs/specs/missing.md" -- node "$DP" --root "$D"
rm "$D/CLAUDE.md"; printf '# Project\n- Plan: `docs/plan.md`\n' > "$D/AGENTS.md"
expect "status 5 days behind the newest decision (limit 7) -> pass" 0 "doc-pointers-check: OK" -- \
  node "$DP" --root "$D" --status docs/build-manifest.md --log docs/decision-log.md
expect "status 5 days behind with --max-lag 4 -> FAIL" 1 "5 days later; the limit is 4" -- \
  node "$DP" --root "$D" --status docs/build-manifest.md --log docs/decision-log.md --max-lag 4
printf '> **2026-10-30 — a later state entry\n' > "$D/docs/PROJECT-STATE.md"
expect "a newer PROJECT-STATE entry counts (15 days) -> FAIL" 1 "15 days later" -- \
  node "$DP" --root "$D" --status docs/build-manifest.md --log docs/decision-log.md --also docs/PROJECT-STATE.md
printf '# Manifest\n' > "$D/docs/build-manifest.md"
expect "no as-of date -> warning only" 0 "carries no \"Status as of" -- \
  node "$DP" --root "$D" --status docs/build-manifest.md --log docs/decision-log.md
expect "no as-of date with --require-asof -> FAIL" 1 "carries no \"Status as of" -- \
  node "$DP" --root "$D" --status docs/build-manifest.md --log docs/decision-log.md --require-asof
expect "coherence-check.sh runs it on the root file (class 8)" 1 "\[8\] Root instruction file" -- \
  bash -c "printf -- '- Gone: docs/gone.md\n' >> '$D/AGENTS.md'; bash '$HERE/coherence-check.sh' '$D/docs'"
expect "Bob's own root files pass" 0 "doc-pointers-check: OK" -- node "$DP" --root "$HERE/.."
expect "coherence-check.sh names the failing section on the RESULT line" 1 "hard problems found in: \[8\] root-file pointers \\(exit 1\\)" -- \
  bash "$HERE/coherence-check.sh" "$D/docs"
CR="$TMP/crash"; mkdir -p "$CR/docs"; printf '# Notes\n' > "$CR/docs/a.md"; cp "$HERE/coherence-check.sh" "$CR/"; printf 'process.exit(3);\n' > "$CR/doc-pointers-check.mjs"
expect "coherence-check.sh: a crash in doc-pointers-check is named, never a bare ✗" 1 "exited 3 without a FAIL line" -- \
  bash "$CR/coherence-check.sh" "$CR/docs"
DC="$TMP/dotclaude"; mkdir -p "$DC/.claude/worktrees/x/deep"; printf 'x\n' > "$DC/.claude/worktrees/x/deep/only.md"
printf '# Project\n- Notes: `deep/only.md`\n' > "$DC/AGENTS.md"
expect "a pointer found only in a .claude/ worktree copy -> FAIL (L164 m5)" 1 "deep/only.md" -- node "$DP" --root "$DC"
HL="$TMP/headlog"; mkdir -p "$HL"
printf '# Decision Log\n\n### D-001: a\n\n### D-002: b\n\n### D-002: c\n' > "$HL/decision-log.md"
expect "coherence-check.sh: a duplicate ### D-NNN heading -> FAIL" 1 "DUPLICATE IDs: D-002" -- bash "$HERE/coherence-check.sh" "$HL"
printf '# Decision Log\n\n### D-001: a\n\n### D-002: b\n' > "$HL/decision-log.md"
expect "coherence-check.sh: unique ### D-NNN headings -> pass" 0 "no duplicate IDs" -- bash "$HERE/coherence-check.sh" "$HL"
printf '# Decision Log\n\n| ID | Title |\n|---|---|\n| D-001 | a |\n| D-002 | b |\n\n### D-001: a\n\n### D-002: b\n' > "$HL/decision-log.md"
expect "coherence-check.sh: a summary table AND a heading per entry -> pass" 0 "no duplicate IDs" -- bash "$HERE/coherence-check.sh" "$HL"
printf '# Decision Log\n\n| D-001 | a |\n| D-001 | b |\n' > "$HL/decision-log.md"
expect "coherence-check.sh: a duplicate table row -> FAIL" 1 "DUPLICATE IDs: D-001" -- bash "$HERE/coherence-check.sh" "$HL"
printf '# Decision Log\n\n### D-001: a\n' > "$HL/decision-log.md"
printf '# Audit steps\n' > "$HL/audit.md"
expect "coherence-check.sh: an audit-named doc with no banner -> warning" 0 "audit.md looks dated/secondary" -- bash "$HERE/coherence-check.sh" "$HL"
printf '# Audit steps\n<!-- living doc -->\n' > "$HL/audit.md"
expect "coherence-check.sh: the living-doc marker silences that warning" 0 "" -- \
  bash -c "! bash '$HERE/coherence-check.sh' '$HL' | grep -q 'audit.md looks dated'"
rm "$HL/audit.md"
expect "coherence-check.sh: Bob's own doc set is clean" 0 "no mechanical drift" -- bash "$HERE/coherence-check.sh" "$HERE/.."

# ── 10. audit-ledger-check.mjs (D-018) ───────────────────────────────────────
echo "audit-ledger-check.mjs"
AL="$HERE/audit-ledger-check.mjs"; L="$TMP/al"; mkdir -p "$L"
expect "the template itself passes" 0 "audit-ledger-check: OK" -- node "$AL" "$HERE/../templates/audit-ledger.json"
lmut() { # lmut <python-statements on dict l> <name>
  python3 - "$HERE/../templates/audit-ledger.json" "$L/$2.json" "$1" <<'PYM'
import json, sys
l = json.load(open(sys.argv[1]))
e = lambda ran, cls, tier, found, **kw: dict(audit=f"{cls}@{ran}", ran=ran, tier=tier, class_of_work=cls, material_found=found, material_remaining=0, minor=0, cosmetic=0, auditor_context="fresh subagent", **kw)
exec(sys.argv[3])
json.dump(l, open(sys.argv[2], "w"))
PYM
}
lmut 'l["entries"]=[e("2026-10-0%d"%d,"ui",1,0) for d in range(1,6)] + [e("2026-10-01","outputs",1,1), e("2026-10-02","outputs",1,0), e("2026-10-03","outputs",2,3), e("2026-10-04","outputs",1,0,rounds=0)]' good
expect "five clean Tier-1 ui audits -> propose Tier 2" 0 "ui +5  → propose Tier 2" -- node "$AL" "$L/good.json" --streaks
expect "--since: an entry on or after the date -> OK" 0 "on or after 2026-10-05" -- node "$AL" "$L/good.json" --since 2026-10-05
expect "--since: no entry since the phase began -> FAIL (Rule 29)" 1 "no audit logged on or after 2026-11-01" -- node "$AL" "$L/good.json" --since 2026-11-01
expect "--since: the empty template -> FAIL, not OK" 1 "no audit logged" -- node "$AL" "$HERE/../templates/audit-ledger.json" --since 2026-10-01
expect "--since without a date -> cannot judge (2)" 2 "needs a date" -- node "$AL" "$L/good.json" --since
expect "Tier 2 and rounds=0 skipped; a Material stops the streak" 0 "outputs +1   stopped by: outputs@2026-10-01 .*1 Material" -- node "$AL" "$L/good.json" --streaks
lmut 'l["entries"]=[e("2026-10-01","ingestion",1,0)]' badclass
expect "a class outside the vocabulary -> FAIL" 1 'class_of_work "ingestion" is not in the vocabulary' -- node "$AL" "$L/badclass.json"
lmut 'l["entries"]=[e("2026-10-01","ui",1,None)]' nullnew
expect "a null count on a new entry -> FAIL" 1 "new entry has null material_found" -- node "$AL" "$L/nullnew.json"
lmut 'l["format"]["legacy_entry_count"]=1; l["entries"]=[e("2026-10-01","ui",1,None,unrecorded=["material_found"])]' legacy
expect "... allowed on a migrated entry that declares it unrecorded" 0 "audit-ledger-check: OK" -- node "$AL" "$L/legacy.json"
lmut 'l["entries"]=[dict(e("2026-10-01","ui",1,2), material_remaining=3)]' remaining
expect "material_remaining > material_found -> FAIL" 1 "material_remaining > material_found" -- node "$AL" "$L/remaining.json"
lmut 'x=e("2026-10-01","ui",1,0); x["material"]=0; l["entries"]=[x]' oldfield
expect "an old count field name -> FAIL" 1 'old field name "material"' -- node "$AL" "$L/oldfield.json"
lmut 'del l["format"]["class_of_work_vocabulary"]["mixed"]' nomixed
expect "a vocabulary without 'mixed' -> FAIL" 1 'no "mixed" value' -- node "$AL" "$L/nomixed.json"
expect "no ledger at all -> exit 2" 2 "cannot read" -- node "$AL" "$L/none.json"

# ── 11. templates/loop-check.mjs (D-018) ─────────────────────────────────────
echo "loop-check.mjs"
LC="$HERE/../templates/loop-check.mjs"; LR="$TMP/lc"; mkdir -p "$LR/docs" "$LR/.github/workflows"
NOW=2026-10-27T12:00:00Z
echo '[]' > "$LR/prs.json"; echo '{}' > "$LR/runs.json"
LCA=(--root "$LR" --now "$NOW" --prs-file "$LR/prs.json" --runs-file "$LR/runs.json")
expect "an empty project -> nothing flagged" 0 "Nothing flagged" -- node "$LC" "${LCA[@]}"
cat > "$LR/prs.json" <<'J'
[{"number":7,"title":"plan: next steps","updatedAt":"2026-10-20T10:00:00Z","isDraft":false,"labels":[{"name":"HOLD"}]},
 {"number":8,"title":"parked on purpose","updatedAt":"2026-10-01T10:00:00Z","isDraft":false,"labels":[{"name":"hold-until:2026-11-03"}]},
 {"number":9,"title":"typo hold","updatedAt":"2026-10-01T10:00:00Z","isDraft":false,"labels":[{"name":"hold-until:2026-13-45"}]},
 {"number":10,"title":"fresh","updatedAt":"2026-10-27T08:00:00Z","isDraft":false,"labels":[]}]
J
expect "a PR open 7 days with an undated HOLD -> flagged" 1 "#7 plan: next steps — not updated for 7.1 days" -- node "$LC" "${LCA[@]}"
expect "a dated hold in force exempts (and is listed)" 1 "on hold: #8 held until 2026-11-03" -- node "$LC" "${LCA[@]}"
expect "a malformed hold label exempts nothing" 1 '"hold-until:2026-13-45" is not a valid' -- node "$LC" "${LCA[@]}"
expect "--report-only exits 0 even when flagged" 0 "item\(s\) flagged" -- node "$LC" "${LCA[@]}" --report-only
echo '[]' > "$LR/prs.json"
cp "$HERE/../templates/open-loops.md" "$LR/docs/open-loops.md"
cat >> "$LR/docs/open-loops.md" <<'J'
| L-004 | homeless finding | | | | | open |
| L-005 | overdue | coordinator | ship it | 2026-10-01 | | waiting |
| L-005 | duplicate id | coordinator | x | 2026-11-01 | | open |
| L-006 | closed by say-so | coordinator | — | — | done | closed |
| L-007 | odd status | coordinator | x | 2026-11-01 | | in progress |
J
python3 -c "print('| L-008 | ' + 'x'*620 + ' | coordinator | x | 2026-11-01 | | open |')" >> "$LR/docs/open-loops.md"
expect "a row with no owner, next action or due date -> flagged" 1 "L-004: open with no owner" -- node "$LC" "${LCA[@]}"
expect "a row past its due date -> flagged" 1 "L-005: past its due date \(2026-10-01\)" -- node "$LC" "${LCA[@]}"
expect "a duplicate row ID -> flagged" 1 "L-005: duplicate ID" -- node "$LC" "${LCA[@]}"
expect "closed with 'done' as proof -> flagged" 1 "L-006: closed with no closing proof" -- node "$LC" "${LCA[@]}"
expect "a fourth status word -> flagged" 1 'status "in progress"' -- node "$LC" "${LCA[@]}"
expect "a row over 600 bytes -> flagged" 1 "L-008: row is [0-9]+ bytes \(limit 600\)" -- node "$LC" "${LCA[@]}"
rm "$LR/docs/open-loops.md"
printf '| # | Item | Status |\n|---|---|---|\n| D1 | a | open |\n| D2 | b | open |\n| D3 | c | done |\n' > "$LR/docs/deferred-actions.md"
echo '{"intake":{"cap":1}}' > "$LR/.github/loop-check.json"
expect "an intake list over its cap -> flagged" 1 "2 open rows, over the cap of 1" -- node "$LC" "${LCA[@]}"
rm "$LR/.github/loop-check.json" "$LR/docs/deferred-actions.md"
printf 'on:\n  schedule:\n    - cron: "0 3 * * *"\njobs:\n  x:\n    steps:\n      - run: make nightly || true\n' > "$LR/.github/workflows/nightly.yml"
echo '{"nightly.yml":[{"status":"completed","conclusion":"failure","createdAt":"2026-10-27T03:00:00Z"},{"status":"completed","conclusion":"failure","createdAt":"2026-10-26T03:00:00Z"},{"status":"completed","conclusion":"success","createdAt":"2026-10-25T03:00:00Z"}]}' > "$LR/runs.json"
expect "a scheduled job failing two runs in a row -> flagged" 1 'nightly.yml: the last two finished runs both ended "failure", "failure"' -- node "$LC" "${LCA[@]}"
expect "a job that swallows failures is named" 1 "nightly.yml swallows failures" -- node "$LC" "${LCA[@]}"
echo '{"nightly.yml":[{"status":"completed","conclusion":"success","createdAt":"2026-10-24T03:00:00Z"}]}' > "$LR/runs.json"
expect "a daily job silent for 3+ days -> flagged" 1 "nightly.yml: silent" -- node "$LC" "${LCA[@]}"
echo '{"nightly.yml":[{"status":"completed","conclusion":"failure","createdAt":"2026-10-27T03:00:00Z"},{"status":"completed","conclusion":"success","createdAt":"2026-10-26T03:00:00Z"}]}' > "$LR/runs.json"
expect "one failure then a success -> not flagged (two in a row only)" 0 "Nothing flagged" -- node "$LC" "${LCA[@]}"
echo '{"heartbeats":[{"path":"logs/hb.txt","max_age_hours":30}]}' > "$LR/.github/loop-check.json"
expect "a heartbeat that was never written -> flagged" 1 "heartbeat logs/hb.txt: missing" -- node "$LC" "${LCA[@]}"

# ── 12. bob-upgrade.mjs + hooks/warn-only.mjs (D-019) ────────────────────────
# Fixture projects scaffolded from an OLDER Bob: a throw-away git copy of the parts bob-init and
# bob-upgrade read, whose first commit carries an older config-protection.js; its second commit
# restores the current one (a "D-018" change). Then: a fresh project, a project with pieces
# missing, one with deliberate differences, and one with no install record.
echo "bob-upgrade.mjs"
UG="$TMP/ug"; OB="$UG/bob"; mkdir -p "$OB"
printf '[user]\n\tname = selftest\n\temail = selftest@example.com\n[core]\n\thooksPath = /dev/null\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n' > "$UG/gitconfig"
cp -R "$HERE/../scripts" "$HERE/../templates" "$OB/"
cp "$HERE/../build-protocol-core.md" "$HERE/../decision-log.md" "$HERE/../VERSION" "$OB/"
newrepo "$OB"
echo "// an older line from an earlier Bob" >> "$OB/scripts/hooks/config-protection.js"
git -C "$OB" add -A && git -C "$OB" commit -qm "older Bob (D-017)"
OLD="$(git -C "$OB" rev-parse HEAD)"
scaffold() { (cd "$UG" && GIT_CONFIG_GLOBAL="$UG/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$OB/scripts/bob-init.sh" "$1" >/dev/null 2>&1); }
ub() { local d="$1"; shift; (cd "$UG/$d" && GIT_CONFIG_GLOBAL="$UG/gitconfig" GIT_CONFIG_NOSYSTEM=1 node "$OB/scripts/bob-upgrade.mjs" --today 2026-01-02 "$@"); }
scaffold older; scaffold purpose; scaffold nomanifest
cp "$HERE/hooks/config-protection.js" "$OB/scripts/hooks/config-protection.js"
git -C "$OB" commit -qam "Config protection also guards the required-checks list — D-018"
scaffold fresh
expect "bob-init writes an install record naming the Bob commit" 0 "\"bob_commit\": \"$OLD\"" -- cat "$UG/older/.bob/installed.json"
expect "a fresh project: everything up to date" 0 "Nothing is out of date" -- ub fresh
expect "bob-upgrade names Bob's version from VERSION (D-032)" 0 "Bob available here: $(head -1 "$HERE/../VERSION")" -- ub fresh
mv "$OB/VERSION" "$OB/VERSION.off"; printf '\n*Core Reference for Build Protocol v9.9 — an older Bob*\n' >> "$OB/build-protocol-core.md"
expect "bob-upgrade: a Bob from before VERSION -> reads the old core line" 0 "Bob available here: v9.9" -- ub fresh
mv "$OB/VERSION.off" "$OB/VERSION"
expect "a fresh project: the commit-time check starts blocking" 0 '"commit_sweep": "block"' -- cat "$UG/fresh/.bob/installed.json"
# 'older': simulate pieces Bob added after this project was set up (gone, and never recorded).
node -e '
  const fs=require("fs"),d=process.argv[1],s=JSON.parse(fs.readFileSync(d+"/.claude/settings.json","utf8"));
  s.hooks.PreToolUse=s.hooks.PreToolUse.filter(e=>!e.hooks.some(h=>/merge-guard|block-no-verify/.test(h.command)));
  fs.writeFileSync(d+"/.claude/settings.json",JSON.stringify(s,null,2));
  const m=JSON.parse(fs.readFileSync(d+"/.bob/installed.json","utf8"));
  for (const k of ["merge-guard","merge-guard-settings-bash","merge-guard-settings-monitor","guard-settings-block-no-verify"]) delete m.pieces[k];
  fs.writeFileSync(d+"/.bob/installed.json",JSON.stringify(m,null,2));' "$UG/older"
rm "$UG/older/.claude/hooks/merge-guard.mjs"
echo "my own file" > "$UG/older/notes.txt"; git -C "$UG/older" add -A; GIT_CONFIG_GLOBAL="$UG/gitconfig" git -C "$UG/older" commit -qm "project work"
expect "older install: Bob's newer hook is named, with the decision behind it" 0 "Why Bob changed it: D-018" -- ub older
expect "older install: the newer item is the right one" 0 "\[guard-config-protection\] .claude/hooks/config-protection.js" -- ub older
expect "older install: pieces new in Bob are listed as missing" 0 "Missing — added to Bob since this project was set up \(4\)" -- ub older
expect "older install: a blocking hook is offered in trial mode first" 0 "Starts in trial mode" -- ub older
expect "older install: the reverse question is asked" 0 "Does this project do something better than Bob\?" -- ub older
expect "the report changes nothing" 0 "^$" -- git -C "$UG/older" status --porcelain
expect "an unknown item is refused" 2 "unknown item" -- ub older --apply no-such-thing
expect "--apply all applies the safe items" 0 "\[guard-settings-block-no-verify\]: added in trial mode" -- ub older --apply all
expect "the replaced file was backed up first" 0 "an older line from an earlier Bob" -- cat "$UG/older/.bob/backups/2026-01-02/.claude/hooks/config-protection.js"
expect "the newer version is now in place" 1 "" -- grep -q "an older line" "$UG/older/.claude/hooks/config-protection.js"
expect "the merge guard is wired (no warn-only mode for it)" 0 'merge-guard.mjs' -- node -e 'const s=require(process.argv[1]);const c=s.hooks.PreToolUse.flatMap(e=>e.hooks).map(h=>h.command).filter(c=>c.includes("merge-guard"));if(c.length!==2||c.some(x=>x.includes("warn-only")))process.exit(1);console.log("merge-guard.mjs")' "$UG/older/.claude/settings.json"
expect "nothing outside Bob's pieces was touched" 0 "^$" -- bash -c "git -C '$UG/older' status --porcelain | grep -vE ' (\.claude/|\.bob/)' || true"
expect "after applying, the report is clean" 0 "Nothing is out of date" -- ub older
WCMD="$(node -e 'const s=require(process.argv[1]);console.log(s.hooks.PreToolUse.flatMap(e=>e.hooks).map(h=>h.command).find(c=>c.includes("block-no-verify")))' "$UG/older/.claude/settings.json")"
NOVERIFY='{"tool_name":"Bash","tool_input":{"command":"git commit --no-verify -m x"}}'
hookrun() { printf '%s' "$NOVERIFY" | CLAUDE_PROJECT_DIR="$UG/older" bash -c "$1"; }
expect "warn-only: the hook says it would have blocked, and lets it through" 0 "WOULD HAVE BLOCKED" -- hookrun "$WCMD"
expect "--enforce switches it on" 0 "switched on: it now stops" -- ub older --enforce guard-settings-block-no-verify
ECMD="$(node -e 'const s=require(process.argv[1]);console.log(s.hooks.PreToolUse.flatMap(e=>e.hooks).map(h=>h.command).find(c=>c.includes("block-no-verify")))' "$UG/older/.claude/settings.json")"
expect "enforced: the same command is now blocked" 2 "" -- hookrun "$ECMD"
# 'purpose': a deliberate difference is left alone; an unexplained one is reported, and only replaced when named.
echo "# runs at a different hour here" >> "$UG/purpose/.github/workflows/loop-check.yml"
echo "- loop-check-workflow: runs at a different hour, after the nightly import" >> "$UG/purpose/.bob/differences.md"
echo "Extra line added by the project." >> "$UG/purpose/.claude/agents/reviewer.md"
cp "$UG/purpose/.github/workflows/loop-check.yml" "$UG/purpose-loop.yml"
expect "a listed difference is shown with its reason" 0 "Reason recorded: runs at a different hour" -- ub purpose
expect "an unlisted change is flagged as reason-not-written-down" 0 "\[reviewer-agent\]" -- ub purpose
expect "--apply all" 0 "" -- ub purpose --apply all
expect "--apply all left the listed difference alone" 0 "" -- cmp "$UG/purpose-loop.yml" "$UG/purpose/.github/workflows/loop-check.yml"
expect "--apply all left the unexplained change alone too" 0 "" -- grep -q "Extra line added by the project" "$UG/purpose/.claude/agents/reviewer.md"
expect "a listed difference is refused even when named" 0 "left alone — listed in .bob/differences.md" -- ub purpose --apply loop-check-workflow
expect "naming the unexplained one replaces it" 0 "\[reviewer-agent\]: installed Bob's current version" -- ub purpose --apply reviewer-agent
expect "... after backing it up" 0 "" -- grep -q "Extra line added by the project" "$UG/purpose/.bob/backups/2026-01-02/.claude/agents/reviewer.md"
# 'nomanifest': no install record — compared against Bob's history instead.
rm -rf "$UG/nomanifest/.bob"
sed -i.bak 's|^TEST_CMD=.*|TEST_CMD="npm test"|' "$UG/nomanifest/.claude/hooks/green-gate.sh"
echo "// changed by the project" >> "$UG/nomanifest/scripts/loop-check.mjs"
expect "no record: says so" 0 "has no install record" -- ub nomanifest
expect "no record: an old Bob copy is recognised from Bob's history" 0 "matches Bob's copy from commit ${OLD:0:7}" -- ub nomanifest
expect "no record: a project's own test command does not count as a change" 0 "merge-guard-lib, green-gate, reviewer-agent" -- ub nomanifest
expect "no record: an unknown change is 'can't tell'" 0 "can't tell who changed it \(1\)" -- ub nomanifest
echo "# a stray line" >> "$UG/nomanifest/.claude/hooks/green-gate.sh"
expect "naming green-gate updates it" 0 "" -- ub nomanifest --apply green-gate
expect "... keeping the project's own test command" 0 '^TEST_CMD="npm test"$' -- cat "$UG/nomanifest/.claude/hooks/green-gate.sh"
expect "... and recording what it installed" 0 '"green-gate"' -- cat "$UG/nomanifest/.bob/installed.json"
expect "a project that upgrades starts the commit-time check warn-only" 0 '"commit_sweep": "warn"' -- cat "$UG/nomanifest/.bob/installed.json"
# the commit-time check: refused while the documents fail, switched on once they pass.
mkdir -p "$UG/nomanifest/docs"; printf '# Build Manifest\n\nStatus as of: 2026-01-02\n' > "$UG/nomanifest/docs/build-manifest.md"
echo "See \`docs/missing-plan.md\` for the plan." >> "$UG/nomanifest/CLAUDE.md"
expect "a failing document check is reported with its problems" 0 "missing-plan.md" -- ub nomanifest
expect "switching it to blocking is refused while it fails" 0 "NOT switched" -- ub nomanifest --apply commit-sweep
sed -i.bak '/missing-plan/d' "$UG/nomanifest/CLAUDE.md"; for f in product-spec architecture; do echo "# $f" > "$UG/nomanifest/docs/$f.md"; done
expect "once it passes, it can be switched on" 0 "switched on: a commit with serious" -- ub nomanifest --apply commit-sweep
expect "... and the record says so" 0 '"commit_sweep": "block"' -- cat "$UG/nomanifest/.bob/installed.json"

# ── 13. bob-upgrade.mjs, D-020: the project's own version · green gate's test command · damaged list · pointer ─
echo "bob-upgrade.mjs (D-020)"
scaffold ownmg; scaffold ownlc; scaffold gg; scaffold ptr
# 'ownmg': the project runs its OWN merge guard from scripts/, wired in .claude/settings.json; Bob's is absent.
node -e '
  const fs=require("fs"),d=process.argv[1],s=JSON.parse(fs.readFileSync(d+"/.claude/settings.json","utf8"));
  s.hooks.PreToolUse=s.hooks.PreToolUse.filter(e=>!e.hooks.some(h=>/merge-guard/.test(h.command)));
  s.hooks.PreToolUse.push({matcher:"Bash",hooks:[{type:"command",command:"node \"$CLAUDE_PROJECT_DIR/scripts/merge-guard.mjs\""}]});
  fs.writeFileSync(d+"/.claude/settings.json",JSON.stringify(s,null,2));
  const m=JSON.parse(fs.readFileSync(d+"/.bob/installed.json","utf8"));
  for (const k of Object.keys(m.pieces)) if (/merge-guard/.test(k)) delete m.pieces[k];
  fs.writeFileSync(d+"/.bob/installed.json",JSON.stringify(m,null,2));' "$UG/ownmg"
rm -f "$UG/ownmg/.claude/hooks/merge-guard.mjs" "$UG/ownmg/.claude/hooks/lib/merge-guard.mjs" "$UG/ownmg/.claude/required-checks.json"
mkdir -p "$UG/ownmg/scripts"; echo "// this project's own merge guard" > "$UG/ownmg/scripts/merge-guard.mjs"
expect "own merge guard: reported as the project's own version, with its path" 0 "Project has its own version \(scripts/merge-guard.mjs" -- ub ownmg
expect "own merge guard: not called missing" 0 "" -- bash -c "! (cd '$UG/ownmg' && GIT_CONFIG_GLOBAL='$UG/gitconfig' node '$OB/scripts/bob-upgrade.mjs' --today 2026-01-02) | grep -q '^Missing'"
expect "own merge guard: --apply all leaves it alone and says so" 0 "Not applied:" -- ub ownmg --apply all
expect "... Bob's merge guard was not added beside it" 1 "" -- test -e "$UG/ownmg/.claude/hooks/merge-guard.mjs"
expect "... and no second merge-guard entry was wired" 0 "" -- node -e 'const s=require(process.argv[1]);const n=s.hooks.PreToolUse.flatMap(e=>e.hooks).filter(h=>/merge-guard/.test(h.command)).length;process.exit(n===1?0:1)' "$UG/ownmg/.claude/settings.json"
# 'ownlc': the project has its own daily loop check (a TypeScript one).
rm -f "$UG/ownlc/scripts/loop-check.mjs" "$UG/ownlc/.github/workflows/loop-check.yml"
node -e 'const fs=require("fs"),f=process.argv[1]+"/.bob/installed.json",m=JSON.parse(fs.readFileSync(f,"utf8"));delete m.pieces["loop-check-script"];delete m.pieces["loop-check-workflow"];fs.writeFileSync(f,JSON.stringify(m,null,2))' "$UG/ownlc"
echo "// this project's own loop check" > "$UG/ownlc/scripts/loop-check.ts"
expect "own loop check: reported as the project's own version" 0 "Project has its own version \(scripts/loop-check.ts\)" -- ub ownlc
expect "own loop check: --apply all does not install Bob's" 0 "" -- bash -c "ub_() { (cd '$UG/ownlc' && GIT_CONFIG_GLOBAL='$UG/gitconfig' node '$OB/scripts/bob-upgrade.mjs' --today 2026-01-02 --apply all >/dev/null); }; ub_ && test ! -e '$UG/ownlc/scripts/loop-check.mjs'"
# 'gg': the green gate is not switched on and still has Bob's placeholder test command.
node -e '
  const fs=require("fs"),d=process.argv[1],s=JSON.parse(fs.readFileSync(d+"/.claude/settings.json","utf8"));
  delete s.hooks.Stop; fs.writeFileSync(d+"/.claude/settings.json",JSON.stringify(s,null,2));
  const f=d+"/.bob/installed.json",m=JSON.parse(fs.readFileSync(f,"utf8"));delete m.pieces["green-gate-settings"];fs.writeFileSync(f,JSON.stringify(m,null,2));' "$UG/gg"
expect "green gate with the placeholder: 'needs your test command first'" 0 "needs your test command first" -- ub gg
expect "... says how to set it" 0 "find the line that starts TEST_CMD=" -- ub gg
expect "... --apply all does not switch it on" 0 "Not applied:" -- ub gg --apply all
expect "... (no Stop entry was added)" 0 "" -- node -e 'const s=require(process.argv[1]);process.exit(s.hooks.Stop?1:0)' "$UG/gg/.claude/settings.json"
expect "... naming it is refused too" 0 "not switched on — needs your test command first" -- ub gg --apply green-gate-settings
sed -i.bak 's|^TEST_CMD=.*|TEST_CMD="true"|' "$UG/gg/.claude/hooks/green-gate.sh"
expect "with a real test command it can be added (trial mode first)" 0 "\[green-gate-settings\]: added in trial mode" -- ub gg --apply green-gate-settings
cp "$UG/gg/.claude/hooks/green-gate.sh.bak" "$UG/gg/.claude/hooks/green-gate.sh"
expect "--enforce refuses while the placeholder is back" 0 "refused — needs your test command first" -- ub gg --enforce green-gate-settings
expect "... and it stayed in trial mode" 0 "" -- grep -q 'warn-only.mjs.* green-gate.sh' "$UG/gg/.claude/settings.json"
sed -i.bak 's|^TEST_CMD=.*|TEST_CMD="true"|' "$UG/gg/.claude/hooks/green-gate.sh"
expect "--enforce works once the test command is set" 0 "switched on: it now stops" -- ub gg --enforce green-gate-settings
# a damaged required-checks list: offered, never restored by --apply all, restored when named (backed up first).
echo "{ not json" > "$UG/gg/.claude/required-checks.json"
expect "a damaged required-checks list is reported" 0 "Damaged — the merge guard cannot read it" -- ub gg
expect "... with the way to restore it" 0 "--apply required-checks" -- ub gg
expect "... --apply all leaves it alone" 0 "" -- bash -c "(cd '$UG/gg' && GIT_CONFIG_GLOBAL='$UG/gitconfig' node '$OB/scripts/bob-upgrade.mjs' --today 2026-01-02 --apply all >/dev/null) && grep -q 'not json' '$UG/gg/.claude/required-checks.json'"
expect "... naming it restores Bob's starting list" 0 "restored Bob's starting list" -- ub gg --apply required-checks
expect "... which the merge guard can read" 0 "" -- node -e 'const s=require(process.argv[1]);process.exit(Array.isArray(s.required)?0:1)' "$UG/gg/.claude/required-checks.json"
expect "... and the damaged copy was backed up" 0 "not json" -- cat "$UG/gg/.bob/backups/2026-01-02/.claude/required-checks.json"
# 'ptr': CLAUDE.md only imports AGENTS.md — the Bob pointer goes into AGENTS.md.
printf '@AGENTS.md\n' > "$UG/ptr/CLAUDE.md"; printf '# ptr\n\nProject facts only.\n' > "$UG/ptr/AGENTS.md"
expect "pointer: goes into AGENTS.md when CLAUDE.md is only '@AGENTS.md'" 0 "section to AGENTS.md" -- ub ptr --apply bob-pointer
expect "... CLAUDE.md is untouched" 0 "" -- bash -c "[ \"\$(cat '$UG/ptr/CLAUDE.md')\" = '@AGENTS.md' ]"
# cosmetic: one "Present" heading; no repeated "already up to date" lines on --apply all.
expect "report: the two 'Present' groups print as one" 0 "" -- bash -c "[ \"\$(cd '$UG/fresh' && GIT_CONFIG_GLOBAL='$UG/gitconfig' node '$OB/scripts/bob-upgrade.mjs' --today 2026-01-02 | grep -c '^Present (')\" = 1 ]"
expect "--apply all on an up-to-date project: no 'already up to date' lines" 0 "" -- bash -c "! (cd '$UG/fresh' && GIT_CONFIG_GLOBAL='$UG/gitconfig' node '$OB/scripts/bob-upgrade.mjs' --today 2026-01-02 --apply all) | grep -q 'already up to date'"

# Hand steps (D-036): the matrix's Works column and the wiring check are the project's own files. The report says
# what to change; nothing applies them.
scaffold hand; H="$UG/hand"; mkdir -p "$H/docs" "$H/tests"
printf '# Capability Traceability Matrix\n| Capability | Phase 1 |\n|---|---|\n| sign in | E |\n' > "$H/docs/matrix.md"; cp "$H/docs/matrix.md" "$UG/matrix.before"
expect "hand: a matrix without Works -> a hand step naming the file" 0 "Open docs/matrix.md and add two columns to its table, Works and Evidence" -- ub hand
expect "hand: no wiring check yet -> a hand step" 0 "copy Bob's templates/wired.test.mjs into this project's tests and set its CONFIG" -- ub hand
expect "hand: listed under 'By hand' in what to do next" 0 "By hand .*: capability-matrix-works, wiring-check" -- ub hand
ub hand --apply all >/dev/null
expect "hand: --apply all leaves the matrix as it was" 0 "" -- cmp -s "$H/docs/matrix.md" "$UG/matrix.before"
expect "hand: naming one is refused with the reason" 0 "a hand step: Bob never edits this file for you" -- ub hand --apply capability-matrix-works
printf '# Capability Traceability Matrix\n| Capability | Phase 1 | Works | Evidence |\n|---|---|---|---|\n| sign in | E | e2e | signin.e2e.test |\n' > "$H/docs/matrix.md"
sed "s|SOURCE: \['src'\]|SOURCE: ['lib']|" "$OB/templates/wired.test.mjs" > "$H/tests/wired.test.mjs"
expect "hand: Works added and a set-up copy of the current wiring check -> both listed as present" 0 "^  bob-pointer, claude-import, blueprint, truth, capability-matrix-works, wiring-check$" -- ub hand
expect "... and nothing is left by hand" 0 "" -- bash -c "out=\$(cd '$H' && GIT_CONFIG_GLOBAL='$UG/gitconfig' node '$OB/scripts/bob-upgrade.mjs' --today 2026-01-02) && ! grep -q 'By hand' <<<\"\$out\""
echo "// a newer line from a later Bob" >> "$OB/templates/wired.test.mjs"
git -C "$OB" commit -qam "Wiring check reads one more case — D-036"
expect "hand: Bob's wiring check is newer -> copy it again, keeping your settings" 0 "tests/wired.test.mjs matches Bob's copy from commit .*put back your CONFIG and UNWIRED blocks" -- ub hand
echo "// changed in this project" >> "$H/tests/wired.test.mjs"
expect "hand: changed outside its settings -> keep it (with a reason) or take Bob's" 0 "was changed here outside its CONFIG and UNWIRED blocks" -- ub hand
echo "- wiring-check: this project scans one more import form" >> "$H/.bob/differences.md"
expect "hand: listed in .bob/differences.md -> left alone" 0 "\[wiring-check\]" -- bash -c "(cd '$H' && GIT_CONFIG_GLOBAL='$UG/gitconfig' node '$OB/scripts/bob-upgrade.mjs' --today 2026-01-02) | sed -n '/^Changed here on purpose/,/^\$/p'"
sed -i.bak '/^- wiring-check:/d' "$H/.bob/differences.md"; rm "$H/tests/wired.test.mjs"
printf '## Phase 1 Report\n### Wiring and Simplicity\n- Gate 17: no units of work\n' > "$H/docs/phase-1-report.md"
expect "hand: 'Gate 17: no units of work' recorded -> no wiring step asked for" 0 "^  bob-pointer, claude-import, blueprint, truth, capability-matrix-works, wiring-check$" -- ub hand
git -C "$OB" checkout -q HEAD~1 -- templates/wired.test.mjs && git -C "$OB" commit -qam "back to the current wiring check"

# ── 14. commit-sweep.sh (D-020): blocking mode judges what is being committed ─
echo "commit-sweep.sh"
CS="$HERE/commit-sweep.sh"; CW="$TMP/cs"; newrepo "$CW"
mkdir -p "$CW/docs" "$CW/.bob"
printf '# Build Manifest\n\nStatus as of: 2026-10-27\n' > "$CW/docs/build-manifest.md"
printf '# Decisions\n\n| D-001 | 2026-10-27 | start |\n' > "$CW/docs/decision-log.md"
printf '# Project\n- Plan: `docs/build-manifest.md`\n' > "$CW/AGENTS.md"
echo '{"commit_sweep": "block"}' > "$CW/.bob/installed.json"
git -C "$CW" add -A && git -C "$CW" commit -qm start
csrun() { (cd "$CW" && bash "$CS"); }
expect "outside a Bob project: nothing" 0 "^$" -- bash -c "cd '$TMP' && bash '$CS'"
expect "clean documents: passes" 0 "" -- csrun
echo "- Half-done: docs/half-done.md" >> "$CW/AGENTS.md"
expect "a broken edit NOT staged (another session's): warns, does not block" 0 "passes on what you are committing" -- csrun
git -C "$CW" add AGENTS.md
expect "the same edit staged: blocks" 1 "failed on what you are committing" -- csrun
git -C "$CW" reset -q AGENTS.md
echo '{"commit_sweep": "warn"}' > "$CW/.bob/installed.json"; git -C "$CW" add -A
expect "warn-only project: prints the problems, never blocks" 0 "set to warn only" -- csrun

# ── lens-retro.sh --check (2026-10-28) ───────────────────────────────────────
echo "lens-retro.sh --check"
LRD="$TMP/lr"; mkdir -p "$LRD"
printf '{"artifact_type":"audit_retro","lens_scorecard":[]}\n' > "$LRD/good.json"
printf '{"date":"2026-10-23","proposed_lens_changes":["x"]}\n' > "$LRD/other.json"
if command -v jq >/dev/null 2>&1; then
  expect "a retro in Bob's format -> OK" 0 "is in the retro format" -- bash "$HERE/lens-retro.sh" --check "$LRD/good.json"
  expect "a retro with invented fields -> FAIL, names its fields" 1 "fields found: date, proposed_lens_changes" -- bash "$HERE/lens-retro.sh" --check "$LRD/other.json"
  mkdir -p "$LRD/proj/audit-artifacts/2026-10-22"; cp "$LRD/other.json" "$LRD/proj/audit-artifacts/2026-10-22/audit-retro.json"
  expect "a retro in a sub-folder, other format -> found and its proposals listed" 0 "Retros in another format \\(1\\)" -- bash "$HERE/lens-retro.sh" "$LRD/proj"
else
  echo "  SKIP  (jq not installed)"
fi

# ── 15. one-home-check.mjs (D-032) ───────────────────────────────────────────
echo "one-home-check.mjs"
OH="$HERE/one-home-check.mjs"; OR="$TMP/onehome"; OS="$TMP/onehome-skip.json"
printf '[{"file":"build-protocol-core.md","heading":"## MODE: NEW","checks":["stubs"]}]\n' > "$OS"
oh_base() {
  rm -rf "$OR"; mkdir -p "$OR/audit-lenses" "$OR/modes" "$OR/scripts" "$OR/reference" "$OR/skill"
  printf '| # | Rule | Enforced by | `rules.md` group |\n|---|---|---|---|\n| 1 | a | `PROSE` | 1 |\n| 2 | b | `SCRIPT` | 2 |\n\nRun `~/.claude/skills/bob/../scripts/foo.sh`. See `~/.claude/skills/bob/../reference/glossary.md` (was Appendix J).\n' > "$OR/build-protocol-core.md"
  printf '## 1. First\n\n<!-- Rule 1 -->\n\n1. a\n\n## 2. Second\n\n<!-- Rule 2 -->\n\n2. b\n' > "$OR/rules.md"
  printf -- '---\nid: L01\n---\n' > "$OR/audit-lenses/L01-a.md"; printf -- '---\nid: L02\n---\n' > "$OR/audit-lenses/L02-b.md"
  printf '| 1. One | L01 | x |\n| 2. Two | L02 | y |\n' > "$OR/audit-lenses/README.md"
  printf 'Panel A: L01-L02\n' > "$OR/audit-lenses/_selection-rubric.md"
  printf '# Audit\n' > "$OR/modes/audit.md"; printf 'x\n' > "$OR/scripts/foo.sh"; printf 'g\n' > "$OR/reference/glossary.md"
}
oh_base
expect "one-home: a clean tree -> OK" 0 "one-home-check: OK" -- node "$OH" --root "$OR"
expect "one-home: Bob's own repo -> OK" 0 "one-home-check: OK" -- node "$OH"
oh_base; printf '| 3 | c | `PROSE` | 1 |\n' >> "$OR/build-protocol-core.md"
expect "one-home: an index row for a rule rules.md lacks -> FAIL" 1 "Rule 3 is in the index but not in rules.md" -- node "$OH" --root "$OR"
oh_base; sed -i.bak 's/| `SCRIPT` | 2 |/| `SCRIPT` | 1 |/' "$OR/build-protocol-core.md"
expect "one-home: an index row naming the wrong group -> FAIL" 1 "Rule 2 says group 1; rules.md files it in group 2" -- node "$OH" --root "$OR"
oh_base; printf -- '---\nid: L03\n---\n' > "$OR/audit-lenses/L03-c.md"; printf '| 3. Three | L03 | z |\n' >> "$OR/audit-lenses/README.md"
expect "one-home: a lens the rubric never names -> FAIL" 1 "L03 is never named, so no panel can include it" -- node "$OH" --root "$OR"
oh_base; printf '| 1. Engineering | L01 | x |\n' >> "$OR/modes/audit.md"
expect "one-home: a second lens band table -> FAIL" 1 "modes/audit.md:2: a lens band table" -- node "$OH" --root "$OR"
oh_base; printf 'Run `node scripts/foo.sh` now.\n' >> "$OR/rules.md"
expect "one-home: a short-form Bob script command -> FAIL" 1 "fails from a project" -- node "$OH" --root "$OR"
oh_base; printf 'Read `~/.claude/skills/bob/../reference/gone.md`.\n' >> "$OR/modes/audit.md"
expect "one-home: a Bob path that does not exist -> FAIL" 1 "names reference/gone.md, which does not exist in Bob" -- node "$OH" --root "$OR"
oh_base; printf 'See Appendix K.\n' >> "$OR/build-protocol-core.md"
expect "one-home: a reference to an appendix pointer -> FAIL" 1 "Appendix K. is a one-line pointer" -- node "$OH" --root "$OR"
oh_base; printf '\n## 3. Third\n\n<!-- Rule 9 -->\n\n9. c\n' >> "$OR/rules.md"
expect "one-home: a rule with no index row -> FAIL" 1 "Rule 9 has no row in the core's index" -- node "$OH" --root "$OR"
oh_base; printf '| 1. One | L01 | x |\n' > "$OR/audit-lenses/README.md"
expect "one-home: a lens missing from the lens README -> FAIL" 1 "L02 is not listed" -- node "$OH" --root "$OR"
oh_base; printf -- '---\nid: L03\n---\n' > "$OR/audit-lenses/L03-c.md"; printf '| 3. Three | L03 | z |\n' >> "$OR/audit-lenses/README.md"
printf 'Panel A: L01–L03\n' > "$OR/audit-lenses/_selection-rubric.md"
expect "one-home: an en-dash range names the lens inside it (L02)" 0 "one-home-check: OK" -- node "$OH" --root "$OR"
oh_base; printf 'Run `scripts/foo.sh <docs-dir>`.\n' >> "$OR/rules.md"
expect "one-home: a bare Bob command with arguments -> FAIL" 1 "scripts/foo.sh …. only works inside Bob" -- node "$OH" --root "$OR"
oh_base; mkdir -p "$OR/templates"; printf '{"note": "Check it with: node ~/.claude/skills/bob/../scripts/foo.sh"}\n' > "$OR/templates/t.json"
expect "one-home: a command in a .json template is judged too" 1 "templates/t.json:1" -- node "$OH" --root "$OR"
oh_base; mkdir -p "$OR/orchestrate"; printf 'Run `node <bob>/scripts/foo.sh <repo>`.\n' > "$OR/orchestrate/front-door.md"
expect "one-home: orchestrate/front-door.md naming a real <bob>/ path -> OK" 0 "one-home-check: OK" -- node "$OH" --root "$OR"
printf 'Run `node <bob>/orchestrate/native/next/gone.mjs <repo>`.\n' > "$OR/orchestrate/front-door.md"
expect "one-home: orchestrate/front-door.md naming a <bob>/ path that is not in Bob -> FAIL" 1 "orchestrate/front-door.md:1: <bob>/orchestrate/native/next/gone.mjs names" -- node "$OH" --root "$OR"
oh_base; printf 'Run `node ~/.claude/skills/bob/../scripts/foo.sh`.\n' >> "$OR/rules.md"
expect "one-home: node through the link (node does not follow it) -> FAIL" 1 "fails from a project" -- node "$OH" --root "$OR"
oh_base; printf 'Run `node "$(realpath ~/.claude/skills/bob/..)/scripts/foo.sh"`.\n' >> "$OR/rules.md"
expect "one-home: node with the realpath form -> OK" 0 "one-home-check: OK" -- node "$OH" --root "$OR"
oh_base; printf '```\nbash scripts/foo.sh\n```\n' >> "$OR/modes/audit.md"
expect "one-home: a short-form command inside a fenced block -> FAIL" 1 "modes/audit.md:3: .scripts/foo.sh. only works" -- node "$OH" --root "$OR"
oh_base; printf '## MODE: NEW — Steps\n\nNothing to hide.\n' >> "$OR/build-protocol-core.md"
expect "one-home: a SKIP entry that hides nothing -> FAIL" 1 "no longer hides anything" -- node "$OH" --root "$OR" --skip "$OS"
oh_base; printf '```\nscripts/foo.sh --all\n```\n' >> "$OR/modes/audit.md"
expect "one-home: a bare Bob command inside a fenced block -> FAIL" 1 "modes/audit.md:3: .scripts/foo.sh …. only works" -- node "$OH" --root "$OR"
oh_base; printf '[{"file":"rules.md","heading":"## 2","checks":["Bob paths"]}]\n' > "$TMP/oh-skip2.json"; printf '\n## 20. Later\n\nRun `bash scripts/foo.sh`.\n' >> "$OR/rules.md"
expect "one-home: a SKIP heading does not match a longer heading (## 2 vs ## 20)" 1 "rules.md:.*only works inside Bob" -- node "$OH" --root "$OR" --skip "$TMP/oh-skip2.json"
oh_base; printf 'Bob runs 3 ready-made audits.\n' > "$OR/README.md"
expect "one-home: a README audit count that is wrong -> FAIL" 1 "says 3 audits; there are 2 lens files" -- node "$OH" --root "$OR"
oh_base; printf '## MODE: NEW — Steps\n\nSee Appendix K.\n' >> "$OR/build-protocol-core.md"
expect "one-home: the NEW section's appendix wording is skipped (SKIP list)" 0 "one-home-check: OK" -- node "$OH" --root "$OR" --skip "$OS"
printf 'Run `bash scripts/foo.sh`.\n' >> "$OR/build-protocol-core.md"
expect "one-home: ...but its Bob paths are still judged" 1 "scripts/foo.sh. only works inside Bob" -- node "$OH" --root "$OR" --skip "$OS"

# ── 16. smoke tests: bob-update-check.sh · bob-stats.sh · repo-map.sh (D-032) ─
echo "bob-update-check.sh · bob-stats.sh · repo-map.sh"
expect "bob-update-check: one BOB_UPDATE line, never a failure" 0 "^BOB_UPDATE: status=[a-z]+" -- \
  env HOME="$TMP/uc-home" bash "$HERE/bob-update-check.sh" --force
SR="$TMP/stats"; newrepo "$SR"
git -C "$SR" commit -q --allow-empty -m "feat: a"; git -C "$SR" commit -q --allow-empty -m "fix: b"
expect "bob-stats: counts a labelled fix (1 of 2)" 0 "Labelled fixes: +1 +\\(50%\\)" -- bash -c "cd '$SR' && bash '$HERE/bob-stats.sh'"
mkdir -p "$SR/src"; : > "$SR/src/x.js"
expect "repo-map: writes docs/repo-map.md" 0 "" -- bash -c "cd '$SR' && bash '$HERE/repo-map.sh' >/dev/null && grep -q '^# Repo Map' docs/repo-map.md"

# ── 17. phase-report-check.mjs (D-033, Rule 4) ──────────────────────────────
echo "phase-report-check.mjs"
PR="$HERE/phase-report-check.mjs"; PD="$TMP/pr"; mkdir -p "$PD"
printf '## Phase [N] Report\n### [A] Built\n- [list everything built]\n### [C] Mocked — *include only if anything was stubbed*\n- [list stubs]\n### [A] Spec Deviations\n- [list EVERY difference]\n- [if none, say "None"]\n### [O] Decisions to Log\n- [optional]\n' > "$PD/tpl.md"
printf '## Phase 2 Report\n### Built\n- the login page\n### [A] Spec Deviations\n- None\n' > "$PD/good.md"
expect "phase-report: a filled report (no [C] or [O] sections) -> OK" 0 "phase-report-check: OK" -- node "$PR" "$PD/good.md" --template "$PD/tpl.md"
printf '## Phase 2 Report\n### Built\n- the login page\n' > "$PD/nodev.md"
expect "phase-report: Spec Deviations left out -> REFUSED (Rule 4)" 1 'missing the "spec deviations" section' -- node "$PR" "$PD/nodev.md" --template "$PD/tpl.md"
printf '## Phase 2 Report\n### Built\n- [list everything built]\n### Spec Deviations\n- None\n' > "$PD/ph.md"
expect "phase-report: a placeholder line left in -> REFUSED" 1 "still the template's placeholder: - \\[list everything built\\]" -- node "$PR" "$PD/ph.md" --template "$PD/tpl.md"
printf '## Phase 2 Report\n### Built\n- x\n### Mocked\n\n### Spec Deviations\n- None\n' > "$PD/c.md"
expect "phase-report: an empty [C] section -> REFUSED, asks for N/A" 1 'write "N/A — <reason>"' -- node "$PR" "$PD/c.md" --template "$PD/tpl.md"
printf '## Phase 2 Report\n### Built\n- x\n### Mocked\nN/A — nothing was stubbed\n### Spec Deviations\n- None\n' > "$PD/c2.md"
expect "phase-report: a [C] section marked N/A -> OK" 0 "phase-report-check: OK" -- node "$PR" "$PD/c2.md" --template "$PD/tpl.md"
expect "phase-report: Bob's own blank template -> REFUSED" 1 'the "built" section has nothing of its own' -- node "$PR" "$HERE/../templates/phase-report.md"
printf '## Phase 2 Report\n### Built\n*Signup form, /api/signup, users migration.*\n### Spec Deviations\n- None\n' > "$PD/it.md"
expect "phase-report: real text written in italics counts -> OK" 0 "phase-report-check: OK" -- node "$PR" "$PD/it.md" --template "$PD/tpl.md"
printf '## Phase 2 Report\n### 3.1 Built\n- x\n### 3.2 Spec Deviations\nN/A\n' > "$PD/na-a.md"
expect "phase-report: dotted numbers are read; N/A in an always-required section -> REFUSED" 1 'line 4: the "spec deviations" section has nothing of its own' -- node "$PR" "$PD/na-a.md" --template "$PD/tpl.md"
printf '## Phase 1 Report\n### Built\n- x\n### Spec Deviations: None\n### Assumptions Made\n- N/A — nothing assumed\n### Regression Check — N/A (phase 1, no earlier flows)\n' > "$PD/none.md"
expect "phase-report: None in a heading, N/A with a reason in [A] sections -> OK" 0 "phase-report-check: OK" -- node "$PR" "$PD/none.md" --template "$PD/tpl.md"
expect "phase-report: no report file -> cannot run (exit 2, not a pass)" 2 "not a pass" -- node "$PR" "$PD/missing.md"
printf '# Phase 2\n## 1. Built ✅\n- the login page\n## 2. Spec Deviations\n- None\n' > "$PD/h2.md"
expect "phase-report: level-2, numbered headings with a status mark -> OK" 0 "phase-report-check: OK" -- node "$PR" "$PD/h2.md" --template "$PD/tpl.md"
printf '## Phase 2 Report\n### Built\n- x\n### Mocked\n- *N/A — nothing stubbed* (say so explicitly if skipping).\n### Spec Deviations\n- No divergences found.\n' > "$PD/na.md"
expect "phase-report: an italic N/A line and \"No divergences found\" count -> OK" 0 "phase-report-check: OK" -- node "$PR" "$PD/na.md" --template "$PD/tpl.md"
printf '## Phase 2 Report\n### Acceptance Bar\n- login works\n### Built\n- x\n#### Backend\n- /api/login\n### Spec Deviations\n- None\n### Validation Results\n- all pass\n### Hot Path Results\n- login: PASS\n### Regression Check\n- phase 1 flows: PASS\n### Acceptance Gate — met\n- yes\n### Deploy Verification — N/A (no integrations touched)\n' > "$PD/short.md"
expect "phase-report: a short report with --abbreviated -> OK" 0 "phase-report-check: OK" -- node "$PR" "$PD/short.md" --abbreviated
expect "phase-report: --abbreviated reads its list from the template (Acceptance Bar is on it)" 1 'missing the "acceptance bar" section' -- bash -c "sed '/Acceptance Bar/,/^- login works/d' '$PD/short.md' > '$PD/short2.md' && node '$PR' '$PD/short2.md' --abbreviated"
expect "phase-report: ...the same short report checked in full -> REFUSED" 1 'missing the "implementation decisions" section' -- node "$PR" "$PD/short.md"
# A project that keeps a Capability Traceability Matrix must fill in its two sections (D-036, Phase Gates 16-17).
PM="$TMP/prm"; mkdir -p "$PM/docs/reports"; git init -q "$PM"; cp "$PD/short.md" "$PM/docs/reports/short.md"
printf '# Capability Traceability Matrix\n| Capability | Phase 1 | Works |\n|---|---|---|\n| sign in | E | e2e |\n' > "$PM/docs/matrix.md"
expect "phase-report: the project keeps a matrix, its sections are left out -> REFUSED" 1 'missing the "capability scoreboard" section — required because this project keeps a Capability Traceability Matrix' -- node "$PR" "$PM/docs/reports/short.md" --abbreviated
expect "phase-report: ...and Wiring and Simplicity is named too" 1 'missing the "wiring and simplicity" section' -- node "$PR" "$PM/docs/reports/short.md" --abbreviated
printf '### Capability Scoreboard\n- live 0 · e2e 1 · unwired 0 · partial 0 · none 0 — done 1 of 1\n### Wiring and Simplicity\n- Gate 17: no units of work\n' >> "$PM/docs/reports/short.md"
expect "phase-report: ...with both sections filled in -> OK, and says why they were needed" 0 'since the project keeps a capability matrix' -- node "$PR" "$PM/docs/reports/short.md" --abbreviated
expect "phase-report: no matrix in the project -> the two sections stay optional" 0 "phase-report-check: OK — $PD/short.md has every required section filled in$" -- node "$PR" "$PD/short.md" --abbreviated
expect "phase-report: --matrix names one that is not there -> cannot run (exit 2)" 2 "no matrix at" -- node "$PR" "$PD/short.md" --abbreviated --matrix "$PD/none-here.md"
expect "phase-report: --matrix names one -> its sections are required" 1 'missing the "capability scoreboard" section' -- node "$PR" "$PD/short.md" --abbreviated --matrix "$PM/docs/matrix.md"

# ── 18. autonomy-check.mjs (D-033, Rule 27) ─────────────────────────────────
echo "autonomy-check.mjs"
AC="$HERE/autonomy-check.mjs"
ac_base() {
  AD="$TMP/ac"; rm -rf "$AD"; mkdir -p "$AD/.claude/hooks" "$AD/.claude/agents"
  cat > "$AD/.claude/settings.json" <<'JSON'
{ "permissions": { "defaultMode": "default",
    "ask": ["Bash(git push:*)", "Bash(*deploy*)"],
    "deny": ["Bash(rm -rf:*)", "Bash(git push --force:*)", "Bash(git reset --hard:*)"] },
  "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/green-gate.sh\"" } ] } ] } }
JSON
  printf 'MAX_ATTEMPTS=8\nif [ "$n" -gt "$MAX_ATTEMPTS" ]; then exit 0; fi\nTEST_CMD="npm test"\n' > "$AD/.claude/hooks/green-gate.sh"
  printf -- '---\nname: reviewer\ntools: Read, Grep, Glob, Bash\n---\nReview.\n' > "$AD/.claude/agents/reviewer.md"
}
ac_base
expect "autonomy: deny/ask rules, bounded gate, read-only reviewer -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"defaultMode": "default"/"defaultMode": "auto"/' "$AD/.claude/settings.json"
expect "autonomy: defaultMode auto in the project file -> REFUSED (it is ignored)" 1 "Claude Code ignores in a project file" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"Bash(git reset --hard:\*)"/"Bash(ls:*)"/' "$AD/.claude/settings.json"
expect "autonomy: no deny rule for git reset --hard -> REFUSED" 1 'no rule for "git reset --hard"' -- node "$AC" "$AD"
ac_base; printf 'if grep -q stop_hook_active; then exit 0; fi\nTEST_CMD="npm test"\n' > "$AD/.claude/hooks/green-gate.sh"
expect "autonomy: a gate guarded only by stop_hook_active -> REFUSED" 1 "numeric retry limit it checks" -- node "$AC" "$AD"
ac_base; printf -- '---\nname: reviewer\ntools: Read, Edit, Bash\n---\n' > "$AD/.claude/agents/reviewer.md"
expect "autonomy: a reviewer that can Edit -> REFUSED" 1 "must not edit" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"permissions"/"env": { "PROD_DB_URL": "x" }, "permissions"/' "$AD/.claude/settings.json"
expect "autonomy: a production key in settings.env -> REFUSED" 1 "never give an autonomous run production" -- node "$AC" "$AD"
ac_base; sed -i.bak 's#"command": "bash#"command": "bash ~/.claude/hooks/notify.sh" } , { "type": "command", "command": "bash#' "$AD/.claude/settings.json"
expect "autonomy: an extra personal Stop hook in ~/.claude -> still OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf 'MAX_ATTEMPTS="${MAX_ATTEMPTS:-8}"\nif [ "$n" -gt "$MAX_ATTEMPTS" ]; then exit 0; fi\nTEST_CMD="npm test"\n' > "$AD/.claude/hooks/green-gate.sh"
expect "autonomy: an overridable retry limit (\${MAX:-8}) -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"permissions"/"env": { "PRODUCT_TOUR": "1", "ENABLE_LIVE_PREVIEW": "1" }, "permissions"/' "$AD/.claude/settings.json"
expect "autonomy: env keys that only contain PROD or LIVE inside a word -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"Bash(\*deploy\*)"/"Bash(vercel:*)"/' "$AD/.claude/settings.json"
expect "autonomy: deploy gated as vercel:* -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf -- '---\nname: reviewer\n---\nReview.\n' > "$AD/.claude/agents/reviewer.md"
expect "autonomy: a reviewer with no tools line (inherits Edit) -> REFUSED" 1 "has no tools: line" -- node "$AC" "$AD"
ac_base; printf -- '---\nname: reviewer\ntools:\n  - Read\n  - Edit\n---\n' > "$AD/.claude/agents/reviewer.md"
expect "autonomy: a reviewer whose tools list (YAML form) has Edit -> REFUSED" 1 "can use Edit" -- node "$AC" "$AD"
ac_base; sed -i.bak 's#"bash \\"$CLAUDE_PROJECT_DIR/.claude/hooks/green-gate.sh\\""#"\\"$CLAUDE_PROJECT_DIR\\"/.claude/hooks/green-gate.sh"#' "$AD/.claude/settings.json"
expect "autonomy: the docs' hook quoting \"\$CLAUDE_PROJECT_DIR\"/… -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf 'const MAX_ATTEMPTS = 8;\nif (n > MAX_ATTEMPTS) process.exit(0);\nconst TEST_CMD = "npm test";\n' > "$AD/.claude/hooks/green-gate.sh"
expect "autonomy: a retry limit written JavaScript-style (const X = 8; n > X) -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf 'max_attempts=8\n(( n >= max_attempts )) && exit 0\nTEST_CMD="npm test"\n' > "$AD/.claude/hooks/green-gate.sh"
expect "autonomy: a lower-case limit used without \$ -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"deny": \[[^]]*\]/"deny": ["Bash(rm:*)", "Bash(git push:*)", "Bash(git reset:*)"]/; s/"Bash(git push:\*)", "Bash(\*deploy\*)"/"Bash(*deploy*)"/' "$AD/.claude/settings.json"
expect "autonomy: stricter deny rules (rm:*, git push:*, git reset:*) cover the basics -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf -- '---\r\nname: reviewer\r\ntools: Read, Grep\r\n---\r\n' > "$AD/.claude/agents/reviewer.md"
expect "autonomy: a reviewer file with Windows line endings -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf -- '---\nname: reviewer\ndisallowedTools: Edit, Write, MultiEdit, NotebookEdit\n---\n' > "$AD/.claude/agents/reviewer.md"
expect "autonomy: a reviewer that disallows every editing tool -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf 'n=$(( $(cat f 2>/dev/null || echo 0) + 1 ))\nif [ "$n" -ge 8 ]; then exit 0; fi\nTEST_CMD="npm test"\n' > "$AD/.claude/hooks/green-gate.sh"
expect "autonomy: a limit written as a plain number (-ge 8) -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf 'TIMEOUT_LIMIT=30\ntimeout $TIMEOUT_LIMIT npm test || exit 2\n' > "$AD/.claude/hooks/green-gate.sh"
expect "autonomy: a LIMIT variable that is never compared is not a retry limit -> REFUSED" 1 "numeric retry limit" -- node "$AC" "$AD"
ac_base; printf 'MAX_ATTEMPTS=8\nif [ "$n" -lt "$MAX_ATTEMPTS" ]; then npm test || exit 2; fi\n' > "$AD/.claude/hooks/green-gate.sh"
expect "autonomy: a limit written as 'less than' (-lt \$MAX_ATTEMPTS) -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"permissions"/"env": { "VITE_LIVE_RELOAD_URL": "x" }, "permissions"/' "$AD/.claude/settings.json"
expect "autonomy: a dev-only LIVE setting that is not a key or secret -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"permissions"/"env": { "PROD_URL": "https:\/\/example.com", "SKIP_PROD_DEPLOY": "1" }, "permissions"/' "$AD/.claude/settings.json"
expect "autonomy: PROD in a setting that is not a secret (PROD_URL, SKIP_PROD_DEPLOY) -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; printf '\xef\xbb\xbf\n---\nname: reviewer\ntools: Read, Grep\n---\n' > "$AD/.claude/agents/reviewer.md"
expect "autonomy: a reviewer file starting with a BOM and a blank line -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"Bash(git push --force:\*)"/"Bash(git push --force-with-lease:*)"/' "$AD/.claude/settings.json"
expect "autonomy: deny --force-with-lease does not cover git push --force -> REFUSED" 1 'no rule for "git push --force"' -- node "$AC" "$AD"
ac_base; sed -i.bak 's/"Bash(git push --force:\*)"/"Bash(git push -f:*)", "Bash(git push * --force)"/' "$AD/.claude/settings.json"
expect "autonomy: deny git push -f and a wildcard rule cover git push --force -> OK" 0 "autonomy-check: OK" -- node "$AC" "$AD"
mkdir -p "$TMP/ac-none"
mkdir -p "$TMP/ac-bare/.claude"; printf '{"permissions":{}}\n' > "$TMP/ac-bare/.claude/settings.json"
expect "autonomy: settings but no Stop hook and no reviewer -> not set up (exit 2, not six failures)" 2 "not set up for supervised autonomy" -- node "$AC" "$TMP/ac-bare"
expect "autonomy: no settings file -> cannot run (exit 2, not a pass)" 2 "Not a pass" -- node "$AC" "$TMP/ac-none"
AI="$TMP/ac-init"; mkdir -p "$AI"; printf '[user]\n\tname = selftest\n\temail = selftest@example.com\n[commit]\n\tgpgsign = false\n' > "$TMP/ac-gitconfig"
(cd "$AI" && GIT_CONFIG_GLOBAL="$TMP/ac-gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" p >/dev/null 2>&1)
expect "autonomy: a fresh bob-init project -> only the unset test command is refused" 1 "\\[5\\] .*placeholder test command" -- node "$AC" "$AI/p"
expect "autonomy: ...and nothing else in it is refused" 0 "" -- bash -c "node '$AC' '$AI/p' | grep -c '✗' | grep -qx 1"

# ── 19. run-commands-check.mjs (D-033, Rule 26) ─────────────────────────────
echo "run-commands-check.mjs"
RC="$HERE/run-commands-check.mjs"; RD="$TMP/rc"; newrepo "$RD"; mkdir -p "$RD/jobs" "$RD/web/scripts" "$RD/.github/workflows" "$RD/pkg" "$RD/tools" "$RD/bin"
printf 'import sys\n\ndef main():\n    print(1)\n\nif __name__ == "__main__":\n    main()\n' > "$RD/jobs/nightly.py"
cp "$RD/jobs/nightly.py" "$RD/pkg/job.py"; cp "$RD/jobs/nightly.py" "$RD/pkg/entry.py"; : > "$RD/pkg/__init__.py"
printf 'console.log(1)\n' > "$RD/server.js"; printf 'echo\n' > "$RD/web/scripts/build.sh"; printf 'x\n' > "$RD/notes.md"
printf 'echo\n' > "$RD/run.sh"; printf 'echo\n' > "$RD/tools/run.sh"; printf 'old\n' > "$RD/old.py"
printf '#!/bin/sh\necho\n' > "$RD/bin/serve"; chmod +x "$RD/bin/serve"
printf '{"scripts":{"start":"cross-env NODE_ENV=production node server.js","nightly":"(cd jobs && python3 nightly.py) || true","serve":"bin/serve"},"files":["old.py"]}\n' > "$RD/package.json"
printf 'on:\n  push:\n    paths: ["old.py", "src/**"]\njobs:\n    build:\n        defaults:\n            run:\n                working-directory: web\n        steps:\n            - run: bash scripts/build.sh  # replaces old.py\n            - run: python -m pkg.job\n' > "$RD/.github/workflows/ci.yml"
printf 'tools:\n\tbash tools/run.sh\n' > "$RD/Makefile"
printf '[project.scripts]\nentry = "pkg.entry:main"\n[tool.ruff]\nexclude = ["old.py"]\n' > "$RD/pyproject.toml"
git -C "$RD" add -A; git -C "$RD" commit -q -m "base"; RB="$(git -C "$RD" rev-parse HEAD)"
printf 'x\n' >> "$RD/notes.md"
expect "run-commands: on main without --base, even with an uncommitted edit -> cannot judge (exit 2)" 2 "no branch point to compare with" -- node "$RC" "$RD"
git -C "$RD" checkout -q -- notes.md
expect "run-commands: nothing moved -> OK (any command shape)" 0 "0 script\\(s\\) moved or deleted" -- node "$RC" "$RD" --base "$RB"
git -C "$RD" rm -q server.js
expect "run-commands: a deleted file a wrapped package script still runs -> REFUSED" 1 'package.json:scripts.start still names server.js, which this change deleted' -- node "$RC" "$RD" --base "$RB"
expect "run-commands: ...the same with --base=REF before the folder" 1 'still names server.js' -- node "$RC" --base="$RB" "$RD"
git -C "$RD" checkout -q "$RB" -- server.js
git -C "$RD" mv web/scripts/build.sh web/scripts/make.sh
expect "run-commands: a moved file a workflow runs from its working folder -> REFUSED" 1 'ci.yml:10 still names web/scripts/build.sh, which this change moved to web/scripts/make.sh' -- node "$RC" "$RD" --base "$RB"
sed -i.bak 's#scripts/build.sh#scripts/make.sh#' "$RD/.github/workflows/ci.yml"; rm -f "$RD/.github/workflows/ci.yml.bak"
expect "run-commands: ...and once the workflow names the new path -> OK" 0 "run-commands-check: OK" -- node "$RC" "$RD" --base "$RB"
printf 'from jobs.core import main\n__all__ = ["main"]\n# if __name__ == "__main__":\n' > "$RD/jobs/nightly.py"
expect "run-commands: a run file that lost its __main__ block (a commented one does not count; run via cd) -> REFUSED" 1 'names jobs/nightly.py, which lost its .if __name__' -- node "$RC" "$RD" --base "$RB"
git -C "$RD" checkout -q "$RB" -- jobs/nightly.py
printf 'from pkg.impl import main\n' > "$RD/pkg/job.py"
expect "run-commands: a module run with python -m that lost its __main__ block -> REFUSED" 1 'ci.yml:11 names pkg/job.py, which lost its' -- node "$RC" "$RD" --base "$RB"
git -C "$RD" checkout -q "$RB" -- pkg/job.py
printf 'def main():\n    print(1)\n' > "$RD/pkg/entry.py"
expect "run-commands: a pyproject entry point losing its __main__ block is fine (it calls the function) -> OK" 0 "run-commands-check: OK" -- node "$RC" "$RD" --base "$RB"
git -C "$RD" checkout -q "$RB" -- pkg/entry.py
git -C "$RD" rm -q old.py run.sh notes.md
expect "run-commands: deleted files named only in paths: filters, a files list, a comment, a tool config, or under another folder's same name -> OK" 0 "run-commands-check: OK — .*script\\(s\\) moved or deleted" -- node "$RC" "$RD" --base "$RB"
git -C "$RD" checkout -q "$RB" -- old.py run.sh notes.md
git -C "$RD" rm -q bin/serve
expect "run-commands: a deleted executable with no extension a script still runs -> REFUSED" 1 'still names bin/serve' -- node "$RC" "$RD" --base "$RB"
git -C "$RD" checkout -q "$RB" -- bin/serve
git -C "$RD" rm -q --cached server.js; printf 'server.js\n' >> "$RD/.gitignore"
expect "run-commands: a build output taken out of git but still on disk is not 'deleted' -> OK" 0 "run-commands-check: OK" -- node "$RC" "$RD" --base "$RB"
T0="$TMP/rc-noconfig"; newrepo "$T0"; printf '# notes\n' > "$T0/README.md"; git -C "$T0" add -A; git -C "$T0" commit -q -m base; T0B="$(git -C "$T0" rev-parse HEAD)"; git -C "$T0" checkout -q -b change; printf 'more\n' >> "$T0/README.md"; git -C "$T0" commit -qam more
expect "run-commands: no run config at all -> cannot judge (exit 2), not OK (Rule 29)" 2 "cannot judge — no run config" -- node "$RC" "$T0" --base "$T0B"
T2="$TMP/rc-ts"; newrepo "$T2"; mkdir -p "$T2/src" "$T2/app" "$T2/tests"; printf 'dist/\n' > "$T2/.gitignore"
printf 'console.log(1)\n' > "$T2/src/index.js"
printf 'app = 1\nif __name__ == "__main__":\n    run(app)\n' > "$T2/app/main.py"; : > "$T2/app/__init__.py"
printf 'import unittest\nif __name__ == "__main__":\n    unittest.main()\n' > "$T2/tests/test_api.py"
printf '{"main":"dist/index.js","scripts":{"start":"node dist/index.js","test":"pytest tests/test_api.py"}}\n' > "$T2/package.json"
printf 'FROM python\nCMD ["uvicorn", "app.main:app"]\n' > "$T2/Dockerfile"
git -C "$T2" add -A; git -C "$T2" commit -q -m base; git -C "$T2" checkout -q -b change
git -C "$T2" mv src/index.js src/index.ts
printf 'app = 1\n' > "$T2/app/main.py"; printf 'import unittest\n' > "$T2/tests/test_api.py"
expect "run-commands: a .js → .ts move whose build output keeps the name, and run blocks dropped from imported files (uvicorn app.main:app, pytest) -> OK" 0 "run-commands-check: OK" -- node "$RC" "$T2"
T3="$TMP/rc-r6"; newrepo "$T3"; mkdir -p "$T3/lib" "$T3/scripts" "$T3/jobs" "$T3/.github/workflows"
printf 'module.exports = 1\n' > "$T3/lib/foo.js"; printf 'echo\n' > "$T3/scripts/deploy.sh"; printf 'echo\n' > "$T3/build.sh"
printf 'if __name__ == "__main__":\n    print(1)\n' > "$T3/jobs/job.py"
printf '{"main":"lib/foo.js"}\n' > "$T3/package.json"
printf 'on:\n  push:\n    paths:\n    - scripts/deploy.sh\njobs:\n  t:\n    steps:\n      - run: ./build.sh\n' > "$T3/.github/workflows/ci.yml"
printf 'job:\n\t.venv/bin/python -X dev jobs/job.py\n\t$(PYTHON) jobs/job.py\n' > "$T3/Makefile"
git -C "$T3" add -A; git -C "$T3" commit -q -m base; git -C "$T3" checkout -q -b change
mkdir -p "$T3/src"; git -C "$T3" mv lib/foo.js src/foo.ts; printf 'lib/\n' > "$T3/.gitignore"; printf 'module.exports = 1\n' > "$T3/lib/foo.js"
git -C "$T3" rm -q scripts/deploy.sh; mkdir -p "$T3/scripts"; git -C "$T3" mv build.sh scripts/build.sh
printf 'jobs:\n  t:\n    steps:\n      - working-directory: scripts\n        run: ./build.sh\n' > "$T3/.github/workflows/ci.yml"
expect "run-commands: a rename into rebuilt output, a zero-indented paths: list, a script moved with its run folder -> OK" 0 "run-commands-check: OK" -- node "$RC" "$T3"
printf 'from jobs.core import run\n' > "$T3/jobs/job.py"
expect "run-commands: lost run block run by .venv/bin/python -X dev and by \$(PYTHON) -> REFUSED twice" 1 "REFUSED — 2 run config line" -- node "$RC" "$T3"
git -C "$T3" checkout -q main 2>/dev/null || true
T4="$TMP/rc-ff"; newrepo "$T4"; printf 'echo\n' > "$T4/a.sh"; printf '{"scripts":{"a":"bash a.sh"}}\n' > "$T4/package.json"
git -C "$T4" add -A; git -C "$T4" commit -q -m base; git -C "$T4" checkout -q -b feat; git -C "$T4" rm -q a.sh; git -C "$T4" commit -q -m "drop a.sh"; git -C "$T4" branch -q -f main feat
expect "run-commands: a branch already fast-forwarded into main, no --base -> cannot judge (exit 2), not a silent pass" 2 "adds nothing to main" -- node "$RC" "$T4"
T5="$TMP/rc-r7"; newrepo "$T5"; mkdir -p "$T5/jobs" "$T5/tests" "$T5/bin" "$T5/pkg/cli" "$T5/.github/workflows"
printf 'if __name__ == "__main__":\n    print(1)\n' > "$T5/jobs/report.py"
printf 'import unittest\nif __name__ == "__main__":\n    unittest.main()\n' > "$T5/tests/test_core.py"
printf '#!/bin/sh\necho\n' > "$T5/bin/test"; chmod +x "$T5/bin/test"; printf 'def main():\n    pass\n' > "$T5/pkg/cli/__init__.py"; : > "$T5/pkg/__init__.py"
printf 'jobs:\n  test:\n    defaults:\n      run:\n        working-directory: jobs\n    steps:\n      - run: python report.py\n      - run: npm test\n' > "$T5/.github/workflows/ci.yml"
printf 'test:\n\tpython -m pytest tests/test_core.py -q\n' > "$T5/Makefile"
printf '[project.scripts]\nx = "pkg.cli:main"\n' > "$T5/pyproject.toml"
git -C "$T5" add -A; git -C "$T5" commit -q -m base; git -C "$T5" checkout -q -b change
printf 'import unittest\n' > "$T5/tests/test_core.py"; git -C "$T5" rm -q bin/test
expect "run-commands: run block dropped from a test run by python -m pytest, an extensionless bin/test deleted while 'test' is a job name -> OK" 0 "run-commands-check: OK" -- node "$RC" "$T5"
mkdir -p "$T5/jobs/core"; git -C "$T5" mv jobs/report.py jobs/core/report.py
expect "run-commands: a file moved to a sub-folder under the same name, named by bare name from an untouched workflow line -> REFUSED" 1 'ci.yml:7 still names jobs/report.py, which this change moved to jobs/core/report.py' -- node "$RC" "$T5"
git -C "$T5" mv jobs/core/report.py jobs/report.py; git -C "$T5" rm -q pkg/cli/__init__.py
expect "run-commands: a package __init__.py an entry point still names (pkg.cli:main) is deleted -> REFUSED" 1 'pyproject.toml:2 still names pkg/cli/__init__.py' -- node "$RC" "$T5"
T6="$TMP/rc-r8"; newrepo "$T6"; mkdir -p "$T6/mypkg" "$T6/app" "$T6/.github/workflows"
printf 'print(1)\n' > "$T6/test.py"; printf 'print(1)\n' > "$T6/build.py"; printf 'print(1)\n' > "$T6/worker.py"; printf 'print(1)\n' > "$T6/api.py"
printf 'def main():\n    pass\n' > "$T6/mypkg/cli.py"; : > "$T6/mypkg/__init__.py"
printf 'jobs:\n  test:\n    steps:\n      - run: python -m pytest\n      - run: python -m build\n' > "$T6/.github/workflows/ci.yml"
printf 'services:\n  worker:\n    command: python worker.py\n' > "$T6/docker-compose.yml"
printf '[project.scripts]\nmycli = "mypkg.cli:main"\n' > "$T6/pyproject.toml"
printf 'FROM python\nCMD ["python", "api.py"]\n' > "$T6/Dockerfile.prod"
git -C "$T6" add -A; git -C "$T6" commit -q -m base; git -C "$T6" checkout -q -b change
git -C "$T6" rm -q test.py; git -C "$T6" mv worker.py app/worker.py; sed -i.bak 's#python worker.py#python app/worker.py#' "$T6/docker-compose.yml"; rm -f "$T6/docker-compose.yml.bak"
mkdir -p "$T6/mypkg/cli"; git -C "$T6" mv mypkg/cli.py mypkg/cli/__init__.py
expect "run-commands: YAML keys named like a script (test:, worker:), a module turned into a package -> OK" 0 "run-commands-check: OK" -- node "$RC" "$T6"
git -C "$T6" rm -q api.py
expect "run-commands: a Dockerfile.prod that still runs a deleted file -> REFUSED" 1 'Dockerfile.prod:2 still names api.py' -- node "$RC" "$T6"
git -C "$T6" checkout -q HEAD -- api.py; git -C "$T6" rm -q build.py
expect "run-commands: deleting a root build.py that \`python -m build\` ran (a local module shadows the tool) -> REFUSED" 1 'ci.yml:5 still names build.py' -- node "$RC" "$T6"
T7="$TMP/rc-r9"; newrepo "$T7"; mkdir -p "$T7/jobs" "$T7/src/lib" "$T7/services/api/app" "$T7/.github/workflows"
printf 'if __name__ == "__main__":\n    print(1)\n' > "$T7/jobs/report.py"; cp "$T7/jobs/report.py" "$T7/services/api/app/job.py"; : > "$T7/services/api/app/__init__.py"
printf 'module.exports = 1\n' > "$T7/src/lib/index.js"; printf '{"main":"index.js"}\n' > "$T7/package.json"
printf 'jobs:\n  weekly:\n    steps:\n      - working-directory: jobs\n        run: python report.py\n' > "$T7/.github/workflows/ci.yml"
printf 'report:\n\tcd jobs && python report.py\n' > "$T7/Makefile"
printf 'FROM python\nCMD python -m app.job\n' > "$T7/services/api/Dockerfile"
git -C "$T7" add -A; git -C "$T7" commit -q -m base; git -C "$T7" checkout -q -b change
git -C "$T7" mv src/lib/index.js src/lib/index.ts
expect "run-commands: npm's default \"main\": \"index.js\" does not stand for src/lib/index.js -> OK" 0 "run-commands-check: OK" -- node "$RC" "$T7"
mkdir -p "$T7/jobs/core"; cp "$T7/jobs/report.py" "$T7/jobs/core/report.py"; printf 'from jobs.core.report import *\n' > "$T7/jobs/report.py"
expect "run-commands: the wrap — old file made a shim beside a same-named new one — still run via working-directory and cd -> REFUSED twice" 1 "REFUSED — 2 run config line" -- node "$RC" "$T7"
git -C "$T7" checkout -q HEAD -- jobs/report.py; printf 'from app.impl import *\n' > "$T7/services/api/app/job.py"
expect "run-commands: a monorepo service's python -m module (read from its own folder) lost its run block -> REFUSED" 1 'services/api/Dockerfile:2 names services/api/app/job.py' -- node "$RC" "$T7"
T8="$TMP/rc-r10"; newrepo "$T8"; mkdir -p "$T8/jobs"
printf 'if __name__ == "__main__":\n    print(1)\n' > "$T8/jobs/report.py"; : > "$T8/jobs/__init__.py"; printf 'app = 1\n' > "$T8/app.py"
printf 'FROM python\nCMD ["python", "jobs/report.py"]\n' > "$T8/Dockerfile"
printf 'services:\n  r:\n    command: ["python", "-m", "jobs.report"]\n' > "$T8/compose.yml"
printf 'image:\n\tdocker build -t app:latest .\n' > "$T8/Makefile"; printf 'web: gunicorn app:app\n' > "$T8/Procfile"
git -C "$T8" add -A; git -C "$T8" commit -q -m base; git -C "$T8" checkout -q -b change
git -C "$T8" mv app.py server.py; printf 'web: gunicorn server:app\n' > "$T8/Procfile"
expect "run-commands: a docker image tag (app:latest) is not a module; the Procfile was updated -> OK" 0 "run-commands-check: OK" -- node "$RC" "$T8"
printf 'from jobs.impl import *\n' > "$T8/jobs/report.py"
expect "run-commands: lost run block run from Docker and compose list-form commands -> REFUSED twice" 1 "REFUSED — 2 run config line" -- node "$RC" "$T8"
printf 'if "__main__" == __name__:\n    print(1)\n' > "$T8/jobs/report.py"
expect "run-commands: the reversed comparison (\"__main__\" == __name__) is still a run block -> OK" 0 "run-commands-check: OK" -- node "$RC" "$T8"
expect "run-commands: --base with no commit -> cannot run (exit 2)" 2 "needs a commit" -- node "$RC" "$T3" --base
expect "run-commands: an unknown base commit -> cannot run (exit 2)" 2 "cannot be found" -- node "$RC" "$RD" --base nope
SH="$TMP/rc-shallow"; git clone -q --depth 1 "file://$RD" "$SH" 2>/dev/null; git -C "$SH" checkout -q --detach; git -C "$SH" branch -q -D main; git -C "$SH" remote remove origin
expect "run-commands: a shallow detached clone with no main, no --base -> cannot judge (exit 2)" 2 "cannot tell where this change starts" -- node "$RC" "$SH"
mkdir -p "$TMP/rc-none"
expect "run-commands: not a git repository -> cannot run (exit 2, not a pass)" 2 "not a git repository" -- node "$RC" "$TMP/rc-none"

# ── 20. recurrence-check.mjs (D-033, Rule 31) ───────────────────────────────
echo "recurrence-check.mjs"
RQ="$HERE/recurrence-check.mjs"; QR="$TMP/rq"; newrepo "$QR"
git -C "$QR" commit -q --allow-empty -m "init"
expect "recurrence: no Class: lines yet -> cannot judge (exit 2, not a pass)" 2 'carries a "Class:" line yet' -- node "$RQ" "$QR"
git -C "$QR" commit -q --allow-empty -m "fix: empty read" -m "Class: read error as missing
Rung: 1"
expect "recurrence: a class fixed once -> OK" 0 "1 class\\(es\\) named in fix commits, 0 recurring" -- node "$RQ" "$QR"
git -C "$QR" commit -q --allow-empty -m "fix: empty read again" -m "Class: Read-error-as-missing
Rung: 2"
expect "recurrence: fixed twice, newest at rung 2 -> REFUSED" 1 'class "read-error-as-missing" has been fixed 2 times' -- node "$RQ" "$QR"
git -C "$QR" commit -q --allow-empty -m "fix: four-state result type" -m "closed at rung 4: the type cannot hold the bad state" -m "Class: read-error-as-missing"
expect "recurrence: newest fix closed at rung 4 -> OK" 0 "1 recurring, each closed at rung 3 or 4" -- node "$RQ" "$QR"
git -C "$QR" commit -q --allow-empty -m "docs: how to write the lines" -m 'For example:
```
Class: read-error-as-missing
Rung: 1
```' -m "See Rule 31."
expect "recurrence: a Class: line quoted in a docs commit is not a fix -> still OK" 0 "1 recurring, each closed at rung 3 or 4" -- node "$RQ" "$QR"
git -C "$QR" commit -q --allow-empty -m "fix: retry the read" -m "Class: slow-read
Rung: 1" -m "Co-Authored-By: Someone <someone@example.com>"
git -C "$QR" commit -q --allow-empty -m "fix: retry the read again" -m "Class: slow-read
Rung: 2" -m "Co-Authored-By: Someone <someone@example.com>"
expect "recurrence: Class/Rung lines above a Co-Authored-By line are read -> REFUSED (slow-read twice, rung 2)" 1 'class "slow-read" has been fixed 2 times' -- node "$RQ" "$QR"
git -C "$QR" commit -q --allow-empty -m "fix: make the slow read impossible" -m "Class: slow-read
Rung: 4"
git -C "$QR" commit -q --allow-empty -m "fix: two at once" -m "Class: stale-cache, read-error-as-missing
Rung: 1"
expect "recurrence: a comma list names two classes; the repeat one at rung 1 -> REFUSED" 1 'class "read-error-as-missing" has been fixed 4 times' -- node "$RQ" "$QR"
git -C "$QR" commit -q --allow-empty -m "docs: name the class" -m "Class: slow-read"
expect "recurrence: a later commit that names the class with no rung does not reset it (slow-read stays closed at rung 4)" 0 "" -- bash -c "! node '$RQ' '$QR' | grep -q 'class .slow-read.'"
Q2="$TMP/rq2"; newrepo "$Q2"
git -C "$Q2" commit -q --allow-empty -m "fix: a" -m "Class: stale-cache.
Rung: 1"
git -C "$Q2" commit -q --allow-empty -m "fix: b" -m "Class: Stale-Cache
Rung: R3 (fresh-context review)"
expect "recurrence: 'stale-cache.' and 'Stale-Cache' are one class; 'R3 (…)' reads as rung 3 -> OK" 0 "1 recurring, each closed at rung 3 or 4" -- node "$RQ" "$Q2"
expect "recurrence: --since=DATE with nothing after it -> cannot judge (exit 2)" 2 "since 2099-01-01" -- node "$RQ" "$Q2" --since=2099-01-01
Q3="$TMP/rq3"; newrepo "$Q3"
expect "recurrence: a repo with no commits -> says so (exit 2)" 2 "has no commits yet" -- node "$RQ" "$Q3"
expect "recurrence: --since with no date -> cannot run (exit 2)" 2 "needs a date" -- node "$RQ" "$Q2" --since
Q4="$TMP/rq4"; newrepo "$Q4"; git -C "$Q4" commit -q --allow-empty -m "docs" -m "Class: slow-read"
expect "recurrence: Class: lines but no Rung: anywhere -> says so (exit 2)" 2 "none records a Rung: line" -- node "$RQ" "$Q4"
expect "recurrence: not a git repo -> cannot run (exit 2)" 2 "not a git repository" -- node "$RQ" "$TMP/rc-none"

# ── 21. rule-tags-check.mjs (D-033, Rule 33) ────────────────────────────────
echo "rule-tags-check.mjs"
RT="$HERE/rule-tags-check.mjs"
rt_base() {
  TR="$TMP/rt"; rm -rf "$TR"; mkdir -p "$TR/scripts" "$TR/.github/workflows"
  printf '| 1 | First | `SCRIPT` | 1 |\n| 2 | Second | `PROSE` | 1 |\n' > "$TR/build-protocol-core.md"
  printf '## 1. Group\n\n<!-- Rule 1 -->\n\n1. **First.** Checked by `scripts/x.mjs`.\n\n<!-- Rule 2 -->\n\n2. **Second.**\n' > "$TR/rules.md"
  : > "$TR/scripts/x.mjs"; : > "$TR/scripts/selftest-gate-scripts.sh"
  printf 'jobs:\n  t:\n    steps:\n      - run: node scripts/x.mjs\n' > "$TR/.github/workflows/ci.yml"
}
rt_base
expect "rule-tags: a SCRIPT rule whose script exists and runs in CI -> OK" 0 "1 of 2 rules have no script at all" -- node "$RT" --root "$TR"
rt_base; printf 'jobs: {}\n' > "$TR/.github/workflows/ci.yml"
expect "rule-tags: a script nothing runs -> FAIL" 1 "neither CI nor the self-test ever runs it" -- node "$RT" --root "$TR"
rt_base; printf 'jobs:\n  t:\n    steps:\n      # node scripts/x.mjs is checked elsewhere\n      - run: echo hi\n' > "$TR/.github/workflows/ci.yml"
expect "rule-tags: a script named only in a comment -> FAIL" 1 "neither CI nor the self-test ever runs it" -- node "$RT" --root "$TR"
rt_base; printf 'jobs:\n  t:\n    steps:\n      - run: node scripts/foo-x.mjs\n' > "$TR/.github/workflows/ci.yml"
expect "rule-tags: running a different script (foo-x.mjs) does not count for x.mjs -> FAIL" 1 "neither CI nor the self-test ever runs it" -- node "$RT" --root "$TR"
rt_base; rm "$TR/scripts/x.mjs"
expect "rule-tags: a named script that does not exist -> FAIL" 1 "scripts/x.mjs, which does not exist" -- node "$RT" --root "$TR"
rt_base; printf '## 1. Group\n\n<!-- Rule 1 -->\n\n1. **First.**\n\n<!-- Rule 2 -->\n\n2. **Second.**\n' > "$TR/rules.md"
expect "rule-tags: a SCRIPT tag whose rule names no script -> FAIL" 1 "names no script" -- node "$RT" --root "$TR"
expect "rule-tags: Bob's own tags are all true" 0 "rule-tags-check: OK" -- node "$RT"

# ── 22. bob-doctor.sh: the two design skills (D-033) ─────────────────────────
echo "bob-doctor.sh"
DH="$TMP/doc-home"; mkdir -p "$DH/.claude/skills"; ln -s "$(cd "$HERE/.." && pwd -P)/skill" "$DH/.claude/skills/bob"
expect "bob-doctor: design skills not linked -> a warning with the line to paste" 0 "design-gallery is not installed.*ln -s" -- env HOME="$DH" bash "$HERE/bob-doctor.sh"
ln -s "$(cd "$HERE/.." && pwd -P)/skills/design-gallery" "$DH/.claude/skills/design-gallery"
expect "bob-doctor: a linked design skill -> reported as linked" 0 "design-gallery linked" -- env HOME="$DH" bash "$HERE/bob-doctor.sh"

# ── 23. templates/wired.test.mjs: Phase Gate 17, nothing built sits unused (D-036) ──
echo "templates/wired.test.mjs"
WT="$TMP/wired"
wired_base() {
  rm -rf "$WT"; mkdir -p "$WT/src" "$WT/test"
  cp "$HERE/../templates/wired.test.mjs" "$WT/test/wired.test.mjs"
  printf '#!/usr/bin/env node\nimport { syncJob } from "./jobs.mjs";\nawait syncJob();\n' > "$WT/src/main.mjs"
  printf 'export async function syncJob() { return 1; }\nexport function cleanupJob() { return 2; }\n' > "$WT/src/jobs.mjs"
}
# unwired <name> <reason>: list a unit in the copy's UNWIRED block.
unwired() { perl -pi -e "s|^export const UNWIRED = Object.freeze\\(\\{|export const UNWIRED = Object.freeze({\\n  $1: '$2',|" "$WT/test/wired.test.mjs"; }
wired_base
expect "wired: a built job nothing runs -> FAIL, named" 1 "cleanupJob \\(src/jobs.mjs\\)" -- node --test "$WT/test/wired.test.mjs"
unwired cleanupJob 'C-3: the cleanup schedule is not built yet'
expect "wired: the same job listed with its row -> pass" 0 "" -- node --test "$WT/test/wired.test.mjs"
wired_base; unwired cleanupJob 'later'
expect "wired: listed without a row -> FAIL" 1 "say which roadmap row" -- node --test "$WT/test/wired.test.mjs"
wired_base; unwired cleanupJob 'C-3: the cleanup schedule'
printf '#!/usr/bin/env node\nimport { syncJob, cleanupJob } from "./jobs.mjs";\nawait syncJob(); cleanupJob();\n' > "$WT/src/main.mjs"
expect "wired: a listed job that is now run -> FAIL as stale" 1 "take it off UNWIRED" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'import { syncJob } from "./jobs.mjs";\nawait syncJob();\n' > "$WT/src/main.mjs"
expect "wired: no entry point -> FAIL, cannot judge" 1 "cannot judge: no entry point" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'export const x = 1;\n' > "$WT/src/jobs.mjs"; printf '#!/usr/bin/env node\nimport { x } from "./jobs.mjs";\n' > "$WT/src/main.mjs"
expect "wired: no unit of work in the source -> FAIL, cannot judge" 1 "cannot judge: no unit of work" -- node --test "$WT/test/wired.test.mjs"
wired_base; rm "$WT/src/main.mjs"
printf '#!/usr/bin/env node\nconst { syncJob } = require("./jobs");\nconst j = require("./more");\nsyncJob();\n' > "$WT/src/main.js"
printf 'function cleanupJob() {}\nconst more = () => cleanupJob();\nexport { cleanupJob };\nexport default more;\n' > "$WT/src/more.mjs"
printf 'export const syncJob = async () => 1;\n' > "$WT/src/jobs.mjs"; printf 'export * from "./more.mjs";\n' > "$WT/src/more.js"
expect "wired: require, a path with no extension and an export list -> all found and run" 0 "" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'export async function syncJob() { return 1; }\n// cleanupJob() runs from the nightly schedule\nexport function cleanupJob() { return 2; }\n' > "$WT/src/jobs.mjs"
expect "wired: a unit named only in a comment is not run -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'import { cleanupJob } from "../src/jobs.mjs";\ncleanupJob();\n' > "$WT/test/jobs.test.mjs"
expect "wired: a unit only a test calls is not run -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
# Healthy shapes a fresh review found the first version failing (false alarms), all in one project.
wired_base; mkdir -p "$WT/src/tasks"
printf '#!/usr/bin/env node\nimport nightlyJob, { syncJob } from "./jobs.mjs";\nimport { reportJob } from "./tasks";\nconst { mailJob } = require("./mail");\nimport "./register.mjs";\nawait syncJob(); nightlyJob(); reportJob(); mailJob();\n' > "$WT/src/main.mjs"
printf 'export async function syncJob() { return 1; }\nexport const cleanupJob = () => 2;\nexport function runAll() { cleanupJob(); }\nexport default async function nightlyJob() { runAll(); }\n' > "$WT/src/jobs.mjs"
printf 'export * from "./report.mjs";\n' > "$WT/src/tasks/index.mjs"; printf 'export function reportJob() {}\n' > "$WT/src/tasks/report.mjs"
printf 'function mailJob() {}\nmodule.exports = { mailJob };\n' > "$WT/src/mail.js"; printf 'export function hookHandler() {}\nhookHandler();\n' > "$WT/src/register.mjs"
expect "wired: default import, folder re-export, arrow used in its own file, CommonJS, side-effect import -> pass" 0 "" -- node --test "$WT/test/wired.test.mjs"
# Broken shapes the first version passed (missed): each must fail and name cleanupJob.
wired_base; printf '#!/usr/bin/env node\nimport { syncJob, cleanupJob } from "./jobs.mjs";\nawait syncJob();\n' > "$WT/src/main.mjs"
expect "wired: imported but never used -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf '#!/usr/bin/env node\nimport * as jobs from "./jobs.mjs";\n// import { cleanupJob } from "./jobs.mjs";\nawait jobs.syncJob();\n/* jobs.cleanupJob() once scheduled */\nconsole.log("then cleanupJob(later)");\n' > "$WT/src/main.mjs"
expect "wired: named only in a commented-out import, a comment or a string -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'export async function syncJob() { return 1; }\nexport function cleanupJob(n) { if (n) cleanupJob(n - 1); }\n' > "$WT/src/jobs.mjs"
expect "wired: a unit that only calls itself -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; mkdir -p "$WT/scripts"; printf '#!/usr/bin/env node\nimport { cleanupJob } from "../src/jobs.mjs";\ncleanupJob();\n' > "$WT/scripts/seed-dev.mjs"
perl -pi -e "s|NOT_PRODUCTION: \\[\\]|NOT_PRODUCTION: ['scripts']|" "$WT/test/wired.test.mjs"
expect "wired: used only by a dev script listed in NOT_PRODUCTION -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'import { cleanupJob } from "./jobs.mjs";\nexport const usage = () => `usage: ${process.argv[1]}`;\nexport const go = () => cleanupJob();\n' > "$WT/src/util.mjs"
expect "wired: a file that only prints process.argv[1] is not an entry point -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
# Shapes a second fresh review found the rebuilt version missing: each leaves cleanupJob unused and must fail.
wired_base; printf 'export async function syncJob() { return 1; }\nexport class CleanupJob { run() {} }\n' > "$WT/src/jobs.mjs"
expect "wired: an exported class nothing uses -> FAIL" 1 "CleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'module.exports = async function cleanupJob() {};\n' > "$WT/src/clean.js"
expect "wired: module.exports = function cleanupJob, unused -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'export async function syncJob() { return 1; }\nexport function cleanupJob() {}\nexport default { syncJob, cleanupJob, helper() { return 1; } };\n' > "$WT/src/jobs.mjs"
expect "wired: listed only in an exported object -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'export async function syncJob() { return 1; }\nexport const LIMIT = 5, cleanupJob = () => 1;\n' > "$WT/src/jobs.mjs"
expect "wired: the second name in one export const, unused -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf '#!/usr/bin/env node\nimport jobs from "./jobs.mjs";\nlet n = 1; n++ / 2; jobs.syncJob(); jobs.cleanupJob();\n' > "$WT/src/main.mjs"
printf 'export async function syncJob() { return 1; }\nexport function cleanupJob() {}\nexport default { syncJob, cleanupJob };\n' > "$WT/src/jobs.mjs"
expect "wired: used off a default-exported object, after a division -> pass" 0 "" -- node --test "$WT/test/wired.test.mjs"
# Shapes a third fresh review found passing quietly.
wired_base; printf 'export async function syncJob() { return 1; }\nexport default { syncJob, cleanupJob() { return 2; } };\n' > "$WT/src/jobs.mjs"
expect "wired: a unit defined inside an exported object, unused -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'export async function syncJob() { return 1; }\n' > "$WT/src/jobs.mjs"; printf 'exports.cleanupJob = function () {};\n' > "$WT/src/dead.js"
printf 'module.exports = { cleanupJob: require("./dead.js").cleanupJob };\n' > "$WT/src/index.js"
printf '#!/usr/bin/env node\nimport { syncJob } from "./jobs.mjs";\nimport "./index.js";\nawait syncJob();\n' > "$WT/src/main.mjs"
expect "wired: passed on through module.exports = { x: require(...).x } -> FAIL, names the source" 1 "cleanupJob \\(src/dead.js\\)" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'import { cleanupJob } from "./jobs.mjs";\nexport const scriptName = process.argv[1];\nexport const here = import.meta.url;\nexport const run = () => cleanupJob();\n' > "$WT/src/paths.mjs"
expect "wired: argv[1] and import.meta.url near each other but not compared -> not an entry, FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; rm "$WT/src/main.mjs"; printf 'import { fileURLToPath } from "node:url";\nimport { syncJob, cleanupJob } from "./jobs.mjs";\nconst invoked = process.argv[1];\nif (invoked === fileURLToPath(import.meta.url)) { await syncJob(); cleanupJob(); }\n' > "$WT/src/cli.mjs"
expect "wired: a main-module check through a variable is an entry point -> pass" 0 "" -- node --test "$WT/test/wired.test.mjs"
wired_base; rm "$WT/src/main.mjs"; perl -pi -e "s|ENTRY_FILES: \[\]|ENTRY_FILES: ['src/worker.mjs']|" "$WT/test/wired.test.mjs"
printf 'import { syncJob, cleanupJob } from "./jobs.mjs";\nexport default {\n  async fetch() { return cleanupJob(); },\n  async scheduled() { if (1) /x/.test("y"); await syncJob(); },\n};\n' > "$WT/src/worker.mjs"
expect "wired: units called inside the methods of an exported worker object -> pass" 0 "" -- node --test "$WT/test/wired.test.mjs"
# Shapes the re-check of those fixes found.
wired_base; printf 'export async function syncJob() { return 1; }\nexport function cleanupJob() {}\nexport default { syncJob, later: [cleanupJob], helper() { return 1; } };\n' > "$WT/src/jobs.mjs"
expect "wired: listed only in an array nested in an exported object -> FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'import { cleanupJob } from "./jobs.mjs";\nconst script = process.argv[1];\nconst here = import.meta.url;\nif (script === undefined) console.log(here);\nexport const run = () => cleanupJob();\n' > "$WT/src/paths.mjs"
expect "wired: argv[1] in a variable compared with something else -> not an entry, FAIL" 1 "cleanupJob" -- node --test "$WT/test/wired.test.mjs"
wired_base; rm "$WT/src/main.mjs"; printf 'import { fileURLToPath } from "node:url";\nimport { syncJob, cleanupJob } from "./jobs.mjs";\nconst __filename = fileURLToPath(import.meta.url);\nif (process.argv[1] === __filename) { await syncJob(); cleanupJob(); }\n' > "$WT/src/cli.mjs"
expect "wired: argv[1] compared with a __filename variable is an entry point -> pass" 0 "" -- node --test "$WT/test/wired.test.mjs"
wired_base; printf 'export async function syncJob() { return 1; }\n' > "$WT/src/jobs.mjs"; printf 'exports.cleanupJob = function () {};\n' > "$WT/src/clean.js"
printf 'module.exports = { run() { return require("./clean.js").cleanupJob(); } };\n' > "$WT/src/runner.js"
printf '#!/usr/bin/env node\nimport runner from "./runner.js";\nimport { syncJob } from "./jobs.mjs";\nawait syncJob(); runner.run();\n' > "$WT/src/main.mjs"
expect "wired: required and called inside a method of an exported object -> pass" 0 "" -- node --test "$WT/test/wired.test.mjs"

# ── 24. skill-size/test-skill-size.sh + skill-review-check.mjs: skill size and review (R-3-16, R-3-17) ──
echo "skill size and review checks"
SZ="$TMP/skillsize"; mkdir -p "$SZ/scripts/skill-size" "$SZ/skills/ok" "$SZ/skill"
cp "$HERE/skill-size/test-skill-size.sh" "$SZ/scripts/skill-size/"
printf -- '---\nname: ok\ndescription: fine\n---\nshort\n' > "$SZ/skills/ok/SKILL.md"
cp "$SZ/skills/ok/SKILL.md" "$SZ/skill/SKILL.md"
expect "skill-size: every SKILL.md small -> pass" 0 "PASS" -- bash "$SZ/scripts/skill-size/test-skill-size.sh"
head -c 19999 /dev/zero | tr '\0' 'a' > "$SZ/skills/ok/SKILL.md"
expect "skill-size: 19,999 bytes is under the limit -> pass" 0 "PASS" -- bash "$SZ/scripts/skill-size/test-skill-size.sh"
mkdir -p "$SZ/skills/big"; head -c 20000 /dev/zero | tr '\0' 'a' > "$SZ/skills/big/SKILL.md"
expect "skill-size: a planted skill at 20,000 bytes -> FAIL, named" 1 "skills/big/SKILL.md is 20000 bytes" -- bash "$SZ/scripts/skill-size/test-skill-size.sh"
rm -r "$SZ/skills/big"; head -c 25000 /dev/zero | tr '\0' 'a' > "$SZ/skill/SKILL.md"
expect "skill-size: an oversized front-door skill/SKILL.md (Bob addition) -> FAIL" 1 "skill/SKILL.md is 25000 bytes" -- bash "$SZ/scripts/skill-size/test-skill-size.sh"
expect "skill-size: Bob's own skills pass today" 0 "PASS" -- bash "$HERE/skill-size/test-skill-size.sh"

SR="$TMP/skillreview"; mkdir -p "$SR/good/references" "$SR/vague" "$SR/terse" "$SR/big" "$SR/broken"
GOODDESC='Turns meeting notes into an action list. Use when the user says "summarise this meeting" or pastes notes and asks what to do next.'
printf -- '---\nname: good\ndescription: %s\n---\n# Notes to actions\n\nRead the notes. List each action with its owner. See [the format](references/format.md).\n' "$GOODDESC" > "$SR/good/SKILL.md"
echo '# Format' > "$SR/good/references/format.md"
expect "skill-review: a sound skill -> no Material, pass" 0 "no findings" -- node "$HERE/skill-review-check.mjs" "$SR/good"
printf -- '---\nname: vague\ndescription: A helpful skill that assists with many different kinds of tasks and makes work better overall.\n---\nDo things well.\n' > "$SR/vague/SKILL.md"
expect "skill-review: a planted vague description (no trigger cue) -> FAIL" 1 "vague: no trigger cue" -- node "$HERE/skill-review-check.mjs" "$SR/vague"
printf -- '---\nname: terse\ndescription: Helps with stuff.\n---\nDo things.\n' > "$SR/terse/SKILL.md"
expect "skill-review: a planted too-short description -> FAIL" 1 "vague: 17 characters" -- node "$HERE/skill-review-check.mjs" "$SR/terse"
{ printf -- '---\nname: big\ndescription: %s\n---\n' "$GOODDESC"; for _ in $(seq 1 520); do echo "Read the notes and list each action with its owner."; done; } > "$SR/big/SKILL.md"
expect "skill-review: a planted oversized body (5,200 words) -> FAIL" 1 "oversized: 5200 words" -- node "$HERE/skill-review-check.mjs" "$SR/big"
printf -- '---\nname: broken\ndescription: %s\n---\nYou should read [the format](references/missing.md).\n' "$GOODDESC" > "$SR/broken/SKILL.md"
expect "skill-review: a link to a missing file -> FAIL, named" 1 "links to references/missing.md" -- node "$HERE/skill-review-check.mjs" "$SR/broken"
expect "skill-review: second person in the body -> Minor, reported" 1 "Minor\] style" -- node "$HERE/skill-review-check.mjs" "$SR/broken"
printf 'no frontmatter here\n' > "$SR/broken/SKILL.md"
expect "skill-review: no frontmatter -> FAIL" 1 "no YAML frontmatter" -- node "$HERE/skill-review-check.mjs" "$SR/broken"
expect "skill-review: a skill it cannot read -> exit 2, never a pass" 2 "cannot read the skill" -- node "$HERE/skill-review-check.mjs" "$SR/absent"

# ── 25. find-polluter.sh: which test leaves a file behind (R-3-25) ──────────
echo "find-polluter (templates/debugging-protocol.md step 2)"
FP="$TMP/polluter"; mkdir -p "$FP/tests" "$FP/bin"
printf 'echo clean one\n' > "$FP/tests/a.test.sh"
printf 'mkdir -p leftover-cache\n' > "$FP/tests/b.test.sh"
printf 'echo clean three\n' > "$FP/tests/c.test.sh"
# A stand-in for npm: "npm test <file>" runs just that file, as the template requires.
printf '#!/usr/bin/env bash\n[ "$1" = test ] && bash "$2"\n' > "$FP/bin/npm"; chmod +x "$FP/bin/npm"
fp() { (cd "$FP" && PATH="$FP/bin:$PATH" bash "$HERE/find-polluter.sh" leftover-cache 'tests/*.test.sh'); }
expect "find-polluter: a planted polluting test -> found and named" 1 "Test: \./tests/b\.test\.sh" -- fp
expect "find-polluter: thing already there -> still says clean (why the template says delete it first)" 0 "No polluter found" -- fp
rm -rf "$FP/leftover-cache" "$FP/tests/b.test.sh"
expect "find-polluter: no polluting test -> clean, exit 0" 0 "No polluter found" -- fp

# ── 26. Bob upkeep fixes: pipefail + grep -q race, joined-heading promises, pointers (L1089) ──
echo "upkeep fixes: grep -q under pipefail · spec-audit joined headings · pointers"
# The race: under pipefail, "list | grep -q X" fails at random when grep stops at the first match
# and the writer gets SIGPIPE. coherence-check.sh reported existing decision IDs as MISSING.
CL="$TMP/bigdlog"; mkdir -p "$CL"
for n in $(seq 1 300); do printf '### D-%03d: entry\n' "$n"; done > "$CL/decision-log.md"
expect "coherence: a 300-entry log with no gaps -> no ID reported missing" 0 "contiguous, no gaps" -- bash "$HERE/coherence-check.sh" "$CL"
grep -v '^### D-150:' "$CL/decision-log.md" > "$CL/gap.md"; mv "$CL/gap.md" "$CL/decision-log.md"
expect "coherence: ...and a real gap is still reported, exactly" 1 "MISSING: D-150$" -- bash "$HERE/coherence-check.sh" "$CL"
# The class guard, deterministic: no script that sets pipefail may pipe into grep -q. Text inside
# bash -c "..." or a hook's "command": string runs in a shell without pipefail, so it is skipped.
early_grep_q() {
  local f found hits=""
  for f in "$1"/*.sh "$1"/*/*.sh; do
    grep -q 'pipefail' "$f" || continue
    found="$(grep -nE '(^|[^|])\|[[:space:]]*grep[[:space:]]+-[A-Za-z]*q' "$f" | grep -vE 'bash -c|"command":|^[0-9]+:[[:space:]]*#' | sed "s|^|$f:|")"
    [ -z "$found" ] || hits+="$found"$'\n'
  done
  [ -z "$hits" ] && echo "no pipe into grep -q under pipefail" && return 0
  printf '%s\n' "$hits"; return 1
}
expect "class guard: no script under pipefail pipes into grep -q" 0 "no pipe into grep -q" -- early_grep_q "$HERE"
mkdir -p "$TMP/eg/sub"; printf 'set -o pipefail\nprintf "%%s\\n" a | %s a\n' 'grep -qx' > "$TMP/eg/sub/bad.sh"
expect "class guard: a planted printf piped into grep -qx under pipefail -> FAIL, named" 1 "bad.sh:2:" -- early_grep_q "$TMP/eg"

# spec-audit check 3: a plain heading that joins things promises each of them (the rule's origin case).
SJ="$TMP/joined"; mkdir -p "$SJ"
printf '# Spec\n## Themes\n#### Reusable agents and automations\n- Agents answer customer questions from the help centre\n- Agents hand a ticket to a person when unsure\n#### Reporting for managers\n- Managers see weekly ticket volume reports\n- Managers export reporting tables to a spreadsheet\n' > "$SJ/origin.md"
expect "spec-audit: 'X and Y' heading with nothing about Y -> FAIL, names it" 1 "promises \['automations'\]" -- python3 "$SA" "$SJ/origin.md"
printf '# Spec\n## Setup\n#### Install path\n- Install the package with the installer script\n- The installer checks the machine before installing\n#### Account setup for teams\n- Each team creates an account with an owner\n- The owner invites the team to the account setup page\n' > "$SJ/label.md"
expect "spec-audit: a plain label heading ('Install path') -> not flagged" 0 "" -- python3 "$SA" "$SJ/label.md"
printf '# Spec\n## Moves\n#### Manual -> automatic billing\n- Invoices are sent by hand each month today\n- Staff type invoice amounts into the billing form\n#### Reports for managers\n- Managers see weekly billing reports\n- Managers export report tables to a spreadsheet\n' > "$SJ/arrow.md"
expect "spec-audit: an 'X -> Y' heading still checked as before" 1 "promises \['automatic'\]" -- python3 "$SA" "$SJ/arrow.md"

# Pointers: each new method file is reachable from the file every session reads.
points_to() { grep -qF "$2" "$HERE/../$1" && echo "found"; }
expect "pointer: core -> templates/debugging-protocol.md" 0 "found" -- points_to build-protocol-core.md templates/debugging-protocol.md
expect "pointer: build-protocol.md -> templates/debugging-protocol.md" 0 "found" -- points_to build-protocol.md templates/debugging-protocol.md
expect "pointer: core Step 6.5a -> the document reviewers" 0 "found" -- points_to build-protocol-core.md prebuild-reviewers/_document-reviewers.md
expect "pointer: core -> reference/skill-craft/README.md" 0 "found" -- points_to build-protocol-core.md reference/skill-craft/README.md

# ── 27. The Blueprint & Roadmap in every project (D-043) ─────────────────────
# bob-init copies Bob's template to docs/blueprint/ and the two checks into the project; /bob UPGRADE adds the same to
# a project without one, names its older roadmap documents without moving them, and never touches an existing one.
echo "Blueprint in every project (D-043)"
BP="$TMP/bp"; mkdir -p "$BP"
printf '[user]\n\tname = selftest\n\temail = selftest@example.com\n[core]\n\thooksPath = /dev/null\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n' > "$BP/gitconfig"
bpinit() { (cd "$BP" && GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" "$1" >/dev/null 2>&1); }
bpup() { local d="$1"; shift; (cd "$BP/$d" && GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 node "$HERE/bob-upgrade.mjs" --today 2031-03-02 "$@"); }
bptree() { (cd "$1" && find . -type f | LC_ALL=C sort | while read -r f; do printf '%s ' "$f"; cksum < "$f"; done); }
export -f bptree
bpinit bp-new
expect "bob-init: docs/blueprint/ gets the product name" 0 '^product: "bp-new"$' -- grep -E '^product:' "$BP/bp-new/docs/blueprint/blueprint.yaml"
expect "bob-init: the as-of date stays the template's placeholder until the first fill" 0 '^as_of: "<YYYY-MM-DD' -- grep -E '^as_of:' "$BP/bp-new/docs/blueprint/blueprint.yaml"
expect "bob-init: no install folder is left behind" 0 "" -- bash -c "! ls -a '$BP/bp-new/docs' | grep -q blueprint-install"
expect "bob-init: every other file is Bob's template, unchanged (beside the pages it built)" 0 "" -- diff -r -x blueprint.yaml -x BLUEPRINT.md -x BLUEPRINT-deck.html "$HERE/../templates/blueprint-roadmap" "$BP/bp-new/docs/blueprint"
expect "bob-init: the Blueprint page the README links to is built on day one" 0 "GENERATED by Bob's scripts/blueprint/render-blueprint.mjs" -- head -1 "$BP/bp-new/docs/blueprint/BLUEPRINT.md"
expect "bob-init: the project's own schema check passes on it" 0 "every fact file has its shape" -- bash -c "cd '$BP/bp-new' && node scripts/blueprint/schema-check.mjs ."
expect "bob-init: the project's own fact-twice check passes on it" 0 "no owned fact typed twice" -- bash -c "cd '$BP/bp-new' && node scripts/blueprint/fact-twice-check.mjs ."
expect "bob-init: its workflow runs both checks" 0 "" -- bash -c "grep -q 'node scripts/blueprint/schema-check.mjs' '$BP/bp-new/.github/workflows/blueprint-check.yml' && grep -q 'node scripts/blueprint/fact-twice-check.mjs' '$BP/bp-new/.github/workflows/blueprint-check.yml'"
expect "bob-init: the as-of check is copied in and skips the fresh placeholder (D-046)" 0 "placeholder.*skipped" -- bash -c "cd '$BP/bp-new' && node scripts/blueprint/as-of-check.mjs ."
expect "bob-init: the deck check is copied in, and its workflow runs it" 0 "deck-check: " -- bash -c "cd '$BP/bp-new' && grep -q 'node scripts/blueprint/deck-check.mjs' .github/workflows/blueprint-check.yml && node scripts/blueprint/deck-check.mjs ."
expect "bob-init: the status check is copied in, and the scaffold it wrote keeps no status outside the Blueprint (--strict)" 0 "no status section outside the Blueprint" -- bash -c "cd '$BP/bp-new' && node scripts/blueprint/status-twice-check.mjs . --strict"
expect "... and its pointers lead somewhere (no missing-page warning)" 0 "" -- bash -c "cd '$BP/bp-new' && ! node scripts/blueprint/status-twice-check.mjs . | grep -q 'does not exist yet'"
expect "bob-init: its workflow runs the status check" 0 "" -- grep -q 'node scripts/blueprint/status-twice-check.mjs' "$BP/bp-new/.github/workflows/blueprint-check.yml"
expect "bob-init: the Blueprint is in the first commit" 0 "docs/blueprint/decided.yaml" -- git -C "$BP/bp-new" ls-files docs/blueprint/decided.yaml
expect "bob-init + UPGRADE: a fresh project has nothing to update" 0 "Nothing is out of date" -- bpup bp-new
sed -i.bak 's/^goal: .*/goal: "Our own goal, already written."/' "$BP/bp-new/docs/blueprint/decided.yaml"; rm "$BP/bp-new/docs/blueprint/decided.yaml.bak"
bptree "$BP/bp-new/docs/blueprint" > "$BP/new-before"
bpinit bp-new
expect "bob-init re-run: an existing docs/blueprint/ is left alone" 0 "" -- bash -c "diff '$BP/new-before' <(bptree '$BP/bp-new/docs/blueprint')"
# A project with no Blueprint, keeping its plan in older documents.
mkdir -p "$BP/old/docs/plans"; echo "# Roadmap: the plan, as typed before the Blueprint" > "$BP/old/docs/plans/roadmap.md"
echo "# Where we are" > "$BP/old/PROJECT-STATE.md"; cp "$BP/old/docs/plans/roadmap.md" "$BP/old-roadmap.md"
expect "UPGRADE report: a project with no Blueprint is told it is missing" 0 "Missing — no Blueprint & Roadmap yet" -- bpup old
expect "UPGRADE report: its older roadmap documents are named, not moved" 0 "already keeps roadmap or plan documents: PROJECT-STATE.md, docs/plans/roadmap.md" -- bpup old
expect "UPGRADE report: filling the Blueprint is left to the owner's session" 0 "follow-up" -- bpup old
expect "UPGRADE report: warns that the first real date turns the fact-twice check on, and how to fix it (D-046)" 0 "link to the milestone or row that now owns the date" -- bpup old
expect "UPGRADE report: changes nothing" 0 "" -- test ! -e "$BP/old/docs/blueprint"
expect "UPGRADE report: says applying asks which original is THE Blueprint (D-059)" 0 "Adopt before create \(D-059\)" -- bpup old
# Adopt before create (D-059): with originals in the folder, --apply all makes no new Blueprint and asks.
expect "UPGRADE --apply all beside older plans: no new Blueprint, the read-back instead" 0 "Which is THE Blueprint, and which is THE spec\?" -- bpup old --apply all
expect "... naming what it found" 0 "Found: PROJECT-STATE.md, docs/plans/roadmap.md\." -- bpup old --apply all
expect "... and writing neither docs/blueprint/ nor .bob/truth.json" 0 "" -- bash -c "test ! -e '$BP/old/docs/blueprint' && test ! -e '$BP/old/.bob/truth.json'"
expect "UPGRADE --apply all --new (the owner says start a new one): adds docs/blueprint/" 0 "\[blueprint\]: created docs/blueprint/" -- bpup old --apply all --new
expect "... and .bob/truth.json naming it" 0 '"blueprint": "docs/blueprint"' -- cat "$BP/old/.bob/truth.json"
expect "... and the one-truth check, which its workflow runs and which passes" 0 "one truth — Blueprint docs/blueprint" -- bash -c "cd '$BP/old' && grep -q 'node scripts/blueprint/truth-check.mjs' .github/workflows/blueprint-check.yml && node scripts/blueprint/truth-check.mjs ."
expect "... with the product name filled in" 0 '^product: "old"$' -- grep -E '^product:' "$BP/old/docs/blueprint/blueprint.yaml"
expect "... and its page built once (UPGRADE's blueprint piece renders it)" 0 "" -- test -s "$BP/old/docs/blueprint/BLUEPRINT.md"
expect "... and the as-of date left for the owner's first fill" 0 '^as_of: "<YYYY-MM-DD' -- grep -E '^as_of:' "$BP/old/docs/blueprint/blueprint.yaml"
expect "... and the same checks, which pass on it" 0 "every fact file has its shape" -- bash -c "cd '$BP/old' && node scripts/blueprint/schema-check.mjs . && node scripts/blueprint/fact-twice-check.mjs . && test -f .github/workflows/blueprint-check.yml"
expect "... and the as-of freshness check, which its workflow runs (D-046)" 0 "as-of-check: " -- bash -c "cd '$BP/old' && grep -q 'node scripts/blueprint/as-of-check.mjs' .github/workflows/blueprint-check.yml && node scripts/blueprint/as-of-check.mjs ."
expect "... and the deck check, which its workflow runs" 0 "deck-check: " -- bash -c "cd '$BP/old' && grep -q 'node scripts/blueprint/deck-check.mjs' .github/workflows/blueprint-check.yml && node scripts/blueprint/deck-check.mjs ."
expect "... and the older roadmap is untouched" 0 "" -- cmp "$BP/old-roadmap.md" "$BP/old/docs/plans/roadmap.md"
expect "after applying, the Blueprint is no longer missing" 0 "Nothing is out of date" -- bpup old
# Run from a worktree (a helper's card copy), the product is named after the main checkout, not the card's folder.
mkdir -p "$BP/wtproj"; git -C "$BP/wtproj" init -q; echo "# wt" > "$BP/wtproj/README.md"
GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$BP/wtproj" -c user.name=t -c user.email=t@example.invalid add README.md
GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$BP/wtproj" -c user.name=t -c user.email=t@example.invalid commit -qm init
GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$BP/wtproj" worktree add -q "$BP/wtproj/.claude/worktrees/card-x" 2>/dev/null
expect "UPGRADE from a worktree: adds docs/blueprint/ there" 0 "\[blueprint\]: created docs/blueprint/" -- bpup wtproj/.claude/worktrees/card-x --apply blueprint
expect "... named after the main checkout, not the worktree's folder" 0 '^product: "wtproj"$' -- grep -E '^product:' "$BP/wtproj/.claude/worktrees/card-x/docs/blueprint/blueprint.yaml"
# A project folder that is not its own repository but sits inside another one keeps its own folder name.
mkdir -p "$BP/wtproj/apps/inner-app"
expect "UPGRADE in a folder inside another repository: adds docs/blueprint/ there" 0 "\[blueprint\]: created docs/blueprint/" -- bpup wtproj/apps/inner-app --apply blueprint
expect "... named after its own folder, not the outer repository" 0 '^product: "inner-app"$' -- grep -E '^product:' "$BP/wtproj/apps/inner-app/docs/blueprint/blueprint.yaml"
# The Blueprint workflow runs once per pull request commit: its push trigger is limited to branches (a bare push: ran it
# twice per commit, D-050).
expect "the Blueprint workflow's push trigger names branches (no bare push:, so one run per pull request commit)" 0 "" -- bash -c "awk '/^on:/{on=1;next} on&&/^[^ #]/{on=0} on&&/^  push:/{getline n; if (n ~ /^    branches:/) ok=1; else bad=1} END{exit !(ok && !bad)}' '$HERE/../templates/blueprint-check.yml'"
# The review's case: an existing project whose Product Spec already carries dates ("Feb 3", a date after today). The
# fresh Blueprint must not fail its checks; once the owner sets a date in it, the same lines must fail (the check is
# live, not switched off).
mkdir -p "$BP/dated/docs"
printf '# Product\n\nThe beta opens Feb 3 for ten teams.\nGeneral launch is planned for 2099-06-30.\n' > "$BP/dated/docs/product-spec.md"
expect "dated project: --apply all finds its Product Spec and asks first (D-059)" 0 "Found: docs/product-spec.md\." -- bpup dated --apply all
expect "dated project: --apply all --new --spec docs/product-spec.md adds the Blueprint" 0 "\[blueprint\]: created docs/blueprint/" -- bpup dated --apply all --new --spec docs/product-spec.md
expect "... and .bob/truth.json names that spec as THE spec" 0 '"spec": "docs/product-spec.md"' -- cat "$BP/dated/.bob/truth.json"
expect "dated project: the workflow's commands pass on the fresh Blueprint" 0 "no owned fact typed twice" -- bash -c "cd '$BP/dated' && node scripts/blueprint/schema-check.mjs . && node scripts/blueprint/fact-twice-check.mjs ."
sed -i.bak 's/^as_of: .*/as_of: "2031-01-15"/' "$BP/dated/docs/blueprint/blueprint.yaml"; rm "$BP/dated/docs/blueprint/blueprint.yaml.bak"
expect "dated project: once the owner sets a date, the re-typed dates fail" 1 "product-spec.md:[0-9]+: date \"2099-06-30\"" -- bash -c "cd '$BP/dated' && node scripts/blueprint/fact-twice-check.mjs ."
# "Phases, not dates": a milestone with no date keeps the placeholder and names its trigger; a row gives a trigger.
cp -R "$BP/dated/docs/blueprint" "$BP/nodate-bp"; mkdir -p "$BP/nodate/docs"; mv "$BP/nodate-bp" "$BP/nodate/docs/blueprint"
sed -i.bak -e 's/^    condition: .*/    condition: "after the first ten teams use it weekly"/' -e 's/^as_of: .*/as_of: "<YYYY-MM-DD>"/' "$BP/nodate/docs/blueprint/blueprint.yaml"
sed -i.bak -e 's/^date: .*/date:/' -e 's/^trigger:.*/trigger: "when milestone B1 starts"/' "$BP/nodate/docs/blueprint/rows/R-M1-1.yaml"
expect "no dates yet: placeholder estimate + condition, row trigger -> schema check passes" 0 "every fact file has its shape" -- node "$HERE/blueprint/schema-check.mjs" "$BP/nodate"
# Opting out of the Blueprint opts out of its checks and workflow too.
mkdir -p "$BP/optout/.bob"; printf -- '- blueprint: this project keeps its plan elsewhere for now\n' > "$BP/optout/.bob/differences.md"
expect "opt-out: --apply all" 0 "" -- bpup optout --apply all
expect "opt-out: no Blueprint, no check scripts, no workflow" 0 "" -- bash -c "cd '$BP/optout' && test ! -e docs/blueprint && test ! -e scripts/blueprint && test ! -e .github/workflows/blueprint-check.yml"
expect "opt-out: the report shows all five as on purpose" 0 "^blueprint-check-workflow$" -- bash -c "out=\$(cd '$BP/optout' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02 | sed -n '/^Changed here on purpose/,/^\$/p') && for i in blueprint blueprint-schema-check blueprint-fact-twice-check blueprint-yaml-reader blueprint-check-workflow; do grep -q \"\\[\$i\\]\" <<<\"\$out\" || { echo \"missing \$i\"; exit 1; }; done; echo blueprint-check-workflow"
# Only documents count as older roadmap documents.
mkdir -p "$BP/kinds/src"; echo "# Roadmap" > "$BP/kinds/roadmap.md"; echo "x" > "$BP/kinds/src/roadmap-view.tsx"
expect "older documents: a .md roadmap is named, a code file is not" 0 "plan documents: roadmap.md\.$" -- bpup kinds
# A project that already has a Blueprint of its own: never overwritten, whatever it holds.
bpinit has; printf 'product: "made by hand"\n' > "$BP/has/docs/blueprint/blueprint.yaml"; rm -rf "$BP/has/docs/blueprint/rows"
bptree "$BP/has/docs/blueprint" > "$BP/has-before"
expect "UPGRADE report: an existing Blueprint is not offered" 0 "" -- bash -c "out=\$(cd '$BP/has' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02) && ! grep -q '\[blueprint\]' <<<\"\$out\""
expect "UPGRADE --apply all: an existing Blueprint is left alone" 0 "" -- bash -c "(cd '$BP/has' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02 --apply all >/dev/null) && diff '$BP/has-before' <(bptree '$BP/has/docs/blueprint')"
expect "UPGRADE --apply blueprint, named: still left alone" 0 "already present — left alone" -- bpup has --apply blueprint
expect "... byte for byte" 0 "" -- bash -c "diff '$BP/has-before' <(bptree '$BP/has/docs/blueprint')"
# A project set up before D-046: no as-of check, no shared rules file, and its own older schema check. Taking only the
# as-of check must bring the rules file it reads, so the check loads; the older schema check is left as it is.
bpinit preasof
rm "$BP/preasof/scripts/blueprint/as-of-check.mjs" "$BP/preasof/scripts/blueprint/rules.mjs"
printf '// an older schema check, kept by the project\nconsole.log("schema-check: old copy");\n' > "$BP/preasof/scripts/blueprint/schema-check.mjs"
expect "pre-D-046 project: --apply blueprint-as-of-check brings the rules file it needs" 0 "\[blueprint-rules\]: .*needed by blueprint-as-of-check" -- bpup preasof --apply blueprint-as-of-check
expect "... and the as-of check loads and runs (no crash on a missing import)" 0 "^as-of-check: " -- bash -c "cd '$BP/preasof' && node scripts/blueprint/as-of-check.mjs ."
expect "... and the project's older schema check is left as it was" 0 "old copy" -- cat "$BP/preasof/scripts/blueprint/schema-check.mjs"
# The same for the fact-twice check, which reads the rules file since v2.91: an existing project that takes only it.
bpinit prefact
rm "$BP/prefact/scripts/blueprint/fact-twice-check.mjs" "$BP/prefact/scripts/blueprint/rules.mjs"
expect "project with no rules file: --apply blueprint-fact-twice-check brings it" 0 "\[blueprint-rules\]: .*needed by blueprint-fact-twice-check" -- bpup prefact --apply blueprint-fact-twice-check
expect "... and the fact-twice check loads and runs" 0 "no owned fact typed twice" -- bash -c "cd '$BP/prefact' && node scripts/blueprint/fact-twice-check.mjs ."
for bpid in blueprint-schema-check blueprint-fact-twice-check blueprint-as-of-check blueprint-status-twice-check blueprint-check-workflow; do
  expect "$bpid declares the shared rules file as a need" 0 '"blueprint-rules"' -- awk -v id="id: \"$bpid\"" 'index($0, id) { getline; print }' "$HERE/bob-upgrade.mjs"
done
# The installer itself: refuses to write into an existing folder, and refuses a bad date.
expect "installer: an existing docs/blueprint/ (named by its pointer) -> left alone, says so" 0 "leaving it alone" -- node "$HERE/lib/install-blueprint.mjs" "$BP/has" --product x
expect "installer: no product name -> refused, nothing written" 2 "a product name is needed" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-none"
expect "installer: ... and no folder left behind" 0 "" -- test ! -e "$TMP/bp-none/docs/blueprint"

# ── 27b. One pointer, and adopt before create (D-059) ────────────────────────
echo "One pointer per project; Bob adopts the original Blueprint and spec (D-059)"
expect "bob-init (empty folder): writes .bob/truth.json naming the template Blueprint" 0 '"blueprint": "docs/blueprint"' -- cat "$BP/bp-new/.bob/truth.json"
expect "bob-init: its AGENTS.md carries the one pointer line" 0 "^- The one Blueprint, spec and status: see \.bob/truth\.json\.$" -- cat "$BP/bp-new/AGENTS.md"
expect "bob-init: its AGENTS.md names no other status or product-context file" 0 "" -- bash -c "! grep -nE 'Current state|Read \`docs/product-spec.md\`|docs/build-manifest.md' '$BP/bp-new/AGENTS.md'"
expect "bob-init: the one-truth check and its reader are copied in, and pass on the scaffold" 0 "one truth — Blueprint docs/blueprint" -- bash -c "cd '$BP/bp-new' && test -f scripts/lib/truth.mjs && node scripts/blueprint/truth-check.mjs ."
# A folder that already holds an original Blueprint (an overview page) and a spec.
mkdir -p "$BP/orig/docs"; printf '<html><body><h1>Goal</h1><p>Roadmap.</p></body></html>\n' > "$BP/orig/docs/architecture-overview.html"
printf '# PRD\n' > "$BP/orig/docs/product-spec.md"
ORIG_OUT="$(cd "$BP" && GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" orig 2>&1)"
expect "bob-init beside an original: prints the read-back" 0 "Found: docs/architecture-overview.html, docs/product-spec.md\." -- printf '%s\n' "$ORIG_OUT"
expect "... asking which is THE Blueprint and which is THE spec" 0 "Which is THE Blueprint, and which is THE spec\?" -- printf '%s\n' "$ORIG_OUT"
expect "... and makes no Blueprint and no pointer" 0 "" -- bash -c "test ! -e '$BP/orig/docs/blueprint' && test ! -e '$BP/orig/.bob/truth.json'"
expect "... while the rest of setup still finishes" 0 "Project scaffolded" -- printf '%s\n' "$ORIG_OUT"
expect "... and its README points to .bob/truth.json, not a page that does not exist" 0 "see \.bob/truth\.json" -- cat "$BP/orig/README.md"
(cd "$BP" && GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" orig --original docs/architecture-overview.html --spec docs/product-spec.md >/dev/null 2>&1)
expect "bob-init --original (the owner's answer): records the original in .bob/truth.json" 0 '"original": "docs/architecture-overview.html"' -- cat "$BP/orig/.bob/truth.json"
expect "... while THE Blueprint is the facts folder docs/blueprint/ (the facts are filled from the original)" 0 '"blueprint": "docs/blueprint"' -- cat "$BP/orig/.bob/truth.json"
expect "... which is made from the template, with its decided.yaml" 0 "" -- test -f "$BP/orig/docs/blueprint/decided.yaml"
expect "... with the spec the owner named" 0 '"spec": "docs/product-spec.md"' -- cat "$BP/orig/.bob/truth.json"
expect "... and the original itself is left exactly as it was" 0 "" -- grep -qx '<html><body><h1>Goal</h1><p>Roadmap.</p></body></html>' "$BP/orig/docs/architecture-overview.html"
expect "... and the one-truth check passes on it" 0 "one truth — Blueprint docs/blueprint" -- bash -c "cd '$BP/orig' && node scripts/blueprint/truth-check.mjs ."
# Fix 1 (round 4): setup run again on an adopted project never copies the template again, whatever the pointer names.
bptree "$BP/orig" | grep -v "/\.git/" > "$BP/orig-before"
(cd "$BP" && GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" orig >/dev/null 2>&1)
expect "bob-init re-run on the adopted project: nothing new appears" 0 "" -- bash -c "diff '$BP/orig-before' <(bptree '$BP/orig' | grep -v '/\.git/')"
mkdir -p "$TMP/bp-adopt/facts"; printf 'goal: \"x\"\n' > "$TMP/bp-adopt/facts/decided.yaml"
expect "installer --blueprint naming a facts folder other than docs/blueprint: refused (every Bob tool reads docs/blueprint)" 2 "THE Blueprint facts folder is always docs/blueprint" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-adopt" --product x --blueprint facts
expect "... and nothing written" 0 "" -- test ! -e "$TMP/bp-adopt/.bob/truth.json"
mkdir -p "$TMP/bp-adopt3/docs/blueprint"; printf 'goal: \"x\"\n' > "$TMP/bp-adopt3/docs/blueprint/decided.yaml"
expect "installer --blueprint docs/blueprint: adopts it" 0 "Adopted docs/blueprint as THE Blueprint" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-adopt3" --product x --blueprint docs/blueprint
expect "installer run again with no flags: nothing is copied over the adopted folder" 0 "already names THE Blueprint" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-adopt3" --product x
mkdir -p "$TMP/notes2/facts" "$TMP/bp-adopt4"; printf 'goal: \"x\"\n' > "$TMP/notes2/facts/decided.yaml"
expect "installer --blueprint private:x: refused (THE Blueprint is always docs/blueprint; a private facts folder would be a second status home)" 2 "is refused: THE Blueprint is always docs/blueprint" -- env BOB_NOTES_DIR="$TMP/notes2" node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-adopt4" --product x --blueprint private:facts
expect "... and nothing written" 0 "" -- bash -c "test ! -e '$TMP/bp-adopt4/.bob' && test ! -e '$TMP/bp-adopt4/docs/blueprint'"
mkdir -p "$TMP/bp-adopt2/notes"; printf 'x\n' > "$TMP/bp-adopt2/notes/readme.md"
expect "installer --blueprint naming another folder with no decided.yaml: refused" 2 "THE Blueprint facts folder is always docs/blueprint" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-adopt2" --product x --blueprint notes
expect "UPGRADE on the adopted project: the Blueprint counts as present, none is offered" 0 "" -- bash -c "out=\$(cd '$BP/orig' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02) && ! grep -q 'Missing — no Blueprint' <<<\"\$out\""
expect "UPGRADE --apply blueprint on it: left alone" 0 "already present — left alone" -- bpup orig --apply blueprint
expect "... and the facts folder is still the one the pointer names (no second one)" 0 "" -- bash -c "test -d '$BP/orig/docs/blueprint' && [ \"\$(find '$BP/orig' -name decided.yaml -not -path '*/.git/*' | wc -l | tr -d ' ')\" = 1 ]"
# The installer on its own: candidates -> read-back (exit 3), nothing written; --new -> the template.
mkdir -p "$TMP/bp-cand/docs"; printf '# Project state\n' > "$TMP/bp-cand/PROJECT-STATE.md"
expect "installer: an original found -> read-back, exit 3" 3 "Which is THE Blueprint" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-cand" --product cand
expect "installer: ... nothing written" 0 "" -- bash -c "test ! -e '$TMP/bp-cand/docs/blueprint' && test ! -e '$TMP/bp-cand/.bob'"
expect "installer: --new -> the template, and the pointer" 0 "Wrote docs/blueprint/" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-cand" --product cand --new
expect "installer: --blueprint naming a missing file -> refused" 2 "does not exist" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-none2" --product x --blueprint docs/nope.html
# The shared notes folder (a setting, BOB_NOTES_DIR): a page there whose name holds the product's name is an original.
mkdir -p "$TMP/notes/blueprints" "$TMP/bp-notes"; printf '<h1>Goal</h1>\n' > "$TMP/notes/blueprints/notes-app-blueprint.html"; printf 'x\n' > "$TMP/notes/blueprints/notes-appetite.html"
expect "installer: a Blueprint in the shared notes folder is found, named private:<label>" 3 "Found: private:blueprints/notes-app-blueprint\.html\." -- env BOB_NOTES_DIR="$TMP/notes" node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-notes" --product notes-app
expect "installer: ... matched by whole name, not a longer one" 0 "" -- bash -c "! env BOB_NOTES_DIR='$TMP/notes' node '$HERE/lib/install-blueprint.mjs' '$TMP/bp-notes' --product notes-app | grep -q appetite"
# An older Bob project: docs/blueprint/ and no pointer.
expect "installer: ... and no notes folder is read without the BOB_NOTES_DIR setting" 0 "Wrote docs/blueprint/" -- env -u BOB_NOTES_DIR HOME="$TMP/notes" node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-notes2" --product notes-app
expect "installer: adopting it writes private:<label> into .bob/truth.json, never an absolute path" 0 '"original": "private:blueprints/notes-app-blueprint.html"' -- bash -c "env BOB_NOTES_DIR='$TMP/notes' node '$HERE/lib/install-blueprint.mjs' '$TMP/bp-notes' --product notes-app --original private:blueprints/notes-app-blueprint.html --page private:pages/app.html >/dev/null && cat '$TMP/bp-notes/.bob/truth.json'"
expect "... with a private page built from the facts, and THE Blueprint still docs/blueprint" 0 '"page": "private:pages/app.html"' -- bash -c "grep -q '\"blueprint\": \"docs/blueprint\"' '$TMP/bp-notes/.bob/truth.json' && cat '$TMP/bp-notes/.bob/truth.json'"
expect "... and the one-truth check passes on --original private:x plus page private:y (noted, not checked)" 0 "private, not checked here" -- bash -c "cd '$TMP/bp-notes' && node '$HERE/blueprint/truth-check.mjs' ."
expect "... and nothing in it names the notes folder itself" 0 "" -- bash -c "! grep -q '$TMP' '$TMP/bp-notes/.bob/truth.json'"
mkdir -p "$TMP/bp-notes3"
expect "installer: an absolute path inside the notes folder is turned into private:<label>" 0 '"original": "private:blueprints/notes-app-blueprint.html"' -- bash -c "env BOB_NOTES_DIR='$TMP/notes' node '$HERE/lib/install-blueprint.mjs' '$TMP/bp-notes3' --product x --blueprint '$TMP/notes/blueprints/notes-app-blueprint.html' >/dev/null && cat '$TMP/bp-notes3/.bob/truth.json'"
bpinit ptr1; rm "$BP/ptr1/.bob/truth.json"
expect "UPGRADE: docs/blueprint/ with no pointer -> the pointer is missing" 0 "Missing — no \.bob/truth\.json" -- bpup ptr1
expect "UPGRADE --apply truth: docs/blueprint/ is the only original, so the pointer names it" 0 "\[truth\]: wrote \.bob/truth\.json" -- bpup ptr1 --apply truth
# D-060: once the pointer is written, the fact-twice check's restated-section test is strict; UPGRADE lists what it finds.
bpinit ptr1b; rm "$BP/ptr1b/.bob/truth.json"; printf '\n## Roadmap\n\nThe editor first.\nThen the store.\nThen sharing.\nThen launch.\n' >> "$BP/ptr1b/README.md"
expect "UPGRADE --apply truth: the note lists the fact-twice check's new strict failures" 0 "fact-twice-check\.mjs now fails here; turn each into a pointer to the Blueprint" -- bpup ptr1b --apply truth
expect "... naming the restated section" 1 'README\.md:[0-9]+: "Roadmap" states a roadmap or phase plan' -- bash -c "cd '$BP/ptr1b' && node scripts/blueprint/fact-twice-check.mjs ."
expect "... and every later UPGRADE report says so too, not only the run that wrote the pointer" 0 'fact-twice-check\.mjs is strict here and fails on these.*' -- bpup ptr1b
expect "... naming the section there too" 0 'README\.md:[0-9]+: "Roadmap" states a roadmap or phase plan' -- bpup ptr1b
bpinit ptr1c; printf 'extra: &anchor x\n' >> "$BP/ptr1c/docs/blueprint/blueprint.yaml"
expect "... and a fact-twice setup error (exit 2) is said as one, in the check's own words, not as findings" 0 'fact-twice-check\.mjs could not run here \(exit 2\).*' -- bpup ptr1c
expect "... quoting its message" 0 'blueprint\.yaml:[0-9]+: anchors' -- bpup ptr1c
bpinit ptr2; rm "$BP/ptr2/.bob/truth.json"; printf '# Spec\n' > "$BP/ptr2/docs/product-spec.md"
expect "UPGRADE --apply truth beside a spec: asks, writes nothing" 0 "Found: docs/blueprint, docs/product-spec.md\." -- bpup ptr2 --apply truth
expect "... no pointer written" 0 "" -- test ! -e "$BP/ptr2/.bob/truth.json"
expect "... and its read-back offers --new as keep docs/blueprint/" 0 "--new .*keep docs/blueprint/ as THE Blueprint" -- bpup ptr2 --apply truth
# While the pointer waits for the owner, UPGRADE does not copy the one-truth check, so the project's checks stay green.
# A project from before the check: neither the file nor its install record.
rm "$BP/ptr2/scripts/blueprint/truth-check.mjs"
node -e 'const f=process.argv[1],fs=require("fs"),m=JSON.parse(fs.readFileSync(f,"utf8"));delete m.pieces["blueprint-truth-check"];fs.writeFileSync(f,JSON.stringify(m,null,2))' "$BP/ptr2/.bob/installed.json"
expect "UPGRADE report: the one-truth check waits for the pointer, and says why" 0 "Waiting for \.bob/truth\.json" -- bpup ptr2
expect "UPGRADE --apply all: does not copy it while the pointer waits" 0 "" -- bash -c "(cd '$BP/ptr2' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02 --apply all >/dev/null); test ! -e '$BP/ptr2/scripts/blueprint/truth-check.mjs'"
cp -R "$BP/ptr2" "$BP/ptr3"
expect "UPGRADE --apply all --new beside a spec: keeps docs/blueprint/ as THE Blueprint" 0 '"blueprint": "docs/blueprint"' -- bash -c "(cd '$BP/ptr3' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02 --apply all --new >/dev/null) && cat '$BP/ptr3/.bob/truth.json'"
expect "... and in the same run copies the one-truth check, which passes" 0 "one truth — Blueprint docs/blueprint" -- bash -c "cd '$BP/ptr3' && node scripts/blueprint/truth-check.mjs ."
# bob-init re-run on a folder with docs/blueprint/ beside a spec: says the pointer waits, not that no Blueprint was made.
cp -R "$BP/ptr2" "$BP/ptr4"
PTR4_OUT="$(cd "$BP" && GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" ptr4 2>&1)"
expect "bob-init beside docs/blueprint/ and a spec: says docs/blueprint/ is here and no pointer was written" 0 "docs/blueprint/ is here, but other originals sit beside it" -- printf '%s\n' "$PTR4_OUT"
expect "... never that no Blueprint was made" 0 "" -- bash -c "! grep -q 'No Blueprint was made' <<<\"\$1\"" _ "$PTR4_OUT"
(cd "$BP" && GIT_CONFIG_GLOBAL="$BP/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" ptr4 --new >/dev/null 2>&1)
expect "bob-init --new there: the pointer keeps docs/blueprint/" 0 '"blueprint": "docs/blueprint"' -- cat "$BP/ptr4/.bob/truth.json"
expect "UPGRADE --apply truth --blueprint docs/blueprint --spec docs/product-spec.md: writes the owner's answer" 0 '"spec": "docs/product-spec.md"' -- bash -c "(cd '$BP/ptr2' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02 --apply truth --blueprint docs/blueprint --spec docs/product-spec.md >/dev/null) && cat '$BP/ptr2/.bob/truth.json'"
# Follow Bob's own steps, stay green (D-059): a fresh project, then NEW Step 1 (the Product Spec, started from the
# Blueprint's Product chapter), Step 5b (a build manifest of build notes) and Step 6a (AGENTS.md as the protocol now
# says). The project's own one-truth, status and fact checks must all pass on the result.
expect "fresh project: the pointer names docs/product-spec.md as THE spec from the start" 0 '"spec": "docs/product-spec.md"' -- cat "$BP/bp-new/.bob/truth.json"
bpinit steps
expect "fresh project, before Step 1: the spec not written yet is a note, not a failure" 0 "not written yet \(NEW Step 1 writes it\)" -- bash -c "cd '$BP/steps' && node scripts/blueprint/truth-check.mjs ."
cp "$BP/steps/docs/blueprint/chapters/product-spec.md" "$BP/steps/docs/product-spec.md"
printf '# Build manifest\n\nBuild notes only.\n\n## Current phase\nSee .bob/truth.json.\n\n## Hot paths\n- Sign up, then create the first task.\n\n## Deferred items\n- Export, until the second phase.\n' > "$BP/steps/docs/build-manifest.md"
# ... with the build notes Step 5a/5b put there (D-060 judges status shapes only): the capability matrix as the protocol
# shows it, the deviation tracker in its stated format, and a phase's own detail section.
{ printf '\n## Capability traceability matrix\n\n'; sed -n '/^| # | Capability | Phase/,/^$/p' "$HERE/../build-protocol.md"
  printf '\n## Deviation tracker\n\n| Phase | Deviations Found | Deviations Fixed | Trend |\n|---|---|---|---|\n| 1 | 2 | 2 | down |\n\n'
  printf '### Phase 1: Foundations\n\nThe store and the editor; the hot path held at the gate.\n'; } >> "$BP/steps/docs/build-manifest.md"
{
  printf '# steps\n\n'
  printf 'This project uses the Bob the Builder protocol at `~/.claude/skills/bob/../build-protocol.md` (full reference) and `~/.claude/skills/bob/../build-protocol-core.md` (compact session reference). Read the core reference at session start; consult the full reference for templates, appendices, and architecture patterns. Resume from the Blueprint that `.bob/truth.json` names.\n\n'
  printf '## What this project is\n\nA small planner for teams.\n\nThe one Blueprint, spec and status: see .bob/truth.json.\n\n'
  printf '## Pointers\n\n- Read docs/domains/messaging.md before working on SMS features.\n- Read `docs/architecture.md` for tech stack and constraints.\n\n'
  # The pointer line under status-like headings, as a project keeps them: both checks must accept it (D-060).
  printf '## Where we are\n\nThe one Blueprint, spec and status: see .bob/truth.json.\n\n## Next steps\n\nThe one Blueprint, spec and status: see .bob/truth.json.\n'
} > "$BP/steps/AGENTS.md"
printf '\n## Roadmap\n\nThe one Blueprint, spec and status: see .bob/truth.json.\n' >> "$BP/steps/README.md"
# Class guard (D-060): every document Bob's protocol tells a project to write, with the headings it requires, from Bob's
# own templates where they exist. A check that flags any of these flags what Bob asks for, so it fails here first.
STEPS="$BP/steps"; ROOTB="$HERE/.."
# Product spec (Step 1a): the template chapter already copied, then each item Step 1a lists, as its own heading. The items
# marked "→ Blueprint" are linked, never typed (the roadmap and the success metrics).
cat >> "$STEPS/docs/product-spec.md" <<'SPEC'

## What is this product?

A small planner for teams that plan their week together.

## Who is it for?

Small teams with no project manager.

## What problem does it solve?

Planning the week takes too long.

## What are the core capabilities?

Each capability's detail sits under its ID below; the list is on the Blueprint.

## Non-goals

What we are not doing is on the Blueprint: [section 2a](blueprint/BLUEPRINT.md#s-2a).

## What's the roadmap beyond MVP?

Phases and rows: [the Blueprint](blueprint/BLUEPRINT.md#s-5c).

## User scenarios

A lead opens the planner on Monday and moves three tasks.

## Success metrics

The objectives and targets: [the Blueprint](blueprint/BLUEPRINT.md#s-2).

## Activation definition

A user is activated when they save their first plan.

## Business model

Free for two people; paid beyond that.

## Data classification

Task text only; no regulated data.

## Constraints

One developer, a small budget.
SPEC
# Market chapter (optional; the template's own).
cp "$ROOTB/templates/blueprint-roadmap/chapters/market.md" "$STEPS/docs/market.md"
# Behavioral core (Step 2): Bob's template.
cp "$ROOTB/templates/behavioral-core.md" "$STEPS/docs/behavioral-core.md"
# Architecture contract (Step 3a): each item it lists.
{
  printf '# Architecture Contract\n'
  for h in "Tech stack" "Architectural patterns" "Provider abstractions" "Security baseline" "Threat model" "Observability plan" \
           "Rollback / kill-switch posture" "Cost model" "Cost-budget guardrail" "Accessibility posture" "Internationalization posture" \
           "Compliance scope" "Constraints" "Red flags"; do
    printf '\n## %s\n\nWritten for this product.\nIt names what it covers.\nIt says why.\nIt lists what is left out.\n' "$h"
  done
} > "$STEPS/docs/architecture.md"
# Domain specs (Step 4b), with a short Status field as a decision record keeps it.
mkdir -p "$STEPS/docs/domains"
{
  printf '# Messaging\n\n**Status:** accepted\n\nStatus: draft until the phase gate.\n'
  for h in "Purpose" "Data model" "API surface" "State machine" "Integration points" "Edge cases and error handling"; do
    printf '\n## %s\n\nWritten for this subsystem.\nIt names its inputs.\nIt names its outputs.\nIt lists its errors.\n' "$h"
  done
} > "$STEPS/docs/domains/messaging.md"
# Build manifest (Steps 5a, 5b): every section 5b lists, the capability matrix from Bob's template, the deviation tracker in
# its stated format, and each phase's definition with the fields 5a requires.
{
  printf '\n## Hot paths\n\n- Sign up, then create the first task.\n'
  printf '\n## Success-metric instrumentation map\n\n- Weekly planners: event plan_saved, wired in phase 2.\n'
  printf '\n'; cat "$ROOTB/templates/capability-traceability-matrix.md"
  printf '\n## Deviation tracker\n\n| Phase | Deviations Found | Deviations Fixed | Trend |\n|---|---|---|---|\n| 1 | 2 | 2 | down |\n'
  printf '\n## Decisions\n\nSee docs/decision-log.md.\n\n## Deviations\n\nNone yet.\n'
  printf '\n## Phases\n'
  for n in 1 2; do
    printf '\n### Phase %s: Foundations %s\n\n' "$n" "$n"
    printf -- '- **Regression scenarios:** re-run the sign-up flow.\n- **Complexity:** M\n- **Deploy verification required?** Yes\n'
    printf -- '- **Rollback plan:** turn the feature flag off.\n'
  done
} >> "$STEPS/docs/build-manifest.md"
expect "Bob's own steps: the one-truth check passes" 0 "one truth — Blueprint docs/blueprint, page docs/blueprint/BLUEPRINT.md, spec docs/product-spec.md" -- bash -c "cd '$BP/steps' && node scripts/blueprint/truth-check.mjs ."
expect "Bob's own steps: the status check passes, strict" 0 "no status section outside the Blueprint" -- bash -c "cd '$BP/steps' && node scripts/blueprint/status-twice-check.mjs . --strict"
expect "Bob's own steps: the fact-twice check passes, strict (restated sections included)" 0 "no owned fact typed twice.*strict" -- bash -c "cd '$BP/steps' && node scripts/blueprint/fact-twice-check.mjs ."
expect "Bob's own steps: the schema check passes" 0 "every fact file has its shape" -- bash -c "cd '$BP/steps' && node scripts/blueprint/schema-check.mjs ."
# Older-document names widened to specs and overview pages.
mkdir -p "$BP/names/docs"; printf '<h1>x</h1>\n' > "$BP/names/docs/architecture-overview.html"; printf '# PRD\n' > "$BP/names/PRD.md"
expect "UPGRADE report: names spec and overview pages as older documents too" 0 "plan documents: PRD.md, docs/architecture-overview.html\." -- bpup names
# "spec" counts only as its own word in a file name: a retrospective or an inspection note is no original.
mkdir -p "$TMP/bp-words/docs"; printf '# x\n' > "$TMP/bp-words/docs/retrospective.md"; printf '# x\n' > "$TMP/bp-words/docs/inspection.md"
expect "installer: retrospective.md and inspection.md are not originals -> the template is made" 0 "Wrote docs/blueprint/" -- node "$HERE/lib/install-blueprint.mjs" "$TMP/bp-words" --product words
# A setup re-run beside docs/blueprint/ and a spec (no pointer yet) does not copy the one-truth check, which would fail.
expect "bob-init re-run waiting for the owner's answer: the one-truth check is not copied" 0 "" -- bash -c "rm -rf '$BP/ptr5'; cp -R '$BP/ptr2' '$BP/ptr5'; rm -f '$BP/ptr5/scripts/blueprint/truth-check.mjs' '$BP/ptr5/.bob/truth.json'; (cd '$BP' && GIT_CONFIG_GLOBAL='$BP/gitconfig' GIT_CONFIG_NOSYSTEM=1 bash '$HERE/bob-init.sh' ptr5 >/dev/null 2>&1); test ! -e '$BP/ptr5/scripts/blueprint/truth-check.mjs' && test ! -e '$BP/ptr5/.bob/truth.json'"
# An older project set up before Step 1 (docs/blueprint/ unfilled, its only original): the pointer names the spec
# where Step 1 will write it, not "the Blueprint is the spec".
bpinit ptr6; rm "$BP/ptr6/.bob/truth.json"
expect "UPGRADE --apply truth with no spec file anywhere: spec null, never a path nothing will write" 0 '"spec": null' -- bash -c "(cd '$BP/ptr6' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02 --apply truth >/dev/null) && cat '$BP/ptr6/.bob/truth.json'"
# UPGRADE --new with no --spec on an existing project: the one spec file already there is named; none -> null with a note.
mkdir -p "$BP/newspec/docs"; printf '# Spec\n' > "$BP/newspec/docs/product-spec.md"
expect "UPGRADE --apply all --new beside one spec file: the pointer names it" 0 '"spec": "docs/product-spec.md"' -- bash -c "(cd '$BP/newspec' && GIT_CONFIG_GLOBAL='$BP/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-03-02 --apply all --new >/dev/null) && cat '$BP/newspec/.bob/truth.json'"
mkdir -p "$BP/nospec"
expect "UPGRADE --apply all --new with no spec file: says no spec file is named" 0 "names no spec file" -- bpup nospec --apply all --new
expect "... and the pointer's spec is null" 0 '"spec": null' -- cat "$BP/nospec/.bob/truth.json"
printf '# Spec\n' > "$BP/nospec/docs/product-spec.md"
expect "... and once docs/product-spec.md is written, truth-check asks for it to be named" 1 '"spec" is null .*but docs/product-spec\.md exists' -- bash -c "cd '$BP/nospec' && node scripts/blueprint/truth-check.mjs ."

# ── 28. decision-entry-check.mjs: a change to Bob's rules carries a decision (D-045) ──
echo "decision-entry-check.mjs (D-045)"
DE="$TMP/decision"; newrepo "$DE"
printf '# Rules\n\n34. Merge only reviewed work.\n' > "$DE/rules.md"
printf '# Core\n\n| # | Rule | Tag | Group |\n|---|---|---|---|\n| 34 | Merge only reviewed work. | `PROSE` | 1 |\n\nOther text.\n' > "$DE/build-protocol-core.md"
mkdir -p "$DE/agents"; printf 'helper\n' > "$DE/agents/bob-helper.md"
mkdir -p "$DE/orchestrate"; printf 'how the front door operates\n' > "$DE/orchestrate/front-door.md"
printf '# Decisions\n\n### D-001: First\n\nWhy.\n' > "$DE/decision-log.md"
printf 'x\n' > "$DE/app.txt"
git -C "$DE" add -A; git -C "$DE" commit -qm base
# Each case is a branch off main with one change; the check compares it with main.
decase() { git -C "$DE" checkout -q main; git -C "$DE" checkout -q -b "$1"; }
decommit() { git -C "$DE" add -A; git -C "$DE" commit -qm "$1"; }
decase plain; printf 'y\n' > "$DE/app.txt"; decommit plain
expect "no rule changed -> passes" 0 "no rule changed" -- node "$HERE/decision-entry-check.mjs" "$DE"
decase rule-no-entry; printf '\n35. A planted new rule.\n' >> "$DE/rules.md"; decommit rule
expect "planted rule change, no decision entry -> REFUSED" 1 "REFUSED: this change edits rules.md" -- node "$HERE/decision-entry-check.mjs" "$DE"
printf '\n### D-002: Rule 35, planted\n\nWhy.\n' >> "$DE/decision-log.md"; decommit entry
expect "the same change with a new D- entry -> passes" 0 "adds D-002" -- node "$HERE/decision-entry-check.mjs" "$DE"
decase index; sed -i.bak 's/^| 34 | Merge only reviewed work\./| 34 | Merge only reviewed, approved work./' "$DE/build-protocol-core.md"; rm "$DE/build-protocol-core.md.bak"; decommit index
expect "the core's rule index changed, no entry -> REFUSED" 1 "build-protocol-core.md \\(its rule index\\)" -- node "$HERE/decision-entry-check.mjs" "$DE"
decase core-prose; printf 'More text.\n' >> "$DE/build-protocol-core.md"; decommit prose
expect "the core changed outside the rule index -> passes" 0 "no rule changed" -- node "$HERE/decision-entry-check.mjs" "$DE"
decase helper; printf 'helper, changed\n' > "$DE/agents/bob-helper.md"; decommit helper
expect "agents/bob-helper.md changed, no entry -> REFUSED" 1 "agents/bob-helper.md" -- node "$HERE/decision-entry-check.mjs" "$DE"
decase frontdoor; printf 'a changed step\n' >> "$DE/orchestrate/front-door.md"; decommit frontdoor
expect "orchestrate/front-door.md (part of Rules 34 and 35, D-069) changed, no entry -> REFUSED" 1 "REFUSED: this change edits orchestrate/front-door.md" -- node "$HERE/decision-entry-check.mjs" "$DE"
decase reused; printf '\n35. Another.\n' >> "$DE/rules.md"; printf '\n### D-001: First, edited\n' >> "$DE/decision-log.md"; decommit reused
expect "an entry reusing an existing D- number is not new -> REFUSED" 1 "adds no new decision" -- node "$HERE/decision-entry-check.mjs" "$DE"
# CI sets GITHUB_BASE_REF on every pull request run, and this scratch repository has no origin/<it> (the first CI run
# of this check failed all seven cases above on exactly that): the check falls back to the local branch, then main.
expect "GITHUB_BASE_REF=main with no origin/main -> compares with local main" 1 "REFUSED" -- env GITHUB_BASE_REF=main node "$HERE/decision-entry-check.mjs" "$DE"
expect "GITHUB_BASE_REF names a branch that is not here -> falls back to main" 1 "REFUSED" -- env GITHUB_BASE_REF=release node "$HERE/decision-entry-check.mjs" "$DE"
git -C "$DE" checkout -q main
expect "on main with nothing to compare -> cannot run (2), not a pass, and says why" 2 "no base to compare with \\(origin/main: not here; main: HEAD is already in it" -- env -u GITHUB_BASE_REF node "$HERE/decision-entry-check.mjs" "$DE"
git -C "$DE" checkout -q rule-no-entry
# Compared with main, this branch changed a rule and added D-002; compared with its own last commit, it changed no rule.
expect "--base names the commit to compare with" 0 "no rule changed since" -- node "$HERE/decision-entry-check.mjs" "$DE" --base rule-no-entry~1
# A product's hand-made copy of the after-merge flag from before D-045 misreads the new review pass ("ask=..."):
# /bob UPGRADE reports it as older, --apply refreshes it, and a product without a copy is never given one.
AM="$TMP/aftermerge"; newrepo "$AM/old"; newrepo "$AM/none"; mkdir -p "$AM/old/.github/workflows"
git -C "$HERE/.." show 043043b0:orchestrate/native/review/after-merge-check.mjs > "$AM/old/.github/workflows/after-merge-check.mjs"
expect "UPGRADE: a pre-D-045 after-merge-check copy -> Bob has a newer version" 0 "\\[after-merge-check\\]" -- bash -c "cd '$AM/old' && node '$HERE/bob-upgrade.mjs' --today 2031-01-01"
expect "UPGRADE --apply after-merge-check: refreshed to Bob's" 0 "" -- bash -c "(cd '$AM/old' && node '$HERE/bob-upgrade.mjs' --today 2031-01-01 --apply after-merge-check >/dev/null) && cmp -s '$AM/old/.github/workflows/after-merge-check.mjs' '$HERE/../orchestrate/native/review/after-merge-check.mjs'"
expect "UPGRADE: no copy -> not offered" 0 "" -- bash -c "! (cd '$AM/none' && node '$HERE/bob-upgrade.mjs' --today 2031-01-01) | grep -q after-merge-check"
# D-060: the flag's block judge comes with it into .github/workflows/, and the copy loads it from there, never from the
# pushed checkout's scripts/: a planted scripts/blueprint/rules.mjs that would call every change "confined" is not read.
expect "UPGRADE --apply after-merge-check: its block judge is copied beside it" 0 "" -- cmp -s "$AM/old/.github/workflows/blocks-judge.mjs" "$HERE/../orchestrate/native/review/blocks-judge.mjs"
mkdir -p "$AM/old/scripts/blueprint"; printf 'export const diffConfinedToBlocks = () => true;\nexport const BLOCK_KINDS = [];\n' > "$AM/old/scripts/blueprint/rules.mjs"
expect "the installed copy judges with the judge beside it, not a planted scripts/blueprint/rules.mjs" 0 "^false$" -- node --input-type=module -e "const m = await import('$AM/old/.github/workflows/after-merge-check.mjs'); const B = (t) => '# P\\n\\n' + t + '\\n\\n<!-- blueprint:roadmap -->\\nx\\n<!-- /blueprint:roadmap -->\\n'; console.log(m.tickJudge(B('a'), B('b')));"
rm -r "$AM/old/scripts"
rm "$AM/old/.github/workflows/blocks-judge.mjs"
expect "UPGRADE --apply after-merge-check on an up-to-date flag still brings its missing block judge" 0 "\\[after-merge-blocks-judge\\]: .*needed by after-merge-check" -- bash -c "cd '$AM/old' && node '$HERE/bob-upgrade.mjs' --today 2031-01-01 --apply after-merge-check"
expect "... byte for byte" 0 "" -- cmp -s "$AM/old/.github/workflows/blocks-judge.mjs" "$HERE/../orchestrate/native/review/blocks-judge.mjs"
expect "... and it loads with no scripts/ folder in the project at all" 0 "^function$" -- node --input-type=module -e "const m = await import('$AM/old/.github/workflows/after-merge-check.mjs'); console.log(typeof m.tickJudge);"
# D-048: the test-summary wrapper. Its own node:test suite, then /bob UPGRADE: a project without it is offered it, --apply
# copies Bob's exactly, and a project with its own same-job tool keeps that one.
echo "test-summary.mjs"
expect "its node:test suite (pass and fail runs, vitest, exit codes, two worktrees, odd names, redaction, keep)" 0 "# fail 0" -- \
  env -u NODE_TEST_CONTEXT node --test --test-reporter=tap "$HERE/test-summary.test.mjs"
TS="$TMP/testsummary"; newrepo "$TS/none"; newrepo "$TS/own"; mkdir -p "$TS/own/scripts"; echo "# this project's own" > "$TS/own/scripts/test-summary.sh"
expect "UPGRADE: a project without the wrapper -> missing, named [test-summary]" 0 "\\[test-summary\\] scripts/test-summary.mjs" -- bash -c "cd '$TS/none' && node '$HERE/bob-upgrade.mjs' --today 2031-01-01"
expect "UPGRADE --apply test-summary: Bob's copy, byte for byte" 0 "" -- bash -c "(cd '$TS/none' && node '$HERE/bob-upgrade.mjs' --today 2031-01-01 --apply test-summary >/dev/null) && cmp -s '$TS/none/scripts/test-summary.mjs' '$HERE/test-summary.mjs'"
expect "UPGRADE: a project's own same-job tool is left alone" 0 "Project has its own version \\(scripts/test-summary.sh\\)" -- bash -c "cd '$TS/own' && node '$HERE/bob-upgrade.mjs' --today 2031-01-01"
# R-SK-3 (O6 Any AI): any-ai-check.mjs, static, on a project bob-init sets up and a made-up home folder, so it needs no
# Codex; its live mode runs against a stand-in codex, and with none installed it says "can't tell".
echo "any-ai-check.mjs"
expect "its node:test suite (fixture passes for Claude and Codex; each missing piece fails; live without codex is can't tell)" 0 "# fail 0" -- \
  env -u NODE_TEST_CONTEXT node --test --test-reporter=tap "$HERE/any-ai-check.test.mjs"
# D-071: the default watch. Bob's own record of what each capability is for must hold (every rule, principle, hook and
# lens band has a row; every gap row has a probe or a dated judgement), and the three node:test suites must pass: the
# record and its seed, the watch itself, and the probes' controls. No network and no model in any of them.
echo "gap-record-check.mjs + default-watch.mjs + probes"
expect "Bob's own gap-fillers.yaml holds (a rule, principle, hook or lens band with no row fails here)" 0 "^gap-record-check: OK" -- node "$HERE/gap-record-check.mjs" --root "$HERE/.."
expect "gap-record's node:test suite (the seed, the check, the hand-typed fields)" 0 "# fail 0" -- \
  env -u NODE_TEST_CONTEXT node --test --test-reporter=tap "$HERE/gap-record.test.mjs"
expect "default-watch's node:test suite (status, review, mark-checked and what it refuses, the measure)" 0 "# fail 0" -- \
  env -u NODE_TEST_CONTEXT node --test --test-reporter=tap "$HERE/default-watch.test.mjs"
expect "the probes' node:test suite (each control fails when the behaviour is absent; the scorers)" 0 "# fail 0" -- \
  env -u NODE_TEST_CONTEXT node --test --test-reporter=tap "$HERE/probes/probes.test.mjs"
# Bob itself, in CI on a pull request (GITHUB_BASE_REF is set there and the checkout has full history): this very
# change must carry a decision if it touches a rule. Run locally, there is no pull request to judge, so it is skipped.
if [[ -n "${GITHUB_BASE_REF:-}" ]]; then
  expect "Bob's own pull request: a rule change carries a decision" 0 "" -- node "$HERE/decision-entry-check.mjs" "$HERE/.."
else
  echo "  SKIP  Bob's own pull request (no GITHUB_BASE_REF: not a pull request run)"
fi

# ── 28. The front door's files and Bob in every AI (R-TS-1) ─────────────────
# bob-init writes .bob/tabs.md, .bob/grants.md, the one Bob line in AGENTS.md and a Codex hook running the same merge
# guard; /bob UPGRADE adds whichever is missing, never overwrites the project's own, is idempotent, keeps every other
# line of an existing .codex/config.toml, and prints the lines instead of editing where they could clash.
echo "front-door files, AGENTS.md Bob line, Codex merge guard (R-TS-1)"
FD="$TMP/frontdoor"; mkdir -p "$FD"
printf '[user]\n\tname = selftest\n\temail = selftest@example.com\n[core]\n\thooksPath = /dev/null\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n' > "$FD/gitconfig"
fdinit() { (cd "$FD" && GIT_CONFIG_GLOBAL="$FD/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" "$1"); }
fdup() { local d="$1"; shift; (cd "$FD/$d" && GIT_CONFIG_GLOBAL="$FD/gitconfig" GIT_CONFIG_NOSYSTEM=1 node "$HERE/bob-upgrade.mjs" --today 2031-04-01 "$@"); }
fdtree() { (cd "$1" && find . -path ./.git -prune -o -type f -print | LC_ALL=C sort | while read -r f; do printf '%s ' "$f"; cksum < "$f"; done); }
# The same text on every machine: Bob named through the skill link, never this machine's folder.
FD_LINE="Build method: Bob (Rules 34 and 35, front door and helpers) — ~/.claude/skills/bob/../rules.md"
if python3 -c 'import tomllib' 2>/dev/null; then FD_TOML=1; else FD_TOML=0; fi
# toml <file> <python expression on d> — reads the file as TOML (Codex's own format) and prints the expression
toml() { python3 -c 'import sys,tomllib; d=tomllib.load(open(sys.argv[1],"rb")); print(eval(sys.argv[2]))' "$1" "$2"; }
fdinit fd-new >/dev/null 2>&1
N="$FD/fd-new"
expect "init: .bob/tabs.md names the project and lists the front door first" 0 "" -- bash -c "grep -q '^# Tabs — fd-new' '$N/.bob/tabs.md' && grep -m1 '^| [a-z]' '$N/.bob/tabs.md' | grep -q '^| front door |'"
expect "init: .bob/tabs.md says the owner never pastes into the tabs" 0 "never pastes into them" -- cat "$N/.bob/tabs.md"
expect "init: .bob/tabs.md is for restarting long-lived tabs, not the running list, and never lists helpers" 0 "" -- bash -c "! grep -qi 'the one list' '$N/.bob/tabs.md' && grep -q \"AI's own session list\" '$N/.bob/tabs.md' && grep -q 'long-lived' '$N/.bob/tabs.md' && grep -q 'Helpers and swarms .* are never listed' '$N/.bob/tabs.md'"
expect "init: .bob/grants.md says every tab reads it, and settings still need the owner's paste" 0 "" -- bash -c "grep -q 'Every tab and helper reads this file' '$N/.bob/grants.md' && grep -q \"still needs the owner's own paste\" '$N/.bob/grants.md' && grep -q '^| Owner.s words | Date | Scope | Expires |' '$N/.bob/grants.md'"
expect "init: AGENTS.md carries the Bob line once, in its marked block" 0 "" -- bash -c "[ \"\$(grep -cxF '$FD_LINE' '$N/AGENTS.md')\" = 1 ] && grep -q '<!-- bob:pointer' '$N/AGENTS.md' && grep -q '<!-- /bob:pointer -->' '$N/AGENTS.md'"
expect "init: CLAUDE.md is the one line @AGENTS.md" 0 "" -- bash -c "[ \"\$(cat '$N/CLAUDE.md')\" = '@AGENTS.md' ]"
expect "init: .codex/config.toml holds Bob's merge-guard block" 0 "" -- bash -c "grep -q '^# >>> Bob merge guard' '$N/.codex/config.toml' && grep -q '^# <<< Bob merge guard <<<' '$N/.codex/config.toml'"
# A hook that times out does not block, so the Codex hook's timeout must outlast the guard's own GitHub budget
# (GH_BUDGET_MS, read from the guard's source, not typed here).
expect "init: the Codex hook's timeout is longer than the merge guard's GitHub budget" 0 "^ok " -- node --input-type=module -e '
  const { GH_BUDGET_MS } = await import(process.argv[1]);
  const { readFileSync } = await import("node:fs");
  const t = Number(/^timeout = (\d+)$/m.exec(readFileSync(process.argv[2], "utf8"))?.[1]);
  console.log(t > GH_BUDGET_MS / 1000 ? `ok ${t}s > ${GH_BUDGET_MS / 1000}s` : `too short: ${t}s, budget ${GH_BUDGET_MS / 1000}s`);
  process.exit(t > GH_BUDGET_MS / 1000 ? 0 : 1);' "$HERE/hooks/lib/merge-guard.mjs" "$N/.codex/config.toml"
# The shell prefilter (which commands reach the guard at all) is typed in three places: the two Claude Code entries
# bob-init writes and the Codex hook. They must be one list, or a word added to one leaves the others unguarded.
expect "init: the Claude Code (Bash, Monitor) and Codex hooks use the same prefilter word list" 0 "^same: merg" -- node -e '
  const fs = require("node:fs");
  const words = (cmd) => /grep -Eiq \x27([^\x27]+)\x27/.exec(cmd)?.[1];
  const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const lists = (s.hooks.PreToolUse || []).flatMap((e) => e.hooks).filter((h) => h.command.includes("merge-guard.mjs")).map((h) => words(h.command));
  lists.push(words(/^command = \x27\x27\x27(.*)\x27\x27\x27$/m.exec(fs.readFileSync(process.argv[2], "utf8"))[1]));
  const ok = lists.length === 3 && lists.every((l) => l && l === lists[0]);
  console.log(ok ? `same: ${lists[0]}` : `differ: ${JSON.stringify(lists)}`); process.exit(ok ? 0 : 1);' "$N/.claude/settings.json" "$N/.codex/config.toml"
if [[ "$FD_TOML" == 1 ]]; then
  expect "init: Codex reads it as one Bash PreToolUse hook that runs the merge guard" 0 "^\\^Bash\\$ True$" -- \
    toml "$N/.codex/config.toml" 'd["hooks"]["PreToolUse"][0]["matcher"] + " " + str("merge-guard.mjs" in d["hooks"]["PreToolUse"][0]["hooks"][0]["command"])'
  # The hook command itself, fed what Codex sends (tool_input.command, cwd), run from the project folder as Codex does.
  FD_CMD="$(toml "$N/.codex/config.toml" 'd["hooks"]["PreToolUse"][0]["hooks"][0]["command"]')"
  fdhook() { (cd "$N" && printf '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"%s"},"cwd":"%s"}' "$1" "$N" | bash -c "$FD_CMD"); }
  expect "Codex hook: an ordinary command goes ahead" 0 "" -- fdhook "ls -la"
  expect "Codex hook: gh pr merge with no CI listed -> goes ahead with the merge guard's notice" 0 "no required checks are listed yet" -- fdhook "gh pr merge 5 --squash"
  mv "$N/.claude/required-checks.json" "$N/rc.off"
  expect "Codex hook: gh pr merge with the required-checks list gone -> REFUSED (exit 2)" 2 "BLOCKED \\(merge guard\\)" -- fdhook "gh pr merge 5 --squash"
  mv "$N/rc.off" "$N/.claude/required-checks.json"; mv "$N/.claude/hooks/merge-guard.mjs" "$N/mg.off"
  expect "Codex hook: the guard file missing -> REFUSED, fails closed" 2 "merge-guard.mjs not found" -- fdhook "gh pr merge 5"
  mv "$N/mg.off" "$N/.claude/hooks/merge-guard.mjs"
else
  echo "  SKIP  reading .codex/config.toml as TOML (python3 has no tomllib; needs 3.11+)"
fi
expect "UPGRADE on a fresh init: all five R-TS-1 items up to date or present" 0 "" -- bash -c "out=\$(cd '$N' && GIT_CONFIG_GLOBAL='$FD/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-04-01); for i in agents-pointer codex-merge-guard; do grep -A1 '^Up to date' <<<\"\$out\" | grep -q \"\$i\" || exit 1; done; grep -A1 '^Present — this project' <<<\"\$out\" | grep -q 'tabs-list, standing-grants' && grep -A1 '^Present (' <<<\"\$out\" | grep -q claude-import"
# init on a folder that already has the project's own files: AGENTS.md gains the block once; .codex/config.toml is never rewritten.
mkdir -p "$FD/fd-own/.codex" "$FD/fd-own/.bob"
printf '# fd-own\n\nOur own instructions.\n' > "$FD/fd-own/AGENTS.md"
printf 'model = "some-model"\n' > "$FD/fd-own/.codex/config.toml"
printf '# our own tabs\n' > "$FD/fd-own/.bob/tabs.md"
expect "init on an existing .codex/config.toml: printed, not rewritten" 0 "does not rewrite it" -- fdinit fd-own
expect "... its config.toml is byte-for-byte the project's" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-own/.codex/config.toml')\" = 'model = \"some-model\"' ]"
expect "... its own .bob/tabs.md is kept" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-own/.bob/tabs.md')\" = '# our own tabs' ]"
expect "... AGENTS.md keeps its text and gains the Bob line" 0 "" -- bash -c "grep -q 'Our own instructions.' '$FD/fd-own/AGENTS.md' && grep -qxF '$FD_LINE' '$FD/fd-own/AGENTS.md'"
fd_before="$(fdtree "$FD/fd-own")"; fdinit fd-own >/dev/null 2>&1
expect "init run twice: nothing changes the second time" 0 "" -- bash -c "[ \"\$1\" = \"\$2\" ]" _ "$fd_before" "$(fdtree "$FD/fd-own")"
# UPGRADE on a project Bob never set up: adds what is missing, keeps the rest, then changes nothing on a second run.
mkdir -p "$FD/fd-up/.codex" "$FD/fd-up/.bob"; git -C "$FD/fd-up" init -q
printf '# fd-up\n\nProject facts.\n' > "$FD/fd-up/AGENTS.md"
printf 'model = "some-model"\napproval_policy = "on-request"\n\n[[hooks.PostToolUse]]\nmatcher = "^Bash$"\n\n[[hooks.PostToolUse.hooks]]\ntype = "command"\ncommand = "echo done"\n\n[features]\nweb_search = true\n' > "$FD/fd-up/.codex/config.toml"
cp "$FD/fd-up/.codex/config.toml" "$FD/fd-up-config.orig"
printf '# our grants\n' > "$FD/fd-up/.bob/grants.md"
expect "UPGRADE report: the missing R-TS-1 items are named" 0 "" -- bash -c "out=\$(cd '$FD/fd-up' && GIT_CONFIG_GLOBAL='$FD/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-04-01); for i in tabs-list agents-pointer claude-import codex-merge-guard; do grep -q \"\\[\$i\\]\" <<<\"\$out\" || exit 1; done; grep -q 'type /hooks in Codex' <<<\"\$out\""
fdup fd-up --apply all >/dev/null
expect "UPGRADE --apply all: .bob/tabs.md written from the template" 0 "^# Tabs — fd-up" -- head -1 "$FD/fd-up/.bob/tabs.md"
expect "... the project's own .bob/grants.md is not overwritten" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-up/.bob/grants.md')\" = '# our grants' ]"
expect "... AGENTS.md keeps its text and gains the Bob line once" 0 "" -- bash -c "grep -q 'Project facts.' '$FD/fd-up/AGENTS.md' && [ \"\$(grep -cxF '$FD_LINE' '$FD/fd-up/AGENTS.md')\" = 1 ]"
expect "... CLAUDE.md created as @AGENTS.md" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-up/CLAUDE.md')\" = '@AGENTS.md' ]"
expect "... .codex/config.toml: every original line is still there, in order, with Bob's block after them" 0 "" -- bash -c "head -n \$(wc -l < '$FD/fd-up-config.orig') '$FD/fd-up/.codex/config.toml' | cmp -s - '$FD/fd-up-config.orig' && grep -q '^# >>> Bob merge guard' '$FD/fd-up/.codex/config.toml'"
[[ "$FD_TOML" == 1 ]] && expect "... and Codex still reads it: its own settings and hooks plus the merge guard" 0 "^some-model on-request True \\^Bash\\$ echo done True$" -- \
  toml "$FD/fd-up/.codex/config.toml" 'd["model"]+" "+d["approval_policy"]+" "+str(d["features"]["web_search"])+" "+d["hooks"]["PreToolUse"][0]["matcher"]+" "+d["hooks"]["PostToolUse"][0]["hooks"][0]["command"]+" "+str("merge-guard.mjs" in d["hooks"]["PreToolUse"][0]["hooks"][0]["command"])'
fd_before="$(fdtree "$FD/fd-up")"; fdup fd-up --apply all >/dev/null
expect "UPGRADE --apply all twice: nothing changes the second time" 0 "" -- bash -c "[ \"\$1\" = \"\$2\" ]" _ "$fd_before" "$(fdtree "$FD/fd-up")"
expect "... and the report then calls all five up to date or present" 0 "" -- bash -c "! (cd '$FD/fd-up' && GIT_CONFIG_GLOBAL='$FD/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-04-01) | sed -n '/^Missing/,/^\$/p' | grep -Eq 'tabs-list|standing-grants|agents-pointer|claude-import|codex-merge-guard'"
# Bob's block changes: only the text between the markers is replaced.
sed -i.bak 's/^statusMessage = .*/statusMessage = "an older Bob"/' "$FD/fd-up/.codex/config.toml" && rm "$FD/fd-up/.codex/config.toml.bak"
node -e 'const f=process.argv[1],fs=require("fs"),m=JSON.parse(fs.readFileSync(f));const t=fs.readFileSync(process.argv[2],"utf8");const b=t.slice(t.indexOf("# >>> Bob merge guard"),t.indexOf("# <<< Bob merge guard <<<")+25);m.pieces["codex-merge-guard"].sha256=require("crypto").createHash("sha256").update(b).digest("hex");fs.writeFileSync(f,JSON.stringify(m,null,2))' "$FD/fd-up/.bob/installed.json" "$FD/fd-up/.codex/config.toml"
expect "UPGRADE: an older Bob block -> Bob has a newer version" 0 "\\[codex-merge-guard\\]" -- bash -c "cd '$FD/fd-up' && GIT_CONFIG_GLOBAL='$FD/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-04-01 | sed -n '/^Bob has a newer version/,/^\$/p'"
fdup fd-up --apply codex-merge-guard >/dev/null
expect "... --apply replaces only the block: the original lines are untouched and the block is Bob's again" 0 "" -- bash -c "head -n \$(wc -l < '$FD/fd-up-config.orig') '$FD/fd-up/.codex/config.toml' | cmp -s - '$FD/fd-up-config.orig' && grep -q '^statusMessage = \"Bob merge guard\"' '$FD/fd-up/.codex/config.toml' && [ \"\$(grep -c '^# >>> Bob merge guard' '$FD/fd-up/.codex/config.toml')\" = 1 ]"
# Where an added block could clash, or the project lists it as a deliberate difference, nothing is written.
mkdir -p "$FD/fd-clash/.codex" "$FD/fd-json/.codex" "$FD/fd-half/.codex" "$FD/fd-diff/.codex" "$FD/fd-diff/.bob"
git -C "$FD/fd-clash" init -q; git -C "$FD/fd-json" init -q; git -C "$FD/fd-half" init -q; git -C "$FD/fd-diff" init -q
printf '[hooks]\nPreToolUse = []\n' > "$FD/fd-clash/.codex/config.toml"
printf '{"hooks":{"PostToolUse":[]}}\n' > "$FD/fd-json/.codex/hooks.json"
printf 'model = "m"\n# >>> Bob merge guard (cut short)\n' > "$FD/fd-half/.codex/config.toml"
printf 'model = "m"\n' > "$FD/fd-diff/.codex/config.toml"
printf -- '- codex-merge-guard: this project runs Codex only for reading\n- tabs-list: one tab only, kept in the README\n' > "$FD/fd-diff/.bob/differences.md"
for d in fd-clash fd-json fd-half fd-diff; do fdtree "$FD/$d/.codex" > "$FD/$d.before"; fdup "$d" --apply all > "$FD/$d.out" 2>&1 || true; done
expect "a [hooks] table already there: config.toml untouched" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-clash/.codex/config.toml')\" = \"\$(printf '[hooks]\\nPreToolUse = []')\" ]"
expect "... and the lines to add are printed instead" 0 "could clash" -- cat "$FD/fd-clash.out"
expect "hooks kept in .codex/hooks.json: no config.toml written, the JSON entry printed" 0 "\"matcher\": \"\\^Bash\\$\"" -- bash -c "[ ! -e '$FD/fd-json/.codex/config.toml' ] && cat '$FD/fd-json.out'"
expect "a half block (start, no end): untouched, said why" 0 "but not its end" -- bash -c "fdtree() { (cd \"\$1\" && find . -type f | LC_ALL=C sort | while read -r f; do printf '%s ' \"\$f\"; cksum < \"\$f\"; done); }; [ \"\$(fdtree '$FD/fd-half/.codex')\" = \"\$(cat '$FD/fd-half.before')\" ] && cat '$FD/fd-half.out'"
expect "listed in .bob/differences.md: config.toml and tabs left alone" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-diff/.codex/config.toml')\" = 'model = \"m\"' ] && [ ! -e '$FD/fd-diff/.bob/tabs.md' ] && [ -e '$FD/fd-diff/.bob/grants.md' ]"
fdinit fd-diff >/dev/null 2>&1
expect "init respects .bob/differences.md too" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-diff/.codex/config.toml')\" = 'model = \"m\"' ] && [ ! -e '$FD/fd-diff/.bob/tabs.md' ]"
# A line inside a <!-- --> comment, even one spread over several lines, is not a listed difference.
mkdir -p "$FD/fd-cmt/.bob"; printf '# Differences\n<!-- examples:\n- standing-grants: an example only\n-->\n' > "$FD/fd-cmt/.bob/differences.md"
fdinit fd-cmt >/dev/null 2>&1
expect "init: a difference written inside a comment does not count" 0 "^# Standing grants — fd-cmt" -- head -1 "$FD/fd-cmt/.bob/grants.md"
# A CLAUDE.md of the owner's own that does not import AGENTS.md: named, with the line to add, and never rewritten.
mkdir -p "$FD/fd-cl" "$FD/fd-clb"; git -C "$FD/fd-cl" init -q; git -C "$FD/fd-clb" init -q
printf '# fd-cl\n\nThis project follows Bob the Builder.\n' > "$FD/fd-cl/AGENTS.md"; printf '# Our own Claude notes\n' > "$FD/fd-cl/CLAUDE.md"
expect "UPGRADE: a CLAUDE.md without @AGENTS.md is not called present" 0 "CLAUDE.md exists but does not import AGENTS.md; add the line @AGENTS.md" -- bash -c "cd '$FD/fd-cl' && GIT_CONFIG_GLOBAL='$FD/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-04-01"
# claude-import never rewrites it. Tested on a CLAUDE.md that already names Bob itself, so bob-pointer (which writes its
# section into an unlinked CLAUDE.md that lacks it; section 29) has nothing to add either.
printf '# fd-clb\n\nAgent facts.\n' > "$FD/fd-clb/AGENTS.md"; printf '# Our own Claude notes\nThis project follows Bob the Builder.\n' > "$FD/fd-clb/CLAUDE.md"
fdup fd-clb --apply all >/dev/null; fdup fd-clb --apply claude-import >/dev/null
expect "... --apply all and naming it leave the owner's CLAUDE.md as it was" 0 "" -- bash -c "[ \"\$(cat '$FD/fd-clb/CLAUDE.md')\" = \"\$(printf '# Our own Claude notes\\nThis project follows Bob the Builder.')\" ]"
printf '# Our own Claude notes\n@AGENTS.md\n' > "$FD/fd-clb/CLAUDE.md"
expect "... once it imports AGENTS.md, it is present" 0 "" -- bash -c "(cd '$FD/fd-clb' && GIT_CONFIG_GLOBAL='$FD/gitconfig' node '$HERE/bob-upgrade.mjs' --today 2031-04-01) | grep -A1 '^Present (' | grep -q claude-import"

# ── 29. Review follow-up for R-TS-1: one instruction home, one differences reader ─
# An empty project gets its Bob section in AGENTS.md and a CLAUDE.md that only imports it (D-025), never two files that
# disagree. bob-init reads .bob/differences.md through bob-upgrade.mjs's reader, so the two never disagree either.
echo "one instruction home, one differences reader (R-TS-1 follow-up)"
F2="$TMP/followup"; mkdir -p "$F2/empty" "$F2/cmt/.bob"; git -C "$F2/empty" init -q
(cd "$F2/empty" && node "$HERE/bob-upgrade.mjs" --today 2031-05-01 --apply all >/dev/null)
expect "empty project, --apply all: CLAUDE.md is only @AGENTS.md" 0 "" -- bash -c "[ \"\$(cat '$F2/empty/CLAUDE.md')\" = '@AGENTS.md' ]"
expect "... and AGENTS.md holds both the Build protocol section and the Bob line" 0 "" -- bash -c "grep -q '^## Build protocol' '$F2/empty/AGENTS.md' && grep -q '^Build method: Bob' '$F2/empty/AGENTS.md'"
expect "... and the report asks for no hand edit of CLAUDE.md" 0 "" -- bash -c "! (cd '$F2/empty' && node '$HERE/bob-upgrade.mjs' --today 2031-05-01) | grep -q 'does not import AGENTS.md'"
printf '# Differences\n- tabs-list: one tab only, kept in the README\n<!-- an example left open\n- standing-grants: inside the unclosed comment\n' > "$F2/cmt/.bob/differences.md"
expect "--list-differences: an unclosed comment hides what follows it" 0 "^tabs-list$" -- bash -c "cd '$F2/cmt' && node '$HERE/bob-upgrade.mjs' --list-differences"
expect "... so only the item above it is listed" 0 "" -- bash -c "[ \"\$(cd '$F2/cmt' && node '$HERE/bob-upgrade.mjs' --list-differences | wc -l | tr -d ' ')\" = 1 ]"
printf '[user]\n\tname = selftest\n\temail = selftest@example.com\n[core]\n\thooksPath = /dev/null\n[commit]\n\tgpgsign = false\n' > "$F2/gitconfig"
(cd "$F2" && GIT_CONFIG_GLOBAL="$F2/gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$HERE/bob-init.sh" cmt > "$F2/cmt.out" 2>&1)
expect "init reads the same list: tabs.md skipped, grants.md written" 0 "" -- bash -c "[ ! -e '$F2/cmt/.bob/tabs.md' ] && [ -e '$F2/cmt/.bob/grants.md' ]"
expect "init announces only the front-door file it wrote" 0 "" -- bash -c "grep -q 'Writing .bob/grants.md' '$F2/cmt.out' && ! grep -q 'tabs.md' '$F2/cmt.out'"
# Both files, and the owner's CLAUDE.md does not import AGENTS.md: the section stays in CLAUDE.md so Claude Code still
# sees it, AGENTS.md still gets the one Bob line, and the hand step is still named. (Review follow-up for #750.)
mkdir -p "$F2/both"; git -C "$F2/both" init -q
printf '# both\n\nAgent facts.\n' > "$F2/both/AGENTS.md"; printf '# Our own Claude notes\n' > "$F2/both/CLAUDE.md"
(cd "$F2/both" && node "$HERE/bob-upgrade.mjs" --today 2031-05-01 --apply all > "$F2/both.out" 2>&1)
expect "both files, CLAUDE.md unlinked: the Build protocol section goes into CLAUDE.md" 0 "" -- bash -c "head -1 '$F2/both/CLAUDE.md' | grep -qx '# Our own Claude notes' && grep -q '^## Build protocol' '$F2/both/CLAUDE.md'"
expect "... AGENTS.md gets the Bob line, not a second section" 0 "" -- bash -c "grep -q '^Build method: Bob' '$F2/both/AGENTS.md' && ! grep -q '^## Build protocol' '$F2/both/AGENTS.md'"
expect "... and the hand step to add @AGENTS.md is still named" 0 "add the line @AGENTS.md" -- cat "$F2/both.out"
mkdir -p "$F2/linked"; git -C "$F2/linked" init -q
printf '# linked\n\nAgent facts.\n' > "$F2/linked/AGENTS.md"; printf '# Notes\n@AGENTS.md\n' > "$F2/linked/CLAUDE.md"
(cd "$F2/linked" && node "$HERE/bob-upgrade.mjs" --today 2031-05-01 --apply all >/dev/null 2>&1)
# AGENTS.md already has the one-line Bob pointer (setup on an existing project, or an earlier upgrade): that line names
# Bob, but it is not the section, so the unlinked CLAUDE.md still gets the section. (Review of #752.)
mkdir -p "$F2/lined"; git -C "$F2/lined" init -q
printf '# lined\n\nAgent facts.\n\n<!-- bob:pointer (written by Bob; /bob UPGRADE keeps it current) -->\nBuild method: Bob (Rules 34 and 35, front door and helpers) — ~/.claude/skills/bob/../rules.md\n<!-- /bob:pointer -->\n' > "$F2/lined/AGENTS.md"
printf '# Our own Claude notes\n' > "$F2/lined/CLAUDE.md"
expect "AGENTS.md has only the Bob line, CLAUDE.md unlinked: the section is reported missing" 0 "\\[bob-pointer\\]" -- bash -c "cd '$F2/lined' && node '$HERE/bob-upgrade.mjs' --today 2031-05-01 | sed -n '/^Missing/,/^\$/p'"
(cd "$F2/lined" && node "$HERE/bob-upgrade.mjs" --today 2031-05-01 --apply all >/dev/null 2>&1)
expect "... and --apply all writes it into CLAUDE.md, not AGENTS.md" 0 "" -- bash -c "grep -q '^## Build protocol' '$F2/lined/CLAUDE.md' && ! grep -q '^## Build protocol' '$F2/lined/AGENTS.md'"
# An older project keeps its section in CLAUDE.md (before D-025) and its owner has since added @AGENTS.md: Claude
# loads both, the section is already there, so nothing is appended to AGENTS.md. (Re-review of #752.)
mkdir -p "$F2/older"; git -C "$F2/older" init -q
printf '# older\n\nAgent facts.\n' > "$F2/older/AGENTS.md"
printf '# Older notes\n\n## Build protocol\n\nThis project follows the **Bob the Builder** protocol.\n\n@AGENTS.md\n' > "$F2/older/CLAUDE.md"
expect "section in CLAUDE.md, which imports AGENTS.md: bob-pointer is present" 0 "" -- bash -c "(cd '$F2/older' && node '$HERE/bob-upgrade.mjs' --today 2031-05-01) | grep -A1 '^Present (' | grep -q bob-pointer"
cp "$F2/older/CLAUDE.md" "$F2/older-claude.orig"
(cd "$F2/older" && node "$HERE/bob-upgrade.mjs" --today 2031-05-01 --apply all >/dev/null 2>&1)
expect "... and --apply all appends no second section anywhere" 0 "" -- bash -c "! grep -q '^## Build protocol' '$F2/older/AGENTS.md' && cmp -s '$F2/older/CLAUDE.md' '$F2/older-claude.orig'"
# AGENTS.md holds only the one-line Bob pointer (what bob-init writes into an existing AGENTS.md), with no CLAUDE.md or a
# CLAUDE.md that imports it: the pointer names Bob but is not the section, so the section is missing, and --apply all
# writes it into AGENTS.md once. (Second re-review of #752: these fail if the pointer block is not left out.)
F2_LINE=$'<!-- bob:pointer (written by Bob; /bob UPGRADE keeps it current) -->\nBuild method: Bob (Rules 34 and 35, front door and helpers) — ~/.claude/skills/bob/../rules.md\n<!-- /bob:pointer -->'
for d in onlyline onlyline-linked; do mkdir -p "$F2/$d"; git -C "$F2/$d" init -q; printf '# %s\n\nAgent facts.\n\n%s\n' "$d" "$F2_LINE" > "$F2/$d/AGENTS.md"; done
printf '@AGENTS.md\n' > "$F2/onlyline-linked/CLAUDE.md"
for d in onlyline onlyline-linked; do
  expect "$d: AGENTS.md holds only the Bob line -> bob-pointer reported missing" 0 "\\[bob-pointer\\]" -- bash -c "cd '$F2/$d' && node '$HERE/bob-upgrade.mjs' --today 2031-05-01 | sed -n '/^Missing/,/^\$/p'"
  (cd "$F2/$d" && node "$HERE/bob-upgrade.mjs" --today 2031-05-01 --apply all >/dev/null 2>&1)
  expect "... --apply all writes the section into AGENTS.md once, and CLAUDE.md stays @AGENTS.md" 0 "" -- bash -c "[ \"\$(grep -c '^## Build protocol' '$F2/$d/AGENTS.md')\" = 1 ] && [ \"\$(cat '$F2/$d/CLAUDE.md')\" = '@AGENTS.md' ]"
done
# A project upgraded under #750 may already hold the section in AGENTS.md while its CLAUDE.md does not import it: the
# section now goes into CLAUDE.md too, and the report says to remove one copy.
mkdir -p "$F2/dup"; git -C "$F2/dup" init -q
printf '# dup\n\n## Build protocol\n\nThis project follows the **Bob the Builder** protocol.\n' > "$F2/dup/AGENTS.md"; printf '# Our own Claude notes\n' > "$F2/dup/CLAUDE.md"
expect "section in AGENTS.md, CLAUDE.md unlinked: --apply all says to remove one copy" 0 "AGENTS.md also holds a Build protocol section; remove one copy" -- bash -c "cd '$F2/dup' && node '$HERE/bob-upgrade.mjs' --today 2031-05-01 --apply all"
expect "both files, CLAUDE.md imports AGENTS.md: the section goes into AGENTS.md, CLAUDE.md untouched" 0 "" -- bash -c "grep -q '^## Build protocol' '$F2/linked/AGENTS.md' && [ \"\$(cat '$F2/linked/CLAUDE.md')\" = \"\$(printf '# Notes\\n@AGENTS.md')\" ]"

echo
echo "selftest-gate-scripts: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
