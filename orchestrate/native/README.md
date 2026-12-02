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

## `codex/` — a Codex worker for one card

Claude Code's helper sessions are Claude-only. `codex-card.mjs` lets Codex take one card under the same worker rules and the same review (P8.3, "any AI, interchangeably").

```
node orchestrate/native/codex/codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]
```

- Checks first that the repo is not in a temp folder (Codex's sandbox keeps it out of those), that origin is one GitHub repository and every address a fetch from or push to origin really uses (`git remote get-url [--push] --all origin`, so after any `pushurl`, `insteadOf` or `pushInsteadOf`) is that same repository, and that `codex/<slug>` exists neither locally nor on origin. Then makes a worktree `<repo>/.claude/worktrees/codex-<slug>` on branch `codex/<slug>` from a freshly fetched `origin/<base>` (the slug is the card file's name).
- Runs `codex exec` there with `../ao/rules/codex-worker-rules.md` plus the card as the prompt, and a time limit. The settings are always explicit:
  - none of the owner's Codex setup: `--ignore-user-config` (so no MCP servers, whose tools run outside the sandbox, no hooks, instructions, profiles or project trust; sign-in still works) and `--ignore-rules`. With no trust entry, a repo's own `.codex/config.toml` is refused as untrusted;
  - a permissions profile, `codex_card`, passed with `-c` and built on Codex's `:workspace` profile. `--sandbox workspace-write` alone lets Codex read every file on the machine, and anything it can read it can copy into the change in a form gitleaks doesn't spot (reversed, or compressed and encoded). So the home folder is unreadable except: the worktree (write), the repo's git folder (read, for git status and diff) and the version-manager folders in `HOME_TOOLCHAIN` (`.nvm`, `.volta`, `.asdf`, mise, fnm, pyenv, rbenv, rustup; read, if present). `/tmp`, `$TMPDIR`, the Mac's per-user temp folder by its real path (in case `TMPDIR` is unset) and `/private/var/tmp` are unreadable too (other sessions' files are there), and so are Homebrew's global npm config files; Codex writes only to the worktree and a fresh run temp folder (outside the worktree, set as `TMPDIR` and npm's cache for Codex's shell, deleted after the run). No network. gitleaks is the backstop, not the barrier. `--sandbox` is refused, because it would replace the profile;
  - how home is denied: entry by entry, on the way down from home to each kept folder (`permissionsFilesystem`). Denying home whole and re-allowing the kept folders doesn't work in codex-cli 0.172.0: git and node look at every folder above the one they work in, and a denied folder can't even be looked at. So the folders on the way can be listed (names only), and a file made in one of them after the run starts would be readable: the runner lists those folders before and after, and stops (nothing pushed) if anything new appeared, naming it. Codex can't make entries there, so anything new came from outside. Inside, `HOME_DENY` (SSH, cloud and GitHub sign-ins, Codex's and Claude's folders, `.netrc`, git credentials, Docker, Kubernetes, GnuPG, registry tokens, the Keychains folder, browser profiles) and `.env`, `.dev.vars`, `npmrc`, `.npmrc` and `pip.conf` files stay denied as a second layer. The repo's git folder is readable, so a token written into its config would be too;
  - approvals never, and a basic shell environment with no keys;
  - the account's extras off: ChatGPT apps, plugins, web search, image generation, browser and computer use, hooks, and MCP servers (Codex's built-in `list_mcp_resources` tools remain, with no server behind them).
  - Not off: Codex itself (not the commands it runs) still reads the owner's global `AGENTS.md` and skills from its own home folder (`~/.codex`). No setting of codex-cli 0.172.0 turns those off; only a separate Codex home folder per run would, and that needs a copy of the sign-in file.
  - Codex runs in its own process group, killed whole when it ends (on success too). A command can leave the group (`setsid`), so after Codex ends the runner also asks the macOS sandbox which processes are still under this run's profile (`sweepLeftovers`): the profile denies one marker file inside the run temp folder, and only this run's sandbox both may write that folder and may not read that file. Any found are killed, and the run stops, nothing pushed, since a worker has no reason to leave a process behind. Two guards keep it from touching anything else: only processes started after Codex are counted, and if the marker file is gone nothing is killed. It needs `/usr/bin/python3` (to call `sandbox_check`) and runs on a Mac only; elsewhere the run stops. (A per-run environment variable can't be used: macOS's `ps` doesn't show other processes' environment. `lsof +D` missed an escaped process that had left the folder.) No `GIT_*` variable of the caller's reaches git, gh, codex or gitleaks; the ones wanted are set on purpose.
  - Checked with real runs on codex-cli 0.172.0 (1–2 Dec 2026): it signed in and listed no MCP, app, web or plugin tool; a repo `.codex/config.toml` with an MCP server did not start it. On a planted fake home, files outside the allow-list (`.vercel`, shell history, a Dropbox folder, a sibling of the repo, the repo's own `.env`) could not be read, nor `/tmp` or `$TMPDIR`; the worktree, the run temp folder and a toolchain folder could; git status, git log and node on a worktree file worked; the worktree's `.git` file could not be written; there was no network. A real `codex exec` in the real home agreed, and a background job it left behind did not survive it. On 2 Dec a `perl` `setsid` escape survived the group kill under both `codex sandbox` and a real `codex exec`; the sweep found it, and only it, and killed it. `codex-card.test.mjs` repeats the fake-home check with `codex sandbox` wherever codex is installed, so a codex upgrade that ignores a renamed key fails a test.
  - Before every run, `codexArgProblems` refuses a bypass flag in either `--flag` or `--flag=value` form, any short flag but a lone `-c` (so no joined `-sX`), any `--sandbox` or `--remote…`, any `-c` override other than these, any of these missing (so the deny list can't be dropped), and a missing `--ignore-user-config` or `--ignore-rules`. The tests check each of these forms (design §16.4).
- Commits what Codex changed, because Codex can't: its sandbox keeps git's own folder read-only (checked with codex-cli 0.172.0; `git add` fails on `index.lock`).
  - Every git call from the worktree on runs with no hooks, no fsmonitor and no global or system git config. So nothing Codex wrote runs outside its sandbox.
  - The owner's name and e-mail are read once, before Codex runs.
  - The push signs in through gh, which also runs with no global or system git config.
- Before committing, it refuses the run if:
  - any changed path, old or new, is under `.github/workflows/`, or is a file a tool runs or obeys by itself: `.claude/settings*.json`, `.claude/hooks/`, `.claude/agents/`, `.vscode/tasks.json`, `.vscode/settings.json`. The list is NUL-separated with no rename detection, so a quoted non-ASCII name or a rename can't hide one;
  - any change is a submodule pointer or nested repository (mode 160000), or touches `.gitmodules`;
  - gitleaks finds a secret in the change (read as text, so a `-diff` or binary-looking file is scanned too) or in Codex's report. gitleaks runs from an empty folder with an explicit config of its default rules, so no `.gitleaks.toml` or `GITLEAKS_CONFIG` can loosen it.
- Then pushes `codex/<slug>` and opens one pull request with `gh pr create --repo <owner/name>`, titled `[codex] <card title>`. The body puts the card first, so a reviewer that reads only the start always has the brief; Codex's report comes last, cut to 3,000 characters, labelled "Codex's own account, unverified", in a code block whose fence is longer than any run of backticks in it, so it can't break out. Prints the link, then removes the worktree (the branch is on origin).
- The workflow refusal covers only `.github/workflows/`. In a repository whose pull-request workflows use secrets, a script those workflows run is still a way in; the owner decides which repositories get Codex cards.
- Never merges. Review before merge is `native/review/review-pr.mjs`. It stops with a reason, and leaves the worktree for inspection, if Codex fails, times out, changes nothing, leaves a process running, touches `.github/workflows/`, a self-running file or a submodule, leaks a secret, or something new appears beside the worktree's folders. The message says to read the leftover worktree but not run its scripts or open it in a tool that runs project settings.
- The Codex rules file is generated with the other rules files by `../ao/rules/generate.mjs` (`--check` compares). It is the same worker wording with the hand-in swapped: the runner commits, pushes and opens the pull request. There is no hand-written copy.
- Tests: `codex-card.test.mjs`. Most use fake git, gh, codex and gitleaks. Several run real git against a local test repo (allowed in a temp folder for the test only), with a fake Codex editing the worktree: a clean change is pushed with no repo hook run; a non-ASCII workflow file is refused; a workflow renamed out of its folder is refused; a `pushurl`, `insteadOf` or `pushInsteadOf` sending the push elsewhere is refused; a nested repository and a `.gitmodules` file are refused. When codex is installed, one runs the real `codex sandbox` on a fake home, and one has a command escape with `setsid` under it and checks the sweep finds and kills it and nothing else. One runs real gitleaks when it is installed: a planted `.gitleaks.toml` does not hide a secret.
- Needs `gitleaks` on the PATH; without it, every run stops before the commit.
