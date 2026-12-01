// claude-seed.mjs — finishes Claude Code's first-time setup for the run user (L1379; checked: claude-code 2.1.316, 1 Dec 2026).
//
// Why: an interactive (TUI) Claude Code that has never finished its first-time setup opens on the "Choose the text
// style" picker and waits there for a key press. No one is at an AO worker's terminal, so the worker sits there for
// ever (the first live /idea card stalled 2.5 hours on it). AO 0.15.8 seeds only folder trust before a start
// (backend/internal/adapters/agent/claudecode/claudecode.go 262-292 at 5e44c43), not first-time setup. Repro:
// `CLAUDE_CONFIG_DIR=<empty folder> claude -- 'hi'` in tmux shows the picker.
//
// The fix writes two keys into the run user's ~/.claude.json, additively: hasCompletedOnboarding = true and, when none
// is set, theme = "dark". Every other key is kept. The file is written to a temp file beside it and renamed over it, mode
// 600, so a Claude reading it at the same moment sees the old or the new file, never half of one. Folder trust is NOT
// added here: Claude 2.1.316 looks trust up at the git root only, and AO trusts each worktree itself.
//
// The home folder comes from the values file (runHome), not $HOME: macOS `sudo -u builder` keeps the caller's HOME.

export const CLAUDE_CONFIG = '.claude.json';
export const DEFAULT_THEME = 'dark';
export const claudeConfigPath = (v) => `${v.runHome}/${CLAUDE_CONFIG}`;
export const SETUP_UNFINISHED = (user) => `Claude Code's first-time setup isn't finished for ${user}, so workers would sit on the text-style picker`;

/** Which first-time-setup keys a parsed config lacks: [] when it is finished. */
export function missingSetup(cfg) {
  const out = [];
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return ['hasCompletedOnboarding', 'theme'];
  if (cfg.hasCompletedOnboarding !== true) out.push('hasCompletedOnboarding');
  if (typeof cfg.theme !== 'string' || cfg.theme.trim() === '') out.push('theme');
  return out;
}

/**
 * The config text with first-time setup finished. `text` is the current file (null when there is none).
 * → { ok: true, text, changed } | { ok: false, reason } (a file that is not one JSON object is never overwritten).
 */
export function seededText(text) {
  let cfg = {};
  if (text !== null && text.trim() !== '') {
    try { cfg = JSON.parse(text); } catch { return { ok: false, reason: `it is not valid JSON, so it was left alone; fix or move it, then run seed-claude again` }; }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return { ok: false, reason: 'it is not one JSON object, so it was left alone' };
  }
  const missing = missingSetup(cfg);
  if (missing.length === 0) return { ok: true, text, changed: false };
  const next = { ...cfg, hasCompletedOnboarding: true };
  if (missing.includes('theme')) next.theme = DEFAULT_THEME;
  return { ok: true, text: `${JSON.stringify(next, null, 2)}\n`, changed: true };
}

/**
 * Seeds the run user's config. io: user(), readFile(p) (throws { code }), writeFile(p, text, { mode }), rename(a, b),
 * chmod(p, mode), remove(p), pid(). → { ok, text: plain words }
 */
export function seedClaude(io, v) {
  if (io.user() !== v.runUser) return { ok: false, text: `seed-claude must run as ${v.runUser} (it runs as ${io.user()}): sudo -H -u ${v.runUser} node ao-setup.mjs seed-claude --values <file>` };
  const file = claudeConfigPath(v);
  let current = null;
  try { current = io.readFile(file); } catch (e) { if (e?.code !== 'ENOENT') return { ok: false, text: `${file} can't be read (${e?.code ?? 'error'})` }; }
  const r = seededText(current);
  if (!r.ok) return { ok: false, text: `${file}: ${r.reason}` };
  if (!r.changed) { try { io.chmod(file, 0o600); } catch { /* the keys are there; the mode is the doctor's to see */ } return { ok: true, text: `Claude Code's first-time setup was already finished for ${v.runUser} (${file}); nothing changed` }; }
  const tmp = `${file}.seed-${io.pid()}.tmp`;
  try {
    io.writeFile(tmp, r.text, { mode: 0o600, flag: 'wx' }); // wx: never write through a file or link already there
    io.chmod(tmp, 0o600);
    io.rename(tmp, file);
  } catch (e) {
    try { io.remove(tmp); } catch { /* nothing to tidy */ }
    return { ok: false, text: `${file} could not be written (${e?.code ?? 'error'}); nothing changed` };
  }
  return { ok: true, text: `finished Claude Code's first-time setup for ${v.runUser} in ${file} (every other setting kept)` };
}
