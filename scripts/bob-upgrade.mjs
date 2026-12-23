#!/usr/bin/env node
// bob-upgrade.mjs — /bob UPGRADE: bring an existing project up to date with the current Bob (D-019).
//
// Run it FROM THE PROJECT FOLDER:
//   node "$(realpath ~/.claude/skills/bob/..)/scripts/bob-upgrade.mjs"                 # report only — changes nothing
//   node "$(realpath ~/.claude/skills/bob/..)/scripts/bob-upgrade.mjs" --apply all     # apply every safe update
//   node "$(realpath ~/.claude/skills/bob/..)/scripts/bob-upgrade.mjs" --apply merge-guard,reviewer-agent
//   node "$(realpath ~/.claude/skills/bob/..)/scripts/bob-upgrade.mjs" --interactive   # ask yes/no per item
//   node "$(realpath ~/.claude/skills/bob/..)/scripts/bob-upgrade.mjs" --enforce guard-settings-block-no-verify
//   (bob-init calls it with --record-install and --list-differences; you never need to.)
//
// What it looks at — ONLY the pieces Bob installs into a project (the list is PIECES below):
// the hooks and helper in .claude/hooks/, their entries in .claude/settings.json, the reviewer in
// .claude/agents/, the daily dropped-work check, the test-summary wrapper (scripts/test-summary.mjs), the project-owned lists Bob creates once
// (required checks, audit ledger, optional pointers, and the front door's .bob/tabs.md and .bob/grants.md), the Bob
// pointer in CLAUDE.md, the one marked Bob line in AGENTS.md, a CLAUDE.md that imports AGENTS.md where it is missing,
// the merge guard's hook for Codex (one marked block in .codex/config.toml; printed for a hand edit, never forced, where
// the file's own hooks could clash; R-TS-1), two optional
// templates, and whether the commit-time document check blocks or only warns. The Blueprint & Roadmap (D-043):
// a project with no docs/blueprint/ gets Bob's template there, plus its checks and their workflow; an existing
// docs/blueprint/ is never touched, and older roadmap documents are only named, never moved. Adopt before create
// (D-059): when the project already keeps a Blueprint, spec or plan under another name, it makes no new Blueprint; it
// prints "Found: <list>. Which is THE Blueprint, and which is THE spec?" and writes .bob/truth.json only from the
// owner's answer (--original <path> --spec <path|none>, or --new for a fresh one). Two more are hand steps it reports
// and never applies, because the project fills the file in itself (D-036): the Works column of its Capability
// Traceability Matrix, and its copy of the wiring check (templates/wired.test.mjs, with its own CONFIG).
//
// For each piece it says one of: up to date · Bob has a newer version · missing (new in Bob) ·
// changed here on purpose (listed in .bob/differences.md — left alone) · changed here, reason not
// written down · the project has its OWN version (a same-job tool found by name in its hook settings or
// script folders — left alone, never in --apply all; D-020) · waiting for your test command (the green
// gate is not switched on while TEST_CMD is Bob's placeholder; D-020) · damaged (a required-checks list
// the merge guard cannot read — restored only when named; D-020). "What Bob's current version is" comes from running bob-init in a throw-away folder,
// so bob-init stays the one source of truth. What the project had at install time comes from
// .bob/installed.json (written by bob-init and by every apply); with no such record, each file is
// compared against every past version of it in Bob's own history.
//
// Safety: it never touches a file outside that list (plus its own .bob/ folder); every file it
// replaces is copied to .bob/backups/<date>/ first; a hook that can stop work is added in
// warn-only mode first (except the merge guard, which has no off switch — D-018 — and starts in its
// own "no CI yet" stage). Exit code: 0 = report printed / changes applied; 2 = it could not run.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, chmodSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findMatrix, projectFiles } from "./lib/capability-matrix.mjs";
import { ADOPT_NEXT, ensureTruth, installBlueprint, ORIGINAL_NAME, readBack } from "./lib/install-blueprint.mjs";
import { readTruth } from "./lib/truth.mjs";
import { AGENTS_POINTER, CODEX_GUARD, importsAgents } from "./lib/bob-project.mjs";

const BOB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CMD = 'node "$(realpath ~/.claude/skills/bob/..)/scripts/bob-upgrade.mjs"';
const FORMAT = 1;

// ── Arguments ────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = { project: process.cwd(), apply: null, enforce: null, interactive: false, record: false, today: null, listDiffs: false, blueprint: null, spec: undefined, page: null, isNew: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--project") opt.project = resolve(argv[++i] || ".");
  else if (a === "--apply") opt.apply = (argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean);
  else if (a === "--enforce") opt.enforce = (argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean);
  else if (a === "--interactive" || a === "-i") opt.interactive = true;
  else if (a === "--record-install") opt.record = true;
  else if (a === "--list-differences") opt.listDiffs = true;
  else if (a === "--today") opt.today = argv[++i];
  // The owner's answer to "Which is THE Blueprint, and which is THE spec?" (D-059).
  else if (a === "--blueprint") opt.blueprint = argv[++i];
  else if (a === "--spec") opt.spec = argv[++i];
  else if (a === "--page") opt.page = argv[++i];
  else if (a === "--original") opt.original = argv[++i];
  else if (a === "--new") opt.isNew = true;
  else if (a === "--help" || a === "-h") { usage(); process.exit(0); }
  else { console.error(`bob-upgrade: unknown option "${a}"`); usage(); process.exit(2); }
}
function usage() {
  console.log(`Usage (from your project folder):
  ${CMD}                      report only — changes nothing
  ${CMD} --apply all          apply every safe update (newer versions + missing pieces)
  ${CMD} --apply <a,b>        apply just the named items (names are in the report)
  ${CMD} --interactive        ask yes/no for each item
  ${CMD} --enforce <a,b>      switch safety checks in trial mode (or the commit-time document check) on, so they stop work
  With --apply, the owner's answer when UPGRADE found an original Blueprint or spec (D-059):
    --original <path> --spec <path|none>                    adopt that page, PRD or design as the original; THE Blueprint
                                                            stays a facts folder (docs/blueprint/), filled from it
    --blueprint docs/blueprint                              docs/blueprint already holds the facts
    --new [--spec <path|none>]                              make a new Blueprint from Bob's template anyway`);
}
const fail = (msg) => { console.error(`bob-upgrade: ${msg}`); process.exit(2); };

const PROJ = resolve(opt.project);
if (!existsSync(PROJ) || !statSync(PROJ).isDirectory()) fail(`${PROJ} is not a folder.`);
if (PROJ === BOB_ROOT) fail("run this from your project's folder, not from Bob's own folder.");
// The project's name. When PROJ is the top of a linked worktree (.claude/worktrees/<card>), the main checkout's folder
// name, so a helper's run does not name the product after the card. Otherwise, including a project folder that sits
// inside some other repository, PROJ's own folder name, as before.
const PROJECT_NAME = (() => {
  const r = spawnSync("git", ["-C", PROJ, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"], { encoding: "utf8" });
  const [top, gitDir, common] = r.status === 0 ? r.stdout.trim().split("\n") : [];
  const linkedTop = top && common && gitDir !== common && realpathSync(top) === realpathSync(PROJ) && basename(common) === ".git";
  return linkedTop ? basename(dirname(common)) : basename(PROJ);
})();
const TODAY = opt.today || (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();

// ── Small helpers ────────────────────────────────────────────────────────────────────────────────
const sha = (s) => createHash("sha256").update(s).digest("hex");
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const pj = (rel) => join(PROJ, rel);
function git(...args) {
  const r = spawnSync("git", ["-C", BOB_ROOT, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",")}}`;
  return JSON.stringify(v);
}
const short = (c) => (c ? String(c).slice(0, 7) : "unknown");

const BOB_COMMIT = (git("rev-parse", "HEAD") || "").trim() || null;
// Bob's version is the one line in VERSION (D-032). A Bob from before D-032 kept it on the core's
// "Core Reference for Build Protocol vN.N" line, so that is read when VERSION is missing.
const BOB_VERSION = (() => {
  const v = /^(v[0-9]+(?:\.[0-9]+)+)\s*$/m.exec(read(join(BOB_ROOT, "VERSION")) || "");
  if (v) return v[1];
  const m = /Core Reference for Build Protocol (v[0-9]+(?:\.[0-9]+)+)/.exec(read(join(BOB_ROOT, "build-protocol-core.md")) || "");
  return m ? m[1] : "unknown";
})();
const DECISIONS = (() => {
  const map = {};
  for (const line of (read(join(BOB_ROOT, "decision-log.md")) || "").split("\n")) {
    const m = /^### (D-\d{3}): (.+)$/.exec(line);
    if (m && !map[m[1]]) map[m[1]] = m[2].replace(/\*\*/g, "");
  }
  return map;
})();
const CITED = new Set();
const explain = (ids) => { const u = [...new Set(ids)].sort(); u.forEach((d) => CITED.add(d)); return u.join(", "); };

// ── Bob's current version of every piece: run bob-init in a throw-away folder ────────────────────
let REF = null;
function ref() {
  if (REF) return REF;
  const box = mkdtempSync(join(tmpdir(), "bob-upgrade-ref-"));
  process.on("exit", () => rmSync(box, { recursive: true, force: true }));
  const r = spawnSync("bash", [join(BOB_ROOT, "scripts", "bob-init.sh"), "bob-reference"], {
    cwd: box, encoding: "utf8", env: { ...process.env, BOB_INIT_REFERENCE: "1" },
  });
  if (r.status !== 0) fail(`could not build Bob's reference copy (bob-init failed):\n${r.stdout}${r.stderr}`);
  REF = join(box, "bob-reference");
  return REF;
}

// ── The pieces Bob installs (the ONE list — bob-init's output is the content, this is the index) ─
const TESTCMD = /^TEST_CMD=.*$/m;
const PIECES = [
  { id: "guard-block-no-verify", kind: "file", path: ".claude/hooks/block-no-verify.js", source: "scripts/hooks/block-no-verify.js", decisions: ["D-017"], exec: true,
    equiv: "no-verify", what: "safety check: stops Claude skipping the commit checks (git commit --no-verify)" },
  { id: "guard-config-protection", kind: "file", path: ".claude/hooks/config-protection.js", source: "scripts/hooks/config-protection.js", decisions: ["D-017", "D-018"], exec: true,
    equiv: "config-protection", what: "safety check: stops Claude loosening the code-style rules (or the list of checks a merge must pass) to get a passing build" },
  { id: "guard-shell-scan", kind: "file", path: ".claude/hooks/lib/shell-scan.js", source: "scripts/hooks/lib/shell-scan.js", decisions: ["D-017"],
    equiv: "no-verify", what: "helper the safety checks use to read shell commands" },
  { id: "merge-guard", kind: "file", path: ".claude/hooks/merge-guard.mjs", source: "scripts/hooks/merge-guard.mjs", decisions: ["D-018"], exec: true,
    equiv: "merge-guard", what: "merge guard: stops Claude merging a pull request while a required check is failing" },
  { id: "merge-guard-lib", kind: "file", path: ".claude/hooks/lib/merge-guard.mjs", source: "scripts/hooks/lib/merge-guard.mjs", decisions: ["D-018"],
    equiv: "merge-guard", what: "the merge guard's command reader" },
  { id: "green-gate", kind: "file", path: ".claude/hooks/green-gate.sh", decisions: ["D-011"], exec: true,
    normalize: (s) => s.replace(TESTCMD, "TEST_CMD=<this project's own command>"),
    equiv: "green-gate", what: "the \"don't stop until the build passes\" check (your own test command line is kept)" },
  { id: "reviewer-agent", kind: "file", path: ".claude/agents/reviewer.md", decisions: ["D-011", "D-016"],
    what: "the fresh-eyes reviewer Claude calls at every build milestone" },
  { id: "loop-check-script", kind: "file", path: "scripts/loop-check.mjs", source: "templates/loop-check.mjs", decisions: ["D-018"],
    equiv: "loop-check", what: "the daily dropped-work check (stale pull requests, open items with no owner, a silent nightly job)" },
  { id: "loop-check-workflow", kind: "file", path: ".github/workflows/loop-check.yml", source: "templates/loop-check.yml", decisions: ["D-018"],
    equiv: "loop-check", what: "runs the daily dropped-work check on GitHub once a day" },
  { id: "test-summary", kind: "file", path: "scripts/test-summary.mjs", source: "scripts/test-summary.mjs", decisions: ["D-048"],
    equiv: "test-summary", what: "the test-summary wrapper: runs the tests unchanged and writes a short summary file a helper reads instead of searching raw logs" },
  { id: "warn-only-helper", kind: "file", path: ".claude/hooks/warn-only.mjs", source: "scripts/hooks/warn-only.mjs", bobPath: "scripts/hooks/warn-only.mjs", decisions: ["D-019"], onlyIfWarn: true,
    what: "runs a safety check in trial mode (it says what it would have stopped, and stops nothing)" },
  // A product copies the after-merge flag by hand (orchestrate/native/README.md); Bob refreshes a copy it finds, since an
  // old copy misreads a newer review pass (D-045 added "ask=" to it) and flags every merge. Never added where absent.
  { id: "after-merge-check", kind: "file", path: ".github/workflows/after-merge-check.mjs", source: "orchestrate/native/review/after-merge-check.mjs", bobPath: "orchestrate/native/review/after-merge-check.mjs", decisions: ["D-045"], onlyIfPresent: true,
    needs: ["after-merge-blocks-judge"],
    what: "the after-merge flag's script (opens an issue when a merge skipped review); an old copy misreads the current review pass" },
  // The judge the after-merge flag imports from beside itself (D-060): a roadmap tick may carry a spec's refilled Blueprint
  // blocks and nothing else. It sits in .github/workflows/, never read from the pushed code, so a push can't rewrite it
  // without the workflows permission. Shown only where the flag itself is.
  { id: "after-merge-blocks-judge", kind: "file", path: ".github/workflows/blocks-judge.mjs", source: "orchestrate/native/review/blocks-judge.mjs", bobPath: "orchestrate/native/review/blocks-judge.mjs", decisions: ["D-060"], onlyBeside: "after-merge-check",
    what: "the after-merge flag's block judge: a roadmap tick may change another file only inside its Blueprint blocks" },

  { id: "guard-settings-block-no-verify", kind: "setting", event: "PreToolUse", matcher: "Bash", marker: "block-no-verify.js", hookFile: "block-no-verify.js",
    needs: ["guard-block-no-verify", "guard-shell-scan"], warnable: true, decisions: ["D-017"], equiv: "no-verify",
    what: "switches on the no-skipping-checks safety check (.claude/settings.json)" },
  { id: "guard-settings-config-protection", kind: "setting", event: "PreToolUse", matcher: "Edit|MultiEdit|Write", marker: "config-protection.js", hookFile: "config-protection.js",
    needs: ["guard-config-protection"], warnable: true, decisions: ["D-017"], equiv: "config-protection",
    what: "switches on the no-loosening-the-rules safety check (.claude/settings.json)" },
  { id: "merge-guard-settings-bash", kind: "setting", event: "PreToolUse", matcher: "Bash", marker: "merge-guard.mjs",
    needs: ["merge-guard", "merge-guard-lib", "required-checks"], warnable: false, decisions: ["D-018"], equiv: "merge-guard",
    what: "switches on the merge guard for shell commands (.claude/settings.json)" },
  { id: "merge-guard-settings-monitor", kind: "setting", event: "PreToolUse", matcher: "Monitor", marker: "merge-guard.mjs",
    needs: ["merge-guard", "merge-guard-lib", "required-checks"], warnable: false, decisions: ["D-018"], equiv: "merge-guard",
    what: "switches on the merge guard for watch commands (.claude/settings.json)" },
  { id: "green-gate-settings", kind: "setting", event: "Stop", matcher: null, marker: "green-gate.sh", hookFile: "green-gate.sh",
    needs: ["green-gate"], warnable: true, decisions: ["D-011"], equiv: "green-gate",
    what: "switches on \"don't stop until the build passes\" (.claude/settings.json)" },

  { id: "blueprint-schema-check", kind: "file", path: "scripts/blueprint/schema-check.mjs", source: "scripts/blueprint/schema-check.mjs", decisions: ["D-029", "D-043"], with: "blueprint",
    needs: ["blueprint-rules", "blueprint-yaml-reader"],
    what: "the Blueprint's first check: every fact file in docs/blueprint/ has its fields" },
  { id: "blueprint-fact-twice-check", kind: "file", path: "scripts/blueprint/fact-twice-check.mjs", source: "scripts/blueprint/fact-twice-check.mjs", decisions: ["D-029", "D-043", "D-060"], with: "blueprint",
    needs: ["blueprint-rules", "blueprint-yaml-reader", "blueprint-truth-reader"],
    what: "the Blueprint's second check: no date, target, rule or capability is typed twice" },
  { id: "blueprint-as-of-check", kind: "file", path: "scripts/blueprint/as-of-check.mjs", source: "scripts/blueprint/as-of-check.mjs", decisions: ["D-046"], with: "blueprint",
    needs: ["blueprint-rules", "blueprint-yaml-reader"],
    what: "the Blueprint's freshness check: warns when the as-of date is more than 7 days behind the newest merge" },
  { id: "blueprint-deck-check", kind: "file", path: "scripts/blueprint/deck-check.mjs", source: "scripts/blueprint/deck-check.mjs", decisions: ["D-029"], with: "blueprint",
    what: "the Blueprint's deck check: warns when the saved slide deck no longer matches the fact files or was edited by hand" },
  { id: "blueprint-status-twice-check", kind: "file", path: "scripts/blueprint/status-twice-check.mjs", source: "scripts/blueprint/status-twice-check.mjs", decisions: ["D-043"], with: "blueprint",
    needs: ["blueprint-rules", "blueprint-yaml-reader", "blueprint-truth-reader"],
    what: "the Blueprint's status check: warns when AGENTS.md, README.md or docs/ keep their own status section instead of a pointer to the Blueprint" },
  { id: "blueprint-goal-change-check", kind: "file", path: "scripts/blueprint/goal-change-check.mjs", source: "scripts/blueprint/goal-change-check.mjs", decisions: ["D-058"], with: "blueprint",
    needs: ["blueprint-rules", "blueprint-yaml-reader"],
    what: "the Blueprint's goal check: a pull request that changes the goal must cite an owner's-words quote holding the new goal sentence" },
  { id: "blueprint-truth-check", kind: "file", path: "scripts/blueprint/truth-check.mjs", source: "scripts/blueprint/truth-check.mjs", decisions: ["D-059"], with: "blueprint",
    needs: ["blueprint-truth-reader"],
    what: "the Blueprint's one-truth check: .bob/truth.json names THE Blueprint, page and spec, they exist, and no instruction file or second document claims to be the status or the source of truth" },
  { id: "blueprint-truth-reader", kind: "file", path: "scripts/lib/truth.mjs", source: "scripts/lib/truth.mjs", decisions: ["D-059"], with: "blueprint",
    what: "the one reader of .bob/truth.json, which the one-truth, status and fact checks load" },
  { id: "blueprint-yaml-reader", kind: "file", path: "scripts/blueprint/yaml-lite.mjs", source: "scripts/blueprint/yaml-lite.mjs", decisions: ["D-029"], with: "blueprint",
    what: "the small file reader the four Blueprint checks use" },
  // The shared date, placeholder, value and size rules. Its own piece, needed by each check that reads it, so a project
  // that takes one check (or has an older copy of another) never gets a check that fails to load (D-046).
  { id: "blueprint-rules", kind: "file", path: "scripts/blueprint/rules.mjs", source: "scripts/blueprint/rules.mjs", decisions: ["D-046"], with: "blueprint",
    what: "the Blueprint's shared rules (dates, placeholders, value and size) the Blueprint checks read" },
  { id: "blueprint-check-workflow", kind: "file", path: ".github/workflows/blueprint-check.yml", source: "templates/blueprint-check.yml", decisions: ["D-043"], with: "blueprint",
    needs: ["blueprint", "blueprint-schema-check", "blueprint-fact-twice-check", "blueprint-as-of-check", "blueprint-status-twice-check", "blueprint-deck-check", "blueprint-goal-change-check", "blueprint-truth-check", "blueprint-truth-reader", "blueprint-rules", "blueprint-yaml-reader"],
    what: "runs the seven Blueprint checks (shape, facts typed twice, freshness and not-filled-in warning, status kept twice, saved deck in step, the goal changed only with the owner's words, one truth) on GitHub on every push" },

  { id: "required-checks", kind: "owned", path: ".claude/required-checks.json", template: "templates/required-checks.json", decisions: ["D-018"],
    equiv: "merge-guard", what: "this project's list of checks a merge must pass (starts empty = \"no automatic checks on GitHub yet\")" },
  { id: "audit-ledger", kind: "owned", path: "docs/audit-ledger.json", template: "templates/audit-ledger.json", decisions: ["D-018"],
    what: "this project's record of every audit and what it found" },
  { id: "optional-pointers", kind: "owned", path: ".bob-optional-pointers", decisions: ["D-018"],
    what: "files CLAUDE.md may name before they exist (read by the document check)" },
  { id: "bob-pointer", kind: "pointer", path: "CLAUDE.md", decisions: ["D-019"],
    what: "a section in AGENTS.md (or in CLAUDE.md, when the project's own CLAUDE.md does not import AGENTS.md) that tells every session this project follows Bob" },
  { id: "open-loops", kind: "optional", path: "docs/open-loops.md", template: "templates/open-loops.md", decisions: ["D-018"],
    what: "optional: the one open-items list, for when several sessions work at once" },
  { id: "deferred-actions", kind: "optional", path: "docs/deferred-actions.md", template: "templates/deferred-actions.md", decisions: ["D-018"],
    what: "optional: the list of everything promised but not yet done" },
  { id: "blueprint", kind: "blueprint", path: "docs/blueprint", decisions: ["D-029", "D-043"],
    what: "the Blueprint & Roadmap: the goal, objectives, \"not doing\", capabilities, modules and roadmap rows, each written once, in Bob's template" },
  { id: "truth", kind: "truth", path: ".bob/truth.json", decisions: ["D-059"], with: "blueprint",
    what: "the one pointer naming THE Blueprint, its page and THE spec, which every session and helper reads first" },
  { id: "commit-sweep", kind: "sweep", decisions: ["D-019"],
    what: "the document check that runs on every commit — blocks the commit, or only warns" },
  // ── The front door's files and Bob in every AI (R-TS-1). Each is written once and never overwritten; the two
  // "block" pieces are one marked block inside a file the project otherwise owns, so only that block is ever replaced.
  { id: "tabs-list", kind: "owned", path: ".bob/tabs.md", template: "templates/bob-tabs.md", decisions: ["D-041"],
    what: "how to restart each long-lived tab (role, AI, folder, start line), front door first; what is running comes from the AI's own session list, and helpers inside the front door's tab are never listed" },
  { id: "standing-grants", kind: "owned", path: ".bob/grants.md", template: "templates/bob-grants.md", decisions: ["D-041"],
    what: "the owner's standing grants, given once in the front door and read by every tab at start" },
  { id: "agents-pointer", kind: "block", path: "AGENTS.md", ...AGENTS_POINTER, decisions: ["D-041"],
    what: "the one Bob line in AGENTS.md, so an AI that reads only the project's own file (Codex, Cursor) finds Bob" },
  { id: "claude-import", kind: "import", path: "CLAUDE.md", decisions: ["D-025"],
    what: "a CLAUDE.md that only imports AGENTS.md (@AGENTS.md), so Claude Code loads the same instructions" },
  { id: "codex-merge-guard", kind: "block", path: ".codex/config.toml", ...CODEX_GUARD,
    needs: ["merge-guard", "merge-guard-lib", "required-checks"], decisions: ["D-018"],
    what: "the merge guard for Codex: a hook in .codex/config.toml that runs .claude/hooks/merge-guard.mjs before Codex's shell commands" },
  { id: "capability-matrix-works", kind: "hand", decisions: ["D-036"],
    what: "the Works and Evidence columns of the Capability Traceability Matrix: what the product can actually do, not only what was built" },
  { id: "wiring-check", kind: "hand", source: "templates/wired.test.mjs", decisions: ["D-036"],
    what: "the wiring check (wired.test.mjs): every finished unit of work is used by the running product (Phase Gate 17)" },
];
const byId = Object.fromEntries(PIECES.map((p) => [p.id, p]));

// ── The project's install record and its list of deliberate differences ─────────────────────────
const MANIFEST = ".bob/installed.json";
let manifest = null;
try { manifest = JSON.parse(read(pj(MANIFEST)) || "null"); } catch { fail(`${MANIFEST} is not valid JSON — fix or delete it (a backup of nothing is lost: it only records what Bob installed).`); }
const hadManifest = !!manifest;

function readDifferences() {
  const out = {};
  // A comment never closed hides everything after it, as it would on the rendered page.
  const text = (read(pj(".bob/differences.md")) || "").replace(/<!--[\s\S]*?-->/g, "").replace(/<!--[\s\S]*$/, "");
  for (const line of text.split("\n")) {
    const m = /^\s*[-*]\s+`?([A-Za-z0-9_./|-]+)`?\s*(?::|—|–| - )\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const piece = byId[key] || PIECES.find((p) => p.path && p.path === key);
    if (piece) out[piece.id] = m[2].trim();
  }
  // A piece that only serves another (the Blueprint's checks and their workflow) follows it: opting out of the
  // Blueprint opts out of all of them, unless the project lists the piece on its own.
  for (const p of PIECES) if (p.with && out[p.with] !== undefined && out[p.id] === undefined) out[p.id] = `${out[p.with] || "no reason given"} (goes with ${p.with})`;
  return out;
}
const DIFFS = readDifferences();
// bob-init reads the list through here (one reader for .bob/differences.md): each listed item's name, one per line.
if (opt.listDiffs) { for (const id of Object.keys(DIFFS)) console.log(id); process.exit(0); }

// ── Settings helpers ─────────────────────────────────────────────────────────────────────────────
function loadSettings(dir) {
  const p = join(dir, ".claude", "settings.json");
  const text = read(p);
  if (text === null) return { obj: {}, exists: false };
  try { return { obj: JSON.parse(text), exists: true }; }
  catch { fail(`${dir === PROJ ? "" : "Bob's "}.claude/settings.json is not valid JSON, so its safety-check settings cannot be compared. Fix it first (nothing was changed).`); }
}
// Bob's entry runs .claude/hooks/<file> (directly, or through warn-only.mjs). A project's OWN tool of the same
// name somewhere else (say scripts/merge-guard.mjs) is not Bob's entry — ownEquivalent() reports it instead.
const isBobCommand = (cmd, piece) => typeof cmd === "string" &&
  (cmd.includes(`.claude/hooks/${piece.marker}`) || (cmd.includes(".claude/hooks/warn-only.mjs") && cmd.includes(` ${piece.marker}`)));
function findEntry(obj, piece) {
  const list = obj?.hooks?.[piece.event];
  if (!Array.isArray(list)) return -1;
  return list.findIndex((e) => (piece.matcher ? e.matcher === piece.matcher : true) &&
    Array.isArray(e.hooks) && e.hooks.some((h) => isBobCommand(h.command, piece)));
}

// ── "The project already has its own version of this" ──────────────────────────────────────────
// A piece is not "missing" when the project does the same job with its own tool — its own merge guard wired at
// another path, its own daily loop check. Found by NAME (the patterns below) in two places: the hook commands in
// .claude/settings.json / settings.local.json (for a settings piece, only on the same event it would occupy), and
// files in the usual script folders. Bob's own install paths never count as "the project's own".
const EQUIV = {
  "merge-guard": /merge[-_.]?guard/i,
  "loop-check": /loop[-_.]?check/i,
  "green-gate": /green[-_.]?gate/i,
  "no-verify": /(block[-_.]?)?no[-_.]?verify/i,
  "config-protection": /config[-_.]?protect/i,
  "test-summary": /test[-_.]?summary/i,
};
const EQUIV_DIRS = ["scripts", "script", "tools", "bin", "hooks", ".husky", ".githooks", ".claude/hooks", ".claude/scripts", ".github/scripts", ".github/workflows"];
const SKIP_DIRS = new Set(["node_modules", ".git", ".bob", "dist", "build", ".next", "vendor", "__pycache__"]);
function listFiles(rel, depth) {
  const out = [];
  let entries = [];
  try { entries = readdirSync(pj(rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) { if (depth > 0) out.push(...listFiles(r, depth - 1)); } else out.push(r);
  }
  return out;
}
const OWN_CACHE = {};
function ownEquivalent(piece) {
  if (!piece.equiv) return null;
  const key = `${piece.equiv}|${piece.kind === "setting" ? piece.event : ""}`;
  if (key in OWN_CACHE) return OWN_CACHE[key];
  const re = EQUIV[piece.equiv];
  const bobPaths = new Set(PIECES.filter((p) => p.equiv === piece.equiv && p.path).map((p) => p.path));
  const group = PIECES.filter((p) => p.equiv === piece.equiv && p.kind === "setting");
  // Bob's own switch for this job is still wired → Bob's file is what runs, so it is genuinely missing.
  if (piece.kind !== "setting") {
    let mine; try { mine = JSON.parse(read(pj(".claude/settings.json")) || "null"); } catch { mine = null; }
    if (group.some((g) => findEntry(mine, g) >= 0)) { OWN_CACHE[key] = null; return null; }
  }
  let found = null;
  // 1. hook commands in the project's settings
  for (const f of [".claude/settings.json", ".claude/settings.local.json"]) {
    if (found) break;
    let obj; try { obj = JSON.parse(read(pj(f)) || "null"); } catch { obj = null; }
    for (const [event, list] of Object.entries(obj?.hooks || {})) {
      if (found || !Array.isArray(list)) continue;
      if (piece.kind === "setting" && event !== piece.event) continue;
      for (const e of list) for (const h of e?.hooks || []) {
        const cmd = typeof h?.command === "string" ? h.command : "";
        if (found || !re.test(cmd) || group.some((g) => isBobCommand(cmd, g))) continue;
        // the path as written, minus any "$CLAUDE_PROJECT_DIR/" / "${CLAUDE_PROJECT_DIR:-.}/" prefix
        const pathRe = new RegExp(`(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]*(?:${re.source})[A-Za-z0-9_.-]*`, "i");
        const tok = (pathRe.exec(cmd.replace(/\$\{?CLAUDE_PROJECT_DIR[^/]*\//g, "")) || [cmd.slice(0, 60)])[0];
        found = `${tok} (run from ${f}, ${event}${e.matcher ? ` on ${e.matcher}` : ""})`;
      }
    }
  }
  // 2. a script in the usual places (not for a settings piece: an unwired file does not do the settings' job)
  if (!found && piece.kind !== "setting") {
    for (const d of EQUIV_DIRS) {
      const hit = listFiles(d, 2).find((r) => re.test(basename(r)) && !bobPaths.has(r) && !r.startsWith(".claude/hooks/lib/"));
      if (hit) { found = hit; break; }
    }
  }
  OWN_CACHE[key] = found;
  return found;
}

// ── The green gate's test command: Bob's starting line is a placeholder until the owner sets it ─────────────
const TESTCMD_PLACEHOLDER = /^TEST_CMD=.*EDIT \.claude\/hooks\/green-gate\.sh/m;
const testCommandSet = () => { const t = read(pj(".claude/hooks/green-gate.sh")); return !!t && TESTCMD.test(t) && !TESTCMD_PLACEHOLDER.test(t); };
const NEEDS_TESTCMD = `needs your test command first — open .claude/hooks/green-gate.sh, find the line that starts TEST_CMD=, and put the command that checks this project, e.g. TEST_CMD="npm run build && npm test". Then: ${CMD} --apply green-gate-settings`;
const NEEDS_TESTCMD_FILE = `needs your test command first — add the file with ${CMD} --apply green-gate, then set its TEST_CMD= line to the command that checks this project (e.g. TEST_CMD="npm run build && npm test"), then switch it on with --apply green-gate-settings`;

// ── The merge guard's list: a file that exists but cannot be read makes the guard refuse EVERY merge and push ─
function requiredChecksDamage() {
  const t = read(pj(".claude/required-checks.json"));
  if (t === null) return null;
  let spec;
  try { spec = JSON.parse(t); } catch (e) { return `it is not valid JSON (${String(e.message).split("\n")[0]})`; }
  if (!spec || typeof spec !== "object" || !Array.isArray(spec.required)) return `it has no "required" list`;
  if (spec.required.some((r) => !r || typeof r.name !== "string" || !r.name.trim())) return `a check in its "required" list has no "name"`;
  return null;
}
const warnCommand = (piece) => `node "$CLAUDE_PROJECT_DIR/.claude/hooks/warn-only.mjs" ${piece.hookFile}`;
function refEntry(piece) {
  const { obj } = loadSettings(ref());
  const i = findEntry(obj, piece);
  if (i < 0) fail(`Bob's own scaffold has no ${piece.id} entry — Bob's piece list is out of step with bob-init (a Bob bug).`);
  return obj.hooks[piece.event][i];
}
function entryMode(entry) {
  return entry.hooks.some((h) => typeof h.command === "string" && h.command.includes("warn-only.mjs")) ? "warn" : "enforce";
}
function normalizeEntry(entry, piece) {
  const e = JSON.parse(JSON.stringify(entry));
  const refCmd = refEntry(piece).hooks.find((h) => h.command.includes(piece.marker)).command;
  for (const h of e.hooks || []) if (piece.hookFile && h.command === warnCommand(piece)) h.command = refCmd;
  return e;
}

// ── Bob's version and the project's version of one piece, as comparable text ────────────────────
function bobContent(piece) {
  if (piece.kind === "file") {
    const t = piece.bobPath ? read(join(BOB_ROOT, piece.bobPath)) : read(join(ref(), piece.path));
    if (t === null) fail(`Bob's scaffold has no ${piece.path} — Bob's piece list is out of step with bob-init (a Bob bug).`);
    return t;
  }
  if (piece.kind === "setting") return canon(refEntry(piece));
  if (piece.kind === "block") {
    const t = blockOf(read(join(ref(), piece.path)), piece);
    if (t === null) fail(`Bob's scaffold has no ${piece.id} block in ${piece.path} — Bob's piece list is out of step with bob-init (a Bob bug).`);
    return t;
  }
  return null;
}
// A "block" piece is the text from its start marker through its end marker, inside a file the project otherwise owns.
function blockOf(text, piece) {
  if (text === null) return null;
  const i = text.indexOf(piece.start);
  if (i < 0) return null;
  const j = text.indexOf(piece.end, i);
  return j < 0 ? null : text.slice(i, j + piece.end.length);
}
function projectContent(piece) {
  if (piece.kind === "block") return blockOf(read(pj(piece.path)), piece);
  if (piece.kind === "file") return read(pj(piece.path));
  if (piece.kind === "setting") {
    const { obj } = loadSettings(PROJ);
    const i = findEntry(obj, piece);
    return i < 0 ? null : canon(normalizeEntry(obj.hooks[piece.event][i], piece));
  }
  return null;
}
const norm = (piece, text) => (piece.normalize ? piece.normalize(text) : text);
const hashOf = (piece, text) => sha(norm(piece, text));

// A file with no install record: does it match an OLDER version of the same file in Bob's history?
function historyMatch(piece, h) {
  if (!piece.source) return null;
  const log = git("log", "--format=%H", "--", piece.source);
  if (!log) return null;
  for (const c of log.trim().split("\n").filter(Boolean)) {
    const old = git("show", `${c}:${piece.source}`);
    if (old !== null && hashOf(piece, old) === h) return c;
  }
  return null;
}
// Which decisions changed a piece between an older Bob commit and now.
function decisionsSince(piece, fromCommit) {
  const paths = [piece.source || piece.bobPath, piece.kind === "setting" || !piece.source ? "scripts/bob-init.sh" : null].filter(Boolean);
  if (!fromCommit || git("cat-file", "-e", `${fromCommit}^{commit}`) === null) return piece.decisions;
  const log = git("log", "--format=%s%n%b", `${fromCommit}..HEAD`, "--", ...paths);
  const found = log ? [...log.matchAll(/\bD-\d{3}\b/g)].map((m) => m[0]) : [];
  return found.length ? found : piece.decisions;
}

// ── The commit-time document check (Bob's coherence sweep) ──────────────────────────────────────
function runSweep() {
  const r = spawnSync("bash", [join(BOB_ROOT, "scripts", "coherence-check.sh"), "docs"], { cwd: PROJ, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const problems = (r.stdout + r.stderr).split("\n").filter((l) => /^\s*✗/.test(l)).map((l) => l.trim());
  return { ok: r.status === 0, problems };
}

// ── Status of every piece ────────────────────────────────────────────────────────────────────────
const LABEL = {
  current: "Up to date",
  newer: "Bob has a newer version",
  missing: "Missing — added to Bob since this project was set up",
  removed: "Missing — it was installed once and has been deleted here",
  purpose: "Changed here on purpose (listed in .bob/differences.md) — left alone",
  changed: "Changed here since Bob installed it — reason not written down",
  differs: "Different from Bob's version — no install record, so it can't tell who changed it",
  own: "Project has its own version — left alone",
  "needs-testcmd": "Waiting for your test command — not switched on until you set it",
  "owned-damaged": "Damaged — the merge guard cannot read it, so it refuses every merge and push",
  "owned-present": "Present — this project's own list (Bob never overwrites it)",
  "owned-missing": "Missing — Bob creates an empty one",
  "pointer-present": "Present",
  "pointer-missing": "Missing — CLAUDE.md / AGENTS.md does not mention Bob",
  "import-missing": "Missing — AGENTS.md has no CLAUDE.md beside it, so Claude Code does not load it",
  "import-present": "Present",
  "import-unlinked": "CLAUDE.md exists but does not import AGENTS.md — a hand edit (Bob never rewrites your CLAUDE.md)",
  "block-hand": "Needs a hand edit — Bob will not merge its lines into this file by itself",
  "optional-present": "Present",
  "blueprint-present": "Present",
  "blueprint-missing": "Missing — no Blueprint & Roadmap yet (docs/blueprint/)",
  "truth-present": "Present",
  "truth-missing": "Missing — no .bob/truth.json saying which file is THE Blueprint and THE spec",
  "truth-wait": "Waiting for .bob/truth.json — not copied yet, so the Blueprint checks stay green until the owner names THE Blueprint",
  "truth-na": "Not used yet (no Blueprint: it is written when the Blueprint is made or adopted)",
  "optional-absent": "Optional — not installed (only added if you name it)",
  "sweep-block": "On — a commit with serious document problems is stopped",
  "sweep-ready": "Warning only — the check passes today, so it can safely be switched to stopping commits",
  "sweep-failing": "Warning only — the check finds serious problems today; fix them before switching it to stopping commits",
  "sweep-na": "Not used here (no docs/build-manifest.md)",
  "hand-needed": "A hand step — the file is this project's own to fill in, so Bob says what to do and changes nothing",
  "hand-newer": "Bob has a newer version of a file you copied and set up — copy it again by hand, keeping your settings",
  "hand-changed": "Your copy differs from every version Bob has had — reason not written down",
  "hand-done": "Present",
  "hand-na": "Not used here (no Capability Traceability Matrix)",
};
// ── Hand steps (D-036): files the project fills in itself, so Bob says what to change and changes nothing ────
// A copy of the wiring check is found by its first line; its CONFIG and UNWIRED blocks are the project's own, so
// they are left out when it is compared with Bob's versions.
const WIRED_MARK = "// wired.test.mjs — Phase Gate 17 (Bob D-036)";
const wiredBody = (text) => text.replace(/^\/\/ ── Set these for your project ─+\n[\s\S]*?^\/\/ ─+\s*$/m, "");
function wiredCopies() {
  return projectFiles(PROJ, [".mjs", ".js", ".cjs"], { maxDepth: 5 }).filter((f) => (read(f) || "").startsWith(WIRED_MARK)).map((f) => f.slice(PROJ.length + 1));
}
// A phase report may record instead that there is nothing to check (Phase Gate 17).
const gate17Recorded = () => projectFiles(PROJ, [".md"]).some((f) => /Gate 17: no units of work|no wiring check for \S/.test(read(f) || ""));
function handStatus(piece) {
  if (DIFFS[piece.id] !== undefined) return { status: "purpose" };
  if (piece.id === "capability-matrix-works") {
    const m = findMatrix(PROJ, { bobRoot: BOB_ROOT });
    if (!m) return { status: "hand-na" };
    return m.hasWorks ? { status: "hand-done" } : { status: "hand-needed", file: m.file };
  }
  const copies = wiredCopies();
  if (!copies.length) return gate17Recorded() ? { status: "hand-done" } : { status: "hand-needed" };
  const h = sha(wiredBody(read(pj(copies[0]))));
  if (h === sha(wiredBody(read(join(BOB_ROOT, piece.source))))) return { status: "hand-done", file: copies[0] };
  const log = git("log", "--format=%H", "--", piece.source);
  for (const c of (log || "").trim().split("\n").filter(Boolean)) {
    const old = git("show", `${c}:${piece.source}`);
    if (old !== null && sha(wiredBody(old)) === h) return { status: "hand-newer", file: copies[0], since: c, others: copies.length - 1 };
  }
  return { status: "hand-changed", file: copies[0], others: copies.length - 1 };
}

// ── A block Bob will not add by itself (R-TS-1) ──────────────────────────────────────────────────
// Appending a marked block is safe only where nothing in the file can clash with it. Where something can, Bob prints the
// lines to add and changes nothing: a half block (start marker, no end), a Codex config.toml that already defines hooks
// in a form an appended [[hooks.PreToolUse]] could collide with, or Codex hooks kept in .codex/hooks.json (hooks in both
// files make Codex warn at start). A project already running the merge guard from its own Codex hook is left alone.
const CODEX_HOOKS_CLASH = /^\s*\[\s*hooks(\.[^\]]*)?\s*\]\s*$|^\s*hooks\s*[.=]|^\s*PreToolUse\s*=/m;
function codexJsonEntry(piece) {
  const b = bobContent(piece);
  const command = /^command = '''(.*)'''$/m.exec(b)?.[1];
  const matcher = /^matcher = "(.*)"$/m.exec(b)?.[1];
  const timeout = Number(/^timeout = (\d+)$/m.exec(b)?.[1]);
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command, timeout, statusMessage: "Bob merge guard" }] }] } }, null, 2);
}
function blockNeedsHand(piece) {
  const text = read(pj(piece.path));
  if (text !== null && text.includes(piece.start)) {
    return { status: "block-hand", why: `${piece.path} has the start of Bob's block ("${piece.start}") but not its end ("${piece.end}"), so Bob cannot tell where it stops`, lines: bobContent(piece) };
  }
  if (piece.id !== "codex-merge-guard") return null;
  if (text !== null && /merge[-_.]?guard/i.test(text)) return { status: "own", own: `${piece.path} already runs a merge guard` };
  const json = read(pj(".codex/hooks.json"));
  if (json !== null && /merge[-_.]?guard/i.test(json)) return { status: "own", own: ".codex/hooks.json already runs a merge guard" };
  if (json !== null) return { status: "block-hand", why: "this project keeps its Codex hooks in .codex/hooks.json, which Bob does not edit (hooks in both files make Codex warn). Add this entry to its PreToolUse list", lines: codexJsonEntry(piece) };
  if (text !== null && CODEX_HOOKS_CLASH.test(text)) return { status: "block-hand", why: `${piece.path} already defines hooks (or a hooks setting) in a form an added [[hooks.PreToolUse]] could clash with. Add these lines yourself where they fit`, lines: bobContent(piece) };
  return null;
}

let settingsWarn = false;
function statusOf(piece, { runChecks = true } = {}) {
  const rec = manifest?.pieces?.[piece.id];
  // The one-truth check fails a project with docs/blueprint/ and no pointer. While the pointer waits for the owner's
  // answer, the check is not copied, so UPGRADE never turns the project's checks red on its own; the report says so.
  if (piece.id === "blueprint-truth-check" && !readTruth(PROJ).exists && existsSync(pj("docs/blueprint")) && projectContent(piece) === null && DIFFS[piece.id] === undefined) {
    return { status: "truth-wait" };
  }
  if (piece.kind === "import") {
    if (!existsSync(pj("AGENTS.md"))) return { status: "hidden" };
    if (DIFFS[piece.id] !== undefined) return { status: "purpose" };
    const claude = read(pj("CLAUDE.md"));
    if (claude === null) return { status: "import-missing" };
    // Present only when CLAUDE.md really imports AGENTS.md. A CLAUDE.md without the import is the owner's file: Bob says
    // what to add and never rewrites it.
    return { status: importsAgents(claude) ? "import-present" : "import-unlinked" };
  }
  if (piece.kind === "block" && projectContent(piece) === null && DIFFS[piece.id] === undefined) {
    const hand = blockNeedsHand(piece);
    if (hand) return hand;
  }
  if (piece.kind === "file" || piece.kind === "setting" || piece.kind === "block") {
    const cur = projectContent(piece);
    if (piece.kind === "setting" && cur !== null) {
      const { obj } = loadSettings(PROJ);
      if (entryMode(obj.hooks[piece.event][findEntry(obj, piece)]) === "warn") settingsWarn = true;
    }
    if (piece.onlyIfWarn && cur === null && !settingsWarn) return { status: "hidden" };
    if (piece.onlyIfPresent && cur === null) return { status: "hidden" };
    if (piece.onlyBeside && cur === null && projectContent(byId[piece.onlyBeside]) === null) return { status: "hidden" };
    const bob = bobContent(piece);
    if (cur === null) {
      if (DIFFS[piece.id] !== undefined) return { status: "purpose" };
      const own = ownEquivalent(piece);
      if (own) return { status: "own", own };
      if (piece.equiv === "green-gate" && !testCommandSet()) return { status: "needs-testcmd", was: rec ? "removed" : "missing" };
      return { status: rec ? "removed" : "missing", since: null };
    }
    const h = hashOf(piece, cur);
    if (h === hashOf(piece, bob)) return { status: "current" };
    if (DIFFS[piece.id] !== undefined) return { status: "purpose" };
    let st;
    if (rec && rec.sha256 === h) st = { status: "newer", since: rec.bob_commit };
    else if (!rec) {
      const c = historyMatch(piece, h);
      st = c ? { status: "newer", since: c, inferred: true } : { status: "differs" };
    } else st = { status: "changed" };
    if (st.status === "newer" && piece.kind === "setting" && piece.equiv === "green-gate" && !testCommandSet()) return { ...st, status: "needs-testcmd", was: "newer" };
    return st;
  }
  if (piece.kind === "owned") {
    if (existsSync(pj(piece.path))) {
      if (piece.id === "required-checks" && requiredChecksDamage()) return { status: "owned-damaged", why: requiredChecksDamage() };
      return { status: "owned-present" };
    }
    if (DIFFS[piece.id] !== undefined) return { status: "purpose" };
    const own = ownEquivalent(piece);
    if (own) return { status: "own", own };
    return { status: "owned-missing" };
  }
  if (piece.kind === "optional") return { status: existsSync(pj(piece.path)) ? "optional-present" : "optional-absent" };
  if (piece.kind === "blueprint") {
    // A Blueprint adopted elsewhere (named in .bob/truth.json) is THE Blueprint: Bob never adds a second one (D-059).
    if (existsSync(pj(piece.path)) || readTruth(PROJ).exists) return { status: "blueprint-present" };
    return { status: DIFFS[piece.id] !== undefined ? "purpose" : "blueprint-missing" };
  }
  if (piece.kind === "truth") {
    if (readTruth(PROJ).exists) return { status: "truth-present" };
    if (DIFFS[piece.id] !== undefined) return { status: "purpose" };
    // With no Blueprint yet, the blueprint piece writes the pointer when it makes or adopts one.
    return { status: existsSync(pj("docs/blueprint")) ? "truth-missing" : "truth-na" };
  }
  if (piece.kind === "hand") return handStatus(piece);
  if (piece.kind === "pointer") {
    // Present when the section is in any file Claude Code loads: CLAUDE.md always, plus AGENTS.md when CLAUDE.md imports
    // it (with no CLAUDE.md yet, AGENTS.md, which claude-import then makes it import). The one-line Bob pointer
    // (agents-pointer's marked block) is left out of each: it names Bob too, but it is not this section. Only when the
    // section is in none of them does applyPointer write it, to pointerTarget().
    const claude = read(pj("CLAUDE.md"));
    const loaded = claude === null ? ["AGENTS.md"] : importsAgents(claude) ? ["CLAUDE.md", "AGENTS.md"] : ["CLAUDE.md"];
    if (loaded.some(hasBobSection)) return { status: "pointer-present" };
    return { status: DIFFS[piece.id] !== undefined ? "purpose" : "pointer-missing" };
  }
  if (piece.kind === "sweep") {
    if (manifest?.commit_sweep === "block") return { status: "sweep-block" };
    if (!existsSync(pj("docs/build-manifest.md"))) return { status: "sweep-na" };
    if (!runChecks) return { status: "sweep-ready" };
    const s = runSweep();
    return s.ok ? { status: "sweep-ready" } : { status: "sweep-failing", problems: s.problems };
  }
  return { status: "hidden" };
}
// Settings entries first, so the warn-only helper knows whether it is needed.
// Then the Blueprint and its pointer, so a pointer written in this run lets the one-truth check be copied in the same run.
const FIRST = new Set(["blueprint", "truth"]);
const ORDER = [...PIECES.filter((p) => p.kind === "setting"), ...PIECES.filter((p) => FIRST.has(p.kind)), ...PIECES.filter((p) => p.kind !== "setting" && !FIRST.has(p.kind))];

// ── Applying ─────────────────────────────────────────────────────────────────────────────────────
const SAFE_FOR_ALL = new Set(["newer", "missing", "owned-missing", "pointer-missing", "import-missing", "blueprint-missing", "truth-missing"]);
const backupDir = pj(join(".bob", "backups", TODAY));
const changedFiles = [];
function backup(rel) {
  const src = pj(rel);
  if (!existsSync(src)) return;
  const dst = join(backupDir, rel);
  if (existsSync(dst)) return; // keep the first (original) copy of the day
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}
function writeProject(rel, text, exec = false) {
  backup(rel);
  mkdirSync(dirname(pj(rel)), { recursive: true });
  writeFileSync(pj(rel), text);
  if (exec) chmodSync(pj(rel), 0o755);
  if (!changedFiles.includes(rel)) changedFiles.push(rel);
}
function ensureManifest() {
  if (!manifest) manifest = { format: FORMAT, first_recorded: TODAY, commit_sweep: "warn", pieces: {} };
  manifest.pieces ||= {};
}
function record(piece, text, mode) {
  ensureManifest();
  manifest.pieces[piece.id] = { path: piece.path || ".claude/settings.json", sha256: hashOf(piece, text), bob_commit: BOB_COMMIT, recorded: TODAY, ...(mode ? { mode } : {}) };
}
function applyFile(piece) {
  let text = bobContent(piece);
  if (piece.normalize) { // keep the project's own customised line (e.g. TEST_CMD)
    const mine = read(pj(piece.path));
    const line = mine && TESTCMD.exec(mine);
    if (line) text = text.replace(TESTCMD, () => line[0]);
  }
  writeProject(piece.path, text, !!piece.exec);
  record(piece, text);
  return "installed Bob's current version";
}
function applySetting(piece, forceMode) {
  const { obj } = loadSettings(PROJ);
  obj.hooks ||= {};
  obj.hooks[piece.event] ||= [];
  const list = obj.hooks[piece.event];
  const i = findEntry(obj, piece);
  const prevMode = i >= 0 ? entryMode(list[i]) : null;
  let mode = forceMode || prevMode || (piece.warnable ? "warn" : "enforce");
  if (!piece.warnable) mode = "enforce";
  const entry = JSON.parse(JSON.stringify(refEntry(piece)));
  if (mode === "warn") for (const h of entry.hooks) if (h.command.includes(piece.marker)) h.command = warnCommand(piece);
  if (i >= 0) list[i] = entry; else list.push(entry);
  writeProject(".claude/settings.json", JSON.stringify(obj, null, 2) + "\n");
  record(piece, canon(refEntry(piece)), mode);
  return mode === "warn" ? "added in trial mode (it says what it would have stopped, and stops nothing)" : (i >= 0 ? "updated" : "added");
}
function applyOwned(piece) {
  const damaged = piece.id === "required-checks" && requiredChecksDamage();
  if (existsSync(pj(piece.path)) && !damaged) return "already present — left alone";
  let text;
  if (piece.template) text = read(join(BOB_ROOT, piece.template)).replace("{project-name}", PROJECT_NAME).replace("{Project Name}", PROJECT_NAME);
  else text = read(join(ref(), piece.path));
  writeProject(piece.path, text);
  return damaged ? `restored Bob's starting list (the "no automatic checks on GitHub yet" stage: merges go ahead, each with a notice). The damaged copy is in ${join(".bob", "backups", TODAY, piece.path)} — if it named checks, add them back to the new file by hand.` : "created";
}
// ── The Blueprint (D-043): Bob's template, copied once; an existing docs/blueprint/ is never touched ─────────────
// A project's older roadmap or blueprint documents are only NAMED: moving their content into the fact files is a
// follow-up for the owner's session, because only the owner can say which of two disagreeing copies is true.
// The names come from the installer's adopt-before-create search (D-059), so the two never disagree: roadmap and
// blueprint files, overview pages, product specs, PRDs, PROJECT-STATE and build manifests.
const ROADMAP_NAME = ORIGINAL_NAME;
function existingRoadmapDocs() {
  const ours = new Set(PIECES.filter((p) => p.path).map((p) => p.path));
  const found = projectFiles(PROJ, [".md", ".txt", ".html"], { maxDepth: 5 })
    .map((f) => f.slice(PROJ.length + 1).split("\\").join("/"))
    .filter((r) => ROADMAP_NAME.test(basename(r)) && !r.startsWith("docs/blueprint/") && !ours.has(r));
  const m = findMatrix(PROJ, { bobRoot: BOB_ROOT });
  if (m && !found.includes(m.file)) found.push(m.file);
  return found.sort();
}
function roadmapDocsNote(indent) {
  const found = existingRoadmapDocs();
  if (!found.length) return null;
  return `${indent}This project already keeps roadmap or plan documents: ${found.join(", ")}.\n` +
    `${indent}UPGRADE copies nothing from them. Filling the Blueprint's fact files (decided.yaml, blueprint.yaml, rows/) from them is a follow-up\n` +
    `${indent}for the owner's session: one home per fact, so once a fact is in the Blueprint, the older copy points to it instead of repeating it.`;
}
// The fact-twice check skips every date while the Blueprint holds none; the owner's first real date turns it on.
const FIRST_DATE_NOTE = (indent) =>
  `${indent}Heads-up: the first real date the owner writes into the Blueprint (its as-of date, a milestone or a row) turns the fact-twice\n` +
  `${indent}check red on every dated line in this project's documents from that date on (a launch date typed in the Product Spec, say).\n` +
  `${indent}To fix each line: link to the milestone or row that now owns the date instead of re-typing it; wrap old history in\n` +
  `${indent}<!-- frozen --> ... <!-- /frozen -->; or quote it. node scripts/blueprint/fact-twice-check.mjs . lists every line.`;
const ANSWER_CMD = `${CMD} --apply blueprint`;
const bpOptions = () => ({ product: PROJECT_NAME, blueprint: opt.blueprint, spec: opt.spec, page: opt.page, original: opt.original, isNew: opt.isNew });
function applyBlueprint() {
  if (opt.blueprint || opt.original) {
    // The owner answered (D-059): a facts folder is adopted as THE Blueprint; a page, PRD or design is recorded as the
    // original, with the facts folder made from the template if there is none, and filled from it later.
    let r;
    try { r = installBlueprint(PROJ, bpOptions()); } catch (e) { return `not changed — ${e.message}`; }
    if (r.adopted) {
      changedFiles.push(".bob/truth.json");
      if (r.created && !changedFiles.includes("docs/blueprint/")) changedFiles.push("docs/blueprint/");
      afterPointerNote();
      if (r.originals.length) return `adopted ${r.originals.join(", ")} as the original: recorded in .bob/truth.json; THE Blueprint is the facts folder docs/blueprint/${r.created ? " (made from Bob's template)" : ""}; spec ${r.truth.spec ?? "the Blueprint itself"}. ${ADOPT_NEXT}`;
      return `adopted ${r.truth.blueprint} as THE Blueprint (page ${r.truth.page}; spec ${r.truth.spec ?? "the Blueprint itself"}): wrote .bob/truth.json; no new Blueprint was made`;
    }
    return "already present — .bob/truth.json already names THE Blueprint (left alone)";
  }
  if (existsSync(pj("docs/blueprint")) || readTruth(PROJ).exists) return "already present — left alone (Bob never overwrites a Blueprint)";
  let r;
  try { r = installBlueprint(PROJ, bpOptions()); } catch (e) { return `not changed — ${e.message}`; }
  if (r.needsAnswer) return `not created — this project already keeps its own:\n${indentLines(readBack(r.found, ANSWER_CMD), "    ")}`;
  if (!r.created) return "already present — left alone (Bob never overwrites a Blueprint)";
  if (!changedFiles.includes(".bob/truth.json") && readTruth(PROJ).exists) changedFiles.push(".bob/truth.json");
  if (!changedFiles.includes("docs/blueprint/")) changedFiles.push("docs/blueprint/");
  blueprintNote = [roadmapDocsNote("  "), FIRST_DATE_NOTE("  ")].filter(Boolean).join("\n");
  const page = r.render?.rendered ? "; built its page, docs/blueprint/BLUEPRINT.md" : `; its page is not built yet (${r.render?.why ?? "no answer"}): run render-blueprint.mjs`;
  const spec = readTruth(PROJ).truth?.spec;
  const specNote = spec ? `; .bob/truth.json names ${spec} as the spec` : "; .bob/truth.json names no spec file (none exists yet; the Blueprint is the spec until one does, and truth-check asks for it to be named once docs/product-spec.md is written)";
  return `created docs/blueprint/ from Bob's template (product name filled in; the as-of date is set when it is first filled)${page}${specNote}`;
}
let blueprintNote = null;

// ── The one pointer (D-059): .bob/truth.json names THE Blueprint, page and spec ──────────────────────────────────
// A project that already has docs/blueprint/: when it is the only original found, the pointer names it (there is
// nothing to choose). When other originals sit beside it (a spec, an overview page, a PROJECT-STATE note), UPGRADE
// writes nothing and asks the owner which is THE Blueprint and which is THE spec; their answer comes back as flags.
// Once the pointer exists, the one-truth and status checks hold the project to it: an AGENTS or README line naming
// the build manifest as status, or another spec as the product context, and a status section in the build manifest,
// now fail. So does the fact-twice check's restated-section test (D-060), which is strict once the pointer exists: a
// goal, objectives, modules, roadmap or status section that is neither a pointer nor a generated block. Run Bob's copies
// of all three here and say what they find, so the owner hears it now, not from a red check.
const AFTER_POINTER = [
  ["truth-check.mjs", "turn these into pointers to .bob/truth.json"],
  ["status-twice-check.mjs", "turn these into pointers to .bob/truth.json"],
  ["fact-twice-check.mjs", "turn each into a pointer to the Blueprint, a <!-- blueprint:<kind> --> block the page builder fills, or, for true history, <!-- fact-twice: ok <reason> -->"],
];
function afterPointerNote() {
  const out = [];
  for (const [name, fix] of AFTER_POINTER) {
    const r = spawnSync(process.execPath, [join(BOB_ROOT, "scripts", "blueprint", name), PROJ], { encoding: "utf8" });
    if (r.status === 0) continue;
    const lines = (r.stdout + r.stderr).split("\n").filter((l) => /^\s+\S/.test(l)).slice(0, 12);
    out.push(`${name} now fails here; ${fix} before the next pull request:`, ...lines);
  }
  if (out.length) pointerNote = out.join("\n");
}
let pointerNote = null;
// Whenever the pointer exists, the fact-twice check is strict here (D-060): every run of UPGRADE, not only the one that
// writes the pointer, says what it fails on, so the owner hears it from the report, not from a red check.
function strictFactsNote() {
  if (!readTruth(PROJ).exists) return null;
  const r = spawnSync(process.execPath, [join(BOB_ROOT, "scripts", "blueprint", "fact-twice-check.mjs"), PROJ], { encoding: "utf8" });
  if (r.status === 0) return null;
  // Exit 2 is a setup error (a fact file it can't read), not findings: say so, in the check's own words.
  if (r.status !== 1) return `\nfact-twice-check.mjs could not run here (exit ${r.status}), so its strict test is not known; its own words:\n${(r.stdout + r.stderr).trim().split("\n").slice(0, 6).map((l) => `  ${l}`).join("\n")}`;
  const lines = (r.stdout + r.stderr).split("\n").filter((l) => /^\s+\S/.test(l)).slice(0, 12);
  return `\nThis project has .bob/truth.json, so fact-twice-check.mjs is strict here and fails on these; turn each into a pointer to the Blueprint, a <!-- blueprint:<kind> --> block the page builder fills, or, for true history, <!-- fact-twice: ok <reason> -->:\n${lines.map((l) => `  ${l.trim()}`).join("\n")}`;
}
function applyTruth() {
  if (readTruth(PROJ).exists) return "already present — left alone";
  if (opt.blueprint || opt.original) return applyBlueprint();
  if (!existsSync(pj("docs/blueprint"))) return "not needed yet — it is written when the Blueprint is made or adopted";
  const r = ensureTruth(PROJ, { product: PROJECT_NAME, spec: opt.spec === "none" ? null : opt.spec, isNew: opt.isNew });
  if (r.status === "written") { changedFiles.push(".bob/truth.json"); afterPointerNote(); return "wrote .bob/truth.json: docs/blueprint/ is the only Blueprint found, so it is THE Blueprint"; }
  if (r.status === "needs-answer") return `not written — more than one candidate:\n${indentLines(readBack(r.found, `${CMD} --apply truth`), "    ")}`;
  return "already present — left alone";
}

// ── The goal cites the owner's words (D-058) ──────────────────────────────────────────────────────────────────────
// An existing Blueprint whose goal names no goal_source: UPGRADE never edits decided.yaml. It shows the current goal
// beside the lines in the project's chapters that state a mission or goal, and asks the owner which is the goal, in
// their words. It never picks: choosing the goal is the owner's call, and the choice goes in with its decision entry.
const GOAL_WORDS = /\b(mission|goal|purpose|vision|what (?:this|the) product is for)\b/i;
function goalSourceNote() {
  const decided = read(pj("docs/blueprint/decided.yaml"));
  if (decided === null) return null;
  const goal = /^goal:\s*"?(.*?)"?\s*$/m.exec(decided)?.[1] ?? "";
  if (!goal || /^<.*>$/.test(goal.trim())) {
    // A placeholder goal with real rows open fails the schema check (and new rows are refused): say so, and the step.
    const dir = pj("docs/blueprint/rows");
    const open = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".yaml")).filter((n) => {
      const t = read(join(dir, n)) ?? "";
      return /^status:\s*"?(planned|building)\b/m.test(t) && !/^what:\s*"?</m.test(t);
    }).map((n) => n.slice(0, -5)) : [];
    if (!open.length) return null;
    return [
      "\n⚠ The Blueprint's goal is still the template's placeholder while rows are open (D-058)",
      `      Open rows: ${open.join(", ")}. The Blueprint checks fail until the goal is written, and no new row can be added.`,
      "      Next step for the owner: name the goal in your own words, one sentence on what the product achieves for the",
      "      people it serves. Record it as a decision-log entry with an \"Owner's words\" line, then set goal: to that sentence",
      "      and goal_source: \"<decision-log file>#D-<n>\" in docs/blueprint/decided.yaml.",
    ].join("\n");
  }
  if (/^goal_source:\s*"?[^"<\s]/m.test(decided)) return null;
  const chapters = [...(read(pj("docs/blueprint/blueprint.yaml")) ?? "").matchAll(/^\s+path:\s*"?([^"\n]+?)"?\s*$/gm)].map((m) => m[1]);
  const files = [...new Set(chapters.flatMap((c) => {
    const abs = pj(c);
    if (!existsSync(abs)) return [];
    return statSync(abs).isDirectory() ? readdirSync(abs).filter((n) => n.endsWith(".md")).map((n) => join(c, n)) : c.endsWith(".md") ? [c] : [];
  }))];
  const lines = [];
  for (const f of files) {
    (read(pj(f)) ?? "").split("\n").forEach((l, i) => {
      if (lines.length < 5 && GOAL_WORDS.test(l) && l.trim().length > 12) lines.push(`        ${f}:${i + 1}: ${l.trim().slice(0, 200)}`);
    });
  }
  return [
    "\nThe Blueprint's goal cites no source in the owner's words (D-058)",
    `      Current goal (docs/blueprint/decided.yaml): ${goal}`,
    lines.length ? "      What the project's chapters say the mission or goal is:\n" + lines.join("\n") : "      No chapter line states a mission or goal; the product spec, if there is one, is the place to look.",
    "      Ask the owner which sentence is the goal, in their words; never pick one for them. Record their answer as a",
    "      decision-log entry with an \"Owner's words\" line, set goal: to it, and set goal_source: \"<decision-log file>#D-<n>\"",
    "      (a spec line counts only if it is itself an owner's-words quote holding the goal).",
    "      node scripts/blueprint/schema-check.mjs . then checks that quote holds the goal; strict_goal: true makes a missing",
    "      source fail. Until then it only warns.",
  ].join("\n");
}
// The Bob section goes in AGENTS.md, the file every AI reads (D-025), when there is no CLAUDE.md (claude-import then
// makes it the one line @AGENTS.md) or CLAUDE.md already imports AGENTS.md, so the two files never disagree. A CLAUDE.md
// of the owner's own that does not import AGENTS.md gets the section itself, so Claude Code still sees it; AGENTS.md
// still gets the one Bob line (agents-pointer), and claude-import still names the hand step.
function pointerTarget() {
  const claude = read(pj("CLAUDE.md"));
  return claude === null || importsAgents(claude) ? "AGENTS.md" : "CLAUDE.md";
}
// Does this file hold the Bob section? The one-line Bob pointer (agents-pointer's marked block) is left out first: it
// names Bob too, but it is not this section.
function hasBobSection(rel) {
  const own = read(pj(rel)) || "";
  const b = blockOf(own, byId["agents-pointer"]);
  return /build-protocol(-core)?\.md|Bob the Builder|skills\/bob/i.test(b === null ? own : own.replace(b, ""));
}
function applyPointer() {
  const target = pointerTarget();
  const twice = target === "CLAUDE.md" && hasBobSection("AGENTS.md");
  const before = read(pj(target)) || `# ${PROJECT_NAME}\n`;
  const add = `\n## Build protocol\n\nThis project follows the **Bob the Builder** protocol — load \`~/.claude/skills/bob/../build-protocol-core.md\` at session start. Bob is the one current method; this file holds only facts about this project and its deliberate differences from Bob (listed, with reasons, in \`.bob/differences.md\`). Bring Bob's newer improvements in with \`/bob UPGRADE\`.\n`;
  writeProject(target, before.replace(/\s*$/, "\n") + add);
  return `added a short "Build protocol" section to ${target}${twice ? ". AGENTS.md also holds a Build protocol section; remove one copy." : ""}`;
}
// A block piece (R-TS-1): only the text between its markers is Bob's. A file without the block gets it at its end; a
// project with no such file gets a new one holding only the block. Nothing outside the markers is changed.
function applyBlock(piece) {
  const block = bobContent(piece);
  const before = read(pj(piece.path));
  let after;
  if (before === null) after = (piece.path === "AGENTS.md" ? `# ${PROJECT_NAME}\n\n` : "") + block + "\n";
  else if (projectContent(piece) !== null) after = before.replace(projectContent(piece), () => block);
  else after = before.replace(/\s*$/, "\n") + (before.trim() ? "\n" : "") + block + "\n";
  if (after === before) { record(piece, block); return "already up to date"; }
  writeProject(piece.path, after);
  record(piece, block);
  const how = before === null ? `created ${piece.path} holding only Bob's block`
    : blockOf(before, piece) !== null ? `replaced Bob's block in ${piece.path} (nothing else changed)`
    : `added Bob's block at the end of ${piece.path} (nothing else changed)`;
  return piece.id === "codex-merge-guard" ? `${how}. Codex runs it once you approve it: type /hooks in Codex` : how;
}
function applyImport() {
  if (existsSync(pj("CLAUDE.md"))) return "already present — left alone";
  writeProject("CLAUDE.md", "@AGENTS.md\n");
  return "created CLAUDE.md as the one line @AGENTS.md";
}
const IMPORT_HAND = "CLAUDE.md exists but does not import AGENTS.md; add the line @AGENTS.md to it, so Claude Code loads the same instructions as every other AI. Or keep it out on purpose: add \"- claude-import: <why>\" to .bob/differences.md.";
const indentLines = (text, pad) => String(text).split("\n").map((l) => pad + l).join("\n");
function applySweep() {
  if (!existsSync(pj("docs/build-manifest.md"))) return "skipped — this project has no docs/build-manifest.md, so the check never runs here";
  const s = runSweep();
  if (!s.ok) return `NOT switched — the check finds ${s.problems.length} serious problem(s) today; fix them first:\n${s.problems.map((p) => `        ${p}`).join("\n")}`;
  ensureManifest();
  manifest.commit_sweep = "block";
  return "switched on: a commit with serious document problems is now stopped";
}

const UP_TO_DATE = new Set(["current", "owned-present", "pointer-present", "import-present", "optional-present", "blueprint-present", "truth-present", "truth-na", "sweep-block", "hand-done", "hand-na"]);
const OWN_NOTE = (own) => `this project has its own version (${own}) — left alone; if it's a deliberate difference, list it in .bob/differences.md`;
const named = (p) => `${p.what} [${p.id}]`;
// The pieces a piece needs, brought in when missing or older; each says so on its own line.
function bringNeeds(piece) {
  for (const dep of piece.needs || []) {
    const d = byId[dep];
    const ds = statusOf(d, { runChecks: false });
    if (["missing", "removed", "newer", "owned-missing", "needs-testcmd", "blueprint-missing", "import-missing"].includes(ds.status)) {
      const res = d.kind === "owned" ? applyOwned(d) : d.kind === "blueprint" ? applyBlueprint() : applyFile(d);
      console.log(`  ${named(d)}: ${res} (needed by ${piece.id})`);
    }
  }
}
function applyOne(piece, st, { explicit }) {
  if (st.status === "purpose") return explicit ? `left alone — listed in .bob/differences.md ("${DIFFS[piece.id] || "no reason given"}"). Remove that line first if you want Bob's version.` : null;
  if (st.status === "blueprint-present") return explicit ? "already present — left alone (Bob never overwrites a Blueprint)" : null;
  // Named on its own, a piece that is up to date still brings what it needs (the after-merge flag's block judge, D-060).
  if (UP_TO_DATE.has(st.status)) { if (explicit) bringNeeds(piece); return explicit ? "already up to date" : null; }
  if (st.status === "own" && !explicit) return null;
  if (st.status === "import-unlinked") return explicit ? `not changed — ${IMPORT_HAND}` : null;
  if (st.status === "block-hand") return explicit ? `not changed — ${st.why}:\n${indentLines(st.lines, "        ")}` : null;
  if (st.status === "needs-testcmd" && (!explicit || piece.kind === "setting")) return explicit ? `not switched on — ${NEEDS_TESTCMD}` : null;
  if (!explicit && !SAFE_FOR_ALL.has(st.status)) return null;
  bringNeeds(piece);
  if (piece.kind === "file") return applyFile(piece);
  if (piece.kind === "block") return applyBlock(piece);
  if (piece.kind === "import") return applyImport();
  if (piece.kind === "setting") {
    const res = applySetting(piece);
    if (res.includes("trial mode")) {
      const helper = byId["warn-only-helper"];
      if (projectContent(helper) === null || hashOf(helper, projectContent(helper)) !== hashOf(helper, bobContent(helper))) console.log(`  ${named(helper)}: ${applyFile(helper)} (needed by ${piece.id})`);
    }
    return res;
  }
  if (piece.kind === "owned" || piece.kind === "optional") return applyOwned(piece);
  if (piece.kind === "blueprint") return applyBlueprint();
  if (piece.kind === "truth") return applyTruth();
  if (piece.kind === "hand") return "not changed — a hand step: Bob never edits this file for you. The report (run without --apply) says what to do.";
  if (piece.kind === "pointer") return applyPointer();
  if (piece.kind === "sweep") return applySweep();
  return null;
}

function enforceOne(id) {
  const piece = byId[id];
  if (!piece) return `unknown item "${id}"`;
  if (piece.kind === "sweep") return applySweep();
  if (piece.kind !== "setting") return `${id} is not a safety-check switch — nothing to switch on`;
  const { obj } = loadSettings(PROJ);
  const i = findEntry(obj, piece);
  if (i < 0) return `${id} is not installed — apply it first`;
  if (piece.equiv === "green-gate" && !testCommandSet()) return `refused — ${NEEDS_TESTCMD.replace(/ Then: .*$/, ` Then: ${CMD} --enforce ${id}`)}`;
  if (entryMode(obj.hooks[piece.event][i]) !== "warn") return `${id} already stops work (it is not in trial mode)`;
  return applySetting(piece, "enforce").replace("updated", "switched on: it now stops what it used to only warn about");
}

function saveManifest() {
  ensureManifest();
  // Anything that already matches Bob and has no record gets one, so the next upgrade can tell
  // "Bob changed it" from "this project changed it".
  for (const p of PIECES) {
    if ((p.kind !== "file" && p.kind !== "setting" && p.kind !== "block") || manifest.pieces[p.id]) continue;
    const cur = projectContent(p);
    if (cur !== null && !(p.onlyIfWarn && !settingsWarn) && hashOf(p, cur) === hashOf(p, bobContent(p))) {
      let mode;
      if (p.kind === "setting") { const { obj } = loadSettings(PROJ); mode = entryMode(obj.hooks[p.event][findEntry(obj, p)]); }
      record(p, cur, mode);
    }
  }
  manifest.format = FORMAT;
  manifest.note = "Written by Bob (bob-init / bob-upgrade). Records which Bob pieces this project has and from which Bob commit, so /bob UPGRADE can tell Bob's changes from this project's. Deliberate differences go in .bob/differences.md, not here.";
  manifest.bob_commit = BOB_COMMIT;
  manifest.bob_version = BOB_VERSION;
  manifest.last_upgrade = TODAY;
  const ordered = { format: manifest.format, note: manifest.note, bob_version: manifest.bob_version, bob_commit: manifest.bob_commit,
    first_recorded: manifest.first_recorded || TODAY, last_upgrade: manifest.last_upgrade, commit_sweep: manifest.commit_sweep || "warn", pieces: manifest.pieces };
  mkdirSync(pj(".bob"), { recursive: true });
  writeFileSync(pj(MANIFEST), JSON.stringify(ordered, null, 2) + "\n");
  if (!existsSync(pj(".bob/differences.md"))) writeFileSync(pj(".bob/differences.md"), read(join(BOB_ROOT, "templates", "bob-differences.md")));
  if (!existsSync(pj(".bob/.gitignore"))) writeFileSync(pj(".bob/.gitignore"), "# Bob's backups of files it replaced during /bob UPGRADE — local only.\nbackups/\n");
}

// ── Modes ────────────────────────────────────────────────────────────────────────────────────────
if (opt.record) {
  // bob-init just wrote the scaffold: record every piece that matches Bob's current version.
  ensureManifest();
  // A brand-new project starts with the commit-time check blocking. A project that already has
  // documents (bob-init re-run on it) blocks only if the check passes today; otherwise it warns.
  if (!hadManifest) manifest.commit_sweep = !existsSync(pj("docs/build-manifest.md")) || runSweep().ok ? "block" : "warn";
  for (const p of ORDER) statusOf(p, { runChecks: false });
  saveManifest();
  console.log(`📌 Recorded what Bob installed (Bob ${BOB_VERSION}, commit ${short(BOB_COMMIT)}) in ${MANIFEST}; deliberate differences go in .bob/differences.md.`);
  process.exit(0);
}

const statuses = {};
for (const p of ORDER) statuses[p.id] = statusOf(p);

if (opt.enforce) {
  console.log(`Switching on in ${PROJ}:`);
  for (const id of opt.enforce) console.log(`  ${id}: ${enforceOne(id)}`);
  saveManifest();
  process.exit(0);
}

async function chooseInteractively() {
  if (!process.stdin.isTTY) fail("--interactive needs a terminal. Use --apply <items> instead (names are in the report).");
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const picked = [];
  for (const p of PIECES) {
    const st = statuses[p.id];
    if (!["newer", "missing", "removed", "changed", "differs", "owned-missing", "owned-damaged", "pointer-missing", "import-missing", "blueprint-missing", "truth-missing", "sweep-ready", "optional-absent"].includes(st.status)) continue;
    const ans = await rl.question(`${p.what} [${p.id}] — ${LABEL[st.status]}. Apply? [y/N] `);
    if (/^y/i.test(ans.trim())) picked.push(p.id);
  }
  rl.close();
  return picked;
}

if (opt.apply || opt.interactive) {
  const names = opt.interactive ? await chooseInteractively() : opt.apply;
  const all = names.includes("all");
  const unknown = names.filter((n) => n !== "all" && !byId[n]);
  if (unknown.length) fail(`unknown item(s): ${unknown.join(", ")}. Item names are in square brackets in the report.`);
  console.log(`Applying Bob ${BOB_VERSION} (commit ${short(BOB_COMMIT)}) to ${PROJ}:`);
  let n = 0;
  const notApplied = [];
  for (const p of ORDER) {
    const explicit = names.includes(p.id);
    if (!explicit && !all) continue;
    if (all && !explicit && (p.kind === "optional" || p.kind === "sweep" || p.onlyIfWarn)) continue;
    const st = statusOf(p, { runChecks: false });
    const res = applyOne(p, st, { explicit });
    if (res) { console.log(`  ${named(p)}: ${res}`); n++; }
    else if (st.status === "own") notApplied.push(`${named(p)}: ${OWN_NOTE(st.own)}`);
    else if (st.status === "needs-testcmd") notApplied.push(`${named(p)}: ${p.kind === "setting" ? NEEDS_TESTCMD : NEEDS_TESTCMD_FILE}`);
    else if (st.status === "import-unlinked") notApplied.push(`${named(p)}: ${IMPORT_HAND}`);
    else if (st.status === "block-hand") notApplied.push(`${named(p)}: ${st.why}:\n${indentLines(st.lines, "    ")}`);
    else if (st.status === "owned-damaged") notApplied.push(`${named(p)}: damaged (${st.why}) — restore Bob's starting list with ${CMD} --apply ${p.id}`);
  }
  saveManifest();
  if (!n) console.log("  nothing to apply.");
  if (notApplied.length) {
    console.log("\nNot applied:");
    for (const l of notApplied) console.log(`  ${l}`);
  }
  if (blueprintNote) console.log(`\nThe new Blueprint holds only the template so far:\n${blueprintNote}`);
  if (pointerNote) console.log(`\nThe one pointer is written (D-059), so the checks now hold this project to it:\n${indentLines(pointerNote, "  ")}`);
  else { const facts = strictFactsNote(); if (facts) console.log(facts); }
  if (changedFiles.length) {
    console.log(`\nFiles changed: ${changedFiles.join(", ")}`);
    if (existsSync(backupDir)) console.log(`Backups of the previous copies: ${join(".bob", "backups", TODAY)}/`);
  }
  console.log(`Install record updated: ${MANIFEST}. Commit these changes like any other change.`);
  if (PIECES.some((p) => p.kind === "setting" && manifest.pieces?.[p.id]?.mode === "warn")) {
    console.log(`\nSafety checks in trial mode (they say what they would have stopped, and stop nothing):`);
    for (const p of PIECES.filter((q) => manifest.pieces?.[q.id]?.mode === "warn")) console.log(`  ${named(p)}`);
    console.log(`  Once you have seen them behave, switch one on: ${CMD} --enforce <name in brackets>`);
  }
  process.exit(0);
}

// ── Report (default) ─────────────────────────────────────────────────────────────────────────────
console.log("════════════════════════════════════════════════════════════════");
console.log(` BOB UPGRADE CHECK — ${PROJECT_NAME}`);
console.log("════════════════════════════════════════════════════════════════");
console.log(`Bob available here: ${BOB_VERSION} (commit ${short(BOB_COMMIT)}).`);
if (hadManifest) console.log(`This project's install record (${MANIFEST}): last brought up to date from Bob commit ${short(manifest.bob_commit)} on ${manifest.last_upgrade || manifest.first_recorded || "?"}.`);
else console.log(`This project has no install record (${MANIFEST}), so each file was compared with Bob's current and past versions.`);
const reasonless = Object.entries(DIFFS).filter(([, r]) => !r).map(([id]) => id);
if (reasonless.length) console.log(`⚠ .bob/differences.md lists ${reasonless.join(", ")} with no reason — add one line saying why.`);
console.log("(\"Safety checks\" below are small programs Claude Code runs automatically before or after Claude acts [hooks]. Names in [brackets] are what you type to apply one.)");

const GROUPS = ["owned-damaged", "newer", "missing", "removed", "owned-missing", "pointer-missing", "import-missing", "blueprint-missing", "truth-missing", "truth-wait", "needs-testcmd", "hand-needed", "hand-newer", "block-hand", "import-unlinked", "own", "changed", "differs", "hand-changed", "purpose", "sweep-failing", "sweep-ready", "sweep-block", "optional-absent", "current", "owned-present", "pointer-present", "import-present", "optional-present", "blueprint-present", "truth-present", "truth-na", "hand-done", "sweep-na", "hand-na"];
const QUIET = new Set(["current", "owned-present", "pointer-present", "import-present", "optional-present", "blueprint-present", "truth-present", "truth-na", "hand-done", "sweep-na", "hand-na"]);
// Groups that share a heading (two kinds of "Present") print as one.
const byLabel = new Map();
for (const g of GROUPS) {
  const items = PIECES.filter((p) => statuses[p.id].status === g);
  if (!items.length) continue;
  if (!byLabel.has(LABEL[g])) byLabel.set(LABEL[g], []);
  byLabel.get(LABEL[g]).push(...items.map((p) => [g, p]));
}
for (const [label, rows] of byLabel) {
  console.log(`\n${label} (${rows.length})`);
  if (rows.every(([g]) => QUIET.has(g))) { console.log(`  ${rows.map(([, p]) => p.id).join(", ")}`); continue; }
  for (const [g, p] of rows) {
    const st = statuses[p.id];
    console.log(`  [${p.id}] ${p.path ? p.path + " — " : ""}${p.what}`);
    if (g === "newer") {
      console.log(`      Why Bob changed it: ${explain(decisionsSince(p, st.since))}`);
      if (st.inferred) console.log(`      (matches Bob's copy from commit ${short(st.since)})`);
    } else if (g === "missing" || g === "owned-missing" || g === "pointer-missing" || g === "import-missing" || g === "removed") {
      console.log(`      Why Bob has it: ${explain(p.decisions)}`);
      if (p.id === "codex-merge-guard") console.log("      Codex runs a project's hooks only once you approve them: after applying, type /hooks in Codex and approve this one.");
      if (p.kind === "setting") console.log(p.warnable ? `      Starts in trial mode: it says what it would have stopped and stops nothing, until you switch it on with --enforce ${p.id}.` : "      The merge guard has no trial mode (it has no off switch, D-018); while .claude/required-checks.json names no checks it only prints a notice, until you list the automatic GitHub checks (CI) a merge must pass.");
      if (g === "removed") console.log(`      If it was removed on purpose, add a line to .bob/differences.md: - ${p.id}: <why>`);
    } else if (g === "blueprint-missing") {
      console.log(`      Why Bob has it: ${explain(p.decisions)}`);
      console.log(`      Applying it copies Bob's template into docs/blueprint/ (product name filled in; the as-of date is set when it is first filled) and writes .bob/truth.json naming it; an existing docs/blueprint/ is never touched. Until then its checks pass on the project's existing documents.`);
      console.log(`      Adopt before create (D-059): if this project already keeps a Blueprint, spec or plan under another name, applying it makes no new Blueprint. It asks "Which is THE Blueprint, and which is THE spec?" and waits for the owner's answer: --apply blueprint --original <path> --spec <path|none>, or --new to start a fresh one.`);
      const note = roadmapDocsNote("      ");
      if (note) console.log(note);
      console.log(FIRST_DATE_NOTE("      "));
    } else if (g === "truth-wait") {
      console.log(`      Why Bob has it: ${explain(p.decisions)}`);
      console.log("      It fails a project that has docs/blueprint/ but no .bob/truth.json, so copying it now would turn this project's Blueprint checks red on every pull request. It is copied once the pointer exists: answer the [truth] item first, then run UPGRADE again.");
    } else if (g === "truth-missing") {
      console.log(`      Why Bob has it: ${explain(p.decisions)}`);
      const found = existingRoadmapDocs();
      console.log(found.length
        ? `      This project keeps docs/blueprint/ and also ${found.join(", ")}. Applying it asks the owner which is THE Blueprint and which is THE spec, and writes nothing until they answer (--original <path> --spec <path|none>, or --new to keep docs/blueprint/). Until then the one-truth check is not copied, so nothing turns red. Once it is written, an AGENTS or README line naming the build manifest as status or another spec as the product context, and a status section in the build manifest, fail; applying it lists them.`
        : "      docs/blueprint/ is the only Blueprint here, so applying it writes .bob/truth.json naming it.");
    } else if (g === "import-unlinked") {
      console.log(`      ${IMPORT_HAND}`);
    } else if (g === "block-hand") {
      console.log(`      ${st.why}:`);
      console.log(indentLines(st.lines, "        "));
      console.log(`      Or keep it out on purpose: add a line to .bob/differences.md — "- ${p.id}: <why>".`);
    } else if (g === "own") {
      console.log(`      Project has its own version (${st.own}) — left alone; if it's a deliberate difference, list it in .bob/differences.md ("- ${p.id}: <why>").`);
    } else if (g === "needs-testcmd") {
      console.log(`      ${p.kind === "setting" ? NEEDS_TESTCMD : NEEDS_TESTCMD_FILE}`);
    } else if (g === "owned-damaged") {
      console.log(`      Why: ${st.why}. Restore Bob's starting list (the "no automatic checks on GitHub yet" stage; your copy is backed up first): ${CMD} --apply ${p.id}`);
    } else if (g === "changed" || g === "differs") {
      console.log(`      Keep yours: add a line to .bob/differences.md — "- ${p.id}: <why>". Take Bob's: --apply ${p.id} (your copy is backed up first).`);
    } else if (g === "purpose") {
      console.log(`      Reason recorded: ${DIFFS[p.id] || "(none — add one)"}`);
    } else if (g === "sweep-failing") {
      for (const pr of st.problems.slice(0, 12)) console.log(`      ${pr}`);
      console.log(`      Until these are fixed the commit check only warns. Then switch it on: --apply commit-sweep`);
    } else if (g === "sweep-ready") {
      console.log(`      Switch it on: --apply commit-sweep`);
    } else if (g === "hand-needed" && p.id === "capability-matrix-works") {
      console.log(`      Why Bob has it: ${explain(p.decisions)}`);
      console.log(`      Open ${st.file} and add two columns to its table, Works and Evidence, as in Bob's templates/capability-traceability-matrix.md (its Works legend says what each value means). From the next phase on, put the scoreboard line in each phase report (Phase Gate 16).`);
    } else if (g === "hand-needed") {
      console.log(`      Why Bob has it: ${explain(p.decisions)}`);
      console.log(`      In the next phase that builds a unit of work (a pass, step, job or handler), copy Bob's templates/wired.test.mjs into this project's tests and set its CONFIG (Phase Gate 17). With no units of work at all, write "Gate 17: no units of work" in the phase report instead; in another language, "no wiring check for <language>".`);
    } else if (g === "hand-newer") {
      console.log(`      Why Bob changed it: ${explain(decisionsSince(p, st.since))}`);
      console.log(`      ${st.file} matches Bob's copy from commit ${short(st.since)}, apart from your settings. Copy Bob's templates/wired.test.mjs over it, then put back your CONFIG and UNWIRED blocks.${st.others ? ` (${st.others} more cop${st.others === 1 ? "y" : "ies"} found; check those too.)` : ""}`);
    } else if (g === "hand-changed") {
      console.log(`      ${st.file} was changed here outside its CONFIG and UNWIRED blocks.${st.others ? ` (${st.others} more cop${st.others === 1 ? "y" : "ies"} found.)` : ""} Keep yours: add a line to .bob/differences.md — "- ${p.id}: <why>". Take Bob's: copy templates/wired.test.mjs over it and put back your CONFIG and UNWIRED blocks.`);
    }
  }
}
if (statuses["green-gate-settings"]?.status === "current" && !testCommandSet() && existsSync(pj(".claude/hooks/green-gate.sh"))) {
  console.log(`\nNote: "don't stop until the build passes" is switched on but still has Bob's placeholder test command, so it stops Claude at the end of every task until you set it. Open .claude/hooks/green-gate.sh and set the line that starts TEST_CMD= (e.g. TEST_CMD="npm run build && npm test").`);
}
if (CITED.size) {
  console.log("\nBob's reasons (decision-log.md in Bob — each entry says what went wrong without it)");
  for (const d of [...CITED].sort()) console.log(`  ${d} — ${DECISIONS[d] || "see decision-log.md"}`);
}
const goalNote = goalSourceNote();
if (goalNote) console.log(goalNote);
const factsNote = strictFactsNote();
if (factsNote) console.log(factsNote);
const actionable = PIECES.filter((p) => SAFE_FOR_ALL.has(statuses[p.id].status));
console.log("\nWhat to do next");
if (actionable.length) {
  console.log(`  Apply every safe update (${actionable.map((p) => p.id).join(", ")}):`);
  console.log(`    ${CMD} --apply all`);
} else console.log("  Nothing is out of date that Bob can update safely.");
const hand = PIECES.filter((p) => ["hand-needed", "hand-newer", "hand-changed"].includes(statuses[p.id].status));
if (hand.length) console.log(`  By hand (Bob never edits these files; the steps are above): ${hand.map((p) => p.id).join(", ")}`);
console.log(`  Apply only some:         ${CMD} --apply <item>,<item>`);
console.log(`  Decide one at a time:    ${CMD} --interactive`);
console.log("  Items marked \"changed here\", \"has its own version\", \"waiting for your test command\", \"damaged\" and anything optional are never touched unless you name them. Hand steps are never touched.");

console.log("\nDoes this project do something better than Bob?");
console.log("  If a rule, check, safety check or file here works better than Bob's version, bring it back to Bob so every project gets it:");
console.log("  1. Write it in general terms — no project names, numbers or internals (Bob is public).");
console.log("  2. Add an entry to Bob's decision-log.md (next D-number): what it replaces and why, with the failure it prevents.");
console.log("  3. Change Bob, then run /bob UPGRADE here so this project matches Bob again — and drop its line from .bob/differences.md.");
const purposeful = Object.keys(DIFFS);
if (purposeful.length) console.log(`  First candidates — this project's recorded differences: ${purposeful.join(", ")}.`);
process.exit(0);
