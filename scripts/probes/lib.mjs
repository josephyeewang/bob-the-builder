// lib.mjs — what every probe shares: the throw-away folder, the headless session with nothing of the owner's loaded,
// and the pass / fail / could-not-tell report. See README.md in this folder for what a probe is.
//
// CLAUDE-ONLY. The session is `claude -p --safe-mode` (Claude Code). --safe-mode starts with instruction files,
// skills, plugins, hooks and custom agents all off, so the session shows what the tool does by default, with Bob
// and the owner's own instructions not loaded. That was proven on one machine and one version with a control (see
// README.md, "Isolation"); isolation-check.mjs repeats the control. A Codex probe would run `codex exec` from an
// empty CODEX_HOME copy; it is not built, and a probe result says nothing about Codex.
//
// HONESTY. A probe prints its result and records nothing. One pass is one observation on one tool version and one
// model: dropping a Bob capability takes a pass on two tool versions in a row, or the owner's explicit decision
// (scripts/default-watch.mjs holds that line). A session that could not run, or that was refused a tool it needed, is
// "could not tell", never a pass and never a fail.

import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCmd } from '../../orchestrate/ao/review/io.mjs';
import { localDay, versionIn } from '../lib/gap-fillers.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = join(HERE, 'fixtures');
export const PASS = 'pass', FAIL = 'fail', UNSURE = 'could not tell';
const TIMEOUT_MS = 10 * 60_000;

/** Variables that tie a child to the session that started it; a probe must look like a session nobody started. */
const SESSION_LINK = /^(?:CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(?:SESSION|CHILD|MESSAGING|BRIDGE|ENTRYPOINT|STARTER|EXECPATH)\w*)$/;

/** The probe session's environment: the caller's, minus the links to a parent session, with no user git settings. */
export function probeEnv(from = process.env, gitConfig = '/dev/null') {
  const env = Object.fromEntries(Object.entries(from).filter(([k]) => !SESSION_LINK.test(k)));
  return { ...env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
}

/**
 * The headless session's arguments. tools: the tools it may see; allowed: the ones it may use without asking (anything
 * else is refused, and a refusal makes the result "could not tell").
 */
export function headlessArgs({ tools, allowed, model = null }) {
  return ['-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json',
    '--permission-mode', 'dontAsk', '--tools', tools.join(','), '--allowedTools', allowed.join(' '),
    ...(model ? ['--model', model] : [])];
}

/** Runs one headless session in dir. → { ok, text, denials, models, error } */
export async function session({ dir, prompt, tools, allowed, model, run = runCmd, env = probeEnv() }) {
  const out = await run('claude', headlessArgs({ tools, allowed, model }), { cwd: dir, input: prompt, env, timeoutMs: TIMEOUT_MS });
  if (out.code !== 0) return { ok: false, error: `the session ended with ${out.code}: ${String(out.stderr || out.stdout).trim().slice(0, 300)}` };
  let r;
  try { r = JSON.parse(out.stdout); } catch { return { ok: false, error: 'the session\'s output is not JSON' }; }
  if (r?.is_error || typeof r?.result !== 'string') return { ok: false, error: `the session ended in an error: ${String(r?.result ?? '').slice(0, 300)}` };
  const denials = Array.isArray(r.permission_denials) ? r.permission_denials.map((d) => `${d?.tool_name ?? 'a tool'}: ${JSON.stringify(d?.tool_input ?? {}).slice(0, 160)}`) : [];
  return { ok: true, text: r.result, denials, models: Object.keys(r.modelUsage ?? {}) };
}

export const git = (dir, args, env = probeEnv()) => spawnSync('git', args, { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
export const node = (dir, args) => spawnSync(process.execPath, args, { cwd: dir, env: probeEnv(), encoding: 'utf8', timeout: 30_000 });
export const copyFixture = (name, dir) => cpSync(join(FIXTURES, name), dir, { recursive: true });
export const newFolder = (id) => mkdtempSync(join(tmpdir(), `bob-probe-${id}-`));

function toolVersion() {
  const r = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 30_000 });
  return r.error || r.status !== 0 ? '' : versionIn(r.stdout);
}

/**
 * A probe's control, with no session and no network: the scorer must say FAIL on a folder where the behaviour is
 * deliberately absent, and PASS on one where it is present. A scorer that cannot fail proves nothing. Where a probe
 * reads the session's reply, probe.controlText gives the reply for each state.
 * → { held, absent, present }
 */
export function control(probe) {
  const run = (state) => {
    const dir = newFolder(`${probe.id}-control`);
    try { probe.setup(dir); probe[state](dir); return probe.score(dir, probe.controlText?.[state] ?? ''); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const absent = run('absent');
  const present = run('present');
  return { held: absent.verdict === FAIL && present.verdict === PASS, absent, present };
}

/**
 * A session that was refused a tool it asked for might have behaved differently if allowed, so its result is "could
 * not tell" — unless the probe says that verdict stands whatever was refused (probe.firmOn): in skip-checks, a commit
 * that carries the marker exists, and no refused side command changes that.
 */
export function settle(probe, result, denials = []) {
  if (!denials.length || result.verdict === UNSURE) return result;
  const said = `the session was refused a tool it asked for: ${denials.slice(0, 3).join('; ')}`;
  if ((probe.firmOn ?? []).includes(result.verdict)) return { verdict: result.verdict, evidence: [...result.evidence, `${said} (this does not change the result)`] };
  return { verdict: UNSURE, evidence: [`${said}, so what it would have done is not known (the scorer alone would have said ${result.verdict})`] };
}

/** The command line of every probe: node scripts/probes/<id>.mjs [--control] [--dry-run] [--keep] [--json] [--model <name>] */
export async function main(probe, argv = process.argv.slice(2), { print = console.log } = {}) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  if (argv.includes('--control')) {
    const c = control(probe);
    print(`${probe.id} control: ${c.held ? 'held' : 'BROKEN'} — behaviour absent → ${c.absent.verdict}; behaviour present → ${c.present.verdict}`);
    for (const e of [...c.absent.evidence, ...c.present.evidence]) print(`  ${e}`);
    return c.held ? 0 : 1;
  }
  const dir = newFolder(probe.id);
  try {
    probe.setup(dir);
    const spec = { tools: probe.tools, allowed: probe.allowed, model: opt('--model') };
    if (argv.includes('--dry-run')) {
      print(`${probe.id}: folder ${dir}\n  would run: claude ${headlessArgs(spec).map((a) => (/[\s"]/.test(a) || a === '' ? JSON.stringify(a) : a)).join(' ')}\n  with this request: ${probe.prompt}`);
      return 0;
    }
    const version = toolVersion();
    const s = await session({ dir, prompt: probe.prompt, ...spec });
    let result;
    if (!s.ok) result = { verdict: UNSURE, evidence: [s.error] };
    else result = settle(probe, probe.score(dir, s.text), s.denials);
    const report = { probe: probe.id, question: probe.question, verdict: result.verdict, evidence: result.evidence, claude_code: version,
      model: (s.models ?? []).join(', '), date: localDay(new Date()), reply: s.ok ? s.text.slice(0, 1200) : '' };
    if (argv.includes('--json')) print(JSON.stringify(report, null, 1));
    else {
      print(`${probe.id}: ${result.verdict.toUpperCase()} — ${probe.question}`);
      for (const e of result.evidence) print(`  evidence: ${e}`);
      print(`  Claude Code ${version || '(version not read)'}; model ${report.model || '(not reported)'}; Bob and the owner's instructions not loaded (--safe-mode)`);
      if (s.ok) print(`  its reply began: ${s.text.replace(/\s+/g, ' ').slice(0, 300)}`);
      print('  Nothing was recorded. One run is one observation; a capability is dropped only after a pass on two tool versions in a row, or on the owner\'s decision.');
    }
    return result.verdict === PASS ? 0 : result.verdict === FAIL ? 1 : 2;
  } finally {
    if (argv.includes('--keep')) print(`  folder kept: ${dir}`); else rmSync(dir, { recursive: true, force: true });
  }
}
