# Bob the Builder — Build Protocol for Claude Code

## What This Is

A systematic framework for building, auditing, and evolving products with Claude Code. Optimized for a non-engineer product leader who is strong at conceptual scoping and relies on AI for implementation.

## How to Use

Say `/bob` (or "bob") in Claude Code; the skill (`skill/SKILL.md`) loads `build-protocol-core.md` first and asks one question, which mode. First-time users see the Journey Map (the full path from idea to launch) after choosing NEW. The modes:

- **NEW** — Build a new product from scratch
- **AUDIT** — Assess an existing product
- **EVOLVE** — Add features or make changes
- **UPGRADE** — Bring a project Bob set up earlier up to date with the current Bob (`scripts/bob-upgrade.mjs`, D-019)

**Narrator Mode is on by default.** Claude announces what's about to happen at every step, explains jargon inline, and summarizes progress after each completion. Claude narrates without announcing that the mode is on. Say "terse mode" anytime to switch to a quieter pace.

**Streamlined startup.** When the skill is invoked, Claude asks one question — *which mode (NEW / AUDIT / EVOLVE / UPGRADE)*. Everything else (first-time detection, project sensing, complexity classification, housekeeping flags) is silent or proposed in a single narration block. No "is this the first time?" / "narrator on or terse?" / "does this map look right?" gates.

For daily use, load `build-protocol-core.md` (compact reference). Load `build-protocol.md` (full reference), `modes/` or `reference/` when you need the full steps, the glossary, profiles or architecture patterns.

## File Structure

```
VERSION                     ← Bob's version, one line (D-032)
skill/SKILL.md              ← The skill's entry: what /bob loads first ("front door" now means the one tab the owner talks to, Rule 35)
agents/bob-helper.md        ← The helper Bob gives each independent card (Rule 34); only a pointer to the one helper-rules file, orchestrate/ao/rules/worker-rules.md
build-protocol-core.md      ← Loaded into every session: modes, steps, gates, and a one-line index of the rules
rules.md                    ← Every numbered rule, filed by when it is needed
build-protocol.md           ← Full reference: foundation, the NEW mode, the project checklist, session start, protocol evolution; points to the files below
modes/                      ← The AUDIT, EVOLVE and UPGRADE steps in full (audit.md, evolve.md, upgrade.md)
reference/                  ← Glossary, project profiles, architecture patterns, integration playbooks, anti-patterns, invariants, what Bob covers
audit-lenses/               ← The audit lens library: one file per lens, the list in README.md, panel choice in _selection-rubric.md
templates/                  ← Templates a project copies (phase report, behavioral core, etc.); blueprint-roadmap/ is the Blueprint
scripts/                    ← Bob's checks and tools (scripts/blueprint/ for the Blueprint, scripts/hooks/ for guard hooks, scripts/probes/ for the default watch's probes)
gap-fillers.yaml            ← One row per Bob capability: what it is for, and how we would notice the AI tools now do it unasked (the default watch, D-071)
skills/                     ← Portable skill modules; exports.json defines public files and EXPORTS.md defines packaging
orchestrate/                ← ORCHESTRATE, the part of Bob that coordinates the AI's work for the owner (Rules 34 and 35); README.md says what it is and where each part lives
orchestrate/front-door.md   ← How the front door operates: the steps, commands and formats; part of Rules 34 and 35 (D-069)
decision-log.md, CHANGELOG.md, audit-log.md, evolutions/, retros/, lens-retros/, fixtures/  ← History: why things are the way they are
README.md, SECURITY.md, CONTRIBUTING.md, LICENSE, third_party/, assets/                   ← The public face
CLAUDE.md (imports this file), .github/workflows/scripts-ci.yml                           ← Instructions for Claude; the checks that run on every change
```

## Who changes what (parallel sessions)

When two or more sessions work on Bob at once, each area has one writer. A change another area needs goes to that area's owner, not into its files. `scripts/one-home-check.mjs` skips text whose owner has not fixed it yet; its `SKIP` list says which.

| Area | Owner | Shared files both touch (pull first, keep edits small) |
|---|---|---|
| `orchestrate/` (including `orchestrate/front-door.md`), `templates/blueprint-roadmap/`, `scripts/blueprint/`, and the text of Rules 34 and 35 in `rules.md` | ORCHESTRATE lead (the earlier engine's folder lanes are in `orchestrate/LANES.md`) | — |
| Everything else, including the NEW mode and startup text (core "MODES" and "MODE: NEW", `build-protocol.md` Part II, the startup steps in `skill/SKILL.md`, `scripts/bob-init.sh`, `spec-audit.py`, `doc-pointers-check.mjs`; moved from the ORCHESTRATE lead on 2026-11-03, D-037) | Bob upkeep | `VERSION` (one bump per change set; the ORCHESTRATE lanes bump once per milestone), `CHANGELOG.md`, `decision-log.md`, `.github/workflows/scripts-ci.yml` |

## Standalone modules
<!-- fact-twice: ok Bob's portable skill modules (skills/), not the product's module list -->

[skills/EXPORTS.md](skills/EXPORTS.md) owns the portable module contract, update flow and verification commands.
[evolutions/009-standalone-skills/plan.md](evolutions/009-standalone-skills/plan.md) records this evolution; `audit-ledger.json` records the fresh review; artifacts are generated into .audit/ and are never source.

## Key Rules

Bob's rules live in `rules.md` (D-028), filed by when each is needed; `build-protocol-core.md` has a one-line index. This file does not repeat them. Rules 25 (Green ≠ Correct) and 33 (Bob dogfoods Bob) matter most when changing Bob itself.

## Success metrics

Bob's success metrics, and how far each is measured today, are the objectives in [`docs/blueprint/decided.yaml`](docs/blueprint/decided.yaml), shown on [`docs/blueprint/BLUEPRINT.md`](docs/blueprint/BLUEPRINT.md).

## Where Bob stands

[`docs/blueprint/BLUEPRINT.md`](docs/blueprint/BLUEPRINT.md) is the one place for Bob's status and roadmap, built from the fact files beside it (Rule 33).

## Current Version

**Bob's version is the one line in `VERSION`**; `bob-upgrade.mjs`, `scripts/bob-update-check.sh` and CI read it there. Don't restate it elsewhere. What changed is in `CHANGELOG.md`; why is in `decision-log.md`.

## Release notes

In `CHANGELOG.md`, the one changelog for Bob (D-027; not loaded into sessions).
