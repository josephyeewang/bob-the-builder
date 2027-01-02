# APPENDIX J: GLOSSARY (v2.3 — plain English)

> Moved word for word from `build-protocol.md` on 2026-10-29 (D-030), so each mode and each reference lives in its own file. `build-protocol.md` keeps this heading as a pointer, so older references to it still lead here. A reference here to another Part, Step or Appendix means that section of [`build-protocol.md`](../build-protocol.md) unless it says otherwise (if that heading is now a pointer, the file it names).


*Inline reference for terms used in this protocol. Claude defines each term on first use during a session; this appendix is the canonical version. Ordered roughly by when you'll encounter the term.*

### The five core documents

- **Product Spec** — The "WHAT" document. Plain-English description of what you're building, who it's for, what problem it solves, and how you'll know it worked. Lives at the path `.bob/truth.json` names as the spec (`docs/product-spec.md` by default). Comes first because every later document refers to it.
- **Behavioral Core** — The "HOW IT THINKS" document. Only exists if your product has an AI making decisions. Defines confidence thresholds, tone, what the AI is allowed to do without asking, and what it must refuse. Lives at `docs/behavioral-core.md`.
- **Architecture Contract** — The "HOW IT'S BUILT" document. Tech stack, security baseline, threat model, observability plan, cost budget, what the system explicitly does NOT support. Lives at `docs/architecture.md`.
- **Domain Specs** — One document per subsystem (e.g., "messaging", "billing", "scheduler"). Details: data models, APIs, state machines, edge cases. Live in `docs/domains/`.
- **Build Manifest** — The build-notes document: hot paths, what's deferred, deviations from plan, propagation flags. Lives at `docs/build-manifest.md`. It holds no status: where we are (phases, what's done) is the Blueprint that `.bob/truth.json` names, whose rows track *current state* (D-059).
- **`.bob/truth.json`** — The one pointer per project: which file is THE Blueprint, its page, and THE product spec. Every session and helper reads it first, so "the blueprint" always means the same file (D-059).

### Gates (places we pause)

- **Human Gate (`→ HG`)** — A pause point. Claude stops, presents work, and waits for you to approve / revise / reject / defer. The mechanism that keeps Claude from drifting off the plan.
- **Phase Gate** — A bigger pause point at the end of every build phase. Checks: build passes, tests pass, hot paths work, no regressions, eval set still passes, cost stays in budget, specs still match code. Failing any check stops advancement.
- **Quality Gate** — A category of gate (Spec Gate after spec docs, Phase Gate after each phase, Hardening Gate after audits, Ship Gate before launch). Each has pass criteria.
- **Acceptance Gate** — The exit check for a single phase. Has two parts: *exit criteria* (what must be true) and *scope boundary* (what must NOT have been built — prevents creep into future phases).

### Process disciplines

- **Reconciliation** — After every build phase: spec says X, code does Y; decide which is right; update the other. Done at step `[N]c`. Non-optional.
- **Propagation** — When a spec is modified mid-build, scan future phases that depend on it and flag them. Prevents Phase 3's data-model change from breaking Phase 8 silently.
- **Class-level pattern scan** — When a bug is found, grep the entire codebase for the same pattern and fix all instances. Prevents fixing one symptom while identical bugs remain elsewhere.
- **Hot path** — A 1-3 project-wide critical user flow defined in the Build Manifest (e.g., "user texts a task → AI interprets → task gets created → confirmation sent"). Tested at every phase gate. Failure is a stop condition.
- **Capability Traceability Matrix** — A table mapping every capability in `docs/blueprint/blueprint.yaml` (the one home of the capability list, D-043) to a specific build phase. Prevents "we forgot to build feature X" at hardening.
- **Hardening** — The audit phase after all build phases. Six fresh-session audits: security, adversarial/abuse, integration seams, data integrity, spec-code consistency, liveness (the list is Step N+1 in `build-protocol-core.md`). Each is a separate session with clean context (writer/reviewer pattern).
- **Deviation tracker** — Running count of spec-vs-code mismatches per phase. If not declining over 3 phases → trigger a process review.
- **Privacy zones (🟢 / 🔵 / 🔴)** — Three labels for whose material a tool or session touches. 🟢 **personal**: your own notes and projects. 🔵 **capability**: reusable tools and methods (Bob itself), which may be public. 🔴 **client work**: someone else's confidential product or data. A tool that sends text to an outside service, or a note that carries a project's details, must not cross from 🔴 into 🔵 or 🟢. Used by the agent-setup audit lens (L38) and the design skills' skip rules.

### Specs & artifacts (v2.2 additions)

- **Eval set** — For AI products: a `evals/behavioral-core.yaml` file with 10-30 input → expected-behavior pairs. The executable version of the Behavioral Core. Re-run at every phase gate that touches AI.
- **Machine-readable contract** — A file in `contracts/` (TypeScript, Zod, OpenAPI, JSON Schema) that defines a subsystem boundary in code, not prose. The compiler/validator enforces what was previously prose-checked.
- **Threat model** — STRIDE or data-flow analysis listing assets, threats, and mitigations. Sits in the Architecture Contract. Pulls security work into design, not hardening.
- **Observability plan** — What gets logged / traced / measured / alerted on, defined in the Architecture Contract. Without it, debugging in production is blind.
- **Rollback plan** — Per-phase: how to turn this phase off if it breaks in prod (feature flag, env var, revert path). Set in the Build Manifest.
- **Cost guardrail** — A per-request or per-user-per-day $ ceiling that triggers a regression check at the phase gate. Common for AI products.

### Modes & complexity

- **NEW mode** — Build a brand-new product from scratch. The longest path: ~7 spec steps + N build phases + hardening.
- **AUDIT mode** — Assess an existing partially-built product, map it to the 5-document hierarchy, find gaps, remediate.
- **EVOLVE mode** — Add features or change an existing product. Classified Small/Medium/Large; the bigger the change, the more of the build discipline applies.
- **Light / Standard / Heavy track** — Project complexity tier set at intake. Light skips Behavioral Core and some adversarial reviews; Heavy adds mandatory deploy verification per phase and second-model review at every gate.

### Coordination (ORCHESTRATE, Rules 34 and 35)

- **ORCHESTRATE** — The part of Bob that coordinates the AI's work on a project for an owner who does not write code: one tab plans the work, splits it across helpers, has every change reviewed, merges it and keeps the Blueprint up to date. It is not a mode and does not run the product. Its one definition is in [`orchestrate/README.md`](../orchestrate/README.md).
- **Front door** — The one tab the owner talks to in a project; it coordinates every other tab and helper and is the only one that merges. The owner gives approvals and answers about the project's work only there; a tab the owner steers themselves (a lead, a thinking room) talks with the owner about its own work, and a yes given there reaches other tabs only through the front door (Rule 35). Also called the main tab; "coordinator" in older text.
- **Long-lived tab** — A tab kept open across days and restarted from its handoff: the front door, a lead or a thinking room, and nothing else. Each is listed in `.bob/tabs.md` with its role and start line (Rule 35, "Shape the work").
- **Lead** — A long-lived tab for one piece of work the owner steers separately over days. It is not the front door: it does not merge, write to production or give approvals for other tabs.
- **Thinking room** — A tab the owner opens to think something through with the AI; it is long-lived only while the owner is in it, and what is decided there reaches the project through the front door.
- **Helper** — An AI sub-session the front door starts to build one card in its own copy of the code; it opens one pull request and stops (Rule 34). Also called "worker" or "sub-agent".
- **Card** — One piece of work small enough for one helper: its goal, the files it may touch and its "done when". Each card becomes one pull request.
- **Stream** — One line of work named for its outcome in the owner's words (seven at most per project), listed in `.bob/streams.md`; every open piece of work sits in exactly one.
- **Board** — The front door's status report across all streams, always in the same order: what waits on the owner first, then each stream.
- **Lanes** — Two meanings. In `scripts/lane-check.mjs` and a project's `docs/lanes.md`, a lane is one row of the project's folder-ownership table: which session's branches own which folders (the "ownership table" Rule 34 names). In `orchestrate/LANES.md`, lanes were the parked engine's builders; that file is history.
- **Ready list** — The roadmap rows that can be started now, ranked as the Blueprint ranks them, with which can run side by side (`orchestrate/native/next/ready.mjs`); the front door starts work from it.

### Keeping Bob current (the default watch, D-071)

- **Gap filler** — A Bob rule, check or step that exists because the AI tool does not do that thing unless asked. A gap filled today can become the tool's default tomorrow, so each one is re-examined. Each has one row in `gap-fillers.yaml`.
- **Default watch** — The part of Bob that notices when an AI tool has caught up with a gap filler and proposes to edit, merge or drop it (`scripts/default-watch.mjs`). It reads the tool's release notes, writes a list the owner ticks, and never edits a rule itself.
- **Probe** — A small fixed task given to the AI in a session with nothing of Bob's loaded, scored by a script, to see whether the tool now does something unasked (`scripts/probes/`). A release note is the maker's claim; a probe is the test.

### Narration (v2.3)

- **Narrator Mode** — Default-on for NEW mode. Claude announces what's about to happen, why now, what the user will be asked, and what "done" looks like. Show progress at every step entry. Summarize at every step completion. Catch confusion signals.
- **Preamble Template / Checkpoint Summary** — The two standardized blocks Claude uses at the start and end of each step (see Section 11).
- **Journey Map** — The ASCII overview of the full build path shown once to a first-time user after they pick NEW.
- **Pulse Report** — Short session-end narration: where we are, what got produced, what's next, any open questions.
