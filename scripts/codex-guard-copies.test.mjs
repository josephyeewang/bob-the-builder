// Bob's own folder runs the Codex merge guard the way every project does (.codex/config.toml runs
// .claude/hooks/merge-guard.mjs). The guard's source stays scripts/hooks/; the copies under .claude/ are what a project
// gets from /bob UPGRADE, so they must never drift from that source. A change to the guard edits scripts/hooks/ and
// copies it here in the same change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CODEX_GUARD, hasBlock } from "./lib/bob-project.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("Bob's own merge guard copies match their source in scripts/hooks/", () => {
  for (const [copy, source] of [[".claude/hooks/merge-guard.mjs", "scripts/hooks/merge-guard.mjs"],
    [".claude/hooks/lib/merge-guard.mjs", "scripts/hooks/lib/merge-guard.mjs"]]) {
    assert.equal(read(copy), read(source), `${copy} differs from ${source}: copy the source over`);
  }
  assert.ok(statSync(join(ROOT, ".claude/hooks/merge-guard.mjs")).mode & 0o100, "the hook entry stays executable");
});

test("Bob's own .codex/config.toml holds exactly the block every project gets", () => {
  const toml = read(".codex/config.toml");
  assert.ok(hasBlock(toml, CODEX_GUARD));
  assert.equal(toml, read("templates/codex-merge-guard.toml"));
});

test("Bob's own required-check list parses and names a branch", () => {
  const spec = JSON.parse(read(".claude/required-checks.json"));
  assert.equal(spec.branch, "main");
  assert.ok(Array.isArray(spec.required));
});
