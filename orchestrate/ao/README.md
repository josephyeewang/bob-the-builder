# The AO layer

**Mostly parked; three pieces still run.** This layer was built to sit on top of an outside orchestrator (AO), and that way of working is parked: kept, not run. Still running today, because `../native/` uses them: `rules/` (the helper rules every helper reads first, `worker-rules.md`, and their generator), `review/` (the reviewer that `native/review/` calls before every merge) and `blueprint/` (writing roadmap rows and landing them), along with the small GitHub, lock and timer helpers in `gate/` and the settings reader in `front-door/config.mjs` that `native/` imports. Everything else below (AO itself, its `/idea` front door, its merge gate, the `main` guard, the upstream build and setup) is history. What ORCHESTRATE is and where each part lives: [`../README.md`](../README.md).

The owner's own layer on top of an off-the-shelf agent orchestrator (Orchestrator.inc's agent-orchestrator, "AO"), which takes a task to a merged pull request. AO runs the workers; this folder adds what it lacks: Bob's rules for workers and the planner, a review stamp before merge, a merge gate, a guard on `main`, and the roadmap update after a merge. The home-made engine in `../modules/` is parked; pieces here reuse its tested code where they can.

Same rules as the rest of `orchestrate/` (see `../README.md`): plain Node ES modules, no dependencies, tests beside the code, and nothing particular to one product or owner. Per-product values (allowed logins, repo names) are read as data.

| Folder | What it is | Status |
|---|---|---|
| `main-guard/` | A GitHub Action a product repo installs: a push to `main` by anyone not allowed is put back and reported in an issue. Install steps in its README. | Built |
| `rules/` | Two generated files (`generate.mjs` writes them; `--check` compares). `worker-rules.md` is live: it is the helper rules, which every helper reads first (Rules 34 and 35). `planner-rules.md` is parked: nothing reads it, and its first line says so; it was the rules file AO handed its orchestrator, kept in step with the Lead wording so the layer can be picked up again. | `worker-rules.md` runs today; `planner-rules.md` parked |
| `front-door/` | The `/idea` skill and `idea.mjs`: plan an idea as cards, read it back, start each card in AO on the owner's Go, and answer "where are we?". Its README has the files and `.bob/ao.json`. | Built |
| `upstream/` | Our build of AO's background program from its pinned source, with small patches that turn telemetry, the tunnel, self-updates, the random-port move and the cloud off in the code (`build.mjs`). Also the owner's weekly check for a newer AO, which alerts once per version and installs nothing (`check-update.mjs`). | Built |
| `setup/` | Runs our AO build headless as the builder user under launchd (every telemetry, cloud, update and tunnel switch also off) and a read-only daily safety check (`ao-setup.mjs doctor`), which also checks the running program's sha256 against the recorded build. Its README has the source citations. | Built |
| `blueprint/` | Blueprint roadmap rows for AO cards; `tick-row.mjs`, which the merge gate runs after a merge to mark the card's row done; and `land-roadmap.mjs`, which Go and the gate use to push roadmap files straight to the base branch as the owner (L1375). | Built |

Run the tests with `node --test $(find orchestrate/ao -name '*.test.mjs')`.
