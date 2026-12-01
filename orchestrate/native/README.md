# ORCHESTRATE, native

ORCHESTRATE as Bob in the owner's normal Claude and Codex tabs, with no Orchestrator.inc (AO), no `/idea` and no robot logins (design §0.1, 1 Dec 2026). Each folder here reuses the built pieces under `orchestrate/ao/` and `orchestrate/modules/` by import.

## review/ — the review before every merge

Helpers open pull requests; the main tab merges. Before a merge, a fresh reviewer reads exactly the pull request's current head and posts a green or red `bob/review` status on that commit. It is the AO reviewer (`ao/review/review.mjs`) as it is: a clean temp copy of the head, `claude -p --restricted` with read-only tools, M5's fixed checklist (which now names every Quality leg: a fix's failing test, "does it load", dead or duplicate code, and for screens the locked design, accessibility and the ~1 s speed budget). The brief is the pull request's description. It runs as your own `gh` login on any repository that login can read, needs no config file and prints instead of alerting.

| Command | What it does |
|---|---|
| `node orchestrate/native/review/review-pr.mjs <owner/repo> <pr>` | Reviews that pull request's head. Prints `0 Material — stamped <sha7>` or the findings (also posted on the pull request). Exit 0 or 1. |
| `node orchestrate/native/review/review-pr.mjs --open <owner/repo>...` | Timer mode: reviews every open pull request with green checks and no review result at its head (pull requests from Codex or other tabs). |
| `node orchestrate/native/review/merge-pr.mjs <owner/repo> <pr>` | Squash-merges, naming the head (`--match-head-commit`), only when the checks are green and `bob/review` passed on that exact head. Otherwise prints why. |
| `node orchestrate/native/review/tick-row-native.mjs <repo-path> <row-id> --pr <owner/repo#n> --sha <merge commit>` | After the merge (and a pull of main), marks that roadmap row done with a receipt and rebuilds the Blueprint page. Commit the files it names. |
| `node orchestrate/native/review/launchd.mjs <owner/repo>... [--every 600]` | Prints a launchd job for the timer mode. It installs nothing. |

- **Settings:** none needed. `~/.bob/review.json` may set `{"model": "opus", "effort": "high"}` (those are the defaults). Stamps and notes go in `~/.bob/review/`.
- **A repository with no checks at all:** add `--allow-no-checks` to `review-pr.mjs` and `merge-pr.mjs`; the reviewer is told nothing ran.
- **After-merge flag (template only):** copy `review/after-merge-check.yml` and `review/after-merge-check.mjs` into a product's `.github/workflows/`. On each push to main it opens an issue when the merged pull request's head had no `bob/review` success. It undoes nothing.
- **What `merge-pr.mjs` trusts:** the `bob/review` status on GitHub, which any login with write access could post. Here every tab runs as the owner and helpers never merge, so that is the line held; the after-merge flag catches a merge that went around it.
