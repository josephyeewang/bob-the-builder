# AO layer: setup and daily safety check

Runs Agent Orchestrator ("AO", pinned at v0.15.8) as the hidden builder user, with no desktop login. It also checks every day that AO is still set up safely.

Since L1376, AO is our own build of its background program (`../upstream/`), copied into a root-owned folder. The desktop app is never installed. The values file names the build (`aoBinary`) and its sha256 (`aoSha256`). The daily check fails when either of these differs from that record:
- the installed file, which must also be root's own file in root's own folder;
- the program the running AO was started from.

It also fails when any AO app is found, or when any other AO program runs. tmux comes from Homebrew (`tmuxPath`, handed to AO as `AO_TMUX_BINARY`); if it is missing, the check prints a NOTE.

| File | What it does |
|---|---|
| `settings.mjs` | The one list of safe settings: every switch and the value it must have, the allowed permission modes, and the values-file check. The writer and the check both read it. |
| `launchd.mjs` | The two background jobs: AO itself (always on) and the daily check. Neither job holds a secret; both read their logins from files when they start. |
| `doctor.mjs` | The daily check. It only reads. It prints a PASS, FAIL or NOTE line for each item and exits with 1 on any FAIL. |
| `ao-setup.mjs` | `write --values f --out dir` writes the jobs, `install-logs.sh` (makes each job's log file owned by the run user; launchd cannot start a job whose log it cannot open) and AO's project settings. `doctor --values f` runs the check. `seed-claude --values f`, run as builder, finishes Claude Code's first-time setup (below). |
| `claude-seed.mjs` | Adds `hasCompletedOnboarding: true` and a `theme` to builder's `~/.claude.json`, keeping every other key (temp file, then rename; mode 600). The check fails while either is missing. |
| `values.example.json` | Every value that depends on the Mac. A filled copy stays outside the repo. |

Run the tests with `node --test orchestrate/ao/setup/*.test.mjs`. CI already runs them.

## Claude Code's first-time setup (L1379)

An interactive Claude Code that never finished its first-time setup opens on the "Choose the text style" picker and waits for a key. AO's workers run that way, so the first live card sat there 2.5 hours. AO 0.15.8 records folder trust before each start (`backend/internal/adapters/agent/claudecode/claudecode.go` 262-292) but not first-time setup. `seed-claude` adds the two keys; it adds no folder trust, because Claude 2.1.316 looks trust up at the git root only and AO trusts each worktree itself (checked: claude-code 2.1.316, 1 Dec 2026). It reads the home folder from `runHome`, not `$HOME`, which macOS `sudo -u` keeps from the caller.

No live proof starts a real interactive claude to watch for the picker. It would need the Claude sign-in in the check's environment, a trust entry written for its temp folder (the check only reads), and reading a screen whose words change between Claude versions. The key check plus the repro above (`CLAUDE_CONFIG_DIR=<empty folder> claude -- 'hi'` in tmux shows the picker) is what we rely on.

## Runs without a desktop (checked in AO's source, tag v0.15.8, commit 5e44c43)

These are capability notes about v0.15.8. Re-check them before pinning another version.

**AO runs on its own as builder.** The `ao` program (built by `../upstream/build.mjs`; the app bundles the same program as `Contents/Resources/daemon/ao`) has a hidden `daemon` command: `backend/internal/cli/root.go` 255 and 404-413. It needs no window or login session.
- A daemon started outside the app is a supported case. The tmux lookup handles one "started outside the desktop app (launchd, cron, or a minimal-env shell)" (`backend/internal/tmuxbin/resolve.go` 30-38). Telemetry labels a daemon with no app owner as "cli" (`backend/internal/daemon/telemetry_wiring.go` 206-213).
- Both logins come from settings that launchd can supply:
  - Claude: `CLAUDE_CODE_OAUTH_TOKEN` (`backend/internal/adapters/agent/claudecode/auth.go` 52-56).
  - GitHub: `AO_GITHUB_TOKEN`, then `GITHUB_TOKEN` (`backend/internal/adapters/scm/github/auth.go` 43-60). Workers' `gh` reads `GH_TOKEN`.
- The port comes from `AO_PORT` (`backend/internal/config/config.go` 307-316). Unpatched, AO quietly picks a random port when that one is taken (`backend/internal/httpd/server.go` 52-63), which the builder wall blocks. Our build's patch 04 makes it stop with an error instead. The check still asks the port itself.

**The owner's desktop app cannot share it.**
- The app attaches to a daemon it finds on its port. If that daemon was not started by this app, the app shuts it down and starts its own (`frontend/src/shared/daemon-takeover.ts` 112-117; `frontend/src/main.ts` 2201-2204 and 2433-2531).
- On its default port, the app starts a second AO that runs as the owner, with the owner's logins, and the packaged app has telemetry on.
- Connecting a desktop app to another host needs an AO account (`docs/self-hosted-remote.md` 4).

So the app is never installed. The check fails if a copy appears in `/Applications` or anywhere Spotlight can see, or if any AO runs as another user. To watch AO, run its own command line as builder, or use GitHub.

**A phone uses a separate listener, not port 47100.**
- AO's main control point never leaves 127.0.0.1 (`frontend/src/docs/content/configuration/remote-access.mdx` 71).
- Phones pair with a separate, logged-in listener (default port 3011, `backend/internal/mobilebridge/config.go` 17-20).
- `ao remote-host enable` turns that listener on for the home network only, with no public tunnel (`backend/internal/cli/remote_host.go` 42-60 and `backend/internal/httpd/controllers/mobile.go` 1291-1320). `ao remote-host pair` shows the pairing code. Run both as builder.

**The public tunnel (cloudflared).**
- Our build's patch 02 makes AO find, download and install no cloudflared at all. What follows describes unpatched AO; the setting and the checks stay as a second lock.
- The app bundles cloudflared. AO starts it when remote access is turned on, unless remote access was turned on as home-network only (`mobile.go` 962-978 and 1273-1286). The desktop's Generate button allows the tunnel.
- AO uses the program named in `AO_CLOUDFLARED_PATH` before any other copy, and never downloads one while that setting is set (`backend/internal/mobilebridge/tunnel.go` 175-219).
- The job sets it to `/usr/bin/false`, so no tunnel can start. The check also fails on:
  - a cloudflared process running as builder;
  - a downloaded copy;
  - remote access switched on with the tunnel allowed;
  - an account link.

**Permissions.**
- An empty or `default` mode makes AO start Codex with every safety check off (`backend/pkg/agentruntime/command.go` 198-207).
- AO stores one mode per role, not per AI (`backend/internal/domain/projectconfig.go`).
- The writer sets every role to `auto` and writes `permissions.json` (one mode per AI) for the front door to name on each start. The check fails on any project with an empty, `default` or `bypass-permissions` mode.

**The robot's GitHub token.**
- Classic tokens: GitHub shows their scopes, so the check fails on `workflow` or any admin scope.
- Fine-grained tokens:
  - GitHub never shows the Workflows permission to the token itself. The check prints a NOTE asking for a one-time look at the token's page.
  - Admin access is tested by asking for the repo's Actions settings, a read that needs Administration access. The check expects 403.
