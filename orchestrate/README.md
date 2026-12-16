# Bob ORCHESTRATE

ORCHESTRATE runs a Bob product through one loop: talk, roadmap, build, check, back to the roadmap. This folder holds its code, every module except M8. M8, the Blueprint & Roadmap, is Bob's `templates/blueprint-roadmap/` and `scripts/blueprint/`.

**Status:** what is running, parked or dropped, and every date, is on [the Blueprint](../docs/blueprint/BLUEPRINT.md), the one status page.

**What it is (D-041):** ORCHESTRATE is Bob's Rule 34. It builds on the native tools (helpers, worktrees, background runs, tab-to-tab messages) and adds only what they lack, in `native/`: the review before merge and the roadmap tick. The other folders (`modules/`, `setup/`, `wiring/`, and `ao/` apart from the rules, reviewer and roadmap pieces `native/` reuses) hold the earlier engine, which is kept but not run.

## Rules for this folder
- **Code:** plain Node with **no dependencies**, written as ES modules (`.mjs`). Tests sit beside the code as `*.test.mjs`. Run them with `node --test $(find orchestrate -name '*.test.mjs')`.
- **Generic only:** this folder is part of public Bob. It holds no product names, numbers, accounts, keys or machine paths. Everything particular to one product or one owner (its rules entry, its accounts, its schedule) lives in that product's own repo or the owner's private setup, and is read as data.
- **Folders:** each module folder has one writer, listed in `LANES.md`. Never edit another lane's folder.
- **Test first:** every safety rail is proven on a test repo and test product before it touches a real product.
- **Secrets:** never read a secrets file or print a key.
- **Audits:** every change to a check is Tier 1. Each milestone ends with a fresh audit, by a session that did none of the work, repeated until 0 Material.
- **Merging:** branch, pull request, CI green, then merge. Bob's `main` takes no direct pushes.
