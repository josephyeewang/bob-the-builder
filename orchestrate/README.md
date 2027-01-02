# Bob ORCHESTRATE

ORCHESTRATE is the part of Bob that coordinates the AI's work on a project for an owner who does not write code. The owner says what they want to one tab, the front door; it plans the work, splits it across helpers, has a fresh reviewer check every change, merges it, and keeps one live Blueprint up to date. The owner steers and decides, and never manages the AI sessions. It does not run the product: the product's own code and hosting do that.

**Status:** what is running, parked or dropped, and every date, is on the one Blueprint that [`.bob/truth.json`](../.bob/truth.json) names.

## ORCHESTRATE does six things, inside two guard rails

The promise, target and measure of each are objectives O6 to O11 in [`docs/blueprint/decided.yaml`](../docs/blueprint/decided.yaml), their one home; its `ladder` says which wins when two pull against each other. This list only names them and shows what each looks like.

1. **One front door (O7).** The owner talks to one tab per project and pastes nothing between tabs.
   - The owner says "add an export button and fix the slow page"; the front door reads back a two-card plan, waits for the go, and starts a helper for each card.
   - A helper that needs a decision tells the front door, which asks the owner once; helpers and other tabs do not ask the owner for approvals themselves (a tab the owner steers themselves talks with them about its own work: Rule 35).
2. **One live Blueprint (O8).** One page per project says what is being built, where it stands and what is next, and it updates itself.
   - On the owner's go the front door adds a roadmap row; when the change merges, the row is marked done with a receipt and the page is rebuilt, with no hand step.
3. **Keeps going (O9).** Ready work starts without the owner saying "next", side by side where that is safe, and nothing waits silently.
   - After a merge the ready list names the rows that can start now, and the front door starts them.
   - A pull request that passed its review and is still not merged shows up as stuck, with how long.
4. **Minimizer (O11).** The most progress for the allowance: the right model at the right effort for each job.
   - A file lookup goes to a small model; a review of a number goes to the best one at high effort.
   - The weekly scorecard shows how much work ran in very long conversations.
5. **Learning (O10).** A mistake is caught once and turned into a check, and the AI never edits its own instructions.
   - The weekly lessons list groups repeated review findings and the owner's corrections, and proposes a check for each; the ones the owner ticks become roadmap rows.
6. **Any AI (O6).** The work and the record do not depend on one AI or one machine.
   - The helper rules are one plain file that any AI's sub-agent reads first.
   - When the Claude reviewer can't run, a second AI reviews with the same checklist; after a restart, the work that was in flight is listed to pick up.

The two guard rails, kept light (D-051):
- **Safety.** A fresh review before every merge; the owner's own yes for anything on the ask-first list ([`rules.md`](../rules.md) Rule 34, its one home); no secrets in chat.
- **Quality.** Material findings are fixed and reviewed again until there are none; work on numbers gets a fresh audit before it merges.

## Where things live

| What | Where |
|---|---|
| The requirements: what the front door and helpers must do | [`rules.md`](../rules.md) Rules 34 and 35 |
| How the front door operates: the steps, the commands and the file formats | [`front-door.md`](front-door.md), which is part of Rules 34 and 35 (D-069) |
| The promises, targets and measures | [`docs/blueprint/decided.yaml`](../docs/blueprint/decided.yaml), objectives O6 to O11 |
| The tools that run today | [`native/`](native/README.md): `review/` (the review before a merge, the merge, the roadmap row and its tick), `lessons/` (the weekly lessons list), `measures/` (the scorecard) and `next/` (the ready list, the restart list and the test turn) |
| Pieces under `ao/` that still run | `ao/rules/` (the helper rules, `worker-rules.md`, and their generator), `ao/review/` (the reviewer `native/review/` calls), `ao/blueprint/` (writing roadmap rows and landing them) and the single files `native/` imports from `ao/gate/` (GitHub, lock and timer helpers) and `ao/front-door/config.mjs` (the settings reader) |
| The Blueprint | the template in [`templates/blueprint-roadmap/`](../templates/blueprint-roadmap/README.md) and its scripts in `scripts/blueprint/` |
| The helper | [`agents/bob-helper.md`](../agents/bob-helper.md), a pointer to the helper rules |
| Parked: kept, not run | the earlier engine (`modules/`, `setup/`, `wiring/`) and the rest of the AO layer (`ao/`). `native/` and the `ao/` pieces above still import single files from `modules/` and `shared/` (the reviewer's checklist and verdict format among them); nothing starts the engine itself. `LANES.md` is that engine's history. |

**How Bob learns: five loops (D-071).** Each changes Bob in a different direction, and each ends in a proposal the owner decides on; none edits a rule by itself.
- **Weekly lessons** (`native/lessons/`): a mistake that repeated across corrections, review findings and fix commits becomes a proposed check. It adds.
- **Rules 31 and 32** ([`rules.md`](../rules.md)): a kind of defect that came back after a fix, or an incident from a live product, must climb to a stronger kind of fix. They strengthen.
- **Lens retros** ([`audit-lenses/_lens-retro.md`](../audit-lenses/_lens-retro.md)): a lens that finds little, or finds noise, is rewritten. They sharpen.
- **The stale-rule lister** (`native/measures/prune-rules.mjs`): text that is superseded, duplicated or unused is listed for removal. It removes.
- **The default watch** ([`scripts/default-watch.mjs`](../scripts/default-watch.mjs), with [`gap-fillers.yaml`](../gap-fillers.yaml)): the AI tools themselves moved, so a capability is edited, merged or removed, or restored if a tool goes backwards. It is the only loop that looks outward; the other four learn from Bob's own work.

**How it is built (D-041):** on the AI tools' own features (helpers, worktrees, background runs, tab-to-tab messages), adding only what they lack.

## Rules for this folder
- **Code:** plain Node with **no dependencies**, written as ES modules (`.mjs`). Tests sit beside the code as `*.test.mjs`. Run them with `node --test $(find orchestrate -name '*.test.mjs')`.
- **Generic only:** this folder is part of public Bob. It holds no product names, numbers, accounts, keys or machine paths. Everything particular to one product or one owner (its rules entry, its accounts, its schedule) lives in that product's own repo or the owner's private setup, and is read as data.
- **One writer:** the ORCHESTRATE lead owns this folder ([`AGENTS.md`](../AGENTS.md), "Who changes what"). The per-folder lanes in `LANES.md`, and proving each safety rail on a test product first, were the parked engine's way of working and are history.
- **Secrets:** never read a secrets file or print a key.
- **Audits:** a change to code on the path to a merge is Tier 1: its pull request carries the `tier-1` label and is audited by a session that did none of the work, repeated until 0 Material ([`rules.md`](../rules.md) Rule 30 (a) is the list of what is Tier 1; [`front-door.md`](front-door.md) section 6 says what the label does).
- **Merging:** branch, pull request, green checks and the fresh review, then `merge-pr.mjs` (Rule 34). Bob's `main` takes no direct pushes, so here the only change that lands without a review is the roadmap tick, through its own `bob/tick-…` pull request on green checks; a new row goes in by an ordinary reviewed pull request, because the row tool's direct push is refused (`front-door.md` sections 2 and 6).
