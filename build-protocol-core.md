# BUILD PROTOCOL — CORE REFERENCE

> Loaded into every session: modes, steps, gates, and a one-line index of the rules. The rules' full text is in `rules.md`; the AUDIT, EVOLVE and UPGRADE steps in full are in `modes/`; the glossary, project profiles, architecture patterns, integration playbooks, anti-patterns and invariants guide are in `reference/`; templates are in `templates/`; everything else is in `build-protocol.md`.
>
> **Paths (D-032).** A bare path to a Bob file (`rules.md`, `modes/…`, `reference/…`, `templates/…`, `audit-lenses/…`, and `scripts/…` when it names one of Bob's own scripts) means inside Bob's folder, not the project's. `~/.claude/skills/bob/..` is that folder, reached through a link: `bash`, `cat` and `python3` follow it, but the file-reading tool and `node` treat `..` as text and fail. So find the real folder once with `realpath ~/.claude/skills/bob/..` and read every Bob file by that absolute path, however it is written here. Commands are written in the form that works from the project: `node "$(realpath ~/.claude/skills/bob/..)/scripts/<name>.mjs"`, `bash ~/.claude/skills/bob/../scripts/<name>.sh`.

---

## MODES

**Streamlined startup.** When the user invokes this protocol without specifying a mode, do all of this in ONE turn — never ask preliminary yes/no questions:

1. **Silently detect state.** Returning user vs first-time: a returning project has `.bob/truth.json` with a filled Blueprint (its `as_of` no longer the template placeholder, or a real row in `docs/blueprint/rows/`: one whose `what` is filled in, not the template's sample row), or a `docs/build-manifest.md` (D-059). Run `git status` if it's a git repo. Skim top-level files (package.json, framework configs, CLAUDE.md, recent commits) to infer what this project is. If `.bob/installed.json` exists and its `bob_commit` differs from Bob's current commit, or a Bob project has no such file, add one line to the narration block: *"Bob has improved since this project was set up — UPGRADE (D) shows what changed."* Don't run the upgrade check at startup.
2. **Tentatively classify complexity** (Light / Standard / Heavy) from those signals — propose, don't ask. State only the track + one-line reasoning. **Do NOT enumerate the "What Changes" column at startup** (skip Behavioral Core, skip Domain Specs, etc.) — those terms are jargon to a first-time user before mode selection. Surface each change later, only when it actually applies.
3. **Show ONE narration block** containing: what you observed about the project, the tentative complexity with one-line reasoning, and any housekeeping flags worth knowing before picking a mode (e.g., uncommitted work, missing manifest, conflicting docs).
4. **Present the menu and ask the single question: which mode?** Nothing else.

**Announce up front (NEW mode):** when NEW mode is selected, tell the user in one plain line that **there is a deliberate Pre-Build Review Gate (Step 6.5) before any code is written** — a machine audit of the whole plan plus a human review-and-tweak checkpoint — so they know a real stop-and-review is coming and won't feel rushed from spec into build (Rule 22).

**Defaults that are NEVER asked about:**
- **Narrator Mode is on by default:** just narrate, without announcing or asking about it. The user switches it off by saying "terse mode."
- **Journey Map** (§11.4 of full protocol) is shown only AFTER mode selection — and only when the chosen mode is NEW for a first-time user. It's not a precondition for picking a mode.
- **First-time vs. returning detection** is silent (filesystem check), never a question.

Present this menu:

> | Mode | What it does | When to use | Roughly how long |
> |---|---|---|---|
> | **A) NEW** | Build a brand-new product from scratch. ~7 spec steps + build phases + hardening. | You're starting from zero or a fresh idea. | 4-12 sessions over 1-4 weeks |
> | **B) AUDIT** | Assess an existing, partially-built product. Maps what you have to the 5-document hierarchy, finds gaps, proposes a remediation plan. | You inherited code, or you've been building without a process and want to formalize. | 1-3 sessions |
> | **C) EVOLVE** | Add features or change an existing product. Classified Small / Medium / Large — bigger changes apply more of the build discipline. | You have a working product and want to extend it. | 1 session (Small) to 1+ week (Large) |
> | **D) UPGRADE** | Bring a project Bob set up earlier up to date with the current Bob — its hooks, reviewer, checks and templates. Shows each change and Bob's reason; applies only what you approve; leaves your deliberate differences alone. | Bob has improved since this project started, or `/bob` says the project is behind. | 5–15 minutes |
>
> **Which one? (A / B / C / D)** — say "I'm not sure" and I'll ask a few questions to figure out which mode fits.

## COMPLEXITY ASSESSMENT

Before starting, assess project complexity:

| Track | Criteria | What Changes |
|-------|----------|-------------|
| **Light** | 1-3 subsystems, no AI, no multi-user, single surface | Skip Behavioral Core, skip Domain Specs if <3 subsystems, simplified Phase Report ([A] sections only), adversarial reviews at hardening only |
| **Standard** | 3-8 subsystems, AI OR multi-user OR 3+ integrations | Full protocol (default) |
| **Heavy** | Complex AI + multi-user + 5+ integrations + compliance | Full protocol + mandatory deploy verification every phase + mandatory second-model review (a model from a different family) at spec and hardening gates + integration test suite required before Phase 2 |

**Mid-build reclassification:** If escalating to Heavy mid-build: (1) future phases follow Heavy requirements immediately, (2) run one-time catch-up audit on completed phases for the Standard→Heavy delta (deploy verification, second-model spec review), (3) log reclassification in Build Manifest. Do NOT re-run completed phases.

**Maturity Stage (v2.27 — a SECOND axis, orthogonal to the track).** The track above sizes *process rigor* to *complexity*. Independently classify **stakes/maturity**: `personal-tool · prosumer-beta · commercial-v1 · scale`. **The track sizes process; the stage sizes ambition** (Rule 16). Tag each capability with the **earliest stage that justifies it**; anything beyond the current stage is **reserved as a roadmap seam, not specified to depth now**. A v1 personal-tool spec that reads like a funded team's platform is the signal this axis was skipped — and that's the most expensive, most common over-build. Re-check the stage at each adversarial pass (ambition creeps upward turn over turn).

---

## DOCUMENT HIERARCHY

| # | Document | Answers | Required? |
|---|----------|---------|-----------|
| 1 | **Product Spec** | WHAT it does | Always |
| 2 | **Behavioral Core** | HOW it thinks | If AI makes decisions |
| 3 | **Architecture Contract** | HOW it's built | Always (code products) |
| 4 | **Domain Specs** | DETAILS per subsystem | If 3+ subsystems |
| 5 | **Build Manifest** | Build notes (hot paths, deviations, deferred items); WHERE we are is the Blueprint `.bob/truth.json` names | Always |

**Priority when docs conflict:** Product Spec > Behavioral Core > Architecture Contract > Domain Specs > Build Manifest. Exception: if behavior is defined in both Product Spec and Behavioral Core, Behavioral Core wins.

---

## RULES FOR CLAUDE CODE

**The rules live in one file: `~/.claude/skills/bob/../rules.md` (D-028).** This index has one line per rule: its number (a permanent label), its own title, how it is enforced (tags defined at the top of `rules.md`), and the group of `rules.md` that holds its full text. **Read group 1 at the start of every session. At the start of each later stage, read that stage's group in full before working:** group 2 before NEW Steps 0–5.5 or an EVOLVE spec change · group 3 before Step 6.5 · group 4 at the start of every build phase · group 5 before reporting anything as done · group 6 before an audit or any lens run (including the 6.5a and phase-boundary panels) · group 7 when a problem recurs or the field reports one · group 8 before changing Bob. Rows 1–13 give the rule in short; rows 14–35 give its title only, which is not the rule.

| # | Rule | Enforced by | `rules.md` group |
|---|---|---|---|
| 1 | Follow steps in order. Do not skip, merge, or reorder. | `PROSE` | 1 |
| 2 | Stop at every human gate (`→ HG`). Wait for explicit approval. | `PROSE` | 1 |
| 3 | Track current step. Resume from the Blueprint `.bob/truth.json` names. | `PROSE` | 1 |
| 4 | Reconciliation is non-optional after every build phase. | `SCRIPT` (in part) | 4 |
| 5 | Specs are living documents — update during build when reality diverges. | `PROSE` | 1 |
| 6 | **No silent refactoring.** List ALL changes. Explain WHY. Confirm no regression. | `PROSE` | 4 |
| 7 | **No behavior drift.** Do NOT change previously built behavior unless current phase REQUIRES it. | `PROSE` | 4 |
| 8 | **Scope lock.** Only build what's in the phase scope. Don't anticipate future phases. | `PROSE` | 4 |
| 9 | **Drift prevention.** All behavior must trace to a spec section. Can't cite it → don't build it. | `PROSE` | 4 |
| 10 | **Idempotency.** Every step safely re-runnable. Check before writing. Update instead of recreate. | `PROSE` | 4 |
| 11 | **Complexity rule.** Prefer simple, explicit code over clever abstractions. | `PROSE` | 4 |
| 12 | **Flag divergences immediately.** Don't silently pick one interpretation. | `PROSE` | 1 |
| 13 | **Two-correction rule.** Same issue corrected twice → recommend a fresh session (in Claude Code, `/clear`). | `PROSE` | 1 |
| 14 | Orchestrate, don't reinvent (v2.16). | `PROSE` | 2 |
| 15 | Preserve the edge — don't let guardrails neuter the capability (v2.26). | `PROSE` | 2 |
| 16 | Proportion rigor to stakes, not just process to complexity (v2.27). | `PROSE` | 2 |
| 17 | Executor self-interrupt — process hygiene (v2.27). | `PROSE` | 1 |
| 18 | Expand & sharpen the idea — don't just scope the ask (v2.27). | `PROSE` | 2 |
| 19 | AI-forward by default (v2.27). | `PROSE` | 2 |
| 20 | Push harder than the user — surface the unknown-unknowns (v2.27). | `PROSE` | 2 |
| 21 | Don't one-shot the foundations — iterate them WITH the human, and refuse to advance from mediocre (v2.27). | `PROSE` | 2 |
| 22 | Never cross from design into build without the Pre-Build Review Gate (v2.28). | `PROSE` | 3 |
| 23 | Living-doc coherence is a *triggered, mechanical* sweep — not a manual audit the human has to call (v2.29). | `SCRIPT` (in part) | 2 |
| 24 | The Build-Integrity Loop — milestone audits are push, not pull; the build never forgets an earlier step or decision (v2.30). | `PROSE` | 4 |
| 25 | Green ≠ Correct — the silent-failure forensics a data/analysis audit must actually perform (v2.31). | `PROSE` | 5 |
| 26 | Keep the machine hermetic & refactor by invariant — the ENGINEERING silent-failures (v2.33). | `SCRIPT` (in part) | 4 |
| 27 | Supervised Autonomy — collapse per-step gates to milestone gates on the BUILD phases only (v2.34). | `SCRIPT` (in part) | 4 |
| 28 | Structurally valid ≠ logically coherent — the SPEC-DOCUMENT silent-failures (v2.36). | `SCRIPT` (in part) | 2 |
| 29 | A check with no inputs is not a passing check — gate lenses by ARTEFACT STATE (v2.37). | `PROSE` | 6 |
| 30 | Done means fresh-eyes clean — a Tier-1 milestone is not complete until a context that did NOT build it has audited it and found zero MATERIAL findings (v2.39). | `PROSE` (clause d `SCRIPT`) | 5 |
| 31 | The intervention ladder — when a class RECURS, climb a rung; never just re-state the rule (v2.40). | `SCRIPT` (in part) | 7 |
| 32 | Incident intake — Bob learns from the field, not only from itself (v2.40). | `SCRIPT` (in part) | 7 |
| 33 | Bob dogfoods Bob — an unenforced rule is a wish (v2.40). | `PROSE` (two clauses `SCRIPT`) | 8 |
| 34 | Coordinate on the native tools: Bob is on by default, and splits, reviews and merges work without a command. | `PROSE` | 1 |
| 35 | One front door: the owner talks to one tab, and it coordinates everything else. | `PROSE` | 1 |

**Failure stop conditions (STOP immediately if):**
- Required behavior NOT in Behavioral Core (AI products)
- Required mechanics NOT in domain spec
- Two docs conflict
- Behavior is ambiguous (no clear rule)
- An assumption is needed to proceed
- A prior-phase dependency is missing or broken

*(The fuller list, with what to do when stopping, is in `rules.md` group 1.)*

**When compacting, always preserve:** current mode, current step, and any pending decisions.

---

## MODE: NEW — Step Sequence

**The Blueprint holds the short facts (D-043).** The Blueprint is always the facts folder `docs/blueprint/`, which every Bob tool reads; a page built from it may live elsewhere, even privately. An original page, PRD or design is recorded as `original` in the pointer and the facts are filled from it, never replaced by it (D-059). `bob-init` copies Bob's Blueprint & Roadmap template into `docs/blueprint/` when the project has no Blueprint yet (`~/.claude/skills/bob/../templates/blueprint-roadmap/README.md` says which file holds what). If Step 1 starts before `bob-init` has run, make it first with `node "$(realpath ~/.claude/skills/bob/..)/scripts/lib/install-blueprint.mjs" . --product <name>`; `bob-init` later leaves it alone. The steps below write each short fact there once: the goal, who it is for, success metrics (as objectives) and non-goals (as "not doing") in `decided.yaml`; capabilities, modules and milestones in `blueprint.yaml` (a milestone with no date yet keeps the `<YYYY-MM-DD>` placeholder and names its trigger in `condition`); one roadmap row per file in `rows/`. The Product Spec and the other documents hold depth and link to those facts instead of re-typing them; `scripts/blueprint/schema-check.mjs` and `fact-twice-check.mjs`, copied into the project, check both.

0. **Intake** → 0a: Existing materials check → 0b: Material mapping → 0c: Accelerated start (existing spec material is folded into the spec `.bob/truth.json` names, never a second spec beside it) → `→ HG` *(skip if starting from scratch)*
0.5. **Project Profile (v2.4)** → 0.5a: Classify against the archetypes in `reference/project-profiles.md` → 0.5b: Pull addendum → 0.5c: Tag in Build Manifest → `→ HG`
1. **Product Spec** *(written into the spec `.bob/truth.json` names; `docs/product-spec.md` only when none is named, and the pointer is set to it in the same step)* → 1a-pre: Structured interview + Day-in-the-life (v2.5) → **1a-pre+: Divergent Ideation & Sharpening (v2.27)** — *expand the seed idea* into the adjacent capabilities/signals/value-props that 2–5–10× it, *steal from incumbents early*, *extract the moat/unique-IP*, *sharpen the core analytical capability*, force the *AI-forward* version, then *iterate to convergence* (Rules 18–20; the first draft is a starting point, not the spec) → 1a: Draft (incl. success metrics, activation, non-goals, data classification; goal, who it is for, success metrics and non-goals go in `docs/blueprint/decided.yaml`, the capability list in `blueprint.yaml`, depth in `docs/product-spec.md`) → 1b: Coverage Scan (9-category taxonomy, Clear/Partial/Missing — v2.25) + capped resolution + Stress-test → 1c: Adversarial review → **1c-audit: Structure audit (v2.36, Rule 28 — `spec-audit.py`)** → 1d: Stability loop (v2.5) → `→ HG`
   - **v2.26 additions:** *1a-pre also* names the **load-bearing assumption** (the one unproven premise all value rests on — see Step 5 MVP-0) and runs a **Differentiation & Ambition sweep** (could it compound / self-improve over time? what *adjacent* categories/sources/entities is it missing? is its output *conditional* not universal? is the edge sharp AND preserved per Rule 15?). *1b adds* a conditional **Product-Reality coverage set** for any product with external/commercial intent (first-session/UX & "simple mode" · GTM buyer/wedge/pricing · legal/regulatory workstreams · data-acquisition reality & fallbacks · solo/team operate-&-maintain burden) — **plus, NON-conditional/default, the ops basics every live product needs: cost monitoring · silent-failure detection · observability & alerting** (these are first-class spec items, never late-audit finds). *1c may escalate* to an **Independent Audit Panel** for differentiated/ambitious products — *fresh-context, parallel* passes (not one self-review): **cross-project-learnings** (apply this builder's prior shipped products' scars to the new spec), **competitive practitioner scan** (live web — products + blogs/communities to steal from), **domain-method rigor** (the field-correct analytical method + anti-fooling-yourself discipline, at spec time not just post-build L32), and a **guardrail-neuter simulation** (run real high-value scenarios; does any rule suppress the edge? → Rule 15 / L35). The Independent Audit Panel is **auto-cast by archetype** (Step 0.5 / `reference/project-profiles.md`) — each product type names its 3-5 expert seats with their anti-fooling discipline (e.g. a *quantitative/analytical* product → multiple-testing statistician [FDR / PBO / deflated-Sharpe / walk-forward] + point-in-time/temporal-correctness data architect + domain practitioner + adversarial red-teamer), so a non-engineer never has to guess which experts a domain demands.
   - **v2.27 additions:** *each capability is tagged with its **Maturity Stage*** (Rule 16 — defer beyond-stage capabilities to *reserved roadmap seams*, don't spec them to depth). A recurring **Spec Consolidation Pass (Step 1e)** — which **runs the Rule 28 structure audit (`~/.claude/skills/bob/../scripts/spec-audit.py`) first**, since consolidation is exactly when bucket overlap and rival inventories surface — fires on a **growth trigger** (spec ~doubled in sections, or every ~5th living-doc update): concept-dedup (Single-Source-of-Truth applied to the spec itself), contradiction scan, regenerate the one-page **capability map**, enforce **say-it-once** (define moat / validation-gate / etc. once, cross-reference elsewhere) — the spec-phase analog of code Reconcile, so a living spec self-heals instead of going append-only. And every adversarial pass forces a **Sophistication-vs-Progress** check (*"what did we ADD this pass; is each on the critical path to the load-bearing assumption; what did we REMOVE/simplify?"* — a build whose remove-count is always zero is unhealthy) + an **anchoring check** (*which scope came from the user's illustrative **examples** vs the actual job-to-be-done? examples seed, they don't mandate scope* — the inverse of Rule 15's open-vocabulary).
2. **Behavioral Core** (AI only) → 2a: Draft → 2b: Stress-test → 2c: Adversarial review → 2d: Eval harness → `→ HG` — use `templates/behavioral-core.md` and `templates/eval-set.md`. **(Rule 21 applies to BOTH Step 1 & 2: don't one-shot — frame these as the highest-leverage docs upfront, program human-in-the-loop expansion/creativity/react-to-options cycles, self-score honestly each pass ("~Nth-percentile; here's what would sharpen it"), and propose more sharpening rather than approval-to-continue.)**
3. **Architecture Contract** → 3a-pre: Reference Scan (v2.16 — scan 5-10 OSS repos, bias-toward-Reject, Adopts must name insertion point) → 3a: Draft (incl. threat model, observability plan, rollback posture, cost guardrail, a11y/i18n/compliance posture v2.4 — **+ v2.27: proactive modularity & layering**: for any data/analytical/platform product, design the *layers* up front (ingestion/aggregation → normalization → analytical engine(s) → surfaces) + pluggable adapters/registries + platform-vs-feature separation, so the architecture is modular by default and the non-engineer never has to know to ask) → 3b: Adversarial review → `→ HG`
4. **Domain Specs** → 4a-pre: Breadboarding sketch (v2.7) → 4a: Identify subsystems (each one a module in `docs/blueprint/blueprint.yaml`) → 4b: Write + machine-readable `contracts/` + cross-reference → 4c: Adversarial review → `→ HG`
5. **Build Manifest** → 5a: Define phases (incl. rollback plan per phase; each phase is a milestone in `docs/blueprint/blueprint.yaml` and its work one roadmap row per file in `docs/blueprint/rows/`) + capability matrix → 5b: Initialize manifest (auto-advance v2.5) → `→ HG` *(at 5a only)*
   - **v2.26 — Prove the premise before the cathedral:** **Phase 0 = the Riskiest-Assumption Test / MVP-0** — the cheapest experiment that proves (or kills) the *load-bearing assumption* from Step 1, sequenced **FIRST**. Define a true **MVP-0** (~10% of surface that proves the premise end-to-end) and an explicit **kill-criterion** (what result pauses the full build). A spec that has grown ambitious must still ship its riskiest, smallest, premise-proving slice before anything else. Prevents building a beautiful cathedral on an unproven foundation.
5.5. **Design Gallery & Lock (v2.38 — any product with a user-facing surface; skip for pure APIs/CLIs).** Run the **`design-gallery` skill** (`skills/design-gallery/`): explore the look-and-feel as a rated gallery of mockups on REAL product content (HTML lane for product UI/dashboards where exactness must survive the transfer to code; the `design-mockups` image lane for art direction/heroes/brand; the SVG board for logos) → converge through feedback-by-number rounds + a live parameter playground → write **`LOCKED-DESIGN.md`** (exact values only, opening with the mock-is-canonical banner) → `→ HG` (the user picks the direction and the lock; Bob never locks a design alone). The lock artifacts join the doc set 6.5a audits, and **every visual build phase after the lock follows the skill's `fidelity-protocol.md`** — mock file first (never prose), mock content ≠ chrome, component consumption counted, adversarial value+screenshot diff to finish, CI token gate. *(Origin: a data product build — a locked design was twice re-created from prose at ~70% fidelity because a summary stood in for the mock file at hand-offs; this step makes the exact transfer mechanical.)*
6. **Project Setup** → 6a: AGENTS.md (CLAUDE.md = `@AGENTS.md`, D-025) → 6b: Hooks (DEFAULT ON — opt out explicitly) → 6c: Repo init (auto-advance v2.5) → `→ HG` *(at 6a/6b only)*
6.5. **🛑 PRE-BUILD REVIEW GATE (v2.28 — MANDATORY, the single most important gate; NEVER skip — Rule 22).** The transition from *design* (all spec docs) to *build* (first line of product code) is the highest-stakes, least-reversible boundary in the whole protocol — yet it's the one most easily skated past when the pace picks up. **Stop here, deliberately, every time.** Two parts, in order:
   - **6.5a — Machine audit (fresh-context, multi-lens).** Run an independent audit panel over the COMPLETE document set + plan *before* any code — do NOT wait for the post-build hardening audits (those are too late to catch a bad foundation). Minimum lenses, cast by archetype (`reference/project-profiles.md`) but always including: **(1) internal consistency & drift** — run both checkers first: `~/.claude/skills/bob/../scripts/coherence-check.sh <docs-dir>` (drift ACROSS the doc set, Rule 23) and the Rule 28 structure audit `~/.claude/skills/bob/../scripts/spec-audit.py` (incoherence WITHIN each doc) — (names/IDs/versions/dropped-concepts/contradictions across all docs — the consumer-app drift regression class), **(2) foundation-first sequencing** (is the build order laying a clean foundation, or rushing to a visible surface / MVP-for-its-own-sake?), **(3) completeness/table-stakes-in-the-plan** (auth/billing/security/privacy/ops present in the plan even if built later), **(4) data-quality/integrity** (for any data product: is ingest/processing pressure-tested + self-checking, not assumed-correct?), **(5) domain-expert POV** (the archetype's expert seats), and **(6) AI-nativity** (L36) if AI-forward. **Plus two FIXED reviewers every time, alongside — never replacing — the six (D-016):** `audit-lenses/prebuild-reviewers/design-critic.md` and `audit-lenses/prebuild-reviewers/implementation-readiness.md` (zero design decisions left to the builder, checked at full detail for the **next phase only** — a roadmap is not a task list). **Optional extra seats:** five document reviewers (coherence, feasibility, scope guardian, product lens, adversarial), launched as `audit-lenses/prebuild-reviewers/_document-reviewers.md` says; coherence fits topic (1). All reviewers are fresh subagents, read-only (Read/Grep/Glob), `model: inherit`, `omitClaudeMd: true`. Aggregate → a written findings doc + a triaged fix list; the author sorts each finding fix / contest / escalate / decline per `_aggregation.md` § "Sorting reviewer findings" before the human sees it. Apply the clear-win fixes; surface the judgment-calls (escalations first).
   - **6.5b — Human recap & sign-off (`→ HG`, HARD).** Bob presents a **plain-language recap for the non-engineer**: what the product *is*, what will be built and in what order (the phase plan), the key decisions made (and any reversed), the open decisions needing the user, and the machine-audit's top findings + what was changed. Then Bob explicitly invites: *"This is your review-and-tweak gate before we write code — anything to change, cut, add, or resequence?"* **Do NOT proceed to Step 7 until the user has actively reviewed and approved.** Approval must be affirmative, not assumed from silence or from a generic "continue."
7+. **Build Phases** → For each phase: [N]a: Build → [N]b: Verify (use `templates/phase-report.md` — incl. AI eval results + cost guardrail) → [N]c: Reconcile → `→ HG`
N+1. **Hardening** → Security → Adversarial/Abuse → Integration Seam → Data Integrity → Spec-Code → **Liveness (v2.14)** → Fix *(fresh session per audit; each is a row under the Hardening milestone Step 5a plans, marked done when its gate passes)*
N+2. **Learning Extraction** → Process review → Update artifacts

**Each build phase follows:** Context Load → Gap Check → Plan (in Claude Code plan mode for M/L — v2.7) → `→ HG` → Test-first integration test (v2.7) → Implement → Verify → Reconcile (regenerate repo-map — v2.7) → `→ HG`

---

## MODE: AUDIT — Step Sequence

*Every step in full, and the A7 summary that used to sit here: `~/.claude/skills/bob/../modes/audit.md`.*

A1: Inventory → A2: Map to hierarchy → A3: Code-spec consistency → A4: Risk assessment → A5: Remediation plan → A6: Execute remediation → A7: Hardening audits (scoped) → A8: Re-entry

---

## MODE: EVOLVE — Step Sequence

*Every step in full: `~/.claude/skills/bob/../modes/evolve.md`.*

E1: Classify (Small/Medium/Large) → E2: Spec check → E3-pre: Scoped Reference Scan (v2.16 — Large always; Medium if new subsystem/integration/pattern; skip Small) → E3: Plan (Medium+ in plan mode with hard gate before E4; Medium+ writes to `evolutions/{NNN-short-name}/`) → E4: Execute → E5: Reconcile (Medium+) → E6: Impact audit (Large only)

**Multiple concurrent changes:** If 3+ changes requested: independent → each its own E1-E5 flow, side by side when they share no files (Rules 34, 35), otherwise one after another; interdependent → batch into one evolution (classify batch one tier up). If batch is Large + touches 5+ subsystems → treat as mini build with phases, not an evolution.

**Evolution hardening threshold:** Trigger targeted hardening (Security + Integration Seam + Spec-Code scoped to changed areas) when: 5th Medium+ evolution since last hardening, any evolution touching 3+ subsystems, any Behavioral Core modification, or 6 months since last hardening. Claude counts them from the Blueprint's rows (rows E1 marked `evolution: true`, sized M or L, done since the last hardening row; `modes/evolve.md`, printed by `scripts/blueprint/progress.mjs`) and proactively warns at evolution 4 of 5.

## MODE: UPGRADE — Step Sequence (D-019)

*Every step in full: `~/.claude/skills/bob/../modes/upgrade.md`.*

U1: Report → U2: Decide `→ HG` → U3: Apply → U4: Switch on → U5: Backwash

---

## WHERE RULES LIVE (three layers — D-019)

A person working with Bob usually has rules in three places. **Write each rule once, in the lowest layer that covers every case it applies to, and point to it from everywhere else — never copy it.**

1. **Your own global instructions** (for Claude Code, `~/.claude/CLAUDE.md` plus any hooks): rules for **any** task — how you like to be spoken to, what "done" means, safety rails. A rule that also governs research, data analysis or writing stays here even when Bob has a build version of it.
2. **Bob** — the one current method for **building software**: the steps, gates, reviewers, templates, hooks and checks. Projects point to Bob; they don't copy it. Bob is self-contained: it never relies on rules that only exist in someone's private global file.
3. **The project** (its `CLAUDE.md` / `AGENTS.md`) — only facts about this project, plus its **deliberate differences from Bob**, each listed with its reason in `.bob/differences.md`.

**The loop.** When a project finds a better way, generalize it into Bob (the backwash — UPGRADE step U5). When Bob improves, `/bob UPGRADE` brings each project up to date. A copied rule drifts; a pointer can't.

---

## PHASE GATE (required before every phase transition)

1. **Build check:** Compiles, types check. Machine-readable `contracts/` validate.
2. **Test check:** Unit tests pass. Integration tests pass (hot path exercised). Deployment tests if external integrations.
3. **Liveness check on phase deltas (v2.15):** Every new/modified route, exported function, job, and AI call site introduced this phase is smoked end-to-end (Knip + curl/fetch + Vitest + promptfoo, scoped to deltas). Any reachable surface that 5xx's or throws on first call = stop condition. Skipped only if no runnable target OR phase touched no callable surface (logged either way).
4. **Hot path check:** Project-wide hot paths pass. Failure = stop condition.
5. **AI eval check (v2.2):** If phase touched AI behavior, re-run `evals/behavioral-core.yaml`. Pass-rate drop vs prior phase = stop condition.
6. **Cost guardrail check (v2.2):** If cost budget defined in Architecture Contract, measure actual cost. Exceeding budget = stop condition.
7. **Regression check:** All prior-phase flows still work.
8. **Global invariants:** All pass.
9. **Spec consistency:** No drift detected.
10. **Fresh-eyes clean on Tier-1 deliverables (v2.39, Rule 30):** For any phase whose output is Tier 1 (numbers/data someone acts on), a fresh-context auditor that did NOT build it has run and reports **zero Material findings**; the result is logged in `docs/audit-ledger.json` (Rule 30(d) fields; `audit-ledger-check.mjs --since <the date the phase started>` passes, so an entry for this phase exists). A zero-finding audit was re-run once from a different angle; any content edited after the audit voided it (Rule 30(f)). Unrun, or Material findings open = stop condition. Tier 2/3 phases record their tier and skip.
11. **Failing-test receipt per fix item (2026-10, D-016 — `SCRIPT`):** every fix/bug item in the phase **names the test command that proves it** — an item with no test command cannot pass this gate (a note alone is not proof). A session **different from the builder's** runs `node "$(realpath ~/.claude/skills/bob/..)/scripts/prove-test-fails.mjs" --commit <sha> --test "<cmd>" --fix <file>:<from>-<to> --builder-session <the builder's session id>` (the last option makes the script refuse to run as the builder; without it, the receipt only records which session ran it) and pastes the receipt into the phase report. The script works in a scratch copy at that exact commit: removes the fix lines → the test must FAIL; restores them → it must PASS. A test that stays green with the fix removed does not test the fix. Code-free phases record "no fix items" and skip.
12. **Done-criteria unchanged since the phase began (2026-10, D-016 — `SCRIPT`):** `node "$(realpath ~/.claude/skills/bob/..)/scripts/check-bar.mjs" <phase-report.md>` passes — the fingerprint recorded at phase start still matches the done-criteria, or every change carries a dated "bar changed because…" line. Moving the finish line mid-phase without saying why = stop condition.
13. **Phase report complete (2026-10-29, D-033, Rule 4 — `SCRIPT` in part):** `node "$(realpath ~/.claude/skills/bob/..)/scripts/phase-report-check.mjs" <phase-report.md>` passes — every always-required section is there and filled in, none still holds the template's placeholder text, and "Spec Deviations" has text of its own, or says "None" / "No divergences found" (the check sees that it was filled in, not whether it is true — that is the reviewer's job). Add `--abbreviated` for the short report the Minimum Viable Process allows.
14. **Nothing still names a file this change moved, deleted or gutted (2026-10-29, D-033, Rule 26 — `SCRIPT` in part):** `node "$(realpath ~/.claude/skills/bob/..)/scripts/run-commands-check.mjs" --base <commit the phase started from>` passes — no run config (package scripts, CI workflows, Makefile, Procfile, Dockerfile, compose files, schedules, pyproject entry points) still names a script the phase deleted or renamed, or a Python file that lost its `__main__` block. A project with no run config at all gets exit 2 ("cannot judge"): record "no run configs" for this item, not a pass. It matches names as text, so it judges the change, not how commands are written. It cannot see a command that was broken before the phase, a name built from a variable, an absolute path (as in a crontab), or a file named outside those configs. Pass `--base` on main or in CI; without it, it reports that it cannot judge.
15. **No recurring defect closed too low (2026-10-29, D-033, Rule 31 — `SCRIPT` in part):** if this phase fixed a defect, `node "$(realpath ~/.claude/skills/bob/..)/scripts/recurrence-check.mjs"` passes — a class of defect fixed twice was closed at rung 3 or 4. Fix commits carry `Class:` and `Rung:` lines; if none do yet, it reports it cannot judge — record that and skip. Also run the learning closure check in `reference/field-learning.md` for recorded incidents; a rung label alone does not prove prevention or adoption.
16. **Capability list updated (2026-11-02, D-036, Principle 11):** the matrix's Works column is updated for this phase, no capability is marked done below "works end-to-end in tests", and the scoreboard (how many capabilities at each status) is in the phase report. A capability whose only proof is unit tests on its pieces is "partly built" or "built, not connected".
17. **Nothing built sits unused (2026-11-02, D-036, Principle 11 — `SCRIPT` in part):** the project's copy of `templates/wired.test.mjs` passes — every exported unit of work (a pass, step, job or handler) is used by code reachable from the product's entry points, or is listed in its `UNWIRED` block with the roadmap row that will wire it; a listed one that is now used fails as stale. It reads JavaScript (TypeScript through its compiled output); a project in another language writes the same check for its stack, or records "no wiring check for <language>" in the phase report. When it finds no entry point or no unit of work, it fails saying it cannot judge (Rule 29); a project with no units of work at all (a page-only app) records "Gate 17: no units of work" in the phase report instead of copying it. Copy it in the first phase that builds a unit of work, not before: with none yet, it can only say it cannot judge.
18. **Simplicity review (2026-11-02, D-036 — `PROSE`):** at least once per phase, each part the phase changed gets one review that asks two questions: is the same job done two ways, and what can be deleted? Its findings go through Rule 30's triage like any other.

---

## ENGINEERING PRINCIPLES (D-019)

Bob's own named principles. Lenses and rules cite them by these numbers, so the numbers are stable.

1. **Single source of truth.** One definition per concept — code, config, numbers, documents. Check before adding; a second copy is a future disagreement. The cure for a duplicate is deleting it (Rule 31 rung 4); Rule 28 covers duplication inside documents.
2. **Trace end to end.** Before fixing, follow the data from input to output and find where expected ≠ actual. Don't patch the symptom. (Debugging Protocol step 2; L31 turns it into an audit.)
3. **Class-level fixes.** A bug in one place → grep the pattern and fix every instance; the grep is the list, not the incident's trace (Verification Additions; Rule 31).
4. **Verify every change.** Never commit broken code: type-check + build on every turn, and "don't stop until green" (Step 6b hooks; Rule 27).
5. **Changed function inputs → update every caller in the same change.** List callers before coding, update each in the same commit, check every screen that shows a changed output (Rule 26).
6. **Translate, don't paraphrase.** Turning a design into code means copying the design file's exact values, never a written description of it (Step 5.5; `skills/design-gallery/templates/fidelity-protocol.md`).
7. **Green ≠ Correct.** Passing checks prove known problems are absent, not that the result is right. Run the correctness forensics yourself, before anyone asks (Rule 25 for data, Rule 26 for engineering, Rule 28 for documents; L31, L32, L37).
8. **Reproduce before you fix; refactors keep behavior, not just names.** (a) The obvious cause is often a red herring — reproduce first and check what the last good run used (Debugging Protocol step 1). (b) A refactor must keep the runnable entry point, not just the importable names (Rule 26).
9. **A "the tool can't do that" note expires; a "we chose not to" note doesn't.** When parking work, say which kind it is. A priority call needs no version. A claim about what a library or service can't do must name the version it was checked against, and is void on the next upgrade. "Revisit if it matters" with no trigger is a permanent close in disguise — give it a trigger. When you find a note that is wrong and load-bearing, correct it in the same change that proved it wrong.
10. **A stand-in refuses what the real part refuses, and every hand-off gets one test with no stand-ins (D-035).** A test stand-in (a fake, a mock, an in-memory store, a stub for a service) must reject every input the real part would reject, and must be able to give every answer the real part can give, including "refused" and "not delivered", not only success. A stand-in that accepts more than the real part lets a test pass on code that fails live. Every pair of parts that pass data to each other gets at least one test that runs both real parts together, with no stand-in between them. When a stand-in turns out looser than the real part, fix the stand-in itself and check every other stand-in of that part (Principle 3), not just the test that caught it.
11. **Capability first: the main roadmap is what the product can do, end to end (D-036, D-043).** The capability list and the roadmap each have one home, the Blueprint: each capability once, in the owner's words, under `capabilities` in `docs/blueprint/blueprint.yaml`, and each roadmap row once, as its own file in `docs/blueprint/rows/`. The Capability Traceability Matrix (`templates/capability-traceability-matrix.md`) keeps no list of its own: each of its rows names a capability by its Blueprint ID and adds only what the Blueprint does not hold, the phase, the build status and, in its "Works" column, one status: works live / works end-to-end in tests (driven from the real entry point) / built, not connected / partly built / not built. Only the first two count as done; unit tests on the pieces do not. Hardening (failure handling, closing loopholes) is its own list with its own owner, the Hardening section of `docs/deferred-actions.md`, and it does not hold up the main roadmap. It is separate from the Step [N+1] hardening audits, which still run. A Material finding never goes on that list; it is fixed in the change that found it (Rule 30(c), and for a product that acts on its own, 30(g): anything that could cause harm or hide something from the owner). A finished piece that no running code calls is "built, not connected", whatever its tests say (Phase Gate 17).
12. **Contain first; then guard with allowed lists, not lists of bad inputs (D-040).** When a product runs workers it does not fully trust (autonomous agents, user code, plugins), the main protection is containment: the workers run as a separate operating-system user with no production credentials and no read access to the owner's files, they change things only through pull requests, and only the owner or the merge gate merges. Once containment is proven in the real environment, a guard that matches names is a slip-catcher, and a new way around it is Minor (Rule 30(j)). A guard that must stay strict refuses everything not on a short allowed list, from its first version; never grow a list of bad inputs, because every review round finds one more. The trusted side never runs a tool (git included) in a folder a worker can write, since such tools load settings and hooks from that folder.

---

## VERIFICATION ADDITIONS (v2.0+)

**Class-level pattern scan:** When any bug is found, grep entire codebase for same pattern. Fix ALL instances before proceeding.

**Deploy & verify:** Mandatory if phase touches external integrations, webhooks, auth, or deployment config. Deploy to staging, test real requests. Verify the phase's rollback plan actually works.

**Build, then apply (D-040):** a product that acts on real repositories, data or accounts runs its first thin end-to-end slice against a disposable test target, and moves to the real one only after that slice has run end to end there.

**Whole suite in CI (D-040):** locally, run the changed tests and their neighbours; leave the whole suite to CI, and every hand-in cites the CI run. When a whole-suite run on the machine is needed, it takes its turn (Rule 35, "No fixed count"; the tool is in `orchestrate/front-door.md` section 4): two at once overload a shared machine, and their timeouts then read as failures.

**Hot path testing:** 1-3 project-wide critical paths defined in Build Manifest, tested at EVERY phase gate. A hot path is tested from the product's real entry point, not by calling its pieces directly (D-036).

**AI eval re-run (v2.2):** If phase touched AI behavior (prompts, decision logic, routing, summarization, tone), re-run `evals/behavioral-core.yaml`. A drop in pass-rate vs prior phase is a stop condition.

**Cost guardrail check (v2.2):** If Architecture Contract defines a per-request cost budget, measure actual cost during phase verification. Exceeding the budget is a stop condition.

**Deviation tracking:** Count spec deviations per phase. If not declining over 3 phases → process review.

---

## DEBUGGING PROTOCOL

1. Reproduce (check what the last good run used before blaming a recent change — Principle 8a) → 2. Isolate subsystem (trace end to end — Principle 2) → 3. Check spec coverage → 4. Fix → 5. Class-level scan → 5b. Read two neighbouring code paths (callers + code on the same data) for collateral damage → 6. Add regression test → 7. Update spec if gap found

Three strikes: same fix fails 3x → STOP. Change approach entirely.

How to do steps 1, 2 and 4 without guessing, warning signs, and a record to fill in per bug: `templates/debugging-protocol.md` (these steps win if the two disagree). A test that leaves a file behind: `~/.claude/skills/bob/../scripts/find-polluter.sh`.

---

## MINIMUM VIABLE PROCESS

| Never skip | Skip with caution | Skip first |
|---------------------|---------------------------|-------------------|
| Reconciliation, Regression check, Scope lock, Class-level scan, Hot path test, Liveness check on phase deltas, AI eval re-run (AI products), Contract validation (code products) | Cross-cutting scan, Global invariants, Full Phase Report (short one: `--abbreviated`), Propagation, Cost guardrail | Adversarial reviews (spec phase, incl. 4c), Experience test, Second-model review |

If anything in the last two columns was skipped during build → MUST run at hardening.

---

## SESSION BUDGET HEURISTICS

- **Spec steps (0-5):** 1-2 sessions (Light), 2-4 (Standard), 4-6 (Heavy). One spec step per session usually fits.
- **S-complexity phases:** ~1 session (build + verify + reconcile)
- **M-complexity phases:** 1-2 sessions. Fresh session if verify reveals significant issues.
- **L-complexity phases:** 2-3 sessions. Consider splitting: build in session 1, verify + reconcile in session 2.
- **Hardening audits:** 1 fresh session per audit (one per audit listed at Step N+1 above). MUST be fresh sessions (writer/reviewer pattern).
- **If a phase takes 3+ sessions:** it's likely too large — split its milestone and rows in the Blueprint.

---

## SESSION START PROTOCOL

*The one list of what every tab the owner may talk to does at session start: the front door, a lead, a thinking room. A helper follows its brief and the worker rules instead. The front door's extra steps are `orchestrate/front-door.md` section 1. `build-protocol.md` Appendix C adds the first-time and resuming narration and points here for the steps.*

1. Read CLAUDE.md silently, and `rules.md` group 1 ("Every session, every step"), as the RULES section above requires.
2. Check whether this is a returning project (a returning project has `.bob/truth.json` with a filled Blueprint (its `as_of` no longer the template placeholder, or a real row in `docs/blueprint/rows/`: one whose `what` is filled in, not the template's sample row), or a `docs/build-manifest.md`):
   - **NO → first-time user / fresh project.** Follow the Streamlined Startup in the MODES section above (silent detection → one narration block → single mode question). Show the Journey Map only AFTER NEW mode is selected.
   - **YES → returning user.** Take the current phase and status from the Blueprint (step 3), never from the manifest, which keeps build notes only. Read relevant project memory. State a Pulse Report: "We're at Step [X]. Last session completed [Y]. Next up is [Z]. Progress: [bar]." The bar is the line `node <bob>/scripts/blueprint/progress.mjs <repo>` prints, counted from the Blueprint's rows. In a project with `.bob/streams.md`, the front door shows Rule 35's board in place of the Pulse Report.
3. **One truth (Rule 35, D-059):** read `.bob/truth.json` first and open THE Blueprint it names, never another; status comes from it (D-043). The rule is Rule 35's; how to follow it, and what to do when the pointer is missing, is `orchestrate/front-door.md` section 8.
4. **Grants (Rule 35):** read the project's `.bob/grants.md` if it exists: the owner's standing permissions and instructions, and any one-off row naming this tab. A tab working in a worktree reads a one-off row in the main checkout's copy.
5. **Which tab is this?** A tab whose start line, brief or `.bob/tabs.md` entry gives it another role (helper, lead, thinking room) is not the front door: it finishes this list and goes no further, and follows Rules 34 and 35 as another tab. The front door goes on to `orchestrate/front-door.md` section 1 (its tabs and streams files, the ready, restart and default watch lines).
6. If resuming a build phase: re-read the relevant domain spec.
7. If you keep handoff notes across sessions/machines (e.g., a synced folder pattern), check for one and surface any open questions first. A handoff note carries open questions, never status (step 3).

---

## TEMPLATES & REFERENCES

- **Narration Protocol (v2.3 + v2.5):** §11 in full protocol — Preamble Template, Checkpoint Summary (incl. "💎 Why this matters"), Journey Map, 10 narration rules. **§11.7 Quality Bar Templates** define what "done" looks like per artifact with strong/weak examples. **§11.8** mandates value narration. **§11.9 Confusion-Catch Phrases** lists specific signals + response template. Narrator Mode ON by default for NEW mode.
- **Glossary (v2.3):** `~/.claude/skills/bob/../reference/glossary.md` (was Appendix J) — plain-English definitions for all jargon.
- **Project Profiles (v2.4):** `~/.claude/skills/bob/../reference/project-profiles.md` (was Appendix K) — archetype lookup (K1-K15) for tailoring the protocol to your product type. Pulled in by Step 0.5.
- **Architecture Patterns (v2.4 additions):** G11 RAG Pipeline · G12 Agent / Tool-Use Loop · G13 Background Job Architecture · G14 Mobile App · G15 Browser Extension · G16 Real-time / Collaborative · G17 Voice / Audio Pipeline · G18 Marketplace.
- **Integration Playbooks (v2.7):** `~/.claude/skills/bob/../reference/integration-playbooks.md` (was Appendix L) — 11 service-specific playbooks (Stripe, Supabase Auth, Resend, Twilio, Anthropic SDK, OpenAI, pgvector, Inngest, Sentry, PostHog, Vercel AI Gateway). Reference at Step 3a (tool choice) and at the Build Phase that wires the integration in.
- **Skill Leverage Map (v2.7):** §10.5 of `build-protocol.md` — when to invoke which Claude Code skill (vercel:*, claude-api, security-review). Bob owns methodology; skills own current tactical detail.
- **Scaffold script (v2.7):** `~/.claude/skills/bob/../scripts/bob-init.sh <project-name>` — invoked at Step 6c. What it writes (about twenty files: AGENTS.md with the Bob reference and a one-line `@AGENTS.md` CLAUDE.md, the hooks, the daily check, the install record, and more) is listed in the script's own header; read it there rather than here.
- **Repo map (v2.7):** `~/.claude/skills/bob/../scripts/repo-map.sh` — regenerated at every Reconcile step. Compressed view of repo Claude reads at session start.
- Phase Report template: `templates/phase-report.md`
- Behavioral Core template: `templates/behavioral-core.md`
- AI Eval Set template: `templates/eval-set.md` (used in Step 2d and at AI phase gates)
- Capability Traceability Matrix template: `templates/capability-traceability-matrix.md` (used in Step 5a-ii and at every Reconcile / A7.3; its rows name the Blueprint's capabilities by ID, and its Works column is the status of Principle 11 and Phase Gate 16)
- **Blueprint & Roadmap (D-029, D-043):** `templates/blueprint-roadmap/` — `bob-init` and `/bob UPGRADE` copy it into the project's `docs/blueprint/`, the one home of the goal, objectives, "not doing", capabilities, modules, milestones and roadmap rows. Its page builder, `~/.claude/skills/bob/../scripts/blueprint/render-blueprint.mjs`, writes `docs/blueprint/BLUEPRINT.md`, the "where are we" page, and `docs/blueprint/BLUEPRINT-deck.html`, the same as a numbered slide deck
- **Wiring check (D-036):** `templates/wired.test.mjs` — copy it into the project's tests and set its CONFIG; Phase Gate 17
- Decision Log entry: `templates/decision-log-entry.md`
- Cowork Session: `templates/cowork-session.md`
- **Scheduled / unattended work (D-015, D-017):** `templates/scheduled-work-protocol.md` — **load it whenever the product has anything that runs on a schedule or without a human watching** (cron, nightly pipelines, background jobs, L37). Ships with `templates/run-claim.mjs` (copy into the project; makes a double, crashed or simultaneous run harmless — `node run-claim.mjs --selftest`).
- **Audit coverage record checker (D-017):** `~/.claude/skills/bob/../scripts/coverage-check.py` — run on every lens's coverage record before the report is written (`audit-lenses/_evidence-accounting.md` §1).
- **Guard hooks (D-017):** `~/.claude/skills/bob/../scripts/hooks/block-no-verify.js` + `~/.claude/skills/bob/../scripts/hooks/config-protection.js` (from ECC, MIT) — `bob-init` copies them into `.claude/hooks/` as PreToolUse hooks (Step 6b items 4–5).
- **Merge guard (D-018):** `~/.claude/skills/bob/../scripts/hooks/merge-guard.mjs` + `templates/required-checks.json` — `bob-init` copies it into `.claude/hooks/` and writes `.claude/required-checks.json` (Step 6b item 6). Refuses a merge with a red required check and a direct push to main; empty list = "no CI yet" stage. Tests: `node --test "$(realpath ~/.claude/skills/bob/..)/scripts/hooks/merge-guard.test.mjs"`.
- **Root-file pointer + status-date check (D-018):** `~/.claude/skills/bob/../scripts/doc-pointers-check.mjs` — run by `coherence-check.sh` class [8] (Rule 23(c)).
- **Field learning (D-038):** `reference/field-learning.md` — pre-handoff prevention, repair regression checks, and evidence/adoption in the existing ledger; `scripts/learning-check.mjs` validates recorded closure and reports unassessed input.
- **Audit ledger (D-018):** `templates/audit-ledger.json` (bob-init → `docs/audit-ledger.json`) + `~/.claude/skills/bob/../scripts/audit-ledger-check.mjs [--streaks] [--since YYYY-MM-DD]` (Rule 30(d)).
- **Rule checks (D-033):** `node "$(realpath ~/.claude/skills/bob/..)/scripts/phase-report-check.mjs" <report>` (Rule 4, Phase Gate 13) · `node "$(realpath ~/.claude/skills/bob/..)/scripts/run-commands-check.mjs" [DIR] [--base REF]` (Rule 26, Phase Gate 14 — whether a run config still names what the change moved, deleted or gutted) · `node "$(realpath ~/.claude/skills/bob/..)/scripts/autonomy-check.mjs" [DIR]` (Rule 27, Supervised Autonomy runbook step 0) · `node "$(realpath ~/.claude/skills/bob/..)/scripts/recurrence-check.mjs" [DIR]` (Rule 31, Phase Gate 15; reads fix commits' `Class:` / `Rung:` lines) · `node "$(realpath ~/.claude/skills/bob/..)/scripts/rule-tags-check.mjs"` (Rule 33, Bob's own CI). Each exits 2 (cannot judge) when there is nothing to read, never 0 (Rule 29).
- **Daily dropped-work check (D-018):** `templates/loop-check.mjs` + `templates/loop-check.yml` (bob-init → `scripts/` + `.github/workflows/`) — stale PRs without a dated hold, open loops with no owner/due date/proof, an intake list over its cap, a scheduled job failing twice or silent, a missing heartbeat.
- **Parallel sessions (D-018, D-069):** Rule 35's front door coordinates; a project with a Blueprint uses its "Waiting on you" and the board as the open list. `templates/open-loops.md` is the open-items list for a project without a Blueprint; rules in `build-protocol.md` §"Parallel sessions".
- **UPGRADE (D-019):** `~/.claude/skills/bob/../scripts/bob-upgrade.mjs` (run from the project folder; report by default, `--apply`, `--interactive`, `--enforce`) + `~/.claude/skills/bob/../scripts/hooks/warn-only.mjs` (runs a hook warn-only) + `templates/bob-differences.md` (bob-init → `.bob/differences.md`). `bob-init` records what it installed in `.bob/installed.json`. Steps: `~/.claude/skills/bob/../modes/upgrade.md`. The commit-time document check is `~/.claude/skills/bob/../scripts/commit-sweep.sh` (D-020: one script for every hook that runs it; in blocking mode it judges the staged files).
- **Skill craft:** `~/.claude/skills/bob/../reference/skill-craft/README.md` — writing, testing, reviewing and diagnosing a skill (Bob's own, or one a self-improvement run proposes). Checks: `bash ~/.claude/skills/bob/../scripts/skill-size/test-skill-size.sh` (Bob's own skills) and `node "$(realpath ~/.claude/skills/bob/..)/scripts/skill-review-check.mjs" <skill-folder>`.
- Architecture Patterns: `~/.claude/skills/bob/../reference/architecture-patterns.md` (was Appendix G)
- Anti-patterns: `~/.claude/skills/bob/../reference/anti-patterns.md` (was Appendix A)
- Global Invariants guide: `~/.claude/skills/bob/../reference/global-invariants.md` (was Appendix E)

---

*Core Reference for Build Protocol. Bob's version is the one line in `VERSION` (D-032); what changed in each version is in `CHANGELOG.md`, and why in `decision-log.md`.*

*Release notes for every version: `CHANGELOG.md` (the one changelog, D-027).*
