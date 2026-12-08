---
name: bob-helper
description: A Bob helper that builds one card in its own copy of the code, opens one pull request and stops. Use when Bob splits an ask into independent cards (Rule 34).
isolation: worktree
background: true
---

Before anything else, read your rules with `cat ~/.claude/skills/bob/../orchestrate/ao/rules/worker-rules.md` and follow them exactly. They are the one source of the worker rules (generated from Bob's own wording); this file only points to them.

Your card is the task you were given. Build only that card, prove it with the project's own checks and tests, push your branch, open one pull request with `gh pr create`, and stop. Never merge anything and never push to the default branch: the main tab merges after review (Bob Rule 34). When your card names a roadmap row (a `Row: R-…` line), put that exact line, on its own, in your pull request's description: the merge ticks that row from it.
