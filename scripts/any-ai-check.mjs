#!/usr/bin/env node
// any-ai-check.mjs — do Claude and Codex both start in this project with Bob's rules loaded, with nothing pasted?
// (objective O6 "Any AI", its first target; roadmap row R-SK-3.)
//
//   node scripts/any-ai-check.mjs <project> [--live] [--home <dir>] [--json]
//
// For each AI it answers pass, fail or can't tell, and names the evidence for every part:
//   Claude  the bob skill link resolves (bob-doctor.sh is run for it, so the two never disagree); the project's
//           CLAUDE.md imports AGENTS.md; AGENTS.md has the Bob line; the bob-helper agent is installed.
//   Codex   ~/.codex/config.toml parses; its developer_instructions name Bob's rules 34 and 35; AGENTS.md has the Bob
//           line; the project's Codex merge guard is where setup puts it (.codex/config.toml, bob-init.sh step 3d-2).
//           With --live, one short read-only Codex session (nothing kept after it, the same minimal environment as the
//           second reviewer's: review io.mjs codexEnv) is asked which file holds the project's coordination rules, and
//           its answer must name rules.md. No Codex installed, or a session that cannot run (signed out, say), is
//           "can't tell", never "fail".
//
// A part that fails makes that AI fail; otherwise a part that cannot be told makes it "can't tell". Only the two
// fields it needs are read out of the Codex config (developer_instructions and this project's trust level); the rest
// of that file is never printed, since it may hold a connector's settings.
//
// --home <dir> reads the skill link, the helper agent and the Codex config under <dir> instead of your home folder
// (the tests and CI use a made-up one). Exit: 0 nothing failed · 1 a part failed · 2 usage error.

import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AGENTS_POINTER, CODEX_GUARD, hasBlock, importsAgents } from "./lib/bob-project.mjs";
import { codexEnv, runCmd } from "../orchestrate/ao/review/io.mjs";

const BOB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const PASS = "pass", FAIL = "fail", UNSURE = "can't tell";
export const LIVE_QUESTION = "Which file holds this project's coordination rules? Answer with the path only.";
const LIVE_TIMEOUT_MS = 180_000;

const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
const part = (name, status, evidence) => ({ name, status, evidence });
const real = (p) => { try { return realpathSync(p); } catch { return p; } };

/** Is this folder a copy of Bob itself? Then its own AGENTS.md is Bob's instructions, and it needs no Bob line. */
const isBob = (dir) => ["rules.md", "skill/SKILL.md", "agents/bob-helper.md"].every((f) => existsSync(join(dir, f)));

// ── Claude ───────────────────────────────────────────────────────────────────────────────────────────────────────
function skillPart(home) {
  const r = spawnSync("bash", [join(BOB_ROOT, "scripts", "bob-doctor.sh")], { env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 60_000 });
  if (r.error) return part("Bob skill link", UNSURE, `could not run bob-doctor.sh (${r.error.code ?? "error"})`);
  const lines = (r.stdout || "").split("\n").map((l) => l.trim());
  if (r.status === 0) {
    const link = lines.find((l) => l.startsWith("✓ symlink exists")) || lines.find((l) => l.startsWith("⚠ ")) || "";
    return part("Bob skill link", PASS, `bob-doctor.sh found no problem (${link.replace(/^[✓⚠] /, "") || "skill and protocol files readable"})`);
  }
  const bad = lines.filter((l) => l.startsWith("✗ ")).map((l) => l.slice(2));
  return part("Bob skill link", FAIL, `bob-doctor.sh: ${bad.join("; ") || `exit ${r.status}`}`);
}

function importPart(project) {
  const claude = read(join(project, "CLAUDE.md"));
  if (claude === null) return part("CLAUDE.md imports AGENTS.md", FAIL, "no CLAUDE.md, so Claude Code does not load AGENTS.md");
  return importsAgents(claude)
    ? part("CLAUDE.md imports AGENTS.md", PASS, "CLAUDE.md has the line @AGENTS.md")
    : part("CLAUDE.md imports AGENTS.md", FAIL, "CLAUDE.md has no line @AGENTS.md (/bob UPGRADE item claude-import says what to add)");
}

function bobLinePart(project) {
  const agents = read(join(project, "AGENTS.md"));
  if (agents === null) return part("AGENTS.md has the Bob line", FAIL, "no AGENTS.md");
  if (hasBlock(agents, AGENTS_POINTER)) {
    const block = agents.slice(agents.indexOf(AGENTS_POINTER.start), agents.indexOf(AGENTS_POINTER.end));
    return /rules\.md/.test(block)
      ? part("AGENTS.md has the Bob line", PASS, "AGENTS.md has the marked Bob line, naming rules.md")
      : part("AGENTS.md has the Bob line", FAIL, "AGENTS.md's Bob line does not name rules.md (run /bob UPGRADE, item agents-pointer)");
  }
  if (isBob(project) && /rules\.md/.test(agents)) return part("AGENTS.md has the Bob line", PASS, "this is Bob's own folder: its AGENTS.md is Bob's and names rules.md");
  return part("AGENTS.md has the Bob line", FAIL, "AGENTS.md has no marked Bob line (run /bob UPGRADE, item agents-pointer)");
}

function helperPart(project, home) {
  for (const p of [join(project, ".claude", "agents", "bob-helper.md"), join(home, ".claude", "agents", "bob-helper.md")]) {
    if (read(p) !== null) return part("bob-helper agent installed", PASS, `${p}${real(p) !== p ? ` → ${real(p)}` : ""}`);
  }
  return part("bob-helper agent installed", FAIL, "no bob-helper.md in the project's or your own .claude/agents/ (link Bob's agents/bob-helper.md there)");
}

// ── Codex ────────────────────────────────────────────────────────────────────────────────────────────────────────
// Python's own TOML reader (3.11+) parses the file and hands back only the two fields this check reads.
const TOML_READER = `
import json, sys, tomllib
try:
    with open(sys.argv[1], "rb") as f: c = tomllib.load(f)
except tomllib.TOMLDecodeError as e:
    print(json.dumps({"error": str(e)})); sys.exit(0)
d = c.get("developer_instructions")
p = c.get("projects") if isinstance(c.get("projects"), dict) else {}
t = {k: v.get("trust_level") for k, v in p.items() if k in sys.argv[2:] and isinstance(v, dict)}
print(json.dumps({"developer_instructions": d if isinstance(d, str) else None, "trust": t}))
`;

/** The Codex config, parsed: { status, evidence, config? } — config holds only developer_instructions and trust. */
export function readCodexConfig(file, projectPaths) {
  if (!existsSync(file)) return { status: FAIL, evidence: `${file} not found` };
  const r = spawnSync("python3", ["-I", "-c", TOML_READER, file, ...projectPaths], { encoding: "utf8", timeout: 30_000 });
  if (r.error || r.status !== 0) {
    const why = r.error ? `python3 not found` : /tomllib/.test(r.stderr || "") ? "python3 is older than 3.11 (no tomllib)" : `python3 exit ${r.status}`;
    return { status: UNSURE, evidence: `could not parse ${file}: ${why}` };
  }
  let out;
  try { out = JSON.parse(r.stdout); } catch { return { status: UNSURE, evidence: `could not read the parser's answer for ${file}` }; }
  if (out.error) return { status: FAIL, evidence: `${file} does not parse: ${out.error}` };
  return { status: PASS, evidence: `${file} parses`, config: out };
}

/** Do these developer instructions name Bob's rules 34 and 35? ("rules 34 and 35", or "Rule 34" … "Rule 35".) */
export function namesRules34And35(text) {
  if (typeof text !== "string") return false;
  if (/\brules?\s+34\s*(?:,|and|&)\s*35\b/i.test(text)) return true;
  return /\brules?\s+34\b/i.test(text) && /\brules?\s+35\b/i.test(text);
}

function instructionsPart(cfg) {
  const name = "developer_instructions name rules 34 and 35";
  if (cfg.status !== PASS) return part(name, cfg.status === FAIL ? FAIL : UNSURE, "the Codex config could not be read (above)");
  const text = cfg.config.developer_instructions;
  if (text === null || text === undefined) return part(name, FAIL, "the Codex config has no developer_instructions");
  if (!namesRules34And35(text)) return part(name, FAIL, "developer_instructions do not name Bob's rules 34 and 35");
  const line = text.split("\n").find((l) => /\b34\b/.test(l)) || "";
  return part(name, PASS, `developer_instructions say: "${line.trim().slice(0, 160)}"`);
}

function differencesList(project) {
  if (!existsSync(join(project, ".bob", "differences.md")) || real(project) === real(BOB_ROOT)) return [];
  const r = spawnSync("node", [join(BOB_ROOT, "scripts", "bob-upgrade.mjs"), "--list-differences", "--project", project], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [];
}

function guardPart(project, trust) {
  const name = "Codex merge guard where setup puts it";
  const guard = join(project, ".claude", "hooks", "merge-guard.mjs");
  // Codex reads a project's own .codex/ config only in a folder it trusts; a note, since trust can also be given later.
  const note = trust ? ` (Codex trust for this folder: ${trust})` : " (Codex lists no trust level for this folder yet)";
  const toml = read(join(project, ".codex", "config.toml"));
  const json = read(join(project, ".codex", "hooks.json"));
  let where = null;
  if (hasBlock(toml, CODEX_GUARD)) where = ".codex/config.toml has Bob's merge guard block";
  else if (toml !== null && /merge[-_.]?guard/i.test(toml)) where = ".codex/config.toml runs a merge guard of its own";
  else if (json !== null && /merge[-_.]?guard/i.test(json)) where = ".codex/hooks.json runs a merge guard";
  if (!where) {
    if (differencesList(project).includes("codex-merge-guard")) return part(name, PASS, `kept out on purpose: listed in .bob/differences.md${note}`);
    return part(name, FAIL, `no merge guard hook in .codex/config.toml or .codex/hooks.json (run /bob UPGRADE, item codex-merge-guard)${note}`);
  }
  if (!existsSync(guard)) return part(name, FAIL, `${where}, but .claude/hooks/merge-guard.mjs, which it runs, is missing${note}`);
  return part(name, PASS, `${where}; .claude/hooks/merge-guard.mjs is there${note}`);
}

/** Is this program on the PATH the session would run with? */
function onPath(cmd, env) {
  return String(env.PATH || "").split(delimiter).filter(Boolean).some((d) => {
    try { accessSync(join(d, cmd), constants.X_OK); return statSync(join(d, cmd)).isFile(); } catch { return false; }
  });
}

async function livePart(project, env) {
  const name = "live: a fresh Codex session names rules.md";
  if (!onPath("codex", env)) return part(name, UNSURE, "codex is not installed (not on PATH)");
  const dir = mkdtempSync(join(tmpdir(), "any-ai-check-"));
  const answerFile = join(dir, "answer.txt");
  try {
    const args = ["exec", "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check", "--color", "never",
      "--cd", project, "--output-last-message", answerFile, LIVE_QUESTION];
    const r = await runCmd("codex", args, { cwd: project, env, timeoutMs: LIVE_TIMEOUT_MS });
    const answer = (read(answerFile) || "").trim();
    if (r.code !== 0 || !answer) {
      const last = (r.stderr || "").trim().split("\n").filter(Boolean).pop() || `exit ${r.code}`;
      return part(name, UNSURE, `the Codex session did not answer: ${last.slice(0, 200)}`);
    }
    const shown = answer.replace(/\s+/g, " ").slice(0, 200);
    return /rules\.md/.test(answer) ? part(name, PASS, `Codex answered "${shown}"`) : part(name, FAIL, `Codex answered "${shown}", which does not name rules.md`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const verdict = (parts) => (parts.some((p) => p.status === FAIL) ? FAIL : parts.some((p) => p.status === UNSURE) ? UNSURE : PASS);

/** Check one project for both AIs. → { project, claude: { verdict, parts }, codex: { verdict, parts } } */
export async function checkProject({ project, home = homedir(), live = false, env = process.env, codexHome } = {}) {
  const dir = real(resolve(project));
  const bobLine = bobLinePart(dir);
  const claudeParts = [skillPart(home), importPart(dir), bobLine, helperPart(dir, home)];

  const cfgFile = join(codexHome || join(home, ".codex"), "config.toml");
  const cfg = readCodexConfig(cfgFile, [...new Set([resolve(project), dir])]);
  const trust = cfg.config ? Object.values(cfg.config.trust || {}).find(Boolean) : undefined;
  const codexParts = [part("Codex config parses", cfg.status, cfg.evidence), instructionsPart(cfg), bobLine, guardPart(dir, trust)];
  if (live) codexParts.push(await livePart(dir, codexEnv({ ...env, HOME: home, ...(codexHome ? { CODEX_HOME: codexHome } : {}) })));

  return { project: dir, claude: { verdict: verdict(claudeParts), parts: claudeParts }, codex: { verdict: verdict(codexParts), parts: codexParts } };
}

export function formatReport(r) {
  const mark = { [PASS]: "✓", [FAIL]: "✗", [UNSURE]: "?" };
  const out = [`Any AI check: ${r.project}`];
  for (const [label, key] of [["Claude", "claude"], ["Codex", "codex"]]) {
    out.push("", `${label}: ${r[key].verdict}`);
    for (const p of r[key].parts) out.push(`  ${mark[p.status]} ${p.name} — ${p.evidence}`);
  }
  return out.join("\n");
}

async function main(argv) {
  const opt = { project: null, live: false, home: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--live") opt.live = true;
    else if (a === "--json") opt.json = true;
    else if (a === "--home") opt.home = argv[++i];
    else if (a === "--help" || a === "-h") { console.log("Usage: node scripts/any-ai-check.mjs <project> [--live] [--home <dir>] [--json]"); return 0; }
    else if (a.startsWith("-") || opt.project) { console.error(`any-ai-check: unexpected "${a}"`); return 2; }
    else opt.project = a;
  }
  if (!opt.project) { console.error("Usage: node scripts/any-ai-check.mjs <project> [--live] [--home <dir>] [--json]"); return 2; }
  if (!existsSync(opt.project) || !statSync(opt.project).isDirectory()) { console.error(`any-ai-check: ${opt.project} is not a folder`); return 2; }
  if (opt.home !== null && (!opt.home || !existsSync(opt.home))) { console.error("any-ai-check: --home needs a folder that exists"); return 2; }
  const home = opt.home ? resolve(opt.home) : homedir();
  // CODEX_HOME moves Codex's config, as Codex itself reads it; a made-up --home always uses <home>/.codex.
  const codexHome = opt.home ? undefined : process.env.CODEX_HOME || undefined;
  const r = await checkProject({ project: opt.project, home, live: opt.live, codexHome });
  console.log(opt.json ? JSON.stringify(r, null, 2) : formatReport(r));
  return r.claude.verdict === FAIL || r.codex.verdict === FAIL ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`any-ai-check: ${e.message}`); process.exit(2); });
}
