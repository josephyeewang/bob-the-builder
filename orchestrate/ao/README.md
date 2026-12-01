# The AO layer

The owner's own layer on top of an off-the-shelf agent orchestrator (Orchestrator.inc's agent-orchestrator, "AO"), which takes a task to a merged pull request. AO runs the workers; this folder adds what it lacks: Bob's rules for workers and the planner, a review stamp before merge, a merge gate, a guard on `main`, and the roadmap update after a merge. The home-made engine in `../modules/` is parked; pieces here reuse its tested code where they can.

Same rules as the rest of `orchestrate/` (see `../README.md`): plain Node ES modules, no dependencies, tests beside the code, and nothing particular to one product or owner. Per-product values (allowed logins, repo names) are read as data.

| Folder | What it is | Status |
|---|---|---|
| `main-guard/` | A GitHub Action a product repo installs: a push to `main` by anyone not allowed is put back and reported in an issue. Install steps in its README. | Built |
| `rules/` | `worker-rules.md` and `planner-rules.md`, the rules files AO hands its workers and its orchestrator, generated from Bob's own worker and Lead wording by `generate.mjs` (`--check` to compare). | Built |
| `front-door/` | The `/idea` skill and `idea.mjs`: plan an idea as cards, read it back, start each card in AO on the owner's Go, and answer "where are we?". Its README has the files and `.bob/ao.json`. | Built |
| `setup/` | Runs AO headless as the builder user under launchd (pinned version, every telemetry, cloud, update and tunnel switch off) and a read-only daily safety check (`ao-setup.mjs doctor`). Its README has the source citations. | Built |
| `blueprint/` | Blueprint roadmap rows for AO cards, and `tick-row.mjs`, which the merge gate runs after a merge to mark the card's row done. | Built |

Run the tests with `node --test $(find orchestrate/ao -name '*.test.mjs')`.
