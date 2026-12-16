# Tabs — {project-name}

How to restart each of this project's long-lived tabs. This is not the list of what is running now: that comes from
the AI's own session list (in Claude Code, its list of running sessions and agents). This file keeps only what that
list cannot: each long-lived tab's role, AI, folder and start line, so the front door can start again a tab that is
not running. The **front door** comes first: it is the one tab the owner talks to (Bob Rule 34). The front door starts
and checks these tabs itself; the owner never pastes into them.

Helpers and swarms the front door runs inside its own tab are never listed here: they end with their card.

- **Name:** what the front door and the other tabs call it.
- **Role:** what it does (front door, reviewer, a standing lane).
- **AI:** which AI runs it (Claude Code, Codex, another).
- **Folder:** where it works: the project folder for the front door, its own worktree under `.claude/worktrees/` otherwise.
- **Start line:** the exact paste that starts it, so the front door can start it again after a restart.

Bob writes this file once and never overwrites it; the front door keeps it current.

| Name | Role | AI | Folder | Start line |
|---|---|---|---|---|
| front door | The one tab the owner talks to: plans, starts and checks the other tabs, merges after review | Claude Code | `.` | `claude` in the project folder, then `/bob` |
