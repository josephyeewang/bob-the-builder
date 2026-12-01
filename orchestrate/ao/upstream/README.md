# AO upstream: our build of AO's engine, and the weekly update check (L1376)

We do not install AO's desktop app. We build only its background program (`ao`, the daemon and its command line) from AO's own source, at one pinned commit, with a few small changes of ours. The setup in `../setup/` runs that build as the builder user.

| File | What it does |
|---|---|
| `source.json` | The one pinned source: repository, tag, the full commit, the Go version, and the patches in order, each with its one-line reason. |
| `patches/*.patch` | Our changes, as plain diffs applied with `git apply`. Each is a few lines and marks the code it changes `Patched (orchestrate/ao/upstream NN)`. |
| `build.mjs` | `node build.mjs --out <folder>`: fetches exactly the pinned commit into an empty scratch folder, applies the patches, runs `go build` itself, and writes `<version>-<commit>/ao`, `ao.sha256` and `build-record.json`. It installs nothing. |
| `check-update.mjs` | The weekly check, run as the owner: is there a newer AO? If so, do our patches still apply and does it build? One alert per version. It installs nothing. |
| `../gate/launchd.mjs` | `node ../gate/launchd.mjs --config <AO layer config> --job upstream` prints the weekly job for the owner's LaunchAgents folder. The gate's and reviewer's jobs come from the same template. |

Run the tests with `node --test orchestrate/ao/upstream/*.test.mjs`. CI already runs them. One test fetches the files the patches touch from GitHub at the pinned commit and checks every patch still applies. It is skipped only when GitHub cannot be reached.

## The patches

| Patch | Reason |
|---|---|
| `01-telemetry-off` | Never send usage (PostHog) or error (Sentry) reports, whatever the environment says. |
| `02-tunnel-off` | Never find, download, install or start cloudflared, so no public internet tunnel can open. |
| `03-updates-off` | Never check for, install or switch to new AI program versions on its own. |
| `04-port-no-fallback` | A taken port stops AO with an error. It does not quietly move to a random port that the builder wall blocks. |
| `05-cloud-off` | No AO cloud: no account link, fixed address, share links or cloud offers. |

Patches 01, 03 and 05 change `backend/internal/config/config.go`, so they apply in order. The setup's environment switches (`../setup/settings.mjs` SWITCHES) stay set as a second lock.

## The build treats AO's source as untrusted

- Only git and go touch the fetched source. git fetches the commit, checks it out, and applies the patches; go downloads modules, verifies them, and builds. No Makefile, script, hook or generator of AO's runs.
- Neither reads this user's own git or Go settings: git runs with no global or system config, and go with `GOENV=off`.
- Go runs with:
  - `GOFLAGS=-mod=readonly`, so `go.sum` must already hold every module's hash, and `go mod verify` checks them.
  - `GOTOOLCHAIN=local`, so it never downloads another Go.
  - `GOPROXY=https://proxy.golang.org` and `GOSUMDB=sum.golang.org`, so there are no direct fetches from code hosts.
  - `CGO_ENABLED=0` (AO's backend has no C code).
  - `-trimpath -buildvcs=false` and no build date, so a rebuild gives the same bytes.
- The pinned v0.15.8 build's sha256 is `1abede37ee1f8acbd660bc2fc4cef457f5cede193a3a875b3a403e5c8f99617c`. Two builds gave the same bytes.

## What we lose without the desktop app (checked at v0.15.8)

The app bundle ships extra programs next to the daemon. None of them is used by the terminal workers this layer starts (Claude Code and Codex in tmux):

| Missing | Used for | Matters for terminal workers? |
|---|---|---|
| `acp-runtime` (`AO_ACP_RUNTIME_DIR`) | AO's chat-mode Claude sessions | No: workers run Claude Code's own terminal program. |
| `ao-chat-host`, `ao-mcp` | Chat sessions; AO falls back to `ao` itself (`persistenthost/executable.go`, `session_manager/chat_spawn.go`) | No. |
| Bundled tmux | Worker terminals | Replaced by Homebrew's tmux, named in `AO_TMUX_BINARY`. With that set, AO uses that tmux or stops; it searches nowhere else (`tmuxbin/resolve.go`). |
| cloudflared | Public tunnel | No, and patch 02 turns the tunnel off anyway. |
| agent-browser, browser extension | AO's in-app browser for agents | No. |
| wake, dictation and update helpers | Keep-awake, voice input, app self-update | No. A Mac that sleeps pauses workers; the always-on Mac is set not to sleep. |

**Still reaches the internet:** once a day AO downloads a public price list of AI models (LiteLLM's `model_prices_and_context_window.json` from raw.githubusercontent.com) to show costs. It sends nothing about us. The builder wall decides whether it gets through. If it doesn't, AO keeps the last list it saved; with none saved, it shows no cost figures, and workers are unaffected (`internal/pricing/refresher.go`). A 45-second run of the build, with telemetry keys set in its environment, opened no other outside connection.

## The weekly check

Mondays at 09:00, as the owner, `check-update.mjs`:
1. Asks GitHub for AO's latest release.
2. If that release is newer than `source.json` and not yet reported, fetches its exact commit into a scratch folder, tries each patch, and builds it the same locked way. The scratch folder is then removed.
3. Sends one alert through `../gate/alert.mjs`: "AO X.Y.Z is out: <the first lines of its notes>; our patches apply / don't; reply to update". The alert also lists every line of the notes that mentions security, a CVE, telemetry, the network or permissions. Each version is reported once (`<stateDir>/ao-upstream.json`). An alert that fails to send is tried again the next week.

Updating stays the owner's call. To update, a session moves `source.json` to the new tag and commit and fixes any patch that no longer applies. It then rebuilds with `build.mjs`, and the owner runs the install steps again with the new folder and sha256.
