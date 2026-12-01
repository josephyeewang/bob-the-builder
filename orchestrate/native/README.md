# ORCHESTRATE on native tools

ORCHESTRATE as "Bob, always on, in his normal Claude/Codex tabs" (design §0.1, 1 Dec 2026), built on each AI's own tools. One section per folder; each folder's section is kept by that folder's builder.

## `codex/` — a Codex worker for one card

Claude Code's helper sessions are Claude-only. `codex-card.mjs` lets Codex take one card under the same worker rules and the same review (P8.3, "any AI, interchangeably").

```
node orchestrate/native/codex/codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]
```

- Checks first that the repo is not in a temp folder (Codex's sandbox keeps it out of those), that origin is one GitHub repository and every address a push to origin really goes to (`git remote get-url --push --all origin`, so after any `pushurl`, `insteadOf` or `pushInsteadOf`) is that same repository, and that `codex/<slug>` exists neither locally nor on origin. Then makes a worktree `<repo>/.claude/worktrees/codex-<slug>` on branch `codex/<slug>` from a freshly fetched `origin/<base>` (the slug is the card file's name).
- Runs `codex exec` there with `../ao/rules/codex-worker-rules.md` plus the card as the prompt, and a time limit. The settings are always explicit:
  - none of the owner's Codex setup: `--ignore-user-config` (so no MCP servers, whose tools run outside the sandbox, no hooks, instructions, profiles or project trust; sign-in still works) and `--ignore-rules`. With no trust entry, a repo's own `.codex/config.toml` is refused as untrusted;
  - a permissions profile, `codex_card`, passed with `-c` and built on Codex's `:workspace` profile. `--sandbox workspace-write` alone lets Codex read every file on the machine, so a secret could be copied into the change in a form gitleaks doesn't spot (reversed, or compressed and encoded). The profile makes the home folder's secret stores unreadable: `HOME_DENY` in `codex-card.mjs` (SSH, cloud and GitHub sign-ins, Codex's and Claude's own folders, `.netrc`, git credentials, Docker, Kubernetes, GnuPG, package-registry tokens, the Keychains folder, browser profiles) and `.env` files anywhere under home. It is the kind of list a personal Codex profile keeps; add to it there, in one place. Also no network; `/tmp` and `$TMPDIR` read-only; writes only to the worktree and a fresh run temp folder (outside the worktree, set as `TMPDIR` for Codex's shell, deleted after the run). `--sandbox` is refused, because it would replace the profile;
  - approvals never, and a basic shell environment with no keys;
  - the account's extras off: ChatGPT apps, plugins, web search, image generation, browser and computer use, hooks, and MCP servers (Codex's built-in `list_mcp_resources` tools remain, with no server behind them).
  - Not off: Codex still reads the owner's global `AGENTS.md` and skills from its own home folder (`~/.codex`). No setting of codex-cli 0.172.0 turns those off; only a separate Codex home folder per run would, and that needs a copy of the sign-in file.
  - Checked with real runs on codex-cli 0.172.0 (1 Dec 2026): it signed in and listed no MCP, app, web or plugin tool; a repo `.codex/config.toml` with an MCP server did not start it. With fake secrets planted at the denied paths of a test home, every read failed ("Operation not permitted") while an ordinary file there read fine; writes to `/tmp` and to the real temp folder failed; the run temp folder was writable; there was no network; and the session record's `permission_profile` listed each deny.
  - Before every run, `codexArgProblems` refuses a bypass flag in either `--flag` or `--flag=value` form, any short flag but a lone `-c` (so no joined `-sX`), any `--sandbox` or `--remote…`, any `-c` override other than these, any of these missing (so the deny list can't be dropped), and a missing `--ignore-user-config` or `--ignore-rules`. The tests check each of these forms (design §16.4).
- Commits what Codex changed, because Codex can't: its sandbox keeps git's own folder read-only (checked with codex-cli 0.172.0; `git add` fails on `index.lock`).
  - Every git call from the worktree on runs with no hooks, no fsmonitor and no global or system git config. So nothing Codex wrote runs outside its sandbox.
  - The owner's name and e-mail are read once, before Codex runs.
  - The push signs in through gh.
- Before committing, it refuses the run if:
  - any changed path, old or new, is under `.github/workflows/`. The list is NUL-separated with no rename detection, so a quoted non-ASCII name or a rename can't hide one;
  - any change is a submodule pointer or nested repository (mode 160000), or touches `.gitmodules`;
  - gitleaks finds a secret in the change (read as text, so a `-diff` or binary-looking file is scanned too) or in Codex's report. gitleaks runs from an empty folder with an explicit config of its default rules, so no `.gitleaks.toml` or `GITLEAKS_CONFIG` can loosen it.
- Then pushes `codex/<slug>` and opens one pull request with `gh pr create --repo <owner/name>`, titled `[codex] <card title>`, with Codex's report and the card in the body. Prints the link.
- The workflow refusal covers only `.github/workflows/`. In a repository whose pull-request workflows use secrets, a script those workflows run is still a way in; the owner decides which repositories get Codex cards.
- Never merges. Review before merge is `native/review/review-pr.mjs`. It stops with a reason, and leaves the worktree for inspection, if Codex fails, times out, changes nothing, touches `.github/workflows/` or a submodule, or leaks a secret.
- The Codex rules file is generated with the other rules files by `../ao/rules/generate.mjs` (`--check` compares). It is the same worker wording with the hand-in swapped: the runner commits, pushes and opens the pull request. There is no hand-written copy.
- Tests: `codex-card.test.mjs`. Most use fake git, gh, codex and gitleaks. Several run real git against a local test repo (allowed in a temp folder for the test only), with a fake Codex editing the worktree: a clean change is pushed with no repo hook run; a non-ASCII workflow file is refused; a workflow renamed out of its folder is refused; a `pushurl`, `insteadOf` or `pushInsteadOf` sending the push elsewhere is refused; a nested repository and a `.gitmodules` file are refused. One runs real gitleaks when it is installed: a planted `.gitleaks.toml` does not hide a secret.
- Needs `gitleaks` on the PATH; without it, every run stops before the commit.
