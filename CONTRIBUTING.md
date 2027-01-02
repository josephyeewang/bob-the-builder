# Contributing

Bob is a personal protocol that I maintain based on real projects I'm building. Outside contributions are welcome, but please read this first so we don't waste each other's time.

## Before you open a PR

**Open an issue first** describing what you want to change and why. I'd rather agree on direction up front than reject a finished PR.

Likely-to-be-accepted contributions:
- Bug fixes in `scripts/` (clear repro, narrow change)
- Typos, broken links, formatting issues
- New entries in `reference/integration-playbooks.md` (Integration Playbooks, formerly Appendix L) for services you've used — bring real evidence: what broke, what worked, env vars, gotchas.
- New entries in `reference/project-profiles.md` (Project Profiles, formerly Appendix K) for archetypes Bob doesn't cover well yet.

Likely-to-be-rejected contributions:
- Adding new top-level sections without an issue discussion first — Bob's structure is intentional and additive-only doesn't always serve the non-engineer reader.
- Removing or weakening human gates (`→ HG`), reconciliation steps, or audit requirements. These are load-bearing based on real project pain.
- Adding tool-specific advice that will rot fast. Bob owns methodology; Anthropic skills (vercel:*, claude-api, etc.) own current tactical detail — see §10.5.

## Style

- **Plain English.** Bob is for non-engineers. If a rule needs jargon to be understood, simplify it.
- **Cite the failure mode.** New rules should reference a real project failure they would have prevented. "a real product build had mostly fix commits because X" is better than "best practice says X."
- **Update the changelog.** New behaviors get an entry at the top of `CHANGELOG.md` with a one-line reason.

## Adding a rule, principle, hook or lens band

Every Bob capability has one row in `gap-fillers.yaml` saying what it is for and how we would notice that the AI tools now do it unasked (the default watch, D-071). When you add a numbered rule, an Engineering Principle, a guard hook in `scripts/hooks/` or a lens band:

1. Run `node scripts/gap-seed.mjs`. It adds the missing row and changes nothing a person filled in.
2. Judge the new row: its `class` (gap, owner-choice or plumbing), its `gap` and `default_signal` in one plain line each, and either a probe from `scripts/probes/` or a dated judgement (`judged_on`, and a `recheck_by` at most 90 days later).
3. Run `node scripts/gap-record-check.mjs`. It fails, and so does CI, while a rule, principle, hook or lens band has no row or a gap row has neither a probe nor a dated judgement.

## Code in `scripts/`

- Shell scripts use `bash` (not `sh`) and `set -uo pipefail` (most leave out `-e` on purpose, so one failed check reports and the script carries on to the rest).
- Stay POSIX-portable across macOS BSD and Linux GNU userlands.
- No external dependencies: shell scripts use standard Unix tools, `git` and (for `lens-retro.sh`) `jq`; the `.mjs` checks use Node's built-in modules only (no npm packages); the `.py` ones use Python 3's standard library only.

## Reviews

I review on weekends, usually. If you don't hear back within a week, ping the issue.

## Code of conduct

Be kind. Be specific. Show your work. Don't waste people's time.
