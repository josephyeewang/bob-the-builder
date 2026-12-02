# ORCHESTRATE, native

Since the 1 Dec 2026 re-plan (design v4 §0.1), ORCHESTRATE is Bob always on in the owner's normal Claude and Codex tabs, built on native Claude Code with no extra machinery. Each folder here is one small native piece.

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
