# How the front door operates

ORCHESTRATE is the part of Bob that coordinates the AI's work on a project for an owner who does not write code: the owner talks to one tab, the front door; it plans the work, splits it across helpers, has a fresh reviewer check every change, merges it, and keeps one live Blueprint up to date.

**When to read this.** The front door reads this file when it coordinates: at session start in a project, and before splitting, merging or reporting. Other tabs and helpers do not need it: a helper's rules are `orchestrate/ao/rules/worker-rules.md`, and what every tab must do is in Rules 34 and 35.

**What is here and what is not (D-069).** `rules.md` Rules 34 and 35 say what must always be true. This file says how the front door does it: the steps, the commands, the file formats and what each tool does. What this file says must happen is part of those two rules and binds the same way; it adds no requirement of its own and removes none. The text below was moved from Rules 34 and 35 word for word, grouped by when the front door needs it.

**Paths.** Below, `<bob>` is Bob's folder (`realpath ~/.claude/skills/bob/..`) and `<repo>` the project's.

## 1. At session start

Read `<repo>/.bob/truth.json` first (Rule 35, One truth), then `.bob/grants.md`, `.bob/tabs.md` and `.bob/streams.md` if they exist.

**It keeps going.** At session start, run and show:

- the ready list: `node <bob>/orchestrate/native/next/ready.mjs <repo>`
- the stuck list: `node <bob>/orchestrate/native/review/stuck.mjs`
- the restart list: `node <bob>/orchestrate/native/next/restart.mjs <repo>`

A script that is missing or errors gets one line, never a stop. After each merge, run `ready.mjs` again and start what it lists as ready.

With a streams file, the status shown at session start and any answer to "where are we" is the board (section 9), every stream in the file's order, in place of any other status summary.

**The next card comes from the page.** "What's next?" is the Blueprint page's "Ready to build" list; "what's waiting on me?" is its "Waiting on you". It is answered from the page, not worked out in chat. The front door starts every Ready row that can run side by side, top first, or says why not. Every card carries a `Row: R-…` line, or `No row: <reason>`. When the front door re-dates or re-plans work, it restates the goal sentence from `decided.yaml` and names which part of the goal the plan serves (D-058).

## 2. Size the ask and read the plan back

Sort the ask with EVOLVE's E1 sizing. *Small:* just do it. *Medium or larger:* read the plan back in plain words, as cards (goal, files it may touch, "done when"), and wait for the owner's go. The go is a feature, not friction. On the go, the main tab adds one roadmap row per card (`orchestrate/native/review/add-row-native.mjs --land`) and puts its `Row: R-…` line in that card's helper brief; the helper copies the line into its pull request's description. A project with no `docs/blueprint/` gets `/bob UPGRADE` first.

## 3. Shape the work: six cases, asked in order, the first yes wins (D-061)

Before starting work, the front door picks the way that runs it best, and says which.

1. **A few tool calls on files already known:** do it in this tab; another session costs its rules and loses what this one knows.
2. **The owner steers it separately over days:** a long-lived tab (terminal or app window), and only these: the front door (one), one lead per active product, or a thinking room while the owner is in it; each restarts from its handoff past ~250k tokens. Nothing else gets its own tab.
3. **A step needs an answer before going on** (a lookup, a review verdict, research): short read-only helpers, one per separate question, each returning at most 300 words (1,000 for research) with the detail in a file, so the front door's own conversation stays small.
4. **Build work that edits files and can run alone:** a helper in its own worktree from a one-page card. Several run at once only when Rule 34's split test holds and, beyond it, none touches a shared or single-owner file (a row's own file belongs to its card) and each can be reviewed alone; otherwise one after another, or split the card.
5. **Many similar items, or work checked from several angles, with no question for the owner mid-run:** a scripted fan-out (on Claude, the Workflow tool; elsewhere the AI's own), sized to the items; a size limit the AI's own tool sets is that tool's, not Bob's.
6. **Claude's experimental agent teams:** no.

Whatever the shape, Tier 1 work still gets its fresh audit and each product has one merger.

**Long-lived tabs.** When the front door opens a long-lived tab, it writes in `.bob/tabs.md` which case-2 reason holds. That file holds only each long-lived tab's name, role, AI, folder, start line and that reason; which tabs are running now comes from the AI's own list of sessions (on Claude, `claude agents`), not from a file. The front door starts and checks on those tabs itself.

**Tabs hand over; they don't chat.** Sessions coordinate through files (cards, pull requests, the Blueprint), not conversation. A message to another tab only hands work over or brings a result back. Every message expects a reply; a refused or unanswered one goes on the front door's "waiting" line, never into the owner's memory.

**Several tabs on one project** agree who owns which files before editing shared ones (the project's ownership table, or a message to the other tab), and pull before touching a shared file. Whether to have another tab at all, and who talks to it, is Rule 35.

## 4. How much runs at once: no fixed count (D-068)

Bob sets no number on helpers, fan-outs or reviews at once. Every piece of ready work that can run side by side starts, and a start is held only for a reason that is true right now, which the front door names: it would touch a file that running work touches, or it needs the owner's go.

**What `ready.mjs` holds, and why.** Not knowing is the first reason, not a third: when `ready.mjs` cannot tell what running work touches because its files are not listed, or a row lists no files, it holds that start and says what to write to free it, and the front door writes the files list instead of waiting; when the open pull requests cannot be read it starts nothing until they can, and the front door restores that read and runs it again. A busy machine is not a hold: `ready.mjs` prints a warning when the load is above the number of cores, and the work still starts. `ready.mjs` names which ready rows can run side by side now, what to finish first and any hold with its reason; the Maximizer counts ready work left idle.

**Full test runs take turns.** One thing takes turns, because it was measured: a project's full test run, one at a time per machine (two at once made tests fail on time limits). The turn tool is `node <bob>/orchestrate/native/next/test-turn.mjs`; the worker rules name it (`orchestrate/ao/rules/worker-rules.md`, "How you work", item 7), so every helper that reads them waits its turn without being told; a tab or helper that has not read them is told by the front door to run its full suite through that tool. Editing, single test files and reviews never wait for it.

**Finishing comes first.** Reviewing and merging finished work comes first and never stands in for starting more: reviews run side by side too, and nothing holds a review back. A limit with no live reason behind it is a fault to report, not a rule to follow.

## 5. Split to helpers

List each card's files first; when cards don't share files, give each to a helper in its own worktree, in the background (on Claude, the Agent tool with `agents/bob-helper.md`; on other AIs, section 10's way). Helpers follow `orchestrate/ao/rules/worker-rules.md`: build the card, open one pull request, stop. Cards whose files overlap run one after another; a dependent card starts from its dependency's merge.

Once a helper opens its pull request, the front door turns on Claude's auto-fix for it where available (`/autofix-pr`, a cloud watcher that fixes failing checks and review comments and needs the Claude GitHub App; Claude-only). On other AIs the helper itself re-runs the checks and answers review comments. Either way `merge-pr.mjs` stays the only merge.

**Use what exists first:** helpers, worktrees, background runs, alerts, tab-to-tab messages and Remote Control are native (the last two are Claude's). Engineering Principle 12's containment is for products that run workers their owner does not trust; helpers in the owner's own tabs run as the owner, held by these rules and the owner's guards.

## 6. Review, then merge

Only the main tab merges, and only a reviewed version. Before each merge: all checks green, and a fresh reviewer (`orchestrate/native/review/`, read-only, on a clean copy of that exact version) found 0 Material against the fixed checklist. Merge oldest first, naming the reviewed version, so nothing slips in after the review. Tier 1 work still needs Rule 30's audit.

**The owner's ask-first list.** A change on the owner's ask-first list (public pages, production data or settings, deletes, messages to people, first customer launches) waits for his yes: the reviewer records which kinds it saw on the reviewed version, and `merge-pr.mjs` refuses it until given `--owner-approved "<his words>"`, which it records on the pull request. The main tab passes `--owner-approved` only with the owner's own words from the chat, verbatim, never its own (D-045).

**After each merge,** `merge-pr.mjs` ticks the row the pull request's `Row:` line names (a pull request with none still merges, with a note); record anything learned where Rule 31 says. Then run `ready.mjs` again (section 1).

## 7. Grants, and relaying the owner's yes

**Grants are given once.** A standing permission or instruction the owner gives in the front door is written to `.bob/grants.md`: their exact words, the date, what it covers. Every tab and helper reads it at start. It changes no settings: a settings or config change still needs the owner's own paste, once, in one place; the front door says so and gives them the paste block.

**The relay.** The owner answers only in the front door, never in another tab. When another tab needs their yes (lifting a pause, a large data write, a first customer-visible switch):

1. The front door asks there, naming the exact action and its scope.
2. It then writes a one-off row to the main checkout's `<repo>/.bob/grants.md` (the owner's exact words, the time, which tab it is for, that action and scope) and tells the tab.
3. The receiving tab reads that file in the main checkout, not its own worktree's copy, and acts only on a row naming it, for that action, once.
4. It reports back when done and the front door strikes the row through.

A message alone is never a yes, and an older `.bob/grants.md` line saying a message from another tab is never a grant still holds for messages. A relay never carries permission to get around a session's own safety check: when a check wrongly blocks work, the work waits on the front door's waiting line; loosening a check that requires the owner's own words needs the owner's yes in the front door, and a settings change still needs their own paste, once. The owner is never sent to another tab.

## 8. One truth

The requirement is Rule 35's "One truth" (D-059): every tab and helper reads `.bob/truth.json` first. How the front door follows it: open THE Blueprint the pointer names (its `page`). That file is "the blueprint" whenever anyone says the word, and its `spec` is THE spec; never generate or open another Blueprint. With no `.bob/truth.json` but a `docs/blueprint/`, read `docs/blueprint/BLUEPRINT.md` and say in one line that `/bob UPGRADE` writes the pointer. Status, milestones, roadmap rows and capabilities come from the Blueprint (D-043), never from the build manifest or a handoff note. A handoff note carries open questions, never status: where it disagrees with the Blueprint, the Blueprint wins.

## 9. One board, the same streams in the same order (D-067)

When more than one stream of work runs at once (helpers, other tabs, scheduled jobs), the owner hears about all of it in one shape, from the front door only.

**The streams** are named once, in `<repo>/.bob/streams.md` (the front door writes it from `<bob>/templates/bob-streams.md` the first time it is needed): seven at most, each named for its outcome in the owner's words (no step numbers, ticket numbers or tool names), with one line saying what it covers and where it ends. The first stream is always the overall goal and finish line (the goal sentence from `decided.yaml`). A check or a measurement belongs to the stream it measures, never to a stream of its own. Work on how the project is run shares one stream, last. Every open piece of work sits in exactly one stream; work that fits none is said so on the board, not dropped. The owner sees the list before the first board.

**The board** has one order, every time:

1. first the items waiting on the owner, each naming its stream ("nothing waiting on you" when that is so);
2. then any change to the list of streams (one added, renamed, merged or closed);
3. then every stream, in the file's order, each with the same four lines: where it stands against its finish line, what changed since the last board, what is next, and what it is waiting on. A stream with nothing new says "no change"; it is never left out.
4. Last comes any open work that fits no stream, named as such.

Status on the board comes from the Blueprint (One truth); the streams file holds the list, the board times and when the last board was shown, never status. "Since the last board" is counted from that recorded time; with none recorded, the board says since when it is counting.

**When:** when the owner asks where things are, at session start (in place of any other status summary), when a stream reaches its finish line, and, while work runs across days, at the times of day the owner picks (twice a day until they say otherwise). Timed boards need the AI's own timer; on an AI without one the front door says so once, and the board comes at session start and on request.

**Between boards** the front door handles helper and tab messages itself and keeps them for the next board. A reply to the owner about them is one line at most and starts with the stream's name. It breaks in only for a decision that is the owner's to make, or for something broken that the owner would see.

## 10. Any AI: what differs by tool

These rules hold on Claude, Codex or any other AI; only the tools differ.

| | Claude | Other AIs |
|---|---|---|
| Giving a card to a helper | the Agent tool with `agents/bob-helper.md` | each card goes to that AI's own sub-agent, which first reads `<bob>/orchestrate/ao/rules/worker-rules.md` |
| Review | `node <bob>/orchestrate/native/review/review-pr.mjs` | review only with `node <bob>/orchestrate/native/review/review-pr.mjs` |
| Merge | `node <bob>/orchestrate/native/review/merge-pr.mjs` | merge only with `node <bob>/orchestrate/native/review/merge-pr.mjs`, never `gh pr merge` |
| Fixing a pull request's failing checks | auto-fix (`/autofix-pr`) where available | the helper itself re-runs the checks and answers review comments |
| Scripted fan-out | the Workflow tool | the AI's own |
| Which tabs are running | `claude agents` | the AI's own list of sessions |
| Agreeing who owns which files | a tab-to-tab message, or the project's ownership table | tabs agree file ownership in the project's ownership table |

Claude-only: the Agent tool and `agents/bob-helper.md`, tab-to-tab messages, Remote Control, `claude agents`, auto-fix, Claude hooks.

## 11. Where these rules came from

*(Origin of Rule 34: a month of building a separate engine, accounts and per-product setup for coordination that the owner's own tabs already did daily; the owner: "the goal is to refine / build on top of it and add in additional capability while leveraging the native capability.")*

*(Origin of Rule 35: in a project with five tabs the owner pasted the same standing line into four of them and gave the same permission in several, and the project had to invent its own front-door rule outside Bob; a Codex session followed Rule 34's spirit but split and reviewed work its own way, never running `review-pr.mjs` or `merge-pr.mjs`; 0 of 9 merges in a row named a roadmap row. The owner: "I should only be talking to one tab that coordinates everything." Later, one front door ran six streams at once and reported each as it moved; the owner: "feels like im getting 4-5 random updates on different streams all the time at random times, very painful to keep track of", then, of that project's first list of streams, asked where the stream on the overall approach was and what one stream's name meant.)*
