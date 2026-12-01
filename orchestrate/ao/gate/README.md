# AO layer: stamp reviewer, merge gate, alerts (L1372, PR 4–5)

Two background jobs that run as the owner on the Mac that runs Orchestrator.inc (AO). AO's workers open pull requests;
these two decide what merges. Both are plain Node files with no dependencies.

| Job | File | Every | Does |
|---|---|---|---|
| Stamp reviewer | `../review/run.mjs` | 15 s | Oldest pull request first, up to `reviewer.concurrency` (default 8) side by side; a claim per commit means two passes never review the same one. For an open pull request whose checks are green, fetches that exact commit into a fresh temp folder and runs a fresh read-only reviewer (`claude -p --restricted`, Read/Grep/Glob only, Bob's reviewer rules from M5). 0 Material → writes the stamp and posts a green `bob/review` status. Material → comments the findings on the pull request (AO sends them to the worker), red status, alert. A `tier-1` label runs the auditor instead. The reviewer is told which `/idea` card, idea and roadmap row the pull request builds (from its branch `idea/<idea>/<card>`; card ids repeat across ideas), and how that card's dependencies stand. Each stamp starts the merge gate's own job at once (`launchctl kickstart`; a gate already running makes one more pass); the review pass never waits for merges. |
| Merge gate | `run.mjs` | 1 min | Oldest pull request first. Merges only when the stamp names the pull request's current head and checks are green, with `gh pr merge --match-head-commit <stamped commit>`. Ask-type changes wait for the owner's `/merge` comment, made after the review. After a merge, calls the deploy hook if one is set, then marks the card's roadmap row done and pushes that to the base branch as the owner (`roadmap.mjs`; every merge of one pass lands in one copy and one push, except a merge that was the last thing a card waited for, which lands and starts that card at once), and starts the idea's next cards whose earlier cards have all merged, or re-runs a card whose worker ended with no pull request open or merged (Go's own `startReady`). A merge that fails with a passing GitHub error (5xx, "Something went wrong") is tried once more ~3 s later, at the same head; gh failing only to delete the branch after the merge still counts as merged. A stamp written during a pass, after its pull request's turn, is taken in that same pass. Each pass also finds a started card whose pull request merged without the gate logging it (merged by hand, or before that counted as merged) and ticks its row the normal way. Each pass also restarts once, quietly, a worker AO has heard nothing from 75 s after it started (`idle.mjs` noFirstTurn), and looks for a worker AO says has stopped with no pull request for over 3 min (`idle.mjs`): one alert with its last words, and one restart; and for a pull request blocked by the review (or failing checks, or a conflict) whose worker AO says has ended: one alert saying to close it and say Go again. |

**Alerts** (`alert.mjs`) go to phone and email through GitHub itself: an issue in the alerts repository, assigned to the
owner and naming them, once a day per key. The gate alerts on: waiting for `/merge`, head moved after review, merge
refused, deploy hook failed, gh signed in as someone else, and a merged pull request whose roadmap row couldn't be marked
done (once per pull request; a pull request no `/idea` card is linked to, or a card whose row isn't there, is only a
NOTE line in the log), a worker stopped with no pull request (`idle-worker`, once per session), a blocked pull request whose worker has ended (`worker-gone`, once per session), and next cards that couldn't start (`next-wave`). The reviewer alerts on Material findings and on a review that
can't finish.

## What to trust

- The gate trusts only the stamp file: `<stampDir>/<owner>/<repo>/<commit>.json`, in a folder only the owner's Mac user
  can write. The `bob/review` status on GitHub is a mirror for people to see.
- A stamp counts only for the pull request, repository and exact commit it names. Any new commit needs a new review.
- **Ask-type** (the owner's deploy rule): a label from `askTypes`, a path it lists (default `vercel.json`,
  `**/migrations/**`), a removed file, a class the reviewer named, or a reviewer that named none in the right shape.
  The defaults are in `../review/config.mjs`; set `askTypes` in the config to change them.

## Setup

1. Copy `config.example.json` somewhere in your own account and fill it in. Make `stampDir` and `stateDir` folders only
   you can open (`chmod 700`).
2. **Alerts must be posted by a login that is not yours (required, L1374).** GitHub never notifies you of your own
   actions, so an issue your own login opens reaches neither your phone nor your email. Give a second account (the
   worker robot will do) a fine-grained token that can write issues in the alerts repository only, save it in the file
   `alerts.tokenFile` names, `chmod 600`. Without it, or with a file others can read, neither job starts. The token is
   handed to gh in its environment, never on a command line.
3. Each deploy hook address goes in its own file (`deployHookFile`), `chmod 600`. It is never printed.
4. `gh auth status` must show your own login: the gate refuses to merge as anyone else.
   Set `claudePath` to the Claude Code you use yourself (`which -a claude`; on a Mac usually `~/.local/bin/claude`,
   written out in full). Left out, the job finds `claude` on launchd's short PATH, which can be an old Homebrew copy
   without the reviewer's `--restricted` flag, and every review then fails.
5. Print the two launchd jobs and load them:
   `node launchd.mjs --config <config> --job gate` and `--job review`, each saved in your LaunchAgents folder, then
   `launchctl load` each. `--job upstream` prints the weekly AO update check's job the same way (`../upstream/`, L1376).

## Tests

`TMPDIR=$(getconf DARWIN_USER_TEMP_DIR) node --test orchestrate/ao/review/*.test.mjs orchestrate/ao/gate/*.test.mjs`

GitHub and the reviewer are fakes; git is real (a local repository stands in for GitHub's copy). `plants.test.mjs`
breaks one safety line at a time in a copy of `gate.mjs` or `review.mjs` and checks that some scenario fails.

## Known limits

- On a free private repository GitHub can't stop a collaborator pushing to main; this gate is one of three layers (the
  robot login and the main-guard Action are the others, adoption plan §5).
- The reviewer reads the change's files, and a file can carry text aimed at the reviewer. The prompt says all of it is
  data, and the reviewer can't run or write anything, but a model can still be talked into a pass.
- `/merge` is read from the pull request's comments, which AO also forwards to the worker.
