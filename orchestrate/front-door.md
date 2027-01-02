# How the front door operates

ORCHESTRATE is the part of Bob that coordinates the AI's work on a project for an owner who does not write code: the owner talks to one tab, the front door; it plans the work, splits it across helpers, has a fresh reviewer check every change, merges it, and keeps one live Blueprint up to date.

**When to read this.** The front door reads this file when it coordinates: at session start in a project, and before splitting, merging or reporting. A tab whose start line, brief or `.bob/tabs.md` entry gives it another role (helper, lead, thinking room) is not the front door: it skips the front door's session-start steps (section 1) and follows Rules 34 and 35 as another tab. Other tabs and helpers do not need it: a helper's rules are `orchestrate/ao/rules/worker-rules.md`, and everything a tab other than the front door must do is in Rules 34 and 35 themselves.

**What is here and what is not (D-069).** `rules.md` Rules 34 and 35 say what must always be true, and each requirement is written there once. This file says how the front door does it: the steps, the commands, the file formats and what each tool does. It does not repeat a requirement; it names the rule line it serves. What this file says must happen is part of those two rules and binds the same way, so a change to it needs the owner's yes and a decision entry, as a change to `rules.md` does. The text below was moved from Rules 34 and 35, word for word where possible, grouped by when the front door needs it.

**Paths.** Below, `<bob>` is Bob's folder (`realpath ~/.claude/skills/bob/..`) and `<repo>` the project's.

## 1. At session start

What every tab the owner may talk to does at session start (the front door, a lead, a thinking room) is one list; a helper follows its brief and the worker rules. The list: `<bob>/build-protocol-core.md`, "SESSION START PROTOCOL" (it reads `<repo>/.bob/truth.json` and `.bob/grants.md`). These are the front door's extra steps. Read `.bob/tabs.md` and `.bob/streams.md` if they exist.

**It keeps going.** At session start, run and show:

- the ready list: `node <bob>/orchestrate/native/next/ready.mjs <repo>`. Its last section, STUCK, printed once the review timer has written its list, is the stuck list: pull requests in any watched repository going nowhere, as the review timer last saw them (the same lines `node <bob>/orchestrate/native/review/stuck.mjs` prints alone)
- the restart list: `node <bob>/orchestrate/native/next/restart.mjs <repo>`
- the default watch line: `node <bob>/scripts/default-watch.mjs --status`. It is about Bob itself, not the project: it prints one line only when the installed Claude Code is newer than the version Bob's capabilities were last compared with, a re-check date has passed, or a probe has not been run on the installed version (D-071). Show the line when it prints one; it names the command to run. It prints nothing otherwise and never stops a session.

A script that is missing or errors gets one line, never a stop. After each merge, run `ready.mjs` again and start what it lists as ready.

With a streams file, the status shown at session start and any answer to "where are we" is the board (section 9), every stream in the file's order, in place of any other status summary.

**The next card comes from the page** (Rule 35). "What's next?" is the Blueprint page's "Ready to build" list; "what's waiting on me?" is its "Waiting on you". It is answered from the page, not worked out in chat. When the front door re-dates or re-plans work, it restates the goal sentence from `decided.yaml` and names which part of the goal the plan serves (D-058).

## 2. Size the ask and read the plan back

Rule 34, "Size it, then act", says when a plan is read back and that it waits for the owner's go. The go is a feature, not friction. On the go, the front door adds one roadmap row per card (`node <bob>/orchestrate/native/review/add-row-native.mjs --land <owner/repo> --title … --done-when … --module …`) and puts its `Row: R-…` line in that card's helper brief; the helper copies the line into its pull request's description. The tool pushes the row straight to the default branch, with no review (Rule 34's exception). Where that branch refuses direct pushes, it refuses and adds nothing, and it opens no pull request: the row then goes in by an ordinary reviewed pull request. A project with no `docs/blueprint/` gets `/bob UPGRADE` first.

## 3. Shape the work: six cases, asked in order, the first yes wins (D-061)

The requirement is Rule 35, "Shape the work". These are the ways, in the order to ask.

1. **A few tool calls on files already known:** do it in this tab; another session costs its rules and loses what this one knows.
2. **The owner steers it separately over days:** a long-lived tab (terminal or app window), and only these: the front door (one), a lead for each piece of work the owner steers separately, or a thinking room while the owner is in it; each restarts from its handoff (Rule 35 says when). Nothing else gets its own tab.
3. **A step needs an answer before going on** (a lookup, a review verdict, research): short read-only helpers, one per separate question, each returning at most 300 words (1,000 for research) with the detail in a file, so the front door's own conversation stays small.
4. **Build work that edits files and can run alone:** a helper in its own worktree from a one-page card. Several run at once only when Rule 34's split test holds and, beyond it, none touches a shared or single-owner file (a row's own file belongs to its card) and each can be reviewed alone; otherwise one after another, or split the card.
5. **Many similar items, or work checked from several angles, with no question for the owner mid-run:** a scripted fan-out (on Claude, the Workflow tool; elsewhere the AI's own), sized to the items; a size limit the AI's own tool sets is that tool's, not Bob's.
6. **Claude's experimental agent teams:** no.

Whatever the shape, Tier 1 work still gets its fresh audit and only the front door merges.

**Long-lived tabs.** When the front door opens a long-lived tab, it writes in `.bob/tabs.md` which case-2 reason holds. That file holds only each long-lived tab's name, role, AI, folder, start line and that reason; which tabs are running now comes from the AI's own list of sessions (on Claude, `claude agents`), not from a file. The front door starts and checks on those tabs itself.

**Other tabs.** How tabs hand work over is Rule 35, "Tabs hand over; they don't chat"; who owns which files is Rule 34, "Several tabs on one project". Whether to have another tab at all, and who talks to it, is Rule 35: case 2 above.

## 4. How much runs at once: what the tools do (D-068)

The requirement is Rule 35, "No fixed count": no number, what may hold a start, full test runs taking turns, and finishing first. This section says what the tools do about it.

**What `ready.mjs` holds, and why.** When `ready.mjs` cannot tell what running work touches because its files are not listed, or a row lists no files, it holds that start and says what to write to free it, and the front door writes the files list instead of waiting; when the open pull requests cannot be read it starts nothing until they can, and the front door restores that read and runs it again. On a busy machine `ready.mjs` prints a warning when the load is above the number of cores, and the work still starts. `ready.mjs` names which ready rows can run side by side now, what to finish first and any hold with its reason; the scorecard's Keeps going section counts ready work left idle.

**Full test runs.** The turn tool is `node <bob>/orchestrate/native/next/test-turn.mjs`. It exists because two full runs at once made tests fail on time limits. The worker rules name it (`orchestrate/ao/rules/worker-rules.md`, "How you work", item 7), so every helper that reads them waits its turn without being told; a tab or helper that has not read them is told by the front door to run its full suite through that tool.

**Reviews** run side by side too, and nothing holds a review back.

## 5. Split to helpers

Rule 34, "Split only what is independent", says which cards go to helpers. List each card's files first. A card's helper runs in the background (on Claude, the Agent tool with `agents/bob-helper.md`; on other AIs, section 10's way). A dependent card starts from its dependency's merge.

Once a helper opens its pull request, the front door turns on Claude's auto-fix for it where available (`/autofix-pr`, a cloud watcher that fixes failing checks and review comments and needs the Claude GitHub App; Claude-only). Where there is none (other AIs, or no GitHub App), Rule 34 gives that job to the helper, and helpers do not read this file: the front door writes in the helper's brief that it re-runs the checks and answers review comments on its own pull request. Either way `merge-pr.mjs` stays the only merge.

**Use what exists first:** helpers, worktrees, background runs, alerts, tab-to-tab messages and Remote Control are native (the last two are Claude's). Engineering Principle 12's containment is for products that run workers their owner does not trust; helpers in the owner's own tabs run as the owner, held by these rules and the owner's guards.

## 6. Review, then merge

What must be true before a merge is Rule 34, "Only the front door merges, and only a reviewed version". The fresh reviewer is in `orchestrate/native/review/`. Merge oldest first, naming the reviewed version, so nothing slips in after the review.

**The owner's ask-first list** is in Rule 34, its one home; this is how the tools hold it. The reviewer records which kinds from the list it saw on the reviewed version. `merge-pr.mjs` also sorts the changed files itself (`risk.mjs`), and a kind either one names counts. What `risk.mjs` finds: database and hosting changes, code that sends messages to people, a new public page, a feature switched on, a change to rules or instruction files (this file is one), and a code file whose changes GitHub did not show. Deleted files are found from the same file list. For any of these, `merge-pr.mjs` refuses the merge until given `--owner-approved "<the owner's words>"`, which it records on the pull request. The front door passes `--owner-approved` only with the owner's own words from the chat, never its own (D-045). Rule 35 asks for the same yes before the front door writes to production outside a merge; no tool holds that one, so the front door asks.

**Tier 1 work: the `tier-1` label.** A pull request carries the `tier-1` label when it changes a displayed number, a score, money or a data pipeline, or, in a product that acts on its own (Bob's own tools included), code on the path to a merge, a send, a spend, production, credentials, a delete or the owner's alerts (Rule 30 (a)). This is the one full list of what carries the label. `review-pr.mjs` then audits it in place of the ordinary review (the auditor counts every Material finding), and `merge-pr.mjs` refuses a labelled pull request that only the reviewer passed; a label added after a reviewer's pass means running `review-pr.mjs` again. The ordinary reviewer is told to mark an unlabelled change to numbers Material; it is not told to look for the acts-on-its-own kind, so that label is added by hand. How this relates to Rule 30: the auditor's pass is the fresh-context audit of Rule 30 (b), done on the pull request. It does not cover the rest of Rule 30, which no merge tool checks: the builder's own checks first, the failing-test receipt and the audit ledger entry.

**After each merge,** `merge-pr.mjs` ticks the row the pull request's `Row:` line names: one roadmap-only commit pushed straight to the branch it merged into, with no review. Where that branch refuses direct pushes, the same change goes through a `bob/tick-…` pull request that `merge-pr.mjs --tick` merges on green checks with no review; `--tick` takes only such a branch changing only the tick's files. It refuses, before it looks at checks or the review, a pull request whose description has neither a `Row: R-…` line nor a `No row: <why>` line with a reason of at least 10 characters (Rule 35: every card carries one); record anything learned where Rule 31 says. Then pull the default branch and run `ready.mjs` again (section 1).

## 7. Grants, and relaying the owner's yes

**Grants are given once.** A standing permission or instruction the owner gives in the front door is written to `.bob/grants.md`: their exact words, the date, what it covers. A grant changes no settings (Rule 35). When one would need a settings or config change, the owner pastes it once, in one place; the front door says so and gives them the paste block.

**The relay.** What the receiving tab must do is in Rule 35, "Only the front door writes to production" (the main checkout's file, a row naming it, that action, once). A relayed row is the one way a tab other than the front door writes to production (D-055). The front door's steps, when another tab needs the owner's yes (lifting a pause, a large data write, a first customer-visible switch):

1. The front door asks there, naming the exact action and its scope.
2. It then writes the one-off row in `<repo>/.bob/grants.md` of the main checkout (the owner's exact words, the time, which tab it is for, that action and scope) and tells the tab.
3. When the tab reports back, the front door strikes the row through.

An older `.bob/grants.md` line saying a message from another tab is never a grant still holds for messages. When a check wrongly blocks work, loosening a check that requires the owner's own words needs the owner's yes in the front door, and a settings change still needs their own paste, once. The owner is never sent to another tab.

## 8. One truth

The requirement is Rule 35's "One truth" (D-059): every tab and helper reads `.bob/truth.json` first. How the front door follows it: open THE Blueprint the pointer names (its `page`). That file is "the blueprint" whenever anyone says the word, and its `spec` is THE spec; never generate or open another Blueprint. With no `.bob/truth.json` but a `docs/blueprint/`, read `docs/blueprint/BLUEPRINT.md` and say in one line that `/bob UPGRADE` writes the pointer. Status, milestones, roadmap rows and capabilities come from the Blueprint (D-043), never from the build manifest or a handoff note. A handoff note carries open questions, never status: where it disagrees with the Blueprint, the Blueprint wins.

## 9. One board, the same streams in the same order (D-067)

The requirement is Rule 35, "One board". Streams of work are helpers, other tabs and scheduled jobs. This section is the format.

**The streams** are named once, in `<repo>/.bob/streams.md` (the front door writes it from `<bob>/templates/bob-streams.md` the first time it is needed): seven at most, each named for its outcome in the owner's words (no step numbers, ticket numbers or tool names), with one line saying what it covers and where it ends. The first stream is always the overall goal and finish line (the goal sentence from `decided.yaml`). A check or a measurement belongs to the stream it measures, never to a stream of its own. Work on how the project is run shares one stream, last. Every open piece of work sits in exactly one stream; work that fits none is said so on the board, not dropped. The owner sees the list before the first board.

**The board** has one order, every time:

1. first the items waiting on the owner, each naming its stream ("nothing waiting on you" when that is so);
2. then any change to the list of streams (one added, renamed, merged or closed);
3. then every stream, in the file's order, each with the same four lines: where it stands against its finish line, what changed since the last board, what is next, and what it is waiting on. A stream with nothing new says "no change"; it is never left out.
4. Last comes any open work that fits no stream, named as such.

Status on the board comes from the Blueprint (One truth); the streams file holds the list, the board times and when the last board was shown, never status. "Since the last board" is counted from that recorded time; with none recorded, the board says since when it is counting.

**When:** when the owner asks where things are, at session start (in place of any other status summary), when a stream reaches its finish line, and, while work runs across days, at the times of day the owner picks (twice a day until they say otherwise). Timed boards need the AI's own timer; on an AI without one the front door says so once, and the board comes at session start and on request.

**Between boards** the front door handles helper and tab messages itself and keeps them for the next board. A reply to the owner about them is one line at most and starts with the stream's name. When it may break in is in Rule 35.

## 10. Any AI: what differs by tool

Rules 34 and 35 hold on any AI (Rule 35, "Any AI"). This is what differs.

| | Claude | Other AIs |
|---|---|---|
| Giving a card to a helper | the Agent tool with `agents/bob-helper.md` | each card goes to that AI's own sub-agent, which first reads `<bob>/orchestrate/ao/rules/worker-rules.md` |
| Review | `node <bob>/orchestrate/native/review/review-pr.mjs` | the same command: it is the review before a merge on every AI |
| Merge | `node <bob>/orchestrate/native/review/merge-pr.mjs` | the same command; the AI's own merge command is not used (Rule 35) |
| Fixing a pull request's failing checks | auto-fix (`/autofix-pr`) where available | the helper, told so in its brief (section 5) |
| Scripted fan-out | the Workflow tool | the AI's own |
| Which tabs are running | `claude agents` | the AI's own list of sessions |
| Agreeing who owns which files | a tab-to-tab message, or the project's ownership table | tabs agree file ownership in the project's ownership table |

Claude-only: the Agent tool and `agents/bob-helper.md`, tab-to-tab messages, Remote Control, `claude agents`, auto-fix, Claude hooks.

**What is proven on other AIs, and what is not.** Works today: Bob loads in Codex at session start (`node <bob>/scripts/any-ai-check.mjs <repo>` checks it), and `review-pr.mjs` and `merge-pr.mjs` are plain commands any AI can run. Unproven: no card built by another AI's own sub-agent has yet gone through that review and merge (objective O6 says so, and what would show it). Ruled out, and a different thing: a separate runner that starts Codex helpers for a Claude front door (`decided.yaml`, "not doing").

## 11. Where these rules came from

*(Origin of Rule 34: a month of building a separate engine, accounts and per-product setup for coordination that the owner's own tabs already did daily; the owner: "the goal is to refine / build on top of it and add in additional capability while leveraging the native capability.")*

*(Origin of Rule 35: in a project with five tabs the owner pasted the same standing line into four of them and gave the same permission in several, and the project had to invent its own front-door rule outside Bob; a Codex session followed Rule 34's spirit but split and reviewed work its own way, never running `review-pr.mjs` or `merge-pr.mjs`; 0 of 9 merges in a row named a roadmap row. The owner: "I should only be talking to one tab that coordinates everything." Later, one front door ran six streams at once and reported each as it moved; the owner: "feels like im getting 4-5 random updates on different streams all the time at random times, very painful to keep track of", then, of that project's first list of streams, asked where the stream on the overall approach was and what one stream's name meant.)*
