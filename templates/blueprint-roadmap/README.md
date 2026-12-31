# Blueprint & Roadmap: the fact files

Bob's setup and `/bob UPGRADE` copy this folder into a project as `docs/blueprint/`, once; after that it is the
project's own. A path below that starts with `<bob>/` is in Bob's own folder, not in the project. Each short fact has
one home here; the product, market, behaviour and architecture documents are chapters that hold depth and link to these
facts instead of re-typing them.

| File | Holds | Who changes it |
|---|---|---|
| `decided.yaml` | the goal, objectives and targets, "not doing", who it's for, the rules, adopted capabilities | only a decision the owner approves, with its decision-log entry in the same change |
| `exit-tests.yaml` | each milestone's pass/fail exit test (files in `tests/exit/` only) | only with the owner's approval |
| `blueprint.yaml` | the product name, the summary's judgment fields (risk, one-line read), the loop's steps, milestones, dates and slips, modules with their part lights and stage dates, capabilities, competitors, research, chapter paths, the as-of date | the daily roadmap change |
| `rows/<row-id>.yaml` | one roadmap row each | the change whose task names that row |
| `scoping.yaml` (optional) | the scoping: the ask in one line, the journey's steps, what we build from (with what we take and its license), fixes and additions, known mistakes to avoid (with where each was seen), the structure, and the questions for the owner | NEW mode's scoping (Steps 0 to 1a); later, ordinary docs changes. Delete it if the project has no scoping to show |
| `front-page.md` | the front page, the read for deciding: sections 0 to 8 and R, with their [C]/[G]/[O] marks | its generated parts by the page builder only; the rest by the daily roadmap change |
| `history-page.md` | the second page, "History & evidence": appendices A to M and the Z archive, each with its frozen banner and a stable anchor | frozen blocks never; the rest by the daily roadmap change |
| `module-card.md` | the module card's fixed fields, Head then 0 to 8, in order | the module's own change; generated fields by the page builder only |
| `competitor-card.md` | the competitor card's fixed fields, Head then 1 to 9, in order (cards live in the Market chapter) | the Market chapter's change; generated fields by the page builder only |
| `map.md` | the main architecture diagram as text [mermaid], wide (desktop) and tall (phone) layouts, and the one-cut rule | the page builder only (generated from the module and step lists) |
| `visual-devices.md` | colour tokens (light and dark, defined once), light chips with symbol and word, receipts, folds, the 72-character prose rule | a change the owner approves |
| `chapters/product-spec.md` | the Product chapter: depth only; copy to `docs/product-spec.md`. Its goal, objectives and not-doing are `<!-- blueprint:<kind> -->` blocks the page builder fills from `decided.yaml` (D-060) | ordinary docs changes; the blocks by the page builder only |
| `chapters/market.md` | optional: keep only for real market work. The Market chapter: landscape, comparison, "why not just ask a general AI", what we take, positioning, coverage, watch list, competitor cards; copy to `docs/market.md` | ordinary docs changes |

**What the fact checks read (D-060).** `scripts/blueprint/fact-twice-check.mjs` runs three tests, each on its own set of files:
- **Word-for-word copies** (a date, a target, a rule or a capability typed again) are checked in the Blueprint's chapters (as `blueprint.yaml` lists them), its cards (`docs/blueprint/cards/`) and the `handwritten:` files.
- **Stale generated blocks** (`<!-- blueprint:<kind> -->`) are checked in all of those, plus the root `README.md`, `AGENTS.md` and `CLAUDE.md`, `docs/build-manifest.md`, `docs/PROJECT-STATE.md` and the spec `.bob/truth.json` names.
- **Restated sections** (a heading or label naming the goal, objectives, modules or the plan, a phase-status table, or a "Status as of" line, that is neither a pointer nor a block) are checked only where a second copy grows outside the Blueprint: the root `README.md`, `AGENTS.md` and `CLAUDE.md`, `docs/build-manifest.md`, `docs/PROJECT-STATE.md` and the spec `.bob/truth.json` names. They fail once `.bob/truth.json` exists, and warn before.

The Blueprint's own chapters and cards are part of it, so they are not read for restated sections. Status sections are `status-twice-check.mjs`'s to check.

**The owner's words, one format.** A change to a decided fact (`decided.yaml`, `exit-tests.yaml` or `tests/exit/`)
adds an entry to the product's decision log in the same change, and that entry carries exactly one line:

```
Owner's words (YYYY-MM-DD, <where it was said>): "<the exact words>"
```

The date is the day the owner said it, as `YYYY-MM-DD`; the place names where it was said (for example, the session or
thread); the quote is the owner's own words, never empty. Every check that looks for the owner's approval reads this
line and nothing else. One such check is copied into a project: `goal-change-check.mjs` refuses a change to the goal
unless the goal sentence sits inside the quote marks of such a line, new or older, in the section `goal_source` names
(below). For every other decided fact, whoever reviews the change
looks for the line. A check can tell that the line is there and well formed; it can't tell a real quote from an
invented one, so the owner reading the change is what catches that.

**The goal is the owner's sentence (D-058).** `goal:` is what the product achieves for the people it serves, in the
owner's words; `goal_source: "<file>#<heading>"` names where they said it: by default the decision-log entry whose
"Owner's words" line holds the goal (`docs/decision-log.md#D-001`, which names the heading `### D-001: ...`; anchors match exactly), or a spec section whose line is itself an
owner's-words quote (the Product chapter template has no mission of its own: the goal lives in `decided.yaml`). The
schema check fails when no owner's-words line there holds the goal inside its quote marks, and
fails the template's placeholder goal once a real row is planned or building; with `strict_goal: true` (the template's
setting) it also fails a goal with no source, and without it only warns. `goal-change-check.mjs` holds every pull request
to one rule: a goal change or first fill passes only if the goal sentence sits inside the quote marks of an owner's-words line (Owner's words (date): "..."), added by this change or older, in the section goal_source names. Text outside the quote marks, or any other
document's sentence however old, does not count. Each objective may say `kind: engineering` for a
quality of how the product is built (fast, accurate, tested); those show under "How we get there", never as the goal,
and at least one objective must be an outcome (no `kind` means outcome). A chapter that states its own "overall goal"
is warned about: a module's goal for itself is fine, said as that module's.

**What a row's status means.** `planned` means not approved yet: the row needs the owner's go. `building` means
approved: ready to start, or in progress. The owner's go moves a row from `planned` to `building`. `done`, `not done`,
`dropped` and `parked` close a row.

**What's next, and what waits on the owner.** The page is the one place that answers both. Under "Next, by value for
size" it keeps two lists. *Ready to build* holds the `building` rows whose `after:` rows are all `done` and that ask
nothing of the owner; *Needs your go* holds the `planned` rows. A `building` row still waiting on a row in its `after:`
list, or on the owner, is named under Ready as held, with what it waits on. "Waiting on you" is generated too: every
`planned` row, plus every open or parked row with `waiting_on_owner`. `summary.waiting` in `blueprint.yaml` is
optional; when written, the page also points to that list of asks kept elsewhere.

Two optional row fields feed this. `after: [R-M1-2, R-M2-1]` lists the rows this row waits on (each must have a row
file; scripts that look for ready work read this field through `afterOf` in `<bob>/scripts/blueprint/rules.mjs`).
`waiting_on_owner: "<what the owner must give>"` is a short text, such as a login or a decision.

**What each row is for: `serves`.** A row may carry `serves: [O1, safety]`: the objective ids in `decided.yaml` it
moves, and/or the words `safety` or `quality` for light safety and quality work. The schema check fails a value that is
neither. An open row (`planned` or `building`) that serves nothing is a side quest: the page shows what each open row
serves and lists the rest under "Side quests: need your yes" in Needs your go, and the deck shows the same. The schema
check warns about a side quest; it fails one when `decided.yaml` sets `rows_must_serve: true`. Closed rows need no
`serves`. `add-row-native.mjs --serves O1,safety` writes the field.

**When objectives conflict: the ladder.** `decided.yaml` may carry `ladder:`, a list of objective ids (and/or `safety`,
`quality`) highest first, each with an optional `why`, and `conflicts:`, the conflicts already met, each with
`between`, `wins` and `how`. The higher objective wins a real conflict. Both are optional; the schema check fails a
ladder id that is not an objective or `safety`/`quality`, and one listed twice. The page shows them under Objectives,
and the deck on its own sheet. Like every decided fact, they change only with the owner's yes.

**Ranking the roadmap: value and size.** A row may carry `value` (1 to 5: how much finishing it matters) and `size`
(`S`, `M` or `L`: how much work it is). Both are optional. Each Next list is ranked by value divided by size (S counts
1, M 2, L 4), ties going to the earlier date; rows without both fields are listed after them as "not yet sized". Mark
a guess as a guess in the row's comment until the owner confirms it.

**Late rows.** A row whose `date` is before the page's as-of day, and that is still open (status `planned` or
`building`), shows "Late", ranks first in its list, and is named in the summary.

**The page stays short.** A `done` or `dropped` row whose newest date (its `date`, or a `YYYY-MM-DD` written inside a
receipt) is more than 30 days before the as-of day folds into one "N older rows" line on its module card. The rows
are listed once, folded, under "Older rows" at the end of the phone view and on the history page. Nothing is deleted
from the row files. A row with no date at all never folds. The footer gives the page's weight: its lines, the rows
shown and the rows folded.

**Parked rows.** `status: parked` with a `why: "<the reason>"` (required) says a row is set aside on purpose. The page
shows "Parked: <why>", keeps it out of the plan and the ranked list, and never shows its old date as due. A `trigger`
on a parked row says what would bring it back.

**Milestones with no date.** `estimate: none` says the milestone has no date on purpose; its `condition` (then
required) says what would set one, and the page shows "no date yet: <condition>". The template's `<YYYY-MM-DD>`
placeholder means nobody has filled the estimate in yet; the page shows the same line, marked "estimate not filled in".

Parts of the Markdown templates between `<!-- generated -->` and `<!-- /generated -->` are built from the fact
files and are never typed by hand. Frozen history sits between `<!-- frozen -->` and `<!-- /frozen -->`. For a
small product, only the core [C] sections appear, and the Product and Market chapters may be one file with two
headings.

Two checks keep it true. They are copied into the project too; run them from the project's main folder:

- `node scripts/blueprint/schema-check.mjs .`: every file has its fields.
- `node scripts/blueprint/fact-twice-check.mjs .`: no owned fact is typed again in a chapter or card. Besides
  `docs/blueprint/cards/`, it reads only the files `blueprint.yaml` lists under `chapters` and `handwritten`, so list the
  project's real documents there. It warns about a listed path that gives it nothing to read.

**Live re-check of shown numbers.** The summary has one line saying whether the product's own check of its shown
numbers against their live source exists, when it last ran and what it found. Set `numbers_check` in
`blueprint.yaml`: `applies: "yes"` when the product shows numbers people act on, or `"no"` with a `why`. With
"yes", the line is read from the newest report the product's check saved in the repo (audit lens L37 writes
`audit-artifacts/L37-perpetual-data-fidelity-crawler-<day>.json` per run); a last run more than 14 days before
the as-of day is marked overdue. The Blueprint runs no check itself. The report must be saved in the repo. When
`audit-artifacts/` is ignored by git, or the full report should stay private, save a file with only the four
fields the line reads in a tracked folder and name it in `reports:`. Rebuild the page after each new report.
Lens L37 gives the detail.

Three more only warn, so they never hold back an urgent fix:

- `node scripts/blueprint/as-of-check.mjs .`: keeps it fresh. It warns when `blueprint.yaml`'s `as_of` is more than
  7 days older than the newest change on the default branch. `--strict` makes that fail. While the Blueprint is
  still this blank template (`as_of` is the placeholder, or the only row is the example row), it skips the date
  comparison and warns "Blueprint not filled in yet" instead.
- `node scripts/blueprint/status-twice-check.mjs .`: keeps it the only status home. It warns when AGENTS.md,
  CLAUDE.md, README.md, `docs/` or a `handwritten` file keeps its own status section ("Where we are", "Next steps",
  "Open items", a long **Status:** paragraph and the like) instead of a short pointer to `docs/blueprint/BLUEPRINT.md`.
  `--strict` makes it fail once the project has turned its copies into pointers.
- `node scripts/blueprint/deck-check.mjs .`: keeps the saved deck in step. It warns when the deck no longer matches
  the fact files it was built from, or was edited by hand (skipped while there is no deck yet). `--strict` makes it fail.

All five run on GitHub through the project's `.github/workflows/blueprint-check.yml`. The checks' own tests stay in Bob
(`<bob>/scripts/blueprint/selftest-blueprint.sh`); `/bob UPGRADE` brings newer versions of the checks.

The page builder stays in Bob. It makes the pages from these files and refuses data that fails the schema check:
`node <bob>/scripts/blueprint/render-blueprint.mjs . --commit <sha> --now <ISO time> --out <dir>` writes the phone
view (`docs/blueprint/BLUEPRINT.md`) and the deck (`docs/blueprint/BLUEPRINT-deck.html`), both saved in the repo and
never hand-edited, and the rich page (`<dir>/index.html`, `<dir>/history.html`, built, not saved in the repo). Same
input, byte-identical output. It is the one builder: any rebuild, after a row tool or a hand edit to a fact file,
keeps both saved pages in step.

**The deck: the page to open.** The page builder draws the same fact files as a numbered slide deck (to draw only
the deck, `node <bob>/scripts/blueprint/render-deck.mjs .`) in the owner's design, `docs/blueprint/BLUEPRINT-deck.html`, saved in the repo (it reads no clock
and names no commit, so the same files give the same bytes; never hand-edited). White numbered sheets on graph paper,
each with a header row, corner marks and a title block (product, sheet name, as-of, sheet n / N). Each sheet is drawn
only when its data exists, in this order: cover; where we are (done, building, needs your go, late); what's next;
waiting on you; the scoping sheets; the loop (a diagram); the modules, one card each with its light; the roadmap by
module; objectives and rules; not doing; competitors; the gap matrix ("out there vs missing vs planned", when
competitors list the capability IDs they cover under `does` and `partly`); research; exit tests. Text still in the
template's angle brackets is never drawn, so a fresh copy's deck is the cover alone. The deck carries a fingerprint
of the fact files it was drawn from and of its own text, and `scripts/blueprint/deck-check.mjs` (copied in with the
other checks, run by `blueprint-check.yml`) warns, never fails, when a fact file changed without a rebuild or the deck
was edited by hand; the schema check makes sure `does` and `partly` name
capability IDs that `blueprint.yaml` defines.

**Scoping sheets.** When `scoping.yaml` is filled in (its `ask` is no longer the placeholder), the deck adds, after
"waiting on you": the journey as a diagram with its step table; where each piece comes from; what we fix and add;
the mistakes we will not repeat, numbered K01 on; how the parts connect (a diagram from each part's `feeds`); and what
we need from the owner. A list left as `[]` leaves out only its sheet. The schema check checks the file when it is
there. Bob's tests: `<bob>/scripts/blueprint/selftest-deck.sh`.

The files use a small part of YAML (maps, lists, quoted or plain text, `|` blocks, comments); anything else is
refused with its line number. Why: `<bob>/decision-log.md`, D-029.
