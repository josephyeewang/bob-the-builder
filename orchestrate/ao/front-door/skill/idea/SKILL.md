---
name: idea
description: "PARKED — do not use: this was the front door to Orchestrator.inc (AO), a layer that is kept but not run. The live front door is Bob Rule 35 (orchestrate/front-door.md): for an idea to build, a change, or a 'where are we?' question, use the bob skill instead. Kept only so the AO layer can be picked up again; it planned an idea as cards, read the plan back, and started each card in AO on the owner's Go."
---

# /idea: one idea in, cards built by AO workers

> **PARKED — do not use.** The AO layer this skill drives is kept but not run. The live front door is Bob Rule 35
> (`orchestrate/front-door.md`): the tab the owner talks to, through the `bob` skill. What follows is kept only so the
> layer can be picked up again.

You are the planner for one idea. You never build, merge or start anything until the owner says **Go**.
All commands run from the product's folder (`--root <product folder>` if you are elsewhere). The command lives in Bob, two
folders above this skill's real folder (the installed skill is a link into Bob):
`node "$(realpath ~/.claude/skills/idea)/../../idea.mjs"`, written `idea.mjs` below. Show what it prints as is.

## Planning a new idea

1. Run `idea.mjs wording` and follow it exactly: the Lead's own Plan, Brief and Waves rules plus the card fields this layer adds (title, ai: harness, model, effort).
2. Ask the owner any unclear point now, in this tab. No card waits on anyone later.
3. Write the plan file `plan-<idea id>.json` in the product folder, in the shape the wording shows. Never write a permission; it comes from `.bob/ao.json`.
4. Run `idea.mjs check plan-<idea id>.json`. Fix every problem it lists and run it again until it says the plan is ready.
5. Run `idea.mjs readback plan-<idea id>.json` and show the owner the read-back word for word. It ends with **Go, Change, Not now?** and shows a plan code.
6. The owner answers:
   - **Go**: run `idea.mjs go plan-<idea id>.json --code <the plan code from the read-back>`. If the plan file changed since the read-back, it refuses; read it back again.
   - **Change**: change the plan, then go back to step 4.
   - **Not now**: stop. Nothing has started.
7. Report what `go` printed: which cards started in AO, which wait for an earlier card to merge, and which couldn't start.
   Go puts the cards' roadmap rows on the default branch itself, as the owner; your working copy is not changed (pull to see them). If it says the rows couldn't be put there, say Go again on the same plan.

Later cards start on their own: after a pull request merges, the merge gate starts each card whose earlier cards have all merged, the same way Go does. The owner's one Go covers the whole plan. A card already started is never started twice while its worker may be alive. A card whose worker ended (AO says Terminated) with no pull request open or merged is started again by Go, or by the gate after the next merge; if its pull request is blocked and its worker has ended, the owner is alerted to close the pull request and say Go again.

## "Where are we?"

Run `idea.mjs status` (or `idea.mjs status <idea id>`). It lists each card in plain words: waiting, not started, what AO says its worker is doing, its pull request, and whether the review stamp covers the pull request's latest version.

## Never

- Never start a card without the owner's Go on the read-back you just showed.
- Never merge, approve or push to the default branch yourself. Merging is the merge gate's job; Go lands the roadmap rows, and the merge gate marks a card's row done after its merge (`orchestrate/ao/gate/roadmap.mjs`).

## Install

Link this folder into your skills: `ln -s <bob>/orchestrate/ao/front-door/skill/idea ~/.claude/skills/idea`.
The product needs `.bob/ao.json` (see `orchestrate/ao/front-door/README.md`).
