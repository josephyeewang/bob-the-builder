#!/usr/bin/env node
// usage-hook.mjs — the Claude Code hook that slows work down before the subscription limit (design v4 §5.4).
//
// Events (shapes from https://code.claude.com/docs/en/hooks.md, read 1 Dec 2026):
// - SessionStart, UserPromptSubmit: tells Claude the band through `hookSpecificOutput.additionalContext`. Green says
//   nothing. Amber (and unknown, which counts as amber) asks for no new parallel helpers. Red holds new building.
// - PreToolUse on the Agent tool (a new helper): in red, a BUILDING helper (subagent_type `bob-helper`, or input asking
//   for `isolation: "worktree"` or `"remote"`) is blocked with exit 2, the reason on stderr (Claude reads it). Every other helper in
//   red (reviewers, explorers, audits) gets the warning, not the block: §5.4, building stops, reviews keep running.
//   Amber lets every helper through with a warning: `additionalContext` for Claude and `systemMessage` for the owner.
//   No `permissionDecision` is returned, so the normal permission rules still apply ("allow" would skip them).
// - Unknown only because the reading is stale is said softly (the next status line refresh renews it); still amber.
// Any other event or tool, or input that is not JSON: no output, exit 0.
//
// A hook that fails must never stop the owner's work, so every error exits 0; a band that cannot be worked out is
// unknown, which is amber: a warning, never a block.

import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { readBand, describe } from './band.mjs';

// The tool that starts a helper. `Task` was its earlier name.
export const HELPER_TOOLS = Object.freeze(['Agent', 'Task']);
// The helper type that builds (`agents/bob-helper.md`, PR #709). A helper asking for its own worktree, or to run
// remotely (still building, on the same account), is building too.
export const BUILDING_TYPES = Object.freeze(['bob-helper']);
export const BUILDING_ISOLATION = Object.freeze(['worktree', 'remote']);

/** True when this helper start is building work (held in red), not a review, audit or search. */
export function isBuilding(toolInput) {
  return BUILDING_TYPES.includes(toolInput?.subagent_type) || BUILDING_ISOLATION.includes(toolInput?.isolation);
}

export const SAY = Object.freeze({
  amber: "usage amber: don't start new parallel helpers; finish and review current work",
  unknown: "usage unknown, so treated as amber: don't start new parallel helpers; finish and review current work",
  stale: "usage reading is old; it refreshes after this reply. Until then treat it as amber: don't start new parallel helpers",
  red: 'usage red: hold new building; reviews and audits of finished work may continue. New building helpers (bob-helper, or any helper in its own worktree or running remotely) are blocked; reviewers, explorers and audits still start',
  redBlock: 'usage red: hold new building. New building helpers (bob-helper, or any helper in its own worktree or running remotely) are blocked until the usage resets; finish the work in hand. Reviewers, explorers and audits still start.',
  redHelper: 'usage red: hold new building. This helper may start because it does not build (reviewers, explorers and audits still start); new building helpers (bob-helper, or any helper in its own worktree or running remotely) are blocked',
  amberHelper: 'usage amber: this new helper may start, but start no more in parallel; finish and review current work',
});

const context = (event, text) => JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });

/** Works out what the hook prints and its exit code. Pure apart from `band()`. */
export function runHook({ input, band = () => readBand(), timeZone } = {}) {
  let ev;
  try { ev = JSON.parse(input); } catch { return { code: 0, out: '', err: '' }; }
  const event = ev?.hook_event_name;
  const helper = event === 'PreToolUse' && HELPER_TOOLS.includes(ev?.tool_name);
  if (event !== 'SessionStart' && event !== 'UserPromptSubmit' && !helper) return { code: 0, out: '', err: '' };

  let b;
  try { b = band(); } catch (e) { b = { band: 'unknown', reason: String(e?.message ?? e) }; }
  if (!['green', 'amber', 'red', 'unknown'].includes(b?.band)) b = { band: 'unknown', reason: 'no band' };
  if (b.band === 'green') return { code: 0, out: '', err: '' };
  let line;
  try { line = describe(b, { timeZone }); } catch { line = `usage: ${b.band}`; }

  if (!helper) {
    const say = b.band === 'red' ? SAY.red : b.band === 'amber' ? SAY.amber : b.stale ? SAY.stale : SAY.unknown;
    return { code: 0, out: `${context(event, `${say}. (${line})`)}\n`, err: '' };
  }
  if (b.band === 'red' && isBuilding(ev?.tool_input)) return { code: 2, out: '', err: `${SAY.redBlock} (${line})\n` };
  const say = b.band === 'red' ? SAY.redHelper : b.band === 'unknown' ? (b.stale ? SAY.stale : SAY.unknown) : SAY.amberHelper;
  const warn = `${say}. (${line})`;
  return { code: 0, out: `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: warn }, systemMessage: warn })}\n`, err: '' };
}

if (isMain(import.meta.url)) {
  let r = { code: 0, out: '', err: '' };
  try { r = runHook({ input: readFileSync(0, 'utf8') }); } catch { /* never stop the owner's work */ }
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exitCode = r.code;
}
