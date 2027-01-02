# Tabs — {project-name}

How to restart each of this project's long-lived tabs. This is not the list of what is running now: that comes from
the AI's own session list (in Claude Code, its list of running sessions and agents). This file keeps only what that
list cannot: each long-lived tab's role, AI, folder and start line, so the front door can start again a tab that is
not running. The **front door** comes first: it is the one tab the owner talks to (Bob Rule 35). The front door starts
and checks these tabs itself; the owner never pastes into them.

Helpers and swarms the front door runs inside its own tab are never listed here: they end with their card.

A long-lived tab is only for work the owner steers separately over days (Bob Rule 35, "Shape the work"; it is case 2
of the six in Bob's `orchestrate/front-door.md`, section 3): the
front door (one), a lead for each piece of work the owner steers separately, or a thinking room while the owner is in it. Anything else runs as
helpers inside the front door's tab. When the front door opens a tab, it fills **Why its own tab** with which of those
holds; a tab with no such reason is closed and its work goes back to helpers.

- **Name:** what the front door and the other tabs call it.
- **Role:** what it does (front door, product lead, thinking room).
- **AI:** which AI runs it (Claude Code, Codex, another).
- **Folder:** where it works: the project folder for the front door, its own worktree under `.claude/worktrees/` otherwise.
- **Start line:** the exact paste that starts it, so the front door can start it again after a restart.
- **Why its own tab:** which case-2 reason holds (the front door; this product's lead; a thinking room the owner is in).

Bob writes this file once and never overwrites it; the front door keeps it current.

| Name | Role | AI | Folder | Start line | Why its own tab |
|---|---|---|---|---|---|
| front door | The one tab the owner talks to: plans, starts and checks the other tabs, merges after review | Claude Code | `.` | `claude` in the project folder, then `/bob` | The front door: the one tab the owner talks to |
