# ORCHESTRATE, native

Since the 1 Dec 2026 re-plan (design v4 §0.1), ORCHESTRATE is Bob always on in the owner's normal Claude and Codex tabs, built on native Claude Code with no extra machinery. Each folder here is one small native piece.

## usage/ — slow down before the usage limit

**What and why.** Work slows down before the subscription limit, so it never hits the wall (design v4 §5.4). Claude Code hands out usage in one place only: the status line's input (`rate_limits.five_hour` and `rate_limits.seven_day`, each with a percent used and a reset time). Hooks are not given it. So the status line saves it to a file, and a hook reads the file.

| File | Does |
|---|---|
| `save-usage.mjs` | Reads the status line's input on stdin and saves the two windows and the time to `~/.bob/usage.json` (mode 0600, written atomically). Prints nothing; any error exits 0. Writes nothing before a session's first answer (no usage yet). An unchanged reading under 30 seconds old is not rewritten. Within one window it keeps the higher figure, so an idle tab's older figure cannot lower a busier tab's. |
| `band.mjs` | Reads the file and works out the band: green, amber, red or unknown. The rules are M11's `bands()` (`modules/M11-dispatcher/usage.mjs`), imported; the lines are the sample rules file's `usage:` block (`modules/M10-rules/fixtures/policy.yaml`; a test fails if they drift). A reading over 15 minutes old, a missing or broken file, or a reading from the future is **unknown**. A window that is missing, or whose reset time has passed, is ignored; both ignored is unknown. `node band.mjs` prints one line, such as `usage: amber (5-hour 82%, resets 14:10)`. |
| `usage-hook.mjs` | The Claude Code hook. At session start and on each prompt, tells Claude the band in plain words (green says nothing; unknown counts as amber). Before a new helper starts (the Agent tool): red blocks it (exit 2, with the reason); amber lets it through with a warning to Claude and to the owner. Never returns "allow", so the normal permission rules still apply. Any error exits 0. |

| Band | Trigger (any one; M11 rules) | What Claude is told |
|---|---|---|
| green | under every line below | nothing |
| amber | 5-hour ≥ 70%, week ≥ 70%, or weekly pace above 0.85; or unknown | "usage amber: don't start new parallel helpers; finish and review current work" |
| red | 5-hour ≥ 80%, week ≥ 85%, or weekly pace above 1.0 | "usage red: hold new building; reviews and audits of finished work may continue"; new helpers are blocked |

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
     { "matcher": "Agent", "hooks": [{ "type": "command", "command": "node \"<bob>/orchestrate/native/usage/usage-hook.mjs\"" }] }
   ]
   ```
3. Check: `node "<bob>/orchestrate/native/usage/band.mjs"` prints the band.

**Known limits.**
- An idle tab's status line still shows the figure from its last answer. Within one window the file keeps the higher figure, but a lone idle tab can keep a reading looking fresh. A new window always replaces the old one.
- Every tab on the Mac shares one file, so this assumes one signed-in account at a time.
- Red blocks every new helper, review helpers included; a review or audit can still run in the tab itself.
- A Node script takes about 55 ms just to start on the test Mac, so the save cannot finish in under 50 ms; running it in the background keeps it off the status line's time.

Tests: `node --test orchestrate/native/usage/*.test.mjs`.
