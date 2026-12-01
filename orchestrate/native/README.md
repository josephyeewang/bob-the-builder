# ORCHESTRATE on native tools

ORCHESTRATE as "Bob, always on, in his normal Claude/Codex tabs" (design §0.1, 1 Dec 2026), built on each AI's own tools. One section per folder; each folder's section is kept by that folder's builder.

## `codex/` — a Codex worker for one card

Claude Code's helper sessions are Claude-only. `codex-card.mjs` lets Codex take one card under the same worker rules and the same review (P8.3, "any AI, interchangeably").

```
node orchestrate/native/codex/codex-card.mjs <repo-path> <card-file.md> [--base main] [--timeout-min 30] [--model M]
```

- Makes a worktree `<repo>/.claude/worktrees/codex-<slug>` on branch `codex/<slug>` from a freshly fetched `origin/<base>` (the slug is the card file's name).
- Runs `codex exec` there with `../ao/rules/codex-worker-rules.md` plus the card as the prompt. Sandbox and approvals are always set: workspace-write, no network, approvals never. A test fails if a bypass flag ever appears (design §16.4).
- Commits what Codex changed, because Codex can't. Its sandbox keeps git's own folder read-only (checked with codex-cli 0.172.0; `git add` fails on `index.lock`). Then pushes `codex/<slug>` and opens one pull request titled `[codex] <card title>`, with Codex's report and the card in the body. Prints the link.
- Never merges. Review before merge is `native/review/review-pr.mjs`. It stops with a reason, and leaves the worktree for inspection, if Codex fails, times out, changes nothing, or touches `.github/workflows/`.
- The Codex rules file is generated with the other rules files by `../ao/rules/generate.mjs` (`--check` compares). It is the same worker wording with the hand-in swapped: the runner commits, pushes and opens the pull request. There is no hand-written copy.
- Tests: `codex-card.test.mjs`, with fake git, gh and codex.
