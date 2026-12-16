# Tabs — {project-name}

The one list of this project's tabs: every AI session that works on it, and how each one starts. The **front door**
comes first: it is the one tab the owner talks to (Bob Rule 34). The front door starts these tabs itself, checks on
them and reads their results; the owner never pastes into them. A tab not listed here is not part of the project.

- **Name:** what the front door and the other tabs call it.
- **Role:** what it does (front door, helper for one card, reviewer, a standing lane).
- **AI:** which AI runs it (Claude Code, Codex, another).
- **Folder:** where it works: the project folder for the front door, a worktree under `.claude/worktrees/` for a helper.
- **Start line:** the exact paste that starts it, so the front door can start it again after a restart.

Bob writes this file once and never overwrites it; the front door keeps it current.

| Name | Role | AI | Folder | Start line |
|---|---|---|---|---|
| front door | The one tab the owner talks to: plans, starts and checks the other tabs, merges after review | Claude Code | `.` | `claude` in the project folder, then `/bob` |
