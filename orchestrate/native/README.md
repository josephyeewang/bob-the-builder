# ORCHESTRATE, native

Since the 1 Dec 2026 re-plan (design v4 §0.1), ORCHESTRATE is Bob always on in the owner's normal Claude and Codex tabs, built on native Claude Code with no extra machinery. Each folder here is one small native piece.

## review/ — the review before every merge

Helpers open pull requests; the main tab merges. Before a merge, a fresh reviewer reads exactly the pull request's current head and posts a green or red `bob/review` status on that commit. It is the AO reviewer (`ao/review/review.mjs`) as it is: a clean temp copy of the head, `claude -p --restricted` with read-only tools, M5's fixed checklist (which now names every Quality leg: a fix's failing test, "does it load", dead or duplicate code, and for screens the locked design, accessibility and the ~1 s speed budget). The brief is the pull request's description. It runs as your own `gh` login on any repository that login can read, needs no config file and prints instead of alerting.

| Command | What it does |
|---|---|
| `node orchestrate/native/review/review-pr.mjs <owner/repo> <pr>` | Reviews that pull request's head. Prints `0 Material — stamped <sha7>` or the findings (also posted on the pull request). Exit 0 or 1. A Material verdict is final for that commit: running it again refuses until a new commit is pushed, and a new commit with exactly the same files, in any pull request of the repository, is refused too. The verdict is kept in `~/.bob/review/state/material/` before the red status is posted, so a status that fails to post can't let the commit be reviewed again. A review that could not finish posts nothing and may be run again. If GitHub shows no Material verdict for a head this Mac kept one for (the post failed, say), running it again posts the red status, and the findings comment if it is missing, before refusing. After a Material verdict the next review is not cold: the earlier Material findings go into its brief, it must say for each whether the new head resolves it, and one it leaves out means the review could not finish while one it calls unresolved is Material. The earlier findings are your login's findings comments on this pull request and on every other pull request, open or closed, from the same branch (closing a pull request and opening a new one from the branch does not start cold), this Mac's kept verdicts for those, and this Mac's kept verdicts for the same diff by git's patch id (the same change sent again from a new branch, spacing aside). A finding called "not resolved" is kept as the original finding, so it is asked once next time. More than 30 earlier findings is refused, not cut, since one left out would never be answered: review that change by hand. A head whose commit message carries a CI skip marker is refused: GitHub ran no workflow on it, so a check such as a deploy preview could be all that shows and look green. The reviewer is also told that a change to a displayed number, a score, money or a data pipeline without the `tier-1` label is Material ("needs the Tier-1 audit; add the tier-1 label"). The pass records the merge base the reviewer's diff actually started from, and a base branch name the pass can't record whole (too long, or with characters other than letters, digits and `. _ / -`) is refused before reviewing. |
| `node orchestrate/native/review/review-pr.mjs --open <owner/repo>... [--base <branch>]` | Timer mode: reviews every open pull request into the default branch (or `--base`) with green checks and no review result at its head (pull requests from Codex or other tabs). A refusal or error for a head is printed once, not on every run. |
| `node orchestrate/native/review/merge-pr.mjs <owner/repo> <pr> [--base <branch>]` | Squash-merges, naming the head (`--match-head-commit`), only a pull request into the default branch (or `--base`) whose checks are green and whose head's newest `bob/review` is a success posted by your own login in a review's own words (`0 Material on this commit (reviewer) base=<branch>@<merge base>`, or `(auditor)`), with no Material verdict on it. The pass names the base branch and the commit the reviewed diff started from: a stacked pull request passed against `feat-a` and then retargeted to main (where it would merge all of `feat-a`) is refused, and so is one whose base branch was rewritten under it; `review-pr.mjs` reviews either again. A pull request carrying the `tier-1` label needs the auditor's pass: a label added after a reviewer's pass means running `review-pr.mjs` again for an audit. A head whose commit message carries a CI skip marker is refused, and so is a title carrying one. The squash commit's subject is `<title> (#n)` and its body `Reviewed at <sha12> (bob/review).`, so no commit message of the branch is carried into main. Otherwise prints why. |
| `node orchestrate/native/review/tick-row-native.mjs <repo-path> <row-id> --pr <owner/repo#n> --sha <merge commit>` | After the merge (and a pull of main), marks that roadmap row done with a receipt and rebuilds the Blueprint page. Commit the files it names. |
| `node orchestrate/native/review/launchd.mjs <owner/repo>... [--every 600]` | Prints a launchd job for the timer mode. It installs nothing. |

- **Settings:** none needed. `~/.bob/review.json` may set `{"model": "opus", "effort": "high"}` (those are the defaults). Stamps and notes go in `~/.bob/review/`.
- **A repository with no checks at all:** add `--allow-no-checks` to `review-pr.mjs` and `merge-pr.mjs`; the reviewer is told nothing ran. Both refuse it when the base branch or the head has workflow files, or the head has any check suite, since checks may still appear.
- **More than 100 checks:** gh reads at most 100, so a longer list is refused rather than called green.
- **After-merge flag (template only):** copy `review/after-merge-check.yml` and `review/after-merge-check.mjs` into a product's `.github/workflows/`, and set the repository variable `BOB_REVIEW_LOGINS` to your GitHub login (any letter case). Until it is set, every merge is flagged.
  - On each push to main it compares main before and after the push and judges every commit the push added, not only the last one. A commit a merged pull request made needs that pull request's head to carry your `bob/review` pass with no Material verdict. A commit no pull request made may change only the roadmap files `tick-row-native.mjs` writes (`docs/blueprint/rows/` and `docs/blueprint/BLUEPRINT.md`, set as `TICK_PATHS`), and may not be a merge commit. So code pushed straight to main and then a roadmap tick is still flagged.
  - Also flagged: a forced push, a push with no earlier commit to compare with, and anything too long to read in one go (250 or more commits, 300 or more files in one commit, or 100 or more statuses on a head). One issue names every offending commit. The pass must also be from the auditor on a Tier 1 pull request (`TIER1_LABELS`), against this branch, from a merge base in the branch the merge landed on. GitHub can take a few seconds to link a merge to its pull request, so a commit with none is looked up three times.
  - To check another branch, change both `branches` and `CHECK_BRANCH` in the template.
  - It is advisory: it catches a mistake, not someone set on getting around it, because the same push can change the workflow or its script. A merge made with a workflow's `GITHUB_TOKEN` starts no workflow run, so it is not checked at all. A push whose commit message carries a CI skip marker starts no run either, but it is not lost: each run compares from the last commit a successful run of the workflow checked (`CHECK_WORKFLOW`, needing `actions: read`), not only from the push's own start, so the next push that runs examines the skipped commits too, and so are those of a run that failed. It undoes nothing.
- **What `merge-pr.mjs` trusts:** a `bob/review` success only when your own login (`gh api user`) posted it, in a review's own words. A status's name proves nothing: anyone with write access, or a workflow in the pull request using its `GITHUB_TOKEN`, can post one under the same name. Only your login counts, not everyone with write access. The login check keeps out other people and other workflows, not your own machine: any process signed in as your `gh` login can post the status too (an accepted limit). The after-merge flag applies the same rule, using `BOB_REVIEW_LOGINS`. It catches a merge that went around `merge-pr.mjs`, but it does not stop one; only branch protection on GitHub could do that.


## usage/ — slow down before the usage limit

**What and why.** Work slows down before the subscription limit, so it never hits the wall (design v4 §5.4). Claude Code hands out usage in one place only: the status line's input (`rate_limits.five_hour` and `rate_limits.seven_day`, each with a percent used and a reset time). Hooks are not given it. So the status line saves it to a file, and a hook reads the file.

| File | Does |
|---|---|
| `save-usage.mjs` | Reads the status line's input on stdin and saves the two windows and the time to `~/.bob/usage.json` (mode 0600, written atomically). Prints nothing; any error exits 0. Writes nothing before a session's first answer (no usage yet). An unchanged reading under 30 seconds old is not rewritten. Several tabs share the file, so window by window: a new window that has already reset is dropped; one that resets earlier than the saved one never replaces it; within one window the higher figure is kept; a window that is there but unreadable, or whose reset time is further away than the window is long, is saved as `malformed` (read as unknown, never as 0%), but never replaces a good one still running. |
| `band.mjs` | Reads the file and works out the band: green, amber, red or unknown. The rules are M11's `bands()` (`modules/M11-dispatcher/usage.mjs`), imported; the lines are the sample rules file's `usage:` block (`modules/M10-rules/fixtures/policy.yaml`; a test fails if they drift). A reading over 15 minutes old (the hook says this one softly: "usage reading is old; it refreshes after this reply", still amber), a missing or broken file, or a reading from the future is **unknown**. A window that cannot be read (`malformed`, or a reset further away than the window is long) gives the worse of the other window's band and unknown: red still shows as red, anything below it becomes unknown. A figure at or above 100% counts as 100% (red). A window that is missing, or whose reset time has passed, is ignored; both ignored is unknown. `node band.mjs` prints one line, such as `usage: amber (5-hour 82%, resets 14:10)`. |
| `usage-hook.mjs` | The Claude Code hook. At session start and on each prompt, tells Claude the band in plain words (green says nothing; unknown counts as amber). Before a new helper starts (the Agent tool; `Task` is its earlier name), in red a **building** helper is blocked (exit 2, with the reason): one whose type is `bob-helper`, or one that asks for its own worktree or to run remotely (`isolation: "worktree"` or `"remote"`; remote work is still building, on the same account). `bob-helper` is defined in PR #709 (`agents/bob-helper.md`). Every other helper in red (reviewers, explorers, audits) gets a warning, not the block: building stops, reviews keep running (design v4 §5.4). Amber lets every helper through with a warning to Claude and to the owner. Never returns "allow", so the normal permission rules still apply. Any error exits 0. |

| Band | Trigger (any one; M11 rules) | What Claude is told |
|---|---|---|
| green | under every line below | nothing |
| amber | 5-hour ≥ 70%, week ≥ 70%, or weekly pace above 0.85; or unknown | "usage amber: don't start new parallel helpers; finish and review current work" |
| red | 5-hour ≥ 80%, week ≥ 85%, or weekly pace above 1.0 | "usage red: hold new building; reviews and audits of finished work may continue"; new building helpers (`bob-helper`, or any helper in its own worktree or running remotely) are blocked; reviewers, explorers and audits still start, with a warning |

**Switching it on (by hand; nothing here installs itself).** Replace `<bob>` with the full path of the Bob folder.

1. In the status line script, right after the line that reads its input into a variable (`input=$(cat)`), add:
   ```bash
   printf '%s' "$input" | node "<bob>/orchestrate/native/usage/save-usage.mjs" >/dev/null 2>&1 &
   ```
   It runs in the background, so the status line is not slowed.
2. In `~/.claude/settings.json`, add these to `"hooks"` (merge with any hooks already there):
   ```json
   "SessionStart": [
     { "hooks": [{ "type": "command", "command": "node \"<bob>/orchestrate/native/usage/usage-hook.mjs\"" }] }
   ],
   "UserPromptSubmit": [
     { "hooks": [{ "type": "command", "command": "node \"<bob>/orchestrate/native/usage/usage-hook.mjs\"" }] }
   ],
   "PreToolUse": [
     { "matcher": "Agent|Task", "hooks": [{ "type": "command", "command": "node \"<bob>/orchestrate/native/usage/usage-hook.mjs\"" }] }
   ]
   ```
3. Check: `node "<bob>/orchestrate/native/usage/band.mjs"` prints the band.

**Known limits.**
- An idle tab's status line still shows the figure from its last answer. An older or already-reset window never replaces a running one, and within one window the higher figure is kept, but a lone idle tab can keep a reading looking fresh. Only a window that resets later replaces the saved one.
- Two tabs writing at the same moment: the last rename wins, and it is corrected on the busy tab's next status line refresh.
- Usage outside this Mac (claude.ai on the web, other devices) is not seen as it happens. It shows up only when a tab here gets its next answer, because the figures are the account's. With no tab active here, the reading goes stale and reads as unknown.
- Every tab on the Mac shares one file, so this assumes one signed-in account at a time.
- If Anthropic resets a window partway through (before its stated reset time), the saved file keeps the old, higher figure until that window's stated reset time, because within one window only the higher figure is kept. Deleting `~/.bob/usage.json` clears it; the next status line refresh saves a fresh reading.
- Red tells building from reviewing only by the helper's type (`bob-helper`) or its own worktree or remote run. A building helper started under another type, without a worktree or remote run, gets the warning, not the block.
- `band.mjs` takes M11's window lengths through M11's `_test` export, its only export of them. A named export is wanted from M11's lane.
- A Node script takes about 55 ms just to start on the test Mac, so the save cannot finish in under 50 ms; running it in the background keeps it off the status line's time.

Tests: `node --test orchestrate/native/usage/*.test.mjs`.
