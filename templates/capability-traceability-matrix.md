# Capability Traceability Matrix

> Mandatory artifact per Build Protocol Step 5a-ii. Maps every capability to a build phase and tracks its lifecycle through implementation and hardening. Without this matrix, capabilities silently fall through the cracks between specs and code.
>
> **Not the capability list (D-043).** The list itself lives once, in the Blueprint: each capability's ID and name under `capabilities` in `docs/blueprint/blueprint.yaml`, and the roadmap as one file per row in `docs/blueprint/rows/`. Each row here names a capability by that ID and adds only what the Blueprint does not hold: the phase, the build status, Works with its evidence, and the hardening badge. Renaming or adding a capability is a change to `blueprint.yaml`, never to this table.

## How to use

- Every capability in `docs/blueprint/blueprint.yaml` (written at Step 1a) MUST have a row here, named by its ID (`C1`). No implicit capabilities, and no capability here that the Blueprint lacks.
- Every row MUST have a phase assignment. Unassigned capabilities are a gap and must be resolved before Step 6.
- Status updates happen at `[N]c: Reconcile` (after each build phase) and at A7.3 (after each hardening pass).
- At Step [N+1] hardening, every `E`-status row must be verifiable in code.
- **The Works column is the capability's status (Engineering Principle 11, D-036).** Status says what a phase built, stubbed or left for later; Works says what the product *can actually do*. The owner's words for each capability are its name in `blueprint.yaml`; update Works at every Reconcile, and put the scoreboard in the phase report (Phase Gate 16). Only the first two Works values count as done.

## Status codes (what each phase built, stubbed or left for later)

| Code | Meaning |
|------|---------|
| **E** | Explicitly built in this phase (full implementation) |
| **S** | Stubbed (interface exists, implementation deferred) |
| **F** | Future (not built, assigned to a later phase) |
| **—** | Not applicable to this phase |

## Works (what the product can actually do — Principle 11)

| Value | Meaning | Counts as done? |
|-------|---------|-----------------|
| **live** | Works live: seen working in the real product, with the evidence named | Yes |
| **e2e** | Works end-to-end in tests: a test drives it from the product's real entry point all the way through | Yes |
| **unwired** | Built, not connected: the pieces exist and pass their tests, but nothing in the running product calls them (Phase Gate 17 lists these) | No |
| **partial** | Partly built: some pieces exist, or only unit tests on the pieces prove it | No |
| **none** | Not built | No |
| **—** | An explicit non-goal; left out of the scoreboard | — |

The **Evidence** column names the proof for `live` (what was seen, when) and `e2e` (the test's name). A `live` or `e2e` with no evidence is `partial`.

**Scoreboard** (copy into the phase report, Phase Gate 16): `live N · e2e N · unwired N · partial N · none N — done N of TOTAL`.

## Hardening badges (set in A7.3)

| Badge | Meaning |
|-------|---------|
| **H** | Passed internal-correctness hardening (A7a–A7e) |
| **H++** | Passed BOTH internal-correctness (A7a–A7e) AND external-fit (A7f–A7h) hardening |
| _(blank)_ | Not yet hardened or out of scope for hardening |

## Template

```
| # | Capability                          | Phase    | Status  | Works | Evidence                  | H-status | Notes                        |
|---|-------------------------------------|----------|---------|-------|---------------------------|----------|------------------------------|
| 1 | [capability ID from blueprint.yaml] | Phase N  | E/S/F/— | live/e2e/unwired/partial/none | [what was seen / test name] |          | Notes on edge cases or deps |
```

## Worked example (personal task-management AI)

The capabilities, as `blueprint.yaml` names them: C1 "I text a task and it shows up in my list" · C2 "When it isn't sure, it asks me before acting" · C3 "A weekly task comes back each week" · C4 "I can see my tasks in my calendar" · C5 "My partner and I share a list". Voice input is in `decided.yaml` under "not doing", so it has no row.

| # | Capability | Phase | Status | Works | Evidence | H-status | Notes |
|---|---|---|---|---|---|---|---|
| 1 | C1 | Phase 3 | E | live | texted "buy milk tomorrow" on staging, task appeared, 3 Nov | H | hot path; covered by A7b prompt-injection audit |
| 2 | C2 | Phase 3 | E | e2e | `inbound-ambiguous.e2e.test` | H++ | Behavioral Core §1; covered by A7g effectiveness signal |
| 3 | C3 | Phase 4 | E | unwired | — | | the repeat step is built and unit-tested, but the scheduler never calls it; listed in UNWIRED with row 3 |
| 4 | C4 | Phase 5 | F | none | — | | deferred per Build Manifest; A7c integration seam will revisit |
| 5 | C5 | Phase 6 | S | partial | API unit tests only | | API stubbed in Phase 5; UI builds in Phase 6 |

Scoreboard: `live 1 · e2e 1 · unwired 1 · partial 1 · none 1 — done 2 of 5`. Row 3 is why the Works column exists: its Status says built, and every unit test passes, but the product can't do it yet.

## Living document

This matrix changes during build. When a capability is added or removed, change `blueprint.yaml` first (and log it in `decision-log.md`), then add or drop its row here; when one is re-assigned between phases, update the row here. A capability disappearing without a decision-log entry is a `[Spec-Code]` audit finding waiting to happen.
