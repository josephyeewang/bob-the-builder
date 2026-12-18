// any-ai-check.test.mjs — the Any AI check (O6, R-SK-3) on a fixture project that bob-init.sh sets up, with a made-up
// home folder (the skill link, the helper agent and a Codex config), so it runs in CI without Codex. The live mode is
// run against a stand-in `codex` program; with no codex at all it must say "can't tell", never "fail".
// Run by scripts/selftest-gate-scripts.sh.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { FAIL, PASS, UNSURE, checkProject, namesRules34And35 } from "./any-ai-check.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOB = resolve(HERE, "..");
const CHECK = join(HERE, "any-ai-check.mjs");
const DEV = 'developer_instructions = """\nIn any project that uses Bob, follow Bob\'s rules 34 and 35 in ~/.claude/skills/bob/../rules.md.\n"""\n';

let T, PROJ, HOME;
const part = (r, ai, name) => r[ai].parts.find((p) => p.name.startsWith(name));
const cli = (...args) => spawnSync("node", [CHECK, ...args], { encoding: "utf8" });

// A copy of the fixture project for one test, so tests never change each other's files.
function copyProject(name) {
  const dir = join(T, name);
  cpSync(PROJ, dir, { recursive: true });
  return dir;
}
// A made-up home folder: the skill link and helper into this Bob copy, and a Codex config with the given text.
function makeHome(name, codexConfig = DEV) {
  const h = join(T, name);
  mkdirSync(join(h, ".claude", "skills"), { recursive: true });
  mkdirSync(join(h, ".claude", "agents"), { recursive: true });
  symlinkSync(join(BOB, "skill"), join(h, ".claude", "skills", "bob"));
  symlinkSync(join(BOB, "agents", "bob-helper.md"), join(h, ".claude", "agents", "bob-helper.md"));
  if (codexConfig !== null) { mkdirSync(join(h, ".codex"), { recursive: true }); writeFileSync(join(h, ".codex", "config.toml"), codexConfig); }
  return h;
}
// A stand-in codex: writes the given answer to --output-last-message, or exits 1 with a message.
function fakeCodex(name, answer) {
  const bin = join(T, name);
  mkdirSync(bin, { recursive: true });
  const body = answer === null
    ? "#!/bin/sh\necho 'Not signed in' >&2\nexit 1\n"
    // A variable outside the minimal environment that reaches it turns the answer into "leaked", which names no rules.md.
    : `#!/bin/sh\nA='${answer}'; [ -n "$SECRET_TOKEN" ] && A=leaked\nwhile [ $# -gt 0 ]; do if [ "$1" = --output-last-message ]; then shift; printf '%s\\n' "$A" > "$1"; fi; shift; done\n`;
  writeFileSync(join(bin, "codex"), body);
  chmodSync(join(bin, "codex"), 0o755);
  return bin;
}

before(() => {
  T = mkdtempSync(join(tmpdir(), "any-ai-check-test-"));
  writeFileSync(join(T, "gitconfig"), "[user]\n\tname = selftest\n\temail = selftest@example.com\n[commit]\n\tgpgsign = false\n");
  const r = spawnSync("bash", [join(HERE, "bob-init.sh"), "fixture"], { cwd: T, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(T, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" } });
  assert.equal(r.status, 0, `bob-init.sh failed: ${r.stderr}`);
  PROJ = join(T, "fixture");
  HOME = makeHome("home");
});
after(() => rmSync(T, { recursive: true, force: true }));

test("a project bob-init.sh set up, on a machine with Bob installed: both AIs pass (static)", () => {
  const r = cli(PROJ, "--home", HOME);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Claude: pass$/m);
  assert.match(r.stdout, /^Codex: pass$/m);
  assert.match(r.stdout, /AGENTS\.md has the marked Bob line, naming rules\.md/);
  assert.match(r.stdout, /\.codex\/config\.toml has Bob's merge guard block; \.claude\/hooks\/merge-guard\.mjs is there/);
  assert.match(r.stdout, /rules 34 and 35/);
});

test("no Bob line in AGENTS.md: both AIs fail, and the report says how to add it", async () => {
  const p = copyProject("no-line");
  const agents = readFileSync(join(p, "AGENTS.md"), "utf8").replace(/<!-- bob:pointer[\s\S]*?<!-- \/bob:pointer -->\n?/, "");
  writeFileSync(join(p, "AGENTS.md"), agents);
  const r = await checkProject({ project: p, home: HOME });
  assert.equal(r.claude.verdict, FAIL);
  assert.equal(r.codex.verdict, FAIL);
  assert.match(part(r, "codex", "AGENTS.md").evidence, /agents-pointer/);
  assert.equal(cli(p, "--home", HOME).status, 1);
});

test("CLAUDE.md that does not import AGENTS.md: Claude fails, Codex still passes", async () => {
  const p = copyProject("no-import");
  writeFileSync(join(p, "CLAUDE.md"), "# Our own notes\n");
  const r = await checkProject({ project: p, home: HOME });
  assert.equal(part(r, "claude", "CLAUDE.md").status, FAIL);
  assert.equal(r.claude.verdict, FAIL);
  assert.equal(r.codex.verdict, PASS);
});

test("no skill link and no helper: Claude fails on both, naming bob-doctor's finding", async () => {
  const h = join(T, "bare-home");
  mkdirSync(join(h, ".codex"), { recursive: true });
  writeFileSync(join(h, ".codex", "config.toml"), DEV);
  const r = await checkProject({ project: PROJ, home: h });
  assert.equal(part(r, "claude", "Bob skill link").status, FAIL);
  assert.match(part(r, "claude", "Bob skill link").evidence, /bob-doctor\.sh: .*symlink missing/);
  assert.equal(part(r, "claude", "bob-helper").status, FAIL);
  assert.equal(r.codex.verdict, PASS);
});

test("Codex config missing, broken, or not naming rules 34 and 35: Codex fails", async () => {
  for (const [name, cfg, want] of [["no-config", null, /not found/], ["broken", "developer_instructions = \"\"\"never closed\n", /does not parse/],
    ["no-rules", 'developer_instructions = "Be helpful."\n', null]]) {
    const r = await checkProject({ project: PROJ, home: makeHome(`home-${name}`, cfg) });
    assert.equal(r.codex.verdict, FAIL, name);
    assert.equal(r.claude.verdict, PASS, name);
    if (want) assert.match(part(r, "codex", "Codex config parses").evidence, want, name);
    else assert.equal(part(r, "codex", "developer_instructions").status, FAIL, name);
  }
});

test("the merge guard block without the guard script it runs: Codex fails; no block at all fails too", async () => {
  const p = copyProject("no-guard-script");
  unlinkSync(join(p, ".claude", "hooks", "merge-guard.mjs"));
  const r = await checkProject({ project: p, home: HOME });
  assert.match(part(r, "codex", "Codex merge guard").evidence, /merge-guard\.mjs, which it runs, is missing/);
  assert.equal(r.codex.verdict, FAIL);
  const q = copyProject("no-guard-block");
  rmSync(join(q, ".codex"), { recursive: true });
  const s = await checkProject({ project: q, home: HOME });
  assert.match(part(s, "codex", "Codex merge guard").evidence, /codex-merge-guard/);
  assert.equal(s.codex.verdict, FAIL);
});

test("--live with no codex installed: can't tell, not fail, and the run still exits 0", async () => {
  const r = await checkProject({ project: PROJ, home: HOME, live: true, env: { PATH: join(T, "empty-bin") } });
  const live = part(r, "codex", "live");
  assert.equal(live.status, UNSURE);
  assert.match(live.evidence, /codex is not installed/);
  assert.equal(r.codex.verdict, UNSURE);
});

test("--live: an answer naming rules.md passes; another file fails; a session that cannot run is can't tell", async () => {
  const cases = [["codex-good", "~/.claude/skills/bob/../rules.md", PASS], ["codex-wrong", "README.md", FAIL], ["codex-down", null, UNSURE]];
  for (const [name, answer, want] of cases) {
    const r = await checkProject({ project: PROJ, home: HOME, live: true, env: { PATH: fakeCodex(name, answer), SECRET_TOKEN: "x" } });
    assert.equal(part(r, "codex", "live").status, want, name);
  }
});

test("rules 34 and 35 are recognised in the ways instructions name them", () => {
  assert.ok(namesRules34And35("follow Bob's rules 34 and 35 in rules.md"));
  assert.ok(namesRules34And35("Rule 34 (helpers) ... Rule 35 (one front door)"));
  assert.ok(namesRules34And35("Rules 34, 35"));
  assert.ok(!namesRules34And35("Rule 34 only"));
  assert.ok(!namesRules34And35("rules 340 and 350"));
  assert.ok(!namesRules34And35(undefined));
});
