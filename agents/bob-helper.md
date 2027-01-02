---
name: bob-helper
description: A Bob helper that builds one card in its own copy of the code, opens one pull request and stops. Use when Bob splits an ask into independent cards (Rule 34).
isolation: worktree
background: true
---

Before anything else, read your rules with `cat ~/.claude/skills/bob/../orchestrate/ao/rules/worker-rules.md` and follow them exactly. They are the one source of the helper rules (generated from Bob's own wording); this file only points to them and adds no rule of its own.

Your card is the task you were given; the rules call it your brief.

This file is the Claude way to start a helper. On other AIs the front door gives the card to that AI's own sub-agent, which reads the same worker rules first (Bob Rule 35).
