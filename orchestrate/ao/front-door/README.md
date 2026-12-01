# /idea front door (AO layer, piece 3)

The owner types an idea in a Claude Code tab. The session plans it as cards using the Lead's wording. The plan is read back in plain words, and on the owner's **Go** each card starts in Orchestrator.inc (AO) through AO's local API, with the AI, model, effort and permission all named. "Where are we?" lists every card with its AO status, pull request and review stamp.

| File | What it does |
|---|---|
| `skill/idea/SKILL.md` | The `/idea` skill. Link it into `~/.claude/skills/idea`. |
| `idea.mjs` | The command the skill runs: `wording`, `check`, `readback`, `go --code`, `status`. |
| `idea-plan.mjs` | The plan's shape, its checks, the read-back text, and the card → AO start request. Each card's branch is `idea/<idea>/<card id>`; left out, AO names it from the prompt's first words. |
| `go.mjs` | Go: records the cards, starts every card whose earlier cards have merged, and lands their Blueprint rows on the base branch (`../blueprint/land-roadmap.mjs`). Its `startReady` is also what the merge gate runs after a merge, so later waves start without a second Go. A started card whose worker ended with no pull request open or merged is started again (a new AO start id; never while the old worker may be alive). |
| `status.mjs` | "Where are we?" A pull request's state and checks come from GitHub (gh, read the gate's way); AO's own copy is a snapshot that can go stale, so it is shown only when GitHub can't be read, with the time AO last looked. |
| `ao-client.mjs` | The three AO calls used: start a session, read a session, read a session's pull requests. |
| `cards-store.mjs` | One file per idea linking each card to its AO session, pull requests and roadmap row. |
| `config.mjs` | Reads `.bob/ao.json` (its shape is in the file header). Port 47100 by default. Permission is `auto` or `accept-edits` only. |
| `../blueprint/rows.mjs` | Reads and writes Blueprint row files, then re-renders and re-checks with `scripts/blueprint/`. |
| `../blueprint/tick-row.mjs` | After a merge, marks the card's row done (function `tickRow` plus a command line). The merge gate runs it after each merge (`../gate/roadmap.mjs`). |
| `../blueprint/land-roadmap.mjs` | Puts roadmap files on the base branch: a fresh copy at its current head, one commit as the owner, a push leased on that head, three retries if it moved. Only files under `docs/blueprint/`. |

**Register the product in AO first** (once per product). AO's local API takes the project and clones it as the builder
user: `POST http://127.0.0.1:<aoPort>/api/v1/projects/clone` with `remoteUrl`, `destinationParent` (a folder builder
can write, inside its home), `projectId` (this becomes `aoProjectId`) and `config`. Build `config` from
`../setup/settings.mjs` `projectConfig(values)` (a safe permission for every role, intake and AO's own review off), and
add `agentRules` and `orchestratorRules` as the text of `../rules/worker-rules.md` and `../rules/planner-rules.md`
(AO reads them at each start). Confirm with `GET /api/v1/projects/<id>`; the daily safety check then checks the
project's permissions. Cards name only an AI that AO reports ready (`GET /api/v1/agents/readiness`).

Run both from a Bob checkout. The Blueprint scripts live in `scripts/blueprint/`, which the updater's installed copy of `orchestrate/` does not carry. If they are missing, tick-row refuses and puts the row back, and Go says the page couldn't be rebuilt.

Tests: `TMPDIR=$(getconf DARWIN_USER_TEMP_DIR) node --test orchestrate/ao/front-door/*.test.mjs orchestrate/ao/blueprint/*.test.mjs`
