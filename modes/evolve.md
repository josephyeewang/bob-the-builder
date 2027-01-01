# PART IV: MODE — EVOLVE

> Moved word for word from `build-protocol.md` on 2026-10-29 (D-030), so each mode and each reference lives in its own file. `build-protocol.md` keeps this heading as a pointer, so older references to it still lead here. A reference here to another Part, Step or Appendix means that section of [`build-protocol.md`](../build-protocol.md) unless it says otherwise (if that heading is now a pointer, the file it names).


*Adding features, changing behavior, fixing design-level bugs, or refactoring an existing product.*

### When to Use
- Adding a feature to a product that already follows this process
- Changing existing behavior (not just a bug fix — a design change)
- Refactoring that touches multiple subsystems
- Any change where you'd normally just type "what if we did X" into Claude Code

### Step E1: Classify the Change

| Size | Criteria | Process Steps |
|------|----------|---------------|
| **Small** | 1-3 files, no new concepts, no spec impact | E2 → E3 → E4 |
| **Medium** | 4-10 files, new behavior within existing subsystem, spec update needed | E2 → E3 → E4 → E5 |
| **Large** | New subsystem, architectural change, cross-cutting concern, or Behavioral Core change | E2 → E3 → E4 → E5 → E6 |

If unsure, classify one size up. Under-processing a Large change as Medium is how inconsistencies accumulate.

**Record the class on the evolution's roadmap row (D-059).** For every Medium or Large evolution, create the row it delivers in `docs/blueprint/rows/` (or name the existing row it delivers), write `evolution: true` on it, and set its `size:` to this classification: `M` for Medium, `L` for Large (`S` for a Small one that has a row). E5 ticks that row done; the merge tick writes the done date into the row. The hardening count below reads only rows marked `evolution: true`, so an evolution row with no size or no done date makes it "unknown" rather than a silent zero.

**Multiple concurrent changes:**

If the user requests 3+ changes simultaneously:
1. **Assess independence:** Are the changes independent (touch different subsystems, no shared data model changes) or interdependent (one change affects another)?
2. **Independent changes:** Run each as its own E1-E5/E6 flow, side by side when they share no files (Rules 34 and 35: one helper each, one pull request each). Changes that share files run one after another: dependencies first, then highest-risk first.
3. **Interdependent changes:** Batch into a single evolution with combined scope. Classify the batch (the batch size is usually one tier above the largest individual change).
4. **If the batch would be Large AND touches 5+ subsystems:** This is no longer an evolution — it's a mini build. Plan its phases as roadmap rows in the Blueprint (`docs/blueprint/rows/`, one row per phase, ordered with `after:`; like NEW mode Step 5) and execute them as build phases with full [N]a/[N]b/[N]c cycles. The phases and their status live in the rows, never in a phase table in the Build Manifest (D-059).

### Step E2: Spec Check

Before building anything:
- Read the relevant domain spec(s) for the area you're changing
- Read the Product Spec section that governs this capability
- Read the Behavioral Core (if this changes AI behavior)
- Read recent entries in decision-log.md (has a related decision already been made?)
- Determine: Does this change require spec updates? Which ones?
- **Keep the Blueprint in step (D-060).** The goal, objectives, "not doing", modules and roadmap live only in the Blueprint's fact files (`docs/blueprint/decided.yaml`, `blueprint.yaml`, `rows/`); the spec shows them through `<!-- blueprint:<kind> -->` blocks and never types them. When the change moves scope, the same change edits those fact files (a decided fact with its decision-log entry and the owner's words) and adds or edits the roadmap row it delivers, then re-renders (`node <bob>/scripts/blueprint/render-blueprint.mjs .`), which rebuilds the page and refills the spec's blocks. Never write a goal, objectives, modules or roadmap section into the spec, AGENTS.md, README or the build manifest by hand: `fact-twice-check.mjs` reports one, and fails it once the project has `.bob/truth.json`.
- Run the learning preflight in `reference/field-learning.md`: bring relevant prior failure classes, applicable invariants, discovered callers and prevention checks into the change plan before coding. Missing history is unassessed, not evidence of no repeat failures.

`→ HG (Medium/Large):` Present which specs are affected and what changes are anticipated

### Step E3: Plan

**E3-pre: Scoped Reference Scan (v2.16 — gated by size)**

Fires when:
- **Large** evolutions — always
- **Medium** evolutions that introduce a new subsystem, a new external integration, or a pattern not already in the codebase — always
- **Medium** evolutions that extend an existing pattern — skip (the pattern was already vetted at NEW Step 3a-pre)
- **Small** — skip

When it fires: run the same scan as NEW Step 3a-pre but scoped tightly to the *specific capability* being added. 3-5 reference repos, not 5-10. Harvest mechanisms with the same Adopt/Defer/Reject discipline and the same Reject-biased instruction.

**Output:** appended to `evolutions/{NNN-short-name}/reference-scan.md` (see folder structure below). Adopts feed into the Plan below; Rejects/Defers are logged so the same scan doesn't re-litigate them.

**Per-evolution folder (v2.16, borrowed from Spec Kit's `specs/{FEATURE-ID}/` pattern — see audit-log F33):** Medium and Large evolutions create `evolutions/{NNN-short-name}/` containing this evolution's spec-delta, plan, reference-scan (if applicable), and post-E5 reconciliation note. Number sequentially; short-name in kebab-case. When evolutions run side by side, the front door gives each its number in the helper's card, so two never take the same one. This solves the "everything-about-evolution-7 is scattered across 4 docs" problem; the original docs in `docs/` remain the canonical full-state spec, but the per-evolution folder is the change-unit view. Small evolutions skip — overhead exceeds value.

**E3-main: Plan**

- List what files will change and why
- Identify downstream impacts (what else might break or need updating?)
- For Large changes: identify if new domain specs are needed
- For Behavioral Core changes: explicitly map the decision logic change
- For Medium+: write the plan into `evolutions/{NNN-short-name}/plan.md`

**Plan-mode hard gate (v2.16 — Medium+ only, borrowed from Cline's idiom — see audit-log F34):** For Medium and Large evolutions, the plan above MUST be drafted in Claude Code's plan mode. Switching out of plan mode is a named, deliberate transition into E4 (Execute). Do not slide from planning to editing implicitly — this is the moment most likely to leak scope creep, and naming the gate makes it visible. Small evolutions skip plan mode (overhead exceeds value).

`→ HG:` Human reviews plan, approves. For Medium+, approval is the explicit signal to leave plan mode and start E4.

### Step E4: Execute

- Build the change
- Apply the repair checks in `reference/field-learning.md` when resolving review findings; preserve previously verified behavior and test new callers/state affected by the repair.
- Type-check / build / run tests
- Commit working code

### Step E5: Reconcile (Medium + Large)

- Update affected domain spec(s) to reflect the change
- Confirm the Blueprint moved with it (E2, D-060): the row this change delivers is ticked or edited, any decided fact it changed is in `decided.yaml`, and the page and the spec's blocks were re-rendered in the same change
- Record the evolution in the Blueprint: the row it delivers is ticked done with its receipts and `date:` set to the day it was done (the merge tick sets it; set it yourself on a hand tick) (the row is the dated record: what, which module, when). The Build Manifest may keep build notes only (affected subsystems, technical deviations), never a status or date entry (D-059)
- Run the learning close check from `reference/field-learning.md` for recorded incidents; preserve unknown adoption and unresolved Material. Review built-but-inactive work in the existing capability matrix before expanding the next phase.
- Log decision in decision-log.md if a non-obvious choice was made
- If this change affects the Behavioral Core: update it and flag for extra review

`→ HG:` Human reviews spec updates

### Step E6: Impact Audit (Large only)

- Check: did this change break assumptions in OTHER subsystems?
- Review adjacent domain specs for stale references
- Run targeted validation on affected areas
- If Behavioral Core changed: test adversarial scenarios against the new logic

`→ HG:` Present findings, fix issues

### Evolution Hardening Threshold

NEW mode has explicit hardening after all build phases. EVOLVE mode accumulates changes that can drift without a hardening check. To prevent silent accumulation:

**Trigger a targeted hardening pass when ANY of these conditions are met:**
- **5th Medium+ evolution** since the last hardening pass (counted from the Blueprint's done rows since the last hardening row)
- **Any single evolution that touches 3+ subsystems**
- **Any evolution that modifies the Behavioral Core** (AI products)
- **6 months since last hardening pass** (calendar trigger)

**Targeted hardening scope (lighter than full NEW-mode hardening):**
1. **Security audit** — scoped to areas changed since last hardening
2. **Integration seam audit** — scoped to boundaries between changed and unchanged subsystems
3. **Spec-code consistency** — full walk of changed domain specs only
4. Fix findings; the hardening pass is itself a Blueprint row, filed under the build's Hardening milestone (its `milestone:` field; or a new dated hardening milestone for this evolution, added to `blueprint.yaml`), so `progress.mjs` counts it. Tick it done with its scope in `done_when` and its receipts, so its date lives in the row.

Claude counts the evolutions from the Blueprint's rows: only rows marked `evolution: true` (E1), sized `M` or `L`, done after the latest done row in a Hardening milestone (with no Hardening milestone at all, since the first row). Size alone is not enough, because build rows carry a size too. `node <bob>/scripts/blueprint/progress.mjs <repo>` prints it as "evolutions since last hardening: N of 5"; "unknown" when an evolution row has no size or no done date; and "not tracked yet" when no row is marked `evolution: true`, never a number then. When the threshold is approaching (evolution 4 of 5), Claude proactively flags: "This is evolution 4 since the last hardening pass. One more Medium+ evolution will trigger a targeted hardening. Consider scheduling it."
