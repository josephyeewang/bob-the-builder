# ORCHESTRATE on native tools

ORCHESTRATE as "Bob, always on, in his normal Claude/Codex tabs" (design §0.1, 1 Dec 2026), built on each AI's own tools. One section per folder; each folder's section is kept by that folder's builder.

## `codex/` — a Codex worker for one card

Claude Code's helper sessions are Claude-only. `codex-card.mjs` lets Codex take one card under the same worker rules and the same review (P8.3, "any AI, interchangeably").

```
node orchestrate/native/codex/codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]
```

- Checks first that origin is on GitHub and that `codex/<slug>` exists neither locally nor on origin. Then makes a worktree `<repo>/.claude/worktrees/codex-<slug>` on branch `codex/<slug>` from a freshly fetched `origin/<base>` (the slug is the card file's name).
- Runs `codex exec` there with `../ao/rules/codex-worker-rules.md` plus the card as the prompt, and a time limit. The settings are always explicit: workspace-write sandbox, no extra writable folders, no network, approvals never, and a basic shell environment with no keys. Before every run, `codexArgProblems` refuses a bypass flag in either `--flag` or `--flag=value` form, any `-c` override other than these, and any sandbox other than workspace-write. The tests check each of these forms (design §16.4).
- Commits what Codex changed, because Codex can't: its sandbox keeps git's own folder read-only (checked with codex-cli 0.172.0; `git add` fails on `index.lock`).
  - Every git call from the worktree on runs with no hooks, no fsmonitor and no global or system git config. So nothing Codex wrote runs outside its sandbox.
  - The owner's name and e-mail are read once, before Codex runs.
  - The push signs in through gh.
- Before committing, it refuses the run if:
  - any changed path, old or new, is under `.github/workflows/`. The list is NUL-separated with no rename detection, so a quoted non-ASCII name or a rename can't hide one;
  - gitleaks finds a secret in the change or in Codex's report.
- Then pushes `codex/<slug>` and opens one pull request with `gh pr create --repo <owner/name>`, titled `[codex] <card title>`, with Codex's report and the card in the body. Prints the link.
- Never merges. Review before merge is `native/review/review-pr.mjs`. It stops with a reason, and leaves the worktree for inspection, if Codex fails, times out, changes nothing, touches `.github/workflows/`, or leaks a secret.
- The Codex rules file is generated with the other rules files by `../ao/rules/generate.mjs` (`--check` compares). It is the same worker wording with the hand-in swapped: the runner commits, pushes and opens the pull request. There is no hand-written copy.
- Tests: `codex-card.test.mjs`. Most use fake git, gh, codex and gitleaks. Three run real git against a local test repo, with a fake Codex editing the worktree: a clean change is pushed with no repo hook run; a non-ASCII workflow file is refused; a workflow renamed out of its folder is refused.
- Needs `gitleaks` on the PATH; without it, every run stops before the commit.
