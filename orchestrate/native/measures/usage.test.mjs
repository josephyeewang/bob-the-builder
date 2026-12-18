// The minimizer's measures (usage.mjs, objective O11): fixture chat records in a temp home folder; the real records
// are never read here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { BIG_CALL, claudeSize, codexKind, countUsage, isCorrectness, oldDays, onExpectedModel, run as usageCli, usageKept, usageMeasures, usageSection } from './usage.mjs';
import { run as scorecard } from './scorecard.mjs';

const NOW = new Date(2026, 11, 17, 12, 0, 0); // Thursday 17 Dec 2026, local noon
const WEEK = { from: new Date(2026, 11, 14), to: NOW, unit: 'week' }; // 2026-W51 to date
const SECRET = 'PLANTED-MESSAGE-TEXT-never-printed';
const iso = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

/** An assistant record: one content block of a reply. */
const reply = ({ id, at, model = 'claude-opus-5-5', size = 1000, effort = 'high', cwd = '/x/proj', entrypoint = 'cli', usage }) => ({
  type: 'assistant', timestamp: at, cwd, entrypoint, effort, sessionId: 's', uuid: `${id}-${Math.random()}`,
  message: { id, model, content: [{ type: 'text', text: SECRET }], usage: usage === undefined ? { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: size - 2, output_tokens: 10 } : usage },
});
const compact = (at) => ({ type: 'system', subtype: 'compact_boundary', timestamp: at, content: SECRET });
const userLine = (at) => ({ type: 'user', timestamp: at, message: { content: SECRET } });

function fixtureHome() {
  const home = tempDir('orch-usage-');
  const proj = join(home, '.claude', 'projects', '-x-proj');
  mkdirSync(join(proj, 'tab1', 'subagents'), { recursive: true });
  // The owner's tab: 4 replies (one of two content blocks), one over 300k, one synthetic (not a call).
  writeFileSync(join(proj, 'tab1.jsonl'), jsonl([
    userLine(iso(15, 9)),
    reply({ id: 'a1', at: iso(15, 9, 1) }), reply({ id: 'a1', at: iso(15, 9, 1) }),
    reply({ id: 'a2', at: iso(15, 9, 2), size: BIG_CALL + 1, effort: 'medium' }),
    reply({ id: 'a3', at: iso(15, 9, 3), size: BIG_CALL }), // exactly 300k is not over
    reply({ id: 'syn', at: iso(15, 9, 4), model: '<synthetic>', usage: null }),
    reply({ id: 'old', at: iso(10, 9) }), // the week before: outside the window
  ]));
  // A resumed tab copies a1 and adds one call of its own; the copy counts once.
  writeFileSync(join(proj, 'tab2.jsonl'), jsonl([reply({ id: 'a1', at: iso(15, 9, 1) }), reply({ id: 'b1', at: iso(16, 10), model: 'claude-fable-5-2' })]));
  // A headless tab (claude -p): an orchestrated session, so a helper; past 300k with no compaction.
  writeFileSync(join(proj, 'tab3.jsonl'), jsonl([reply({ id: 'c1', at: iso(16, 11), entrypoint: 'sdk-cli', size: 400_000 })]));
  // Helpers. A review on Sonnet: correctness work off the main model, past 300k, compacted afterwards.
  const sub = join(proj, 'tab1', 'subagents');
  writeFileSync(join(sub, 'agent-r.meta.json'), JSON.stringify({ agentType: 'code-reviewer', description: 'Fresh review of #12' }));
  writeFileSync(join(sub, 'agent-r.jsonl'), jsonl([reply({ id: 'r1', at: iso(16, 12), model: 'claude-sonnet-5-5', size: 350_000, effort: 'medium' }), compact(iso(16, 12, 5)), reply({ id: 'r2', at: iso(16, 12, 6), model: 'claude-sonnet-5-5', size: 20_000, effort: 'medium' })]));
  // A scout on Haiku (as the rule wants) and a writer on Opus (off the expected model, but not correctness work).
  writeFileSync(join(sub, 'agent-s.meta.json'), JSON.stringify({ agentType: 'scout', description: 'verify where X lives' }));
  writeFileSync(join(sub, 'agent-s.jsonl'), jsonl([reply({ id: 's1', at: iso(16, 13), model: 'claude-haiku-5-5', effort: 'low' })]));
  writeFileSync(join(sub, 'agent-w.meta.json'), JSON.stringify({ agentType: 'writer', description: 'handoff note' }));
  writeFileSync(join(sub, 'agent-w.jsonl'), jsonl([reply({ id: 'w1', at: iso(16, 14), model: 'claude-opus-5-5' })]));
  // A helper whose usage can't be read: a failed attempt. Another that started but made no readable call.
  writeFileSync(join(sub, 'agent-u.meta.json'), JSON.stringify({ agentType: 'bob-helper', description: 'card' }));
  writeFileSync(join(sub, 'agent-u.jsonl'), jsonl([reply({ id: 'u1', at: iso(16, 15), usage: { output_tokens: 3 } })]));
  writeFileSync(join(sub, 'agent-v.jsonl'), jsonl([reply({ id: 'v1', at: iso(16, 16), model: '<synthetic>', usage: null })]));
  // A file not changed since the window began is not opened at all.
  writeFileSync(join(proj, 'stale.jsonl'), jsonl([reply({ id: 'z1', at: iso(1, 9) })]));
  utimesSync(join(proj, 'stale.jsonl'), new Date(2026, 11, 1), new Date(2026, 11, 1));
  // Codex: the owner's session (2 calls, one event repeated) and an exec run past 300k that compacted later.
  const cx = join(home, '.codex', 'sessions', '2026', '12', '16');
  mkdirSync(cx, { recursive: true });
  const tc = (at, total, input) => ({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: input, output_tokens: 5 } } } });
  writeFileSync(join(cx, 'rollout-a.jsonl'), jsonl([
    { timestamp: iso(16, 9), type: 'session_meta', payload: { source: 'vscode', thread_source: 'user', cwd: '/x/proj', base_instructions: SECRET } },
    { timestamp: iso(16, 9), type: 'turn_context', payload: { model: 'gpt-6.1-sol', effort: 'high' } },
    { timestamp: iso(16, 9), type: 'response_item', payload: { type: 'message', content: SECRET } },
    tc(iso(16, 9, 1), 100, 90), tc(iso(16, 9, 1), 100, 90), tc(iso(16, 9, 2), 300, 190),
    { timestamp: iso(16, 9, 3), type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: {} } },
  ]));
  writeFileSync(join(cx, 'rollout-b.jsonl'), jsonl([
    { timestamp: iso(16, 10), type: 'session_meta', payload: { source: 'exec', thread_source: 'user', cwd: '/x/proj' } },
    { timestamp: iso(16, 10), type: 'turn_context', payload: { model: 'gpt-6.1-mini', effort: 'low' } },
    tc(iso(16, 10, 1), 400_000, 310_000), { timestamp: iso(16, 10, 2), type: 'compacted', payload: { message: SECRET } },
  ]));
  return home;
}

test('usage: conversation size is input plus cache writes plus cache reads; unreadable counts are null', () => {
  assert.equal(claudeSize({ input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 300 }), 312);
  assert.equal(claudeSize({ input_tokens: 5 }), 5);
  assert.equal(claudeSize({ output_tokens: 5 }), null);
  assert.equal(claudeSize({ input_tokens: 5, cache_read_input_tokens: 'x' }), null);
  assert.equal(claudeSize(null), null);
});

test('usage: Codex kinds: an interactive session is the owner\'s; exec, sub-agents and the approval reviewer are helpers', () => {
  assert.equal(codexKind({ payload: { source: 'vscode', thread_source: 'user' } }).kind, 'owner');
  assert.equal(codexKind({ payload: { source: 'exec', thread_source: 'user' } }).helperType, 'Codex orchestrated session');
  const audit = codexKind({ payload: { source: { subagent: { thread_spawn: { agent_path: '/root/a07_fresh_audit' } } }, thread_source: 'subagent' } });
  assert.deepEqual([audit.kind, audit.correctness], ['helper', false]); // a label (its agent path) is never read for correctness
  const guard = codexKind({ payload: { source: { subagent: { other: 'guardian' } }, thread_source: 'guardian_review' } });
  assert.deepEqual([guard.kind, guard.helperType, guard.correctness], ['helper', 'Codex guardian_review', false]);
});

test('usage: the model-per-job rule: correctness on the main model, scout on Haiku, writer on Sonnet, lookups on either', () => {
  const r = (helperType, correctness = false) => ({ source: 'claude', helperType, correctness });
  assert.equal(onExpectedModel(r('general-purpose', true), 'claude-sonnet-5-5'), false);
  assert.equal(onExpectedModel(r('general-purpose', true), 'claude-fable-5-2'), true);
  assert.equal(onExpectedModel(r('scout'), 'claude-haiku-5-5'), true);
  assert.equal(onExpectedModel(r('writer'), 'claude-opus-5-5'), false);
  assert.equal(onExpectedModel(r('web-fetch'), 'claude-haiku-5-5'), true);
  assert.equal(onExpectedModel({ source: 'codex' }, 'gpt-mini', null), null);
});

test('usage: end to end on fixture records: each measure, each week, and no message text anywhere', async () => {
  const home = fixtureHome();
  const r = await countUsage({ home, since: WEEK.from, now: NOW });
  assert.equal(r.partial, false);
  const m = usageMeasures(r.runs, WEEK);
  const t = m.total;
  // Calls: owner a1 a2 a3 b1 + codex 2 = 6 owner; helpers c1 r1 r2 s1 w1 + codex exec 1 = 6. Not: the copy, the
  // synthetic reply, the week before, the stale file, the repeated Codex event, the unreadable u1.
  assert.equal(t.calls, 12);
  assert.deepEqual(t.over.owner, { part: 1, whole: 6 }); // a2
  assert.deepEqual(t.over.helper, { part: 3, whole: 6 }); // c1, r1, the Codex exec call
  assert.deepEqual(t.over.all, { part: 4, whole: 12 });
  assert.equal(t.workersNeverCompacted, 1); // c: no compaction after its call over 300k
  assert.equal(t.workersCompactedLater, 2); // r and the Codex exec run compacted after
  assert.equal(t.unknown, 2); // u (no token counts) and v (a helper with no readable call)
  assert.deepEqual(m.offMain.map((x) => [x.type, x.models.join()]), [['code-reviewer', 'claude-sonnet-5-5']]);
  assert.deepEqual(m.offExpected, { writer: 1, 'Codex orchestrated session': 1 }); // the scout's label is never read
  assert.equal(m.codexMain, 'gpt-6.1-sol');
  assert.deepEqual(m.correctness, { runs: 1, calls: 2, highEffort: 0 });
  assert.equal(m.byModel['claude-opus-5-5'].all, 5); // a1 a2 a3 c1 w1
  assert.equal(m.byModel['Codex: gpt-6.1-sol'].owner, 2);
  assert.deepEqual(Object.keys(m.weeks), ['2026-W51']);
  assert.deepEqual(usageKept(m), { calls: 12, over: { part: 4, whole: 12 }, ownerOver: { part: 1, whole: 6 }, helperOver: { part: 3, whole: 6 }, workersNeverCompacted: 1, workersCompactedLater: 2, unknown: 2, correctnessOffMain: 1 });

  const page = usageSection({ m, win: WEEK, now: NOW, unreadable: [], unit: 'week' }).join('\n');
  assert.match(page, /\*\*33% \(4 of 12\)\*\* of model calls ran with more than 300k tokens of conversation \(target: under 10%, not met\)\. The owner's own tabs: 17% \(1 of 6\); helpers and orchestrated sessions: 50% \(3 of 6\)\./);
  assert.match(page, /Workers past 300k that never compacted: \*\*1\*\* \(target: none\); past 300k and compacted later in the run: 2\. Runs with unknown usage, counted as failed attempts: \*\*2\*\*\./);
  assert.match(page, /\| 2026-W51 \(not over\) \| 12 \| 33% \(4 of 12\) \| 17% \(1 of 6\) \| 50% \(3 of 6\) \| 1 \| 2 \| 2 \|/);
  assert.match(page, /\*\*1\*\* of them did not run on the main model: code-reviewer on claude-sonnet-5-5 \(2026-12-16\)\./);
  assert.doesNotMatch(page, /PLANTED|Fresh review|handoff note/);

  const out = [];
  assert.equal(await usageCli({ argv: ['--json'], home, now: NOW, print: (l) => out.push(l) }), 0);
  assert.doesNotMatch(out.join('\n'), /PLANTED|Fresh review|handoff note|verify where/);
  assert.equal(JSON.parse(out.join('\n')).kept.calls, 12);
});

test('usage, a second way: the share over 300k recounted by brute force agrees on a random week', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const runs = [];
  const flat = [];
  for (let i = 0; i < 40; i += 1) {
    const kind = rnd() < 0.5 ? 'owner' : 'helper';
    const calls = [];
    for (let j = 0; j < 30; j += 1) {
      const at = new Date(2026, 11, 7 + Math.floor(rnd() * 21), Math.floor(rnd() * 24)).getTime(); // 7 to 27 Dec
      const size = Math.floor(rnd() * 600_000);
      calls.push({ at, size, model: 'claude-opus-5-5', effort: 'high' });
      flat.push({ kind, at, size });
    }
    runs.push({ name: `r${i}`, source: 'claude', kind, helperType: kind === 'helper' ? 'bob-helper' : null, correctness: false, compactions: [], calls, unknownCalls: 0, started: true, first: calls[0].at });
  }
  const win = { from: new Date(2026, 11, 14), to: new Date(2026, 11, 21) };
  const m = usageMeasures(runs, win);
  const inWin = flat.filter((c) => c.at >= win.from.getTime() && c.at < win.to.getTime());
  assert.equal(m.total.calls, inWin.length);
  assert.equal(m.total.over.all.part, inWin.filter((c) => c.size > BIG_CALL).length);
  assert.equal(m.total.over.owner.part, inWin.filter((c) => c.kind === 'owner' && c.size > BIG_CALL).length);
  const workers = runs.filter((r) => r.kind === 'helper' && r.calls.some((c) => c.at >= win.from.getTime() && c.at < win.to.getTime() && c.size > BIG_CALL)).length;
  assert.equal(m.total.workersNeverCompacted + m.total.workersCompactedLater, workers);
  assert.equal(m.total.workersCompactedLater, 0); // no run here compacted
});

test('usage: days older than the 30-day record cleanup are named; missing record folders are said, not failed', async () => {
  const days = oldDays(new Date(2026, 10, 1), new Date(2026, 11, 1), NOW);
  assert.equal(days[0], '2026-11-01');
  assert.equal(days[days.length - 1], '2026-11-17'); // its start is more than 30 days before noon on 17 Dec
  const empty = tempDir('orch-usage-empty-');
  const r = await countUsage({ home: empty, since: WEEK.from, now: NOW });
  assert.deepEqual([r.runs.length, r.partial], [0, false]);
  assert.match(r.notes.join('\n'), /no records \(~\/\.claude\/projects is missing\)/);
  const page = usageSection({ m: usageMeasures([], WEEK), win: { from: new Date(2026, 10, 1), to: new Date(2026, 11, 1) }, now: NOW }).join('\n');
  assert.match(page, /No model calls in the chat records for this month\./);
  assert.match(page, /\*\*May be incomplete:\*\* 17 days \(2026-11-01 to 2026-11-17\)/);
  assert.match(usageSection({ m: null, win: WEEK, now: NOW }).join('\n'), /Not counted: the usage in the chat records could not be read/);
});

test('scorecard: the light weekly page carries the minimizer section, and a failed usage read is reported (exit 1)', async () => {
  const home = fixtureHome();
  const dir = tempDir('orch-usage-repo-');
  const { execFileSync } = await import('node:child_process');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { env });
  const { runCmd } = await import('../../ao/review/io.mjs');
  const io = { git: (args) => runCmd('git', args, { env }), gh: async () => ({ code: 1, stdout: '', stderr: 'offline' }) };
  const lines = [];
  const cap = { print: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`) };
  await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--light', '--week', '2026-W51'], io, now: NOW, home, ...cap });
  const text = lines.join('\n');
  assert.match(text, /## Minimizer: model calls, conversation size and model per job\n\n\*\*33% \(4 of 12\)\*\*/);
  assert.match(text, /Claude Code usage: \d+ files changed since 2026-12-14 read/);
  assert.doesNotMatch(text, /PLANTED/);
  const bad = [];
  const code = await scorecard({ argv: ['--dir', dir, '--repo', 'o/r', '--light', '--week', '2026-W51'], io, now: NOW, home, countUsageFn: async () => { throw new Error('disk gone'); }, print: (l) => bad.push(l), warn: () => {} });
  assert.equal(code, 1);
  assert.match(bad.join('\n'), /model usage: FAILED \(disk gone\)/);
  assert.match(bad.join('\n'), /## Minimizer[^\n]*\n\nNot counted: the usage in the chat records could not be read/);
});

test('usage: correctness work and the expected model are decided by the helper type alone; labels are never read', () => {
  assert.equal(isCorrectness('code-reviewer'), true);
  assert.equal(isCorrectness('auditor'), true);
  assert.equal(isCorrectness('verifier'), true);
  for (const t of ['writer', 'scout', 'web-fetch', 'Explore', 'bob-helper', 'general-purpose', 'fork']) assert.equal(isCorrectness(t), false, t);
  const at = new Date(2026, 11, 16, 10).getTime();
  const helper = (helperType, model) => ({ name: `${helperType}-${model}`, source: 'claude', kind: 'helper', helperType, correctness: isCorrectness(helperType), compactions: [], calls: [{ at, size: 1000, model, effort: 'high' }], unknownCalls: 0, started: true, first: at });
  // A bob-helper labelled "Fix review findings" (or "Build audit lens card") on the main model: fine, and not
  // correctness work. The same card on Sonnet is flagged as off the model its type expects.
  const fine = usageMeasures([helper('bob-helper', 'claude-opus-5-5')], WEEK);
  assert.deepEqual([fine.correctness.runs, fine.offMain.length, fine.offExpected], [0, 0, {}]);
  const cheap = usageMeasures([helper('bob-helper', 'claude-sonnet-5-5')], WEEK);
  assert.deepEqual([cheap.correctness.runs, cheap.offMain.length, cheap.offExpected], [0, 0, { 'bob-helper': 1 }]);
  // A writer on Sonnet and a scout on Haiku are where their types belong; a writer on the main model is flagged.
  const typed = usageMeasures([helper('writer', 'claude-sonnet-5-5'), helper('scout', 'claude-haiku-5-5'), helper('web-fetch', 'claude-haiku-5-5')], WEEK);
  assert.deepEqual(typed.offExpected, {});
  assert.deepEqual(usageMeasures([helper('writer', 'claude-opus-5-5')], WEEK).offExpected, { writer: 1 });
});
