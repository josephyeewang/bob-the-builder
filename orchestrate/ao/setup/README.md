# AO layer: setup and daily safety check

Runs Agent Orchestrator ("AO", pinned at v0.15.8) as the hidden builder user, with no desktop login. It also checks every day that AO is still set up safely.

| File | What it does |
|---|---|
| `settings.mjs` | The one list of safe settings: every switch and the value it must have, the allowed permission modes, and the values-file check. The writer and the check both read it. |
| `launchd.mjs` | The two background jobs: AO itself (always on) and the daily check. Neither job holds a secret; both read their logins from files when they start. |
| `doctor.mjs` | The daily check. It only reads. It prints a PASS, FAIL or NOTE line for each item and exits with 1 on any FAIL. |
| `ao-setup.mjs` | `write --values f --out dir` writes the jobs and AO's project settings. `doctor --values f` runs the check. |
| `values.example.json` | Every value that depends on the Mac. A filled copy stays outside the repo. |

Run the tests with `node --test orchestrate/ao/setup/*.test.mjs`. CI already runs them.

## Runs without a desktop (checked in AO's source, tag v0.15.8, commit 5e44c43)

These are capability notes about v0.15.8. Re-check them before pinning another version.

**AO runs on its own as builder.** The bundled `Contents/Resources/daemon/ao` has a hidden `daemon` command: `backend/internal/cli/root.go` 255 and 404-413. It needs no window or login session.
- A daemon started outside the app is a supported case. The tmux lookup handles one "started outside the desktop app (launchd, cron, or a minimal-env shell)" (`backend/internal/tmuxbin/resolve.go` 30-38). Telemetry labels a daemon with no app owner as "cli" (`backend/internal/daemon/telemetry_wiring.go` 206-213).
- Both logins come from settings that launchd can supply:
  - Claude: `CLAUDE_CODE_OAUTH_TOKEN` (`backend/internal/adapters/agent/claudecode/auth.go` 52-56).
  - GitHub: `AO_GITHUB_TOKEN`, then `GITHUB_TOKEN` (`backend/internal/adapters/scm/github/auth.go` 43-60). Workers' `gh` reads `GH_TOKEN`.
- The port comes from `AO_PORT` (`backend/internal/config/config.go` 307-316). If that port is taken, AO quietly picks a random one (`backend/internal/httpd/server.go` 52-63), which the builder wall blocks. That is why the check asks the port itself.

**The owner's desktop app cannot share it.**
- The app attaches to a daemon it finds on its port. If that daemon was not started by this app, the app shuts it down and starts its own (`frontend/src/shared/daemon-takeover.ts` 112-117; `frontend/src/main.ts` 2201-2204 and 2433-2531).
- On its default port, the app starts a second AO that runs as the owner, with the owner's logins, and the packaged app has telemetry on.
- Connecting a desktop app to another host needs an AO account (`docs/self-hosted-remote.md` 4).

So the app must never be opened. It lives outside `/Applications`, and the check fails if a copy appears there or if any AO runs as another user. To watch AO, run its own command line as builder, or use GitHub.

**A phone uses a separate listener, not port 47100.**
- AO's main control point never leaves 127.0.0.1 (`frontend/src/docs/content/configuration/remote-access.mdx` 71).
- Phones pair with a separate, logged-in listener (default port 3011, `backend/internal/mobilebridge/config.go` 17-20).
- `ao remote-host enable` turns that listener on for the home network only, with no public tunnel (`backend/internal/cli/remote_host.go` 42-60 and `backend/internal/httpd/controllers/mobile.go` 1291-1320). `ao remote-host pair` shows the pairing code. Run both as builder.

**The public tunnel (cloudflared).**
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
