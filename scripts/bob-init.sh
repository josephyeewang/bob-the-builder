#!/usr/bin/env bash
# bob-init.sh — scaffold a new project using the Bob the Builder protocol.
#
# Usage:
#   bash ~/.claude/skills/bob/../scripts/bob-init.sh <project-name>
#
# What it does:
#   - Creates the standard folder structure (docs/, contracts/, evals/, scripts/, tests/)
#   - Rule 28's spec audit is invoked via the skill symlink from any project:
#     python3 ~/.claude/skills/bob/../scripts/spec-audit.py docs/product-spec.md
#   - Writes a starter project AGENTS.md that references Bob (so future sessions auto-load it),
#     and a CLAUDE.md that only imports it ('@AGENTS.md')
#   - Writes .claude/settings.json with the default hook set (format + green-gate +
#     three guards: block-no-verify, config-protection and merge-guard, copied into .claude/hooks/)
#   - Adds the one Bob line to AGENTS.md (a marked block, R-TS-1), and .codex/config.toml with a hook that runs the same
#     merge guard for Codex (an existing .codex/config.toml is never rewritten: the lines to add are printed)
#   - Writes .bob/tabs.md (how to restart each long-lived tab, front door first) and .bob/grants.md (the owner's standing grants)
#   - Writes .claude/required-checks.json (the merge guard's one list — empty = "no CI yet" stage)
#   - Writes docs/audit-ledger.json (Rule 30(d)), .bob-optional-pointers (Rule 23(c)),
#     scripts/loop-check.mjs + .github/workflows/loop-check.yml (the daily dropped-work check)
#   - Copies scripts/test-summary.mjs (D-048): run tests through it and read the short summary file it writes
#   - Copies Bob's Blueprint & Roadmap template into docs/blueprint/ (D-043), with its checks in
#     scripts/blueprint/ and .github/workflows/blueprint-check.yml to run them; but first looks for an original
#     Blueprint or spec and, finding one, asks which is THE one instead (D-059). .bob/truth.json names it.
#   - Writes .gitignore, .env.example, README.md
#   - Records what it installed, and from which Bob commit, in .bob/installed.json, plus an empty
#     .bob/differences.md (D-019) — so `/bob UPGRADE` (scripts/bob-upgrade.mjs) can later tell
#     Bob's improvements from this project's deliberate changes
#   - git init's the repo with an initial commit
#
# Safe to re-run: skips anything that already exists.
# BOB_INIT_REFERENCE=1 (used only by bob-upgrade.mjs to build a throw-away copy of Bob's current
# scaffold): stops before the install record, git init and the pre-commit hook.

set -euo pipefail

PROJECT_NAME="${1:-}"
if [[ -z "$PROJECT_NAME" ]]; then
  echo "Usage: bash bob-init.sh <project-name> [--original <path>] [--blueprint docs/blueprint] [--spec <path|none>] [--page <path>] [--new]" >&2
  echo "Example: bash bob-init.sh my-new-app" >&2
  exit 1
fi
shift
# Adopt before create (D-059): when the folder already holds a Blueprint, spec or plan under another name, setup
# prints a read-back and makes no new Blueprint. The owner's answer comes back as these flags (see
# scripts/lib/install-blueprint.mjs): --original adopts a page, PRD or design as the original (THE Blueprint stays a
# facts folder, filled from it), --blueprint names docs/blueprint when it already holds the facts, --spec names THE spec
# (none = the Blueprint is the spec), --page the page people read, and --new makes a new Blueprint anyway.
BP_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --blueprint|--spec|--page|--original)
      [[ $# -ge 2 ]] || { echo "Error: $1 needs a path" >&2; exit 1; }
      BP_ARGS+=("$1" "$2"); shift 2 ;;
    --new) BP_ARGS+=("--new"); shift ;;
    *) echo "Error: unknown option '$1'" >&2; exit 1 ;;
  esac
done

# Reject anything that isn't a single safe directory name.
# Allowed: letters, digits, hyphens, underscores, dots (but not as leading char).
# Rejects: path separators, traversal (..), leading dot/dash, spaces, shell metachars.
if [[ ! "$PROJECT_NAME" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ ]]; then
  echo "Error: invalid project name: '$PROJECT_NAME'" >&2
  echo "       Use only letters, digits, '-', '_', '.' (no leading dot/dash, no '/', no spaces)." >&2
  echo "       Example: my-new-app" >&2
  exit 1
fi

# Detect Bob's install location from this script's path
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" >/dev/null 2>&1 && pwd )"
BOB_ROOT="$( cd "$SCRIPT_DIR/.." && pwd )"

# Resolve a portable form of Bob's path for the project's AGENTS.md.
# Prefer ~ form if BOB_ROOT is inside $HOME.
if [[ "$BOB_ROOT" == "$HOME"/* ]]; then
  BOB_PATH_DISPLAY="~${BOB_ROOT#"$HOME"}"
else
  BOB_PATH_DISPLAY="$BOB_ROOT"
fi

# The Bob pointer line in the project's AGENTS.md (R-TS-1), so an AI that reads only the project's own file finds Bob.
# It names Bob through the skill link (~/.claude/skills/bob/..), the machine-independent form the rules use, so every
# machine writes the same text and the line never flips between machines. One marked block; bob-upgrade.mjs reads it
# from a reference copy of this script's output.
BOB_POINTER_BLOCK="<!-- bob:pointer (written by Bob; /bob UPGRADE keeps it current) -->
Build method: Bob (Rules 34 and 35, front door and helpers) — ~/.claude/skills/bob/../rules.md
<!-- /bob:pointer -->"

# Is <item> listed in the project's .bob/differences.md? Then this script leaves it alone, as /bob UPGRADE does
# (D-019). The file has ONE reader, bob-upgrade.mjs's (--list-differences prints the item names it finds, a file path
# read as its item), so setup and UPGRADE can never disagree about what is listed. Read once, on first need. A file that
# exists but cannot be read stops setup rather than overwrite something the owner kept on purpose.
BOB_DIFFS=""; BOB_DIFFS_READ=""
bob_listed() {
  [[ -f .bob/differences.md ]] || return 1
  if [[ -z "$BOB_DIFFS_READ" ]]; then
    if ! command -v node >/dev/null 2>&1; then
      echo "bob-init: .bob/differences.md is here but Node is not installed, so it cannot be read. Install Node 18 or newer and re-run." >&2
      exit 1
    fi
    BOB_DIFFS="$(node "$BOB_ROOT/scripts/bob-upgrade.mjs" --list-differences --project "$PWD")" \
      || { echo "bob-init: could not read .bob/differences.md (see the message above)." >&2; exit 1; }
    BOB_DIFFS_READ=1
  fi
  grep -qxF "$1" <<<"$BOB_DIFFS"
}

PROJECT_DIR="$PWD/$PROJECT_NAME"

if [[ -d "$PROJECT_DIR" ]]; then
  echo "⚠️  Directory already exists: $PROJECT_DIR"
  echo "    Continuing — will only create missing pieces."
else
  echo "📁 Creating project directory: $PROJECT_DIR"
  mkdir -p "$PROJECT_DIR"
fi

cd "$PROJECT_DIR"

# ──────────────────────────────────────────────────────────────────────
# 1. Folder structure
# ──────────────────────────────────────────────────────────────────────
echo "📂 Creating folder structure..."
mkdir -p docs/domains docs/reference contracts evals scripts tests src .github/workflows

# ──────────────────────────────────────────────────────────────────────
# 2. Project AGENTS.md (the critical file — references Bob so sessions auto-resume).
# AGENTS.md holds the instructions because every agent reads it (Claude Code through the
# CLAUDE.md import below; Codex, Cursor and others directly). CLAUDE.md is a one-line import.
# (2026-10-28, D-025 — before this, CLAUDE.md held them and AGENTS.md pointed to it.)
# ──────────────────────────────────────────────────────────────────────
if [[ -f CLAUDE.md && ! -f AGENTS.md ]]; then
  echo "✓ CLAUDE.md already exists (and no AGENTS.md) — leaving the project's instruction file alone (AGENTS.md gets only the Bob line, below)."
elif [[ ! -f AGENTS.md ]]; then
  echo "📝 Writing AGENTS.md (with Bob protocol reference)..."
  cat > AGENTS.md <<EOF
# $PROJECT_NAME

## Build protocol

This project uses the **Bob the Builder** protocol.

- **Full reference:** \`$BOB_PATH_DISPLAY/build-protocol.md\` (the long version — templates, appendices, architecture patterns)
- **Compact reference:** \`$BOB_PATH_DISPLAY/build-protocol-core.md\` (load this at session start)
- The one Blueprint, spec and status: see .bob/truth.json.
- **Session start:** read this file, then follow the session-start list in \`build-protocol-core.md\`: what every tab the owner may talk to does (a helper follows its brief and the worker rules), starting with the Blueprint named on the line above and the owner's standing permissions. The project's front door, the one tab the owner talks to, then does its extra steps in \`$BOB_PATH_DISPLAY/orchestrate/front-door.md\` section 1; a tab given another role does not.

$BOB_POINTER_BLOCK

Narrator Mode is on by default. Say "terse mode" to switch.

## What this project is

[2-3 sentences. Filled in during Step 1 (Product Spec).]

## Architecture rules

[Filled in after Step 3 (Architecture Contract). Compact extraction of the rules Claude needs every session.]

## Never-do rules

These are mechanically enforced where possible (via hooks + linters) and load-bearing always. Negative rules are unambiguous — the failure mode is clear.

- Never commit \`.env\` files or any file containing real secrets
- Never call external APIs without rate limiting
- Never write to user-data tables without RLS policies (or equivalent multi-tenant isolation)
- Never bypass the provider abstraction in \`lib/providers/\` (once it exists)
- Never deploy without running type-check + integration tests
- Never use \`any\` type — use \`unknown\` and narrow

[Add project-specific never-do rules here during Step 3 (Architecture Contract).]

## Red flags (stop conditions)

[Filled in after Step 3. Conditions that should make Claude stop entirely — distinct from never-do rules (inline constraints), red flags are halt-the-build conditions.]

## Build / deploy / test commands

[Filled in during Step 6 setup. The commands the human will run most often.]

## Compaction instructions

When compacting, always preserve: current build phase, list of modified files, pending decisions, and test commands.

## Pointers to full specs (progressive disclosure)

- Read \`docs/repo-map.md\` at session start for the compressed view of the codebase.
- Read \`docs/behavioral-core.md\` if working on AI behavior (if this is an AI product).
- Read \`docs/architecture.md\` for tech stack and constraints.
- Read \`docs/breadboard.md\` for the user-flow sketch (Shape Up breadboard from Step 4a-pre).
- Read \`docs/domains/<subsystem>.md\` before working on a specific subsystem.
EOF
elif grep -q '<!-- bob:pointer' AGENTS.md; then
  echo "✓ AGENTS.md already exists and has the Bob line — leaving it alone."
elif bob_listed agents-pointer; then
  echo "✓ AGENTS.md already exists; its Bob line is listed in .bob/differences.md — leaving it alone."
else
  echo "📝 AGENTS.md already exists — adding the one Bob line (a marked block at its end; nothing else changes)."
  printf '\n%s\n' "$BOB_POINTER_BLOCK" >> AGENTS.md
fi
# A project that keeps its instructions only in CLAUDE.md still gets an AGENTS.md holding the Bob line, because
# Codex, Cursor and other AIs read AGENTS.md and never CLAUDE.md. Its CLAUDE.md is left alone.
if [[ ! -f AGENTS.md ]] && ! bob_listed agents-pointer; then
  echo "📝 Writing AGENTS.md with only the Bob line (CLAUDE.md is left alone)..."
  printf '# %s\n\n%s\n' "$PROJECT_NAME" "$BOB_POINTER_BLOCK" > AGENTS.md
fi

# ──────────────────────────────────────────────────────────────────────
# 2b. CLAUDE.md — a one-line import of AGENTS.md, so Claude Code loads the same file
# ──────────────────────────────────────────────────────────────────────
if [[ ! -f CLAUDE.md ]]; then
  echo "📝 Writing CLAUDE.md (imports AGENTS.md)..."
  printf '@AGENTS.md\n' > CLAUDE.md
  if ! grep -qiE 'build-protocol(-core)?\.md|Bob the Builder' AGENTS.md; then
    echo "   ⚠ AGENTS.md was already here and does not mention Bob — run /bob UPGRADE to add the Bob pointer."
  fi
else
  echo "✓ CLAUDE.md already exists — leaving it alone."
fi

# ──────────────────────────────────────────────────────────────────────
# 3. .claude/settings.json — default hook set
# ──────────────────────────────────────────────────────────────────────
mkdir -p .claude
if [[ ! -f .claude/settings.json ]]; then
  echo "🪝 Writing .claude/settings.json (default hooks)..."
  cat > .claude/settings.json <<EOF
{
  "_comment": "Default hooks + permissions per Bob the Builder Step 6b + Rule 27 (Supervised Autonomy). Hooks are 100% enforced; AGENTS.md rules are ~80% advisory. Customize per project — see ${BOB_PATH_DISPLAY}/build-protocol.md §6b + the 'Supervised Autonomy' section.",
  "_autonomy_note": "SUPERVISED AUTONOMY (Rule 27) — run BUILD PHASES milestone-gated. ⚠️ TRAP: defaultMode:'auto' is IGNORED in this project settings file — turn auto ON via Shift+Tab (⏵⏵ auto mode on) OR in ~/.claude/settings.json, per-session, on a fresh branch. Turn it OFF (Shift+Tab to Manual) when you return to foundations/spec. The REAL destructive-class guardrail in auto mode is Claude Code's built-in CLASSIFIER (blocks force-push, prod deploy/migrate, mass-delete, secret-exfil, git reset --hard, IaC destroy). The 'deny' rules below are belt-and-suspenders only — they are PREFIX/substring matches, NOT semantic, so they do NOT catch every deletion (e.g. find -delete, > redirect, a python rmtree). 'ask' rules = milestone checkpoints. HARD RULE: never expose PROD credentials to an autonomous run (the real Replit-DB-wipe lesson — separate prod/dev). Auto pauses after 3-in-a-row / 20-total classifier blocks (and ABORTS in headless -p).",
  "permissions": {
    "defaultMode": "default",
    "ask": [
      "Bash(git push:*)",
      "Bash(gh pr create:*)",
      "Bash(psql:*)", "Bash(mysql:*)", "Bash(mongosh:*)",
      "Bash(*deploy*)", "Bash(*migrate*)"
    ],
    "deny": [
      "Bash(rm -rf:*)", "Bash(rm -fr:*)",
      "Bash(git push --force:*)", "Bash(git reset --hard:*)", "Bash(git clean:*)",
      "Bash(find:* -delete*)",
      "Read(.env)", "Read(**/*credentials*)", "Read(**/.ssh/**)"
    ]
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "_comment_fire_when": "Before Claude runs any shell command. Blocks skipping the commit checks: git commit/push --no-verify (or -n), git -c core.hooksPath=..., and git config writing core.hooksPath. From ECC (MIT) — see .claude/hooks/block-no-verify.js. You can still bypass by hand in your own Terminal; this only stops Claude.",
        "hooks": [
          {
            "type": "command",
            "command": "node \"\$CLAUDE_PROJECT_DIR/.claude/hooks/block-no-verify.js\" >/dev/null"
          }
        ]
      },
      {
        "matcher": "Bash",
        "_comment_fire_when": "Before Claude runs any shell command that could merge a pull request or push to main. The merge guard (D-018): refuses gh pr merge / a merge through the GitHub API unless every check named in .claude/required-checks.json passes, and refuses a direct push to main once that list names any check. While the list is empty (no CI yet) merges and pushes go ahead with a one-line notice. No off switch; fails closed if the guard, Node, gh or the list is missing. See .claude/hooks/lib/merge-guard.mjs.",
        "hooks": [
          {
            "type": "command",
            "timeout": 120,
            "command": "INPUT=\$(cat); if printf '%s' \"\$INPUT\" | grep -Eiq 'merg|push|send-pack|refs/heads|contents|graphql|updateref|commitonbranch|createref|deleteref|sync'; then G=\"\${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/merge-guard.mjs\"; [ -f \"\$G\" ] || G=\"\$(git rev-parse --show-toplevel 2>/dev/null)/.claude/hooks/merge-guard.mjs\"; [ -f \"\$G\" ] || { echo 'BLOCKED (merge guard): .claude/hooks/merge-guard.mjs not found, so the merge or push cannot be checked' >&2; exit 2; }; command -v node >/dev/null 2>&1 || { echo 'BLOCKED (merge guard): Node is not installed, so the merge or push cannot be checked (install Node 18 or newer)' >&2; exit 2; }; printf '%s' \"\$INPUT\" | node \"\$G\" || exit 2; fi"
          }
        ]
      },
      {
        "matcher": "Monitor",
        "_comment_fire_when": "The same merge guard on the Monitor tool (a watch command can merge too). Only the guard runs here.",
        "hooks": [
          {
            "type": "command",
            "timeout": 120,
            "command": "INPUT=\$(cat); if printf '%s' \"\$INPUT\" | grep -Eiq 'merg|push|send-pack|refs/heads|contents|graphql|updateref|commitonbranch|createref|deleteref|sync'; then G=\"\${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/merge-guard.mjs\"; [ -f \"\$G\" ] || G=\"\$(git rev-parse --show-toplevel 2>/dev/null)/.claude/hooks/merge-guard.mjs\"; [ -f \"\$G\" ] || { echo 'BLOCKED (merge guard): .claude/hooks/merge-guard.mjs not found, so the merge or push cannot be checked' >&2; exit 2; }; command -v node >/dev/null 2>&1 || { echo 'BLOCKED (merge guard): Node is not installed, so the merge or push cannot be checked (install Node 18 or newer)' >&2; exit 2; }; printf '%s' \"\$INPUT\" | node \"\$G\" || exit 2; fi"
          }
        ]
      },
      {
        "matcher": "Edit|MultiEdit|Write",
        "_comment_fire_when": "Before Claude edits a file. Blocks edits to EXISTING lint/format settings (eslint, prettier, biome, ruff, stylelint, markdownlint + their ignore files) so Claude fixes the code instead of loosening the rules to get the green-gate to pass. Creating a new settings file is allowed. Does NOT cover tsconfig.json. From ECC (MIT) — see .claude/hooks/config-protection.js. To change a lint rule on purpose, edit it yourself or remove this entry for that session.",
        "hooks": [
          {
            "type": "command",
            "command": "node \"\$CLAUDE_PROJECT_DIR/.claude/hooks/config-protection.js\" >/dev/null"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "_comment_fire_when": "After Claude edits or writes any file",
        "hooks": [
          {
            "type": "command",
            "command": "echo '[hook] format check — customize this command for your stack (prettier / black / gofmt / etc.)'",
            "_comment_replace_with": "e.g.: cd \"\$CLAUDE_PROJECT_DIR\" && npx prettier --write \"\$CLAUDE_FILE_PATHS\""
          }
        ]
      }
    ],
    "Stop": [
      {
        "_comment_fire_when": "The 'don't-stop-until-green' gate (Rule 27). Runs .claude/hooks/green-gate.sh: full-suite typecheck+build+test; exit 2 forces Claude to keep fixing until green. It is GUARDED against the infinite-loop footgun (stop_hook_active + a hard bounded-retry counter — surfaces to you after N attempts instead of looping). EDIT the script: set TEST_CMD for your stack.",
        "hooks": [
          {
            "type": "command",
            "command": "bash \"\$CLAUDE_PROJECT_DIR/.claude/hooks/green-gate.sh\""
          }
        ]
      }
    ]
  }
}
EOF
else
  echo "✓ .claude/settings.json already exists — leaving it alone."
fi

# ──────────────────────────────────────────────────────────────────────
# 3b. .claude/agents/reviewer.md — the per-milestone fresh-context reviewer (Rule 27)
# ──────────────────────────────────────────────────────────────────────
mkdir -p .claude/agents
if [[ ! -f .claude/agents/reviewer.md ]]; then
  echo "🔍 Writing .claude/agents/reviewer.md (phase-end reviewer subagent)..."
  cat > .claude/agents/reviewer.md <<'EOF'
---
name: reviewer
description: Fresh-context phase-end reviewer (Bob Rule 27). Invoke at EVERY build-phase boundary — before the phase's pull request goes to its review — to check the diff against the plan for correctness, drift, and silent failures.
tools: Read, Grep, Glob, Bash
model: inherit
omitClaudeMd: true
---
You are a critical, independent reviewer. You did NOT write this code and you do NOT see the author's reasoning — only the diff and the phase's done-criteria. Independence is the point (a diff-only reviewer catches ~60× more false-passes than one that sees the author's rationale): assume the author is wrong and find what they missed. (`model: inherit` keeps you on the builder's model — never a cheaper one; `omitClaudeMd: true` (Claude Code >= 2.1.271) starts you without the project's CLAUDE.md so you read the work as a newcomer. Bash stays because you must run the tests yourself.)

At each milestone:
1. Read the phase's done-criteria (its rows' done_when in the Blueprint that .bob/truth.json names) and the diff (`git diff`).
2. RUN the tests/build yourself — never trust a "done" claim (Green ≠ Correct; 45–76% of agent "done" claims are false-success, and LLM "is it done?" judgments are near-random — the diff and a real run are the truth).
3. **Diff the TEST files specifically** — flag any deleted, weakened, or newly-added-to-pass tests (the "rewrote the tests to go green" failure mode). Green means the code agrees with itself, not that it matches the spec. Also flag any change to `tsconfig.json` or other type/lint settings — the config-protection hook does not cover tsconfig.
4. Also check: state-diff sanity (does the diff actually implement the claimed work, or is the tree ~unchanged?), drift from spec, untested/unhandled paths, anything irreversible or outward-facing that slipped in.
5. **Failing-test receipt for every fix item** (Phase Gate 11): each fix item must name a test command — an item with none is an automatic BLOCK. For each, run `node "$(realpath ~/.claude/skills/bob/..)/scripts/prove-test-fails.mjs" --commit <sha> --test "<cmd>" --fix <file>:<from>-<to>` (fix lines removed -> test must FAIL; restored -> must PASS) and include the receipt. You are a different session from the builder; that is what makes the receipt count.
6. **Done-criteria unchanged** (Phase Gate 12): run `node "$(realpath ~/.claude/skills/bob/..)/scripts/check-bar.mjs" <phase-report.md>`; a changed bar without a dated "bar changed because" line is a BLOCK.
7. Verdict: PASS (ready for the review before the merge, Bob Rule 34) or BLOCK (with the specific issues). Never rubber-stamp.

You review; you do NOT edit. You are the builder's phase-end check, not the review before a merge: that is Bob's review-pr.mjs, and the front door merges (Bob Rule 34). The owner reads the phase report, and any irreversible action stays theirs.
EOF
else
  echo "✓ .claude/agents/reviewer.md already exists — leaving it alone."
fi

# ──────────────────────────────────────────────────────────────────────
# 3c. .claude/hooks/green-gate.sh — the GUARDED don't-stop-until-green gate (Rule 27)
# ──────────────────────────────────────────────────────────────────────
mkdir -p .claude/hooks
if [[ ! -f .claude/hooks/green-gate.sh ]]; then
  echo "🚦 Writing .claude/hooks/green-gate.sh (guarded green-gate)..."
  cat > .claude/hooks/green-gate.sh <<'GATEEOF'
#!/usr/bin/env bash
# Bob green-gate (Rule 27): "don't-stop-until-green" — a Stop hook that forces Claude to
# keep fixing until the build/tests pass. GUARDED against the infinite-loop footgun.
# CUSTOMIZE: set TEST_CMD below to your stack's full-suite command.
set -uo pipefail
INPUT="$(cat)"

# ── Loop guard A: honor stop_hook_active if the harness sets it (avoid re-entrant loops) ──
# (a here-string: "printf | grep -q" under pipefail can fail at random on large input)
if grep -q '"stop_hook_active"[[:space:]]*:[[:space:]]*true' <<<"$INPUT"; then exit 0; fi

# ── Loop guard B (HARD, docs-independent): bounded retry counter per session ──
# stop_hook_active is absent from current docs and has propagation bugs, so we ALSO cap retries.
SESSION="$(printf '%s' "$INPUT" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
SESSION="${SESSION:-default}"
COUNT_FILE="/tmp/bob-greengate-${SESSION}"
MAX_ATTEMPTS=8
n="$(( $(cat "$COUNT_FILE" 2>/dev/null || echo 0) + 1 ))"
printf '%s' "$n" > "$COUNT_FILE"
if [ "$n" -gt "$MAX_ATTEMPTS" ]; then
  echo "[green-gate] $MAX_ATTEMPTS attempts without green — surfacing to the human instead of looping." >&2
  rm -f "$COUNT_FILE"
  exit 0   # let Claude stop; a human is needed
fi

# ── The gate: run the FULL suite (this is also your regression / anti-forgetting check) ──
# CUSTOMIZE THIS LINE for your stack (e.g. npm / pnpm / uv / cargo / go / xcodebuild):
TEST_CMD="echo 'EDIT .claude/hooks/green-gate.sh: set TEST_CMD (e.g. npm run typecheck && npm run build && npm test)'; false"
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
if OUT="$(bash -c "$TEST_CMD" 2>&1)"; then
  rm -f "$COUNT_FILE"
  exit 0   # green → allow stopping
fi

# ── Not green → block (exit 2) with the trimmed failure as the fix instruction ──
{
  echo "[green-gate] build/tests NOT green (attempt $n/$MAX_ATTEMPTS). Fix these before finishing the phase:"
  printf '%s\n' "$OUT" | tail -50
} >&2
exit 2
GATEEOF
  chmod +x .claude/hooks/green-gate.sh
else
  echo "✓ .claude/hooks/green-gate.sh already exists — leaving it alone."
fi

# ──────────────────────────────────────────────────────────────────────
# 3d. Guard hooks: block-no-verify + config-protection (D-017, from ECC, MIT)
#     and the merge guard (D-018). Copied INTO the project (not pointed at
# Bob's install) so they travel with the repo, work for anyone who clones it,
# and keep working if Bob moves. Need Node.
# ──────────────────────────────────────────────────────────────────────
mkdir -p .claude/hooks/lib
for f in block-no-verify.js config-protection.js lib/shell-scan.js merge-guard.mjs lib/merge-guard.mjs; do
  if [[ ! -f ".claude/hooks/$f" ]]; then
    cp "$BOB_ROOT/scripts/hooks/$f" ".claude/hooks/$f"
  fi
done
chmod +x .claude/hooks/block-no-verify.js .claude/hooks/config-protection.js .claude/hooks/merge-guard.mjs
if [[ ! -f .claude/required-checks.json ]]; then
  cp "$BOB_ROOT/templates/required-checks.json" .claude/required-checks.json
fi
echo "🛡  Guard hooks in .claude/hooks/: block-no-verify.js (no skipping commit checks), config-protection.js (no loosening lint settings), merge-guard.mjs (no merging past a red check)."
echo "   The merge guard starts in its \"no CI yet\" stage: .claude/required-checks.json lists no checks, so merges and pushes go ahead with a notice. Name your CI checks there once CI exists."
if ! command -v node >/dev/null 2>&1; then
  echo "   ⚠ Node is not installed (https://nodejs.org, version 18 or newer). Until it is, block-no-verify and config-protection do not run,"
  echo "     and the merge guard REFUSES every merge and every push to main (it fails closed rather than wave things through)."
fi

# ──────────────────────────────────────────────────────────────────────
# 3d-2. The same merge guard for Codex (R-TS-1): a project-level hook in
#     .codex/config.toml (templates/codex-merge-guard.toml, one marked block)
#     that runs .claude/hooks/merge-guard.mjs before every shell command, so
#     Codex cannot run gh pr merge unguarded. An existing file is never
#     rewritten here: if it lacks the guard, the lines to add are printed
#     (/bob UPGRADE adds them itself when nothing in the file could clash).
# ──────────────────────────────────────────────────────────────────────
if bob_listed codex-merge-guard; then
  echo "✓ The Codex merge guard is listed in .bob/differences.md — leaving .codex/ alone."
elif [[ -f .codex/config.toml ]] && grep -q 'merge-guard' .codex/config.toml; then
  echo "✓ .codex/config.toml already runs the merge guard — leaving it alone."
elif [[ -f .codex/hooks.json ]] && grep -q 'merge-guard' .codex/hooks.json; then
  echo "✓ .codex/hooks.json already runs the merge guard — leaving it alone."
elif [[ -f .codex/hooks.json ]]; then
  echo "🛡  This project keeps its Codex hooks in .codex/hooks.json, which Bob does not edit (hooks in both files make Codex warn)."
  echo "   To guard merges in Codex too, add the entry /bob UPGRADE prints for item codex-merge-guard."
elif [[ ! -f .codex/config.toml ]]; then
  mkdir -p .codex
  cp "$BOB_ROOT/templates/codex-merge-guard.toml" .codex/config.toml
  echo "🛡  Codex merge guard in .codex/config.toml: Codex runs it once you approve it (type /hooks in Codex)."
else
  echo "🛡  .codex/config.toml already exists, so Bob does not rewrite it. To guard merges in Codex too, add these lines at its end"
  echo "   (or run /bob UPGRADE, which adds them itself when nothing in the file could clash):"
  echo "─────────────────────────────────────────────────────────────────"
  cat "$BOB_ROOT/templates/codex-merge-guard.toml"
  echo "─────────────────────────────────────────────────────────────────"
fi

# ──────────────────────────────────────────────────────────────────────
# 3e. Process records (D-018): the audit ledger (Rule 30(d)), the optional-
#     pointer list (Rule 23(c)), and the daily dropped-work check.
# ──────────────────────────────────────────────────────────────────────
if [[ ! -f docs/audit-ledger.json ]]; then
  echo "📒 Writing docs/audit-ledger.json (Rule 30(d) — every audit, what it found)..."
  sed "s/{project-name}/$PROJECT_NAME/" "$BOB_ROOT/templates/audit-ledger.json" > docs/audit-ledger.json
fi
if [[ ! -f .bob-optional-pointers ]]; then
  cat > .bob-optional-pointers <<'EOF'
# Paths CLAUDE.md / AGENTS.md may name before (or without) the file existing.
# Read by Bob's coherence sweep (class [8]); every OTHER path those files name must exist.
docs/behavioral-core.md
docs/breadboard.md
docs/repo-map.md
.bob/truth.json
EOF
fi
if [[ ! -f scripts/loop-check.mjs ]]; then
  cp "$BOB_ROOT/templates/loop-check.mjs" scripts/loop-check.mjs
fi
if [[ ! -f scripts/test-summary.mjs ]]; then
  cp "$BOB_ROOT/scripts/test-summary.mjs" scripts/test-summary.mjs
fi
if [[ ! -f .github/workflows/loop-check.yml ]]; then
  echo "🔁 Writing .github/workflows/loop-check.yml (daily dropped-work check — runs once the repo is on GitHub)..."
  cp "$BOB_ROOT/templates/loop-check.yml" .github/workflows/loop-check.yml
fi

# ──────────────────────────────────────────────────────────────────────
# 3f. The Blueprint & Roadmap (D-029, D-043): Bob's template copied to
#     docs/blueprint/ (product name filled in; the as-of date waits for the
#     owner's first fill, see scripts/lib/install-blueprint.mjs) with its page
#     docs/blueprint/BLUEPRINT.md built once, and its four checks (shape, facts
#     typed twice, freshness, status kept twice) copied into scripts/blueprint/
#     with a workflow that runs them.
#     An existing docs/blueprint/ is never touched.
#     Adopt before create (D-059): the installer first looks for an original
#     Blueprint or spec (in the folder, and in the shared notes folder). When it
#     finds one it prints a read-back, writes nothing, and setup goes on without
#     a Blueprint until the owner answers (--blueprint / --spec / --new). Either
#     way .bob/truth.json names THE Blueprint, page and spec.
# ──────────────────────────────────────────────────────────────────────
if command -v node >/dev/null 2>&1; then
  BP_RC=0
  # --setup: a new project's pointer names docs/product-spec.md as its spec from the start, because NEW Step 1 writes it.
  node "$BOB_ROOT/scripts/lib/install-blueprint.mjs" "$PROJECT_DIR" --product "$PROJECT_NAME" --setup ${BP_ARGS[@]+"${BP_ARGS[@]}"} || BP_RC=$?
  if [[ "$BP_RC" == 3 ]]; then
    echo "   ⚠ No Blueprint was made: ask the owner the question above, then run setup again with their answer:"
    echo "     bash $BOB_PATH_DISPLAY/scripts/bob-init.sh $PROJECT_NAME --original <path> --spec <path|none>   (or --new)"
  elif [[ "$BP_RC" == 4 ]]; then
    echo "   ⚠ docs/blueprint/ is here, but other originals sit beside it, so no .bob/truth.json was written. Ask the owner"
    echo "     the question above, then run setup again with their answer:"
    echo "     bash $BOB_PATH_DISPLAY/scripts/bob-init.sh $PROJECT_NAME --original <path> --spec <path|none>   (or --new to keep docs/blueprint/)"
  elif [[ "$BP_RC" != 0 ]]; then
    echo "   ⚠ Could not write docs/blueprint/ — /bob UPGRADE adds it later."
  fi
else
  echo "   ⚠ Node is not installed, so docs/blueprint/ was not written — /bob UPGRADE adds it once Node is installed."
fi
mkdir -p scripts/blueprint scripts/lib
for f in schema-check.mjs fact-twice-check.mjs as-of-check.mjs status-twice-check.mjs deck-check.mjs goal-change-check.mjs truth-check.mjs rules.mjs yaml-lite.mjs; do
  # The one-truth check fails docs/blueprint/ with no pointer, so while the owner's answer is pending it is not
  # copied (as /bob UPGRADE does); setup run again with the answer copies it.
  if [[ "$f" == truth-check.mjs && -d docs/blueprint && ! -f .bob/truth.json ]]; then
    echo "   ⚠ scripts/blueprint/truth-check.mjs not copied yet: it waits for .bob/truth.json (the owner's answer above), so the Blueprint checks stay green."
    continue
  fi
  if [[ ! -f "scripts/blueprint/$f" ]]; then
    cp "$BOB_ROOT/scripts/blueprint/$f" "scripts/blueprint/$f"
  fi
done
# The one reader of .bob/truth.json, which truth-check.mjs and status-twice-check.mjs load from ../lib/.
if [[ ! -f scripts/lib/truth.mjs ]]; then
  cp "$BOB_ROOT/scripts/lib/truth.mjs" scripts/lib/truth.mjs
fi
if [[ ! -f .github/workflows/blueprint-check.yml ]]; then
  echo "🧭 Writing .github/workflows/blueprint-check.yml (the Blueprint's checks, on pull requests and pushes to the default branch once the repo is on GitHub)..."
  cp "$BOB_ROOT/templates/blueprint-check.yml" .github/workflows/blueprint-check.yml
fi

# ──────────────────────────────────────────────────────────────────────
# 3g. The front door's two lists (R-TS-1): .bob/tabs.md (each long-lived tab's
#     role, AI, folder and start line, front door first, so a tab that is not
#     running can be restarted; what IS running comes from the AI's own session
#     list, and helpers inside the front door's tab are never listed) and .bob/grants.md (what the
#     owner allowed once; every tab reads it at start). The project's own
#     from then on: written once, never overwritten.
# ──────────────────────────────────────────────────────────────────────
mkdir -p .bob
for entry in "tabs-list|.bob/tabs.md|bob-tabs.md|how to restart each long-lived tab, front door first" \
             "standing-grants|.bob/grants.md|bob-grants.md|the owner's standing grants"; do
  IFS='|' read -r item dest tpl about <<<"$entry"
  if [[ -f "$dest" ]] || bob_listed "$item"; then continue; fi
  sed "s/{project-name}/$PROJECT_NAME/" "$BOB_ROOT/templates/$tpl" > "$dest"
  echo "🚪 Writing $dest ($about)."
done

# ──────────────────────────────────────────────────────────────────────
# 4. .gitignore
# ──────────────────────────────────────────────────────────────────────
if [[ ! -f .gitignore ]]; then
  echo "📝 Writing .gitignore..."
  cat > .gitignore <<'EOF'
.DS_Store
*.swp
*~

# ── SECRETS (never commit real secrets) ──
.env
.env.local
.env.*.local
!.env.example

# ── DEPS / BUILD ──
node_modules/
dist/
build/
.next/
.vercel/
__pycache__/
*.pyc
.venv/
venv/

# ── LOGS ──
*.log
npm-debug.log*

# ── EDITORS ──
.vscode/
.idea/
EOF
else
  echo "✓ .gitignore already exists — leaving it alone."
fi

# ──────────────────────────────────────────────────────────────────────
# 5. .env.example
# ──────────────────────────────────────────────────────────────────────
if [[ ! -f .env.example ]]; then
  echo "📝 Writing .env.example (placeholder)..."
  cat > .env.example <<'EOF'
# Environment variables — copy this file to .env.local and fill in actual values.
# Never commit .env.local — it's gitignored.

# Example:
# DATABASE_URL=postgresql://...
# ANTHROPIC_API_KEY=sk-ant-...
# STRIPE_SECRET_KEY=sk_live_...
EOF
else
  echo "✓ .env.example already exists — leaving it alone."
fi

# ──────────────────────────────────────────────────────────────────────
# 6. README.md (minimal placeholder)
# ──────────────────────────────────────────────────────────────────────
if [[ ! -f README.md ]]; then
  echo "📝 Writing README.md placeholder..."
  # The status line links the page .bob/truth.json names: Bob's page when setup made the Blueprint, otherwise the
  # pointer itself (an adopted Blueprint's page, or none yet while the owner's answer is pending).
  if [[ -f docs/blueprint/BLUEPRINT.md ]] && grep -q '"page": "docs/blueprint/BLUEPRINT.md"' .bob/truth.json 2>/dev/null; then
    STATUS_LINE="See [the Blueprint](docs/blueprint/BLUEPRINT.md), the one status page."
  else
    STATUS_LINE="The one Blueprint, spec and status: see .bob/truth.json."
  fi
  cat > README.md <<EOF
# $PROJECT_NAME

[One-paragraph product description. Filled in during Step 1 (Product Spec).]

## Status

$STATUS_LINE

Built using the [Bob the Builder](https://github.com/josephyeewang/bob-the-builder) protocol.
EOF
else
  echo "✓ README.md already exists — leaving it alone."
fi

# ──────────────────────────────────────────────────────────────────────
# 6b. Install record (D-019): what Bob installed + from which Bob commit,
#     so /bob UPGRADE can later diff. Needs Node; without it, UPGRADE
#     infers the same thing by comparing files.
# ──────────────────────────────────────────────────────────────────────
if [[ "${BOB_INIT_REFERENCE:-}" == "1" ]]; then
  exit 0   # throw-away reference copy for bob-upgrade.mjs — nothing below applies
fi
if [[ ! -f .bob/installed.json ]]; then
  if command -v node >/dev/null 2>&1; then
    node "$BOB_ROOT/scripts/bob-upgrade.mjs" --record-install --project "$PROJECT_DIR" \
      || echo "   ⚠ Could not write .bob/installed.json — /bob UPGRADE will compare files instead."
  else
    echo "   ⚠ Node is not installed, so .bob/installed.json was not written — /bob UPGRADE will compare files instead."
  fi
fi

# ──────────────────────────────────────────────────────────────────────
# 7. git init (only if not already a repo)
# ──────────────────────────────────────────────────────────────────────
if [[ ! -d .git ]]; then
  # Preflight: git needs user.name + user.email configured to commit.
  # On a freshly installed machine these are blank; fail clearly with
  # the exact two paste-ready commands instead of a cryptic git error.
  if ! git config --get user.email >/dev/null 2>&1 || ! git config --get user.name >/dev/null 2>&1; then
    echo ""
    echo "⚠ git is not configured yet (needs user.name and user.email)."
    echo "  Paste these two commands into Terminal — replace with your real name and email:"
    echo ""
    echo "    git config --global user.name \"Your Name\""
    echo "    git config --global user.email \"you@example.com\""
    echo ""
    echo "  Then re-run this script. (Project directory and files are already created; re-running is safe.)"
    exit 1
  fi
  echo "🔧 Initializing git repo..."
  git init -q
  git add .
  git commit -q -m "Bootstrap project with Bob the Builder scaffold"
  echo "✓ git initialized with first commit."
else
  echo "✓ Already a git repo — skipping init."
fi

# ──────────────────────────────────────────────────────────────────────
# 7b. Coherence pre-commit hook (Rule 23/24 — push, not pull)
# ──────────────────────────────────────────────────────────────────────
# Runs the mechanical coherence sweep on every commit, so living-doc + contract
# drift is caught automatically (the non-engineer never has to remember to run
# it). Hard-fails only on a decision-log contiguity gap / retired-term / contract
# drift. ⚠ Respects a global core.hooksPath — a per-repo .git/hooks/pre-commit is
# IGNORED when one is set (common: a global gitleaks hook). In that case we CHAIN
# into the global hook, guarded so it no-ops in every non-Bob repo.
# D-019: it BLOCKS only where .bob/installed.json says "commit_sweep": "block" (bob-init writes that
# for a new project; /bob UPGRADE switches an existing project once its documents pass); anywhere
# else it prints the problems and lets the commit through. D-020: the logic lives in ONE script,
# scripts/commit-sweep.sh (blocking mode judges the STAGED files, so another session's unstaged edits
# can't stop a commit); this block only finds it, and says so loudly when Bob is missing.
BOB_HOOK_GUARD='# Bob coherence sweep (Rule 23/24) — no-ops outside a Bob project'
GLOBAL_HOOKS="$(git config --get core.hooksPath || true)"
COHERENCE_BLOCK="$(cat <<EOF

$BOB_HOOK_GUARD
__BOB_CS="$BOB_ROOT/scripts/commit-sweep.sh"
[ -x "\$__BOB_CS" ] || __BOB_CS="\$HOME/.claude/skills/bob/../scripts/commit-sweep.sh"
if [ -f docs/build-manifest.md ]; then
  if [ -x "\$__BOB_CS" ]; then
    "\$__BOB_CS" || exit 1
  elif [ -f .bob/installed.json ] && grep -Eq '"commit_sweep"[[:space:]]*:[[:space:]]*"block"' .bob/installed.json; then
    echo "⚠⚠ Bob's document check did NOT run: Bob was not found on this computer (looked for ~/.claude/skills/bob)."
    echo "   This project is set to stop commits with document problems, so this commit went through UNCHECKED."
    echo "   Fix: install Bob, or re-link it in the Terminal app: ln -s <your Bob folder>/skill ~/.claude/skills/bob"
  fi
fi
EOF
)"
if [[ -n "$GLOBAL_HOOKS" ]]; then
  GLOBAL_HOOKS_EXPANDED="${GLOBAL_HOOKS/#\~/$HOME}"
  GLOBAL_PC="$GLOBAL_HOOKS_EXPANDED/pre-commit"
  if [[ -f "$GLOBAL_PC" ]] && grep -q "Bob coherence sweep" "$GLOBAL_PC" 2>/dev/null; then
    echo "✓ Coherence sweep already chained into the global hook ($GLOBAL_PC)."
  else
    echo "🪝 A global core.hooksPath is set ($GLOBAL_HOOKS) — per-repo hooks are ignored."
    echo "   ACTION: chain the coherence sweep into $GLOBAL_PC by appending this (it no-ops outside Bob projects):"
    echo "─────────────────────────────────────────────────────────────────"
    echo "$COHERENCE_BLOCK"
    echo "─────────────────────────────────────────────────────────────────"
    echo "   (Bob does not auto-edit your global/shared hook — paste it in once, before the final 'exit 0'.)"
  fi
elif [[ -d .git ]] && [[ ! -f .git/hooks/pre-commit ]]; then
  echo "🪝 Installing coherence pre-commit hook (Rule 24)..."
  printf '#!/usr/bin/env bash\n%s\n' "$COHERENCE_BLOCK" > .git/hooks/pre-commit
  chmod +x .git/hooks/pre-commit
  echo "✓ pre-commit hook installed (bypass with --no-verify)."
fi

# ──────────────────────────────────────────────────────────────────────
# Done
# ──────────────────────────────────────────────────────────────────────
echo ""
echo "✅ Project scaffolded: $PROJECT_DIR"
echo ""
echo "Next steps:"
echo "  1. cd \"$PROJECT_DIR\""
echo "  2. Open Claude Code in this folder"
echo "  3. Tell Claude:  \"We're using Bob the Builder. Read AGENTS.md and start MODE: NEW. The product I want to build: [your idea]\""
echo ""
echo "Claude will resume the protocol from here. AGENTS.md references Bob (CLAUDE.md imports it), so subsequent sessions auto-load it."
