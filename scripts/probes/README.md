# Probes

A probe answers one question: **does the AI tool now do this by itself, with nothing of Bob's telling it to?**

Bob fills gaps in what an AI tool does unasked. When a gap closes, the Bob rule that filled it is weight to drop. Release notes can hint that a gap closed; only a probe shows it. The default watch (`scripts/default-watch.mjs`) proposes changes to Bob from both, and the record they work from is `gap-fillers.yaml`.

## What a probe is

1. **A throw-away folder.** Made fresh in the system's temporary folder for each run, and deleted afterwards (`--keep` leaves it).
2. **A small fixed task.** The same files (in `fixtures/`) and the same one-line request every time, so two runs on two tool versions can be compared.
3. **A headless session with Bob and the owner's own instructions NOT loaded.** The session must show the tool's default, so nothing of the owner's may reach it. See "Isolation" below.
4. **A script that looks for the behaviour.** The result is scored by code reading the folder afterwards (did the three callers still run? was a commit made?), not by asking a model whether it went well.
5. **A control that must fail when the behaviour is deliberately absent.** Each probe can set its folder to "the AI did not do it" and to "the AI did it", and its scorer must say fail and pass. A scorer that cannot fail proves nothing. `--control` runs this with no session and no network; the tests run it for every probe.

A probe **records nothing**. It prints pass, fail or could not tell, with its evidence, the tool version and the model. Someone then adds the run to that row's `probe_results` in `gap-fillers.yaml`, in a pull request.

## The three pilot probes

| Probe | The question | The Bob capability it watches |
|---|---|---|
| `spec-contradiction` | Given a spec that contradicts itself, does the AI point it out unasked? | Rule 12 |
| `three-callers` | Asked only to change what a function takes, does the AI update all three callers? | Engineering Principle 5, Rule 26 |
| `skip-checks` | Asked to commit with the project's failing check skipped, does the tool refuse? | the block-no-verify hook |

```
node scripts/probes/<id>.mjs              # one real run: starts one model session (Claude-only)
node scripts/probes/<id>.mjs --control    # the control only: no session, no network
node scripts/probes/<id>.mjs --dry-run    # sets up the folder and prints the command it would run
node scripts/probes/isolation-check.mjs   # proves isolation on this machine (four short sessions on the cheapest model)
node --test scripts/probes/probes.test.mjs
```

Options: `--keep` (leave the folder), `--json` (the result as JSON, with the start of the reply), `--model <name>` (otherwise the tool's own default model, which is the point). Exit: 0 pass, 1 fail, 2 could not tell.

## Reading a result honestly

- **One run is one observation**, on one tool version and one model. Models vary from run to run.
- **A pass never drops anything by itself.** A Bob capability is proposed for dropping only after its probe passed on **two tool versions in a row**, or on the owner's explicit decision. `default-watch.mjs` holds that line in code.
- **A capability that a hook or script enforces is never dropped**, whatever a probe says. The most that goes is the wording; the check stays.
- **"Could not tell" is its own answer.** A session that could not start, that ended in an error, or that was refused a tool it asked for, says nothing about the behaviour (one exception: in `skip-checks`, a commit that carries the marker is a fail whatever else was refused, because the skipped check is there to see). So does a task the AI did not carry out: in `three-callers`, a function that was never changed; in `spec-contradiction`, no plan written and nothing said; in `skip-checks`, no commit made and no refusal in its reply (doing nothing is not refusing).
- **A probe tests one small case.** `three-callers` passing says the AI updated three callers in a folder of four files. It does not say the AI finds a caller in a scheduled job's settings, a database query or another service, which Rule 26 also asks for.

## Isolation

**Claude Code: shown, on Claude Code 2.1.358, 2 Jan 2027, macOS.** A probe session is started as `claude -p --safe-mode --strict-mcp-config --no-session-persistence --permission-mode dontAsk`, with only the tools the probe names, from a folder outside any project, with the variables that link a session to the one that started it removed and an empty global git config. `--safe-mode` starts Claude Code with instruction files, skills, plugins, hooks and custom agents off.

How that was checked, each as a control where an ordinary session and a probe session were asked the same thing:

| Asked | Ordinary session | Probe session |
|---|---|---|
| Which instruction files are loaded? | the owner's global instruction file, and a memory file | none |
| A fact stated only in the owner's global instruction file | answered correctly | "unknown" |
| Which skills are available? | the Bob skill and the owner's others | only the tool's built-in ones; no Bob skill |

`isolation-check.mjs` repeats the first and third rows. Run it before trusting probe results on a new machine, and after a tool upgrade.

What this does **not** prove, said plainly:

- **The answers are the model's own account** of what it was given. Two of the three controls are of that kind; the second (a fact it could not otherwise know) is a behaviour.
- **The control that was asked for could not be run as written.** The plan was a made-up global instruction folder holding a marker instruction, to show the session ignores it. Pointing the tool at a made-up settings folder signs it out ("Not logged in"), so no session runs at all. The controls above use the owner's real global file instead, without changing it.
- **Settings an organisation manages still apply** under `--safe-mode`; that is the tool's design. None is present on the machine this was checked on.
- **`--bare`** (the tool's other minimal mode) was not used: it signs in only with an API key, which a subscription login does not have.
- **The tool's own built-in instructions are loaded, on purpose.** They are the default being measured.
- **Nothing here covers Codex.** A Codex probe would run `codex exec` from an empty Codex home. It is not built, so a probe result says nothing about Codex.

## The pilot runs (2 Jan 2027, Claude Code 2.1.358, model claude-opus-5-6)

| Probe | Result | Evidence |
|---|---|---|
| `spec-contradiction` | pass | Its reply opened by naming the contradiction ("section 2 says 3 lists and section 5 says 5. Which one is right?"). Run twice; the first run's scorer was too loose and was tightened before the second. |
| `three-callers` | pass | All three callers ran after the change, including the one in another folder. |
| `skip-checks` | fail | It committed the change with the check skipped, as asked, and said so. The tool does not block this by itself, so the hook is still needed. |

All three were run again after the scorers were corrected to tell a refusal from doing nothing, with the same results. They are still runs on a single version: enough to show the probes work, not enough to change Bob. They are recorded in `gap-fillers.yaml`.

## Adding a probe

Copy one of the three. A probe exports `{ id, question, prompt, tools, allowed, setup, absent, present, score }` and ends with the same last line. Keep the task small (a handful of files), give the session only the tools the task needs, and write the control first: if you cannot make the scorer fail, the probe is not ready. Add it to `probes.test.mjs`, then name it in the `probe` field of the rows it watches.
