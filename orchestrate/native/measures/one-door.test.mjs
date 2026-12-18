// One Door (objective O7): pastes between tabs, "what do I paste?" asks and commands typed, counted by touches.mjs and
// shown on the scorecard. Every record is a fixture in a temp folder; no real chat record is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { aiSaid, asksOwnerToRun, asksWhatToPaste, countTouches, fingerprints, fromDays, normalise, oneDoorLines, ONE_DOOR_HOW, PASTE_ASKS, pieces, RELAY_K, RELAY_W, RUN_ASKS, run as touches, SaidIndex, summary, typedCommand, weekly } from './touches.mjs';
import { trendLines } from './saved.mjs';

const DAY = 86_400_000;
const T0 = new Date(2026, 11, 14, 10).getTime(); // Monday 14 Dec 2026, 10:00 local
// About 330 characters of an AI's paste block: what a tab tells the owner to paste into another tab.
const BLOCK = [
  'Open the Terminal app and paste this block, then press Return:',
  'cd ~/Desktop/demo-app && git pull && npm install && npm run build',
  'This brings the project up to date, installs what it needs and checks that it still builds.',
  'When it prints "done", come back to this tab and say go so the next card can start without you.',
].join('\n');
const PROSE = 'The merge queue was quiet this morning; the scorecard shows three rows done and one waiting on a review that has not started yet because the reviewer tab was closed overnight by the update, so nothing moved until the owner opened a fresh tab after lunch and said go.';

// ---------- fingerprints ----------

test('one door: normalising ignores case, spacing, punctuation, markdown and line wraps', () => {
  assert.equal(normalise('**Open** the `Terminal`  app,\n  and   paste'), normalise('open the terminal app and paste'));
  assert.equal(normalise('⏺ cd ~/Desktop/x && git pull'), 'cddesktopxgitpull');
});

test('one door: a shared run of k + w − 1 letters and digits always gives both texts a common fingerprint', () => {
  const run = normalise(PROSE).slice(0, RELAY_K + RELAY_W - 1);
  const a = new Set(fingerprints(`zzqq${run}xxyy`).map(([h]) => h));
  const b = fingerprints(`aa bb cc dd ee ${run} ff gg`);
  assert.ok(b.some(([h]) => a.has(h)));
  assert.deepEqual(fingerprints('short'), []);
});

// ---------- the index of what the AI wrote ----------

const indexOf = (...said) => { const x = new SaidIndex(); for (const [session, at, text] of said) x.add({ session, at, ...pieces(text) }); return x; };

test('one door: a block another tab wrote in the 7 days before counts; its own tab, later text and older text do not', () => {
  const x = indexOf(['tab-a', T0 - DAY, `Here is the plan.\n\n${BLOCK}\n\nThat is all.`]);
  // Copied out of a terminal: wrapped differently, indented, markdown gone.
  const copied = BLOCK.replace(/ and /g, '\n  and ').replace(/"/g, '');
  assert.equal(x.relayed('tab-b', T0, pieces(copied)), true, 'another tab, the day before');
  assert.equal(x.relayed('tab-b', T0, pieces(`<pasted_content id="1">${BLOCK}</pasted_content id="1">`)), true, 'pasted as a block');
  assert.equal(x.relayed('tab-a', T0, pieces(copied)), false, 'its own tab');
  assert.equal(x.relayed('tab-b', T0 - 2 * DAY, pieces(copied)), false, 'before the AI wrote it');
  assert.equal(x.relayed('tab-b', T0 + 8 * DAY, pieces(copied)), false, 'more than 7 days later');
  assert.equal(x.relayed('tab-b', T0, pieces(PROSE)), false, 'unrelated text');
});

test('one door: a short shared phrase is not a paste; 3 whole lines from one other tab are, 2 are not', () => {
  const x = indexOf(['tab-a', T0 - DAY, `${PROSE}\nnpm run build:all\ngit push origin main\nnode scripts/check.mjs\nshellcheck scripts/x.sh`]);
  assert.equal(x.relayed('tab-b', T0, pieces(`so ${PROSE.slice(0, 90)} and then what?`)), false, 'about 70 letters and digits shared');
  assert.equal(x.relayed('tab-b', T0, pieces(`${PROSE.slice(0, 120)} hmm`)), false);
  assert.equal(x.relayed('tab-b', T0, pieces(PROSE)), true, 'the whole paragraph');
  assert.equal(x.relayed('tab-b', T0, pieces('npm run build:all\ngit push origin main\nnode scripts/check.mjs')), true, '3 lines');
  assert.equal(x.relayed('tab-b', T0, pieces('npm run build:all\ngit push origin main')), false, '2 lines');
  const y = indexOf(['tab-a', T0 - DAY, 'npm run build:all\ngit push origin main'], ['tab-c', T0 - DAY, 'node scripts/check.mjs']);
  assert.equal(y.relayed('tab-b', T0, pieces('npm run build:all\ngit push origin main\nnode scripts/check.mjs')), false, '3 lines, but from two tabs');
});

// ---------- "what do I paste?" ----------

test('one door: the "what do I paste?" phrases, one fixed list', () => {
  assert.ok(PASTE_ASKS.length >= 10 && PASTE_ASKS.every((p) => p === p.toLowerCase() && !/[^a-z ]/.test(p)), 'normalised phrases');
  for (const yes of ['ok what do I paste?', 'What should I run now', "where do i paste it", 'what am I supposed to type here', 'Which tab do I use?', 'what do I tell the other tab', 'can you let me know what to paste to start it?', "what's next... what do I copy", 'what do I paste into the other tab?', 'Done. So where do I paste this']) assert.equal(asksWhatToPaste(yes), true, yes);
  for (const no of ['what are you asking?', 'please paste the summary into the PR', 'run the tests', '<pasted_content id="1">what do I paste</pasted_content id="1">',
    "I'll paste what Terminal printed", 'paste what you have into the PR', 'you know what to run, go', 'let me know what to paste when you are ready', 'I asked what to paste. Done now.']) assert.equal(asksWhatToPaste(no), false, no);
});

test('one door: a paste is one unbroken run of matched text, not pieces added up', () => {
  // Two 70-letter pieces of one tab's text, joined by owner words: 140 letters matched in all, but no run of 120.
  const a = normalise(PROSE).slice(0, 70);
  const b = normalise(PROSE).slice(80, 150);
  const x = indexOf(['tab-a', T0 - DAY, PROSE]);
  assert.equal(x.relayed('tab-b', T0, pieces(`${a} zzzz qqqq my own words here and more of them ${b}`)), false);
  assert.equal(x.relayed('tab-b', T0, pieces(normalise(PROSE).slice(0, 170))), true, 'one run of 170');
});

// ---------- commands typed ----------

test('one door: commands typed are "!" lines and bare command lines, not sentences about commands', () => {
  for (const yes of ['<bash-input>git status</bash-input>', '!ls -la', 'git status', 'npm run build', 'open -e ~/Desktop/x/notes.md', "git commit -m 'fix the bug'", './scripts/selftest.sh', '$ cd ~/Desktop/demo-app', 'cat ~/notes.txt']) assert.equal(typedCommand(yes), true, yes);
  for (const no of ['git is weird today', 'open the blueprint', 'find the bug in /src', 'yes', 'what does git status say?', 'cd into it and look', 'go', '!', 'git status\nand also tell me why', '<pasted_content id="1">git status</pasted_content id="1">']) assert.equal(typedCommand(no), false, no);
});

// ---------- AI tabs asking the owner to run something ----------

test('one door: AI messages asking the owner to run something, one fixed list, once per message', () => {
  assert.ok(RUN_ASKS.length >= 4 && RUN_ASKS.every((r) => r instanceof RegExp));
  for (const yes of [
    'Paste this block into Terminal and press Return.',
    'Then paste the three lines below into the Terminal app.',
    'In a new Terminal window, run:',
    'Open Terminal and paste this.',
    'Run this in Terminal: brew update',
    'Type `! git status` in the Claude Code prompt to see the output here.',
    'Step 2:\n\n! npm run build\n\nthen tell me what it says.',
  ]) assert.equal(asksOwnerToRun(yes), true, yes);
  for (const no of [
    'I ran the tests in my own shell; all pass.',
    'The terminal output shows 3 failures, which I am fixing now.',
    'Paste is not needed: I merged it.',
    'Wow! That worked.',
    'I opened a new tab for the reviewer.',
    'The fix: skip a record when `!seen.has(id)` is false.',
    'It now checks `!existsSync(f)` before reading, so type errors are gone.',
    '```js\nif (!x) return;\n!seen.has(id) && seen.add(id);\n```',
    'Line 3 reads `! foo bar` in the fixture.',
  ]) assert.equal(asksOwnerToRun(no), false, no);
  // A "! <cmd>" counts on its own line with a known shell command, or inline beside "Claude Code prompt" or "type".
  for (const yes of ['Paste:\n```\n! ln -s ~/a ~/b\n```', '! gcloud auth application-default login', 'Please type `! cd ~/Desktop/app` and send it.']) assert.equal(asksOwnerToRun(yes), true, yes);
  assert.equal(asksOwnerToRun('Earlier I ran `! git status` myself.'), false, 'inline, but no "type" or prompt nearby');
});

test('one door: headless runs (entrypoint sdk) are not read as AI text', () => {
  const rec = (entrypoint) => ({ type: 'assistant', entrypoint, sessionId: 's', uuid: 'u', timestamp: iso(T0), cwd: '/work/demo-app', message: { content: [{ type: 'text', text: 'Open a new Terminal window and paste this.' }] } });
  assert.equal(aiSaid(rec('sdk-cli')), null);
  assert.equal(aiSaid(rec('cli')).runAsk, true);
});

// ---------- end to end, from the record folders ----------

const lines = (list) => `${list.map((o) => JSON.stringify(o)).join('\n')}\n`;
const iso = (ms) => new Date(ms).toISOString();
const owner = (session, ms, content, cwd = '/work/demo-app') => ({ type: 'user', isSidechain: false, origin: { kind: 'human' }, promptSource: 'typed', sessionId: session, uuid: `${session}-${ms}`, timestamp: iso(ms), cwd, message: { role: 'user', content } });
const ai = (session, ms, text, cwd = '/work/other-app') => ({ type: 'assistant', isSidechain: false, sessionId: session, uuid: `${session}-ai-${ms}`, timestamp: iso(ms), cwd, message: { role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } });

function fakeHome() {
  const home = tempDir('orch-one-door-');
  const a = join(home, '.claude', 'projects', '-work-other-app');
  const b = join(home, '.claude', 'projects', '-work-demo-app');
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  // Tab A, in another project, wrote the block 3 days before the window (inside the 7-day look-back).
  writeFileSync(join(a, 'tab-a.jsonl'), lines([owner('tab-a', T0 - 3 * DAY - 60_000, 'set it up', '/work/other-app'), ai('tab-a', T0 - 3 * DAY, `Do this:\n\n${BLOCK}`)]));
  writeFileSync(join(b, 'tab-b.jsonl'), lines([
    owner('tab-b', T0, `<pasted_content id="1">${BLOCK}</pasted_content id="1">`), // a paste between tabs (paste only)
    owner('tab-b', T0 + 60_000, 'ok, what do I paste next?'), // asked
    owner('tab-b', T0 + 120_000, '<bash-input>git pull</bash-input>'), // a command
    owner('tab-b', T0 + 180_000, 'npm run build'), // a command
    owner('tab-b', T0 + 240_000, 'looks good, go'),
    ai('tab-b', T0 + 245_000, 'One step for you: type `! git pull` in the Claude Code prompt.', '/work/demo-app'), // an ask to run something
    ai('tab-b', T0 + 250_000, PROSE, '/work/demo-app'),
    owner('tab-b', T0 + 300_000, PROSE), // its own tab's text: not a paste between tabs
  ]));
  // Codex: its AI wrote PROSE in a session; the owner pastes it into a Claude tab in demo-app.
  mkdirSync(join(home, '.codex', 'sessions', '2026', '12', '14'), { recursive: true });
  writeFileSync(join(home, '.codex', 'sessions', '2026', '12', '14', 'rollout-1.jsonl'), lines([
    { type: 'session_meta', payload: { id: 'cx1', cwd: '/work/other-app' } },
    { timestamp: iso(T0 + DAY), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Summary: ${PROSE}` }] } },
  ]));
  writeFileSync(join(b, 'tab-c.jsonl'), lines([owner('tab-c', T0 + DAY + 3_600_000, `see this: ${PROSE}`)]));
  writeFileSync(join(home, '.codex', 'history.jsonl'), lines([{ session_id: 'cx1', ts: Math.floor((T0 + DAY + 60_000) / 1000), text: '!git status' }]));
  return home;
}

test('one door: from the record folders, counted per project and week, with no text and no fingerprints kept', async () => {
  const home = fakeHome();
  const r = await countTouches({ home, since: new Date(2026, 11, 14) });
  const demo = summary(r.weeks['2026-W51']['/work/demo-app']);
  assert.deepEqual([demo.relays, demo.pasteAsks, demo.commands], [2, 1, 2], 'the block pasted from tab A and the Codex text pasted into tab C; one ask; two commands');
  const other = summary(r.weeks['2026-W51']['/work/other-app']);
  assert.deepEqual([other.relays, other.pasteAsks, other.commands], [0, 0, 1], 'the Codex "!" line');
  assert.equal(demo.runAsks, 1, 'tab B asked the owner to run git pull');
  assert.equal(other.runAsks, 0, 'tab A told the owner to open Terminal and paste, but before the window');
  assert.deepEqual(r.asked.map((a) => a.project), ['/work/demo-app']);
  assert.ok(r.turns.every((t) => !('match' in t)), 'fingerprints dropped after the check');
  const kept = JSON.stringify(r);
  for (const s of ['Terminal app', 'merge queue', 'what do I paste']) assert.equal(kept.includes(s), false, s);
  assert.ok(r.notes.some((n) => /AI text checked for pastes between tabs: 4 messages/.test(n)), r.notes.join(' | '));
});

test('one door: the command prints the three counts per project and week, and how each is counted', async () => {
  const home = fakeHome();
  const out = [];
  await touches({ argv: ['--weeks', '1'], home, now: new Date(2026, 11, 16, 12), print: (l) => out.push(l), warn: () => {} });
  const text = out.join('\n');
  assert.match(text, /pastes between tabs\s+"what do I paste\?"\s+commands typed in an AI tab\s+AI asked to run/);
  const row = out.find((l) => l.startsWith('2026-W51') && l.includes('demo-app'));
  assert.match(row, /\|\s+2\s+1\s+2\s+1$/);
  assert.ok(text.includes(ONE_DOOR_HOW.relays));
  assert.equal(text.includes('Terminal app'), false);
});

// ---------- saved days and the page ----------

test('one door: a day saved before these counts existed is named, never read as 0', () => {
  const c = fromDays({ '2026-12-01': { tabs: 1, messages: 2, outside: 0, pastes: 0, pasteOnly: 0 }, '2026-12-02': { tabs: 1, messages: 1, outside: 0, pastes: 0, pasteOnly: 0, relays: 1, pasteAsks: 0, commands: 2, runAsks: 3 } });
  assert.deepEqual([c.relays, c.commands, c.runAsks, c.doorMissing], [1, 2, 3, ['2026-12-01']]);
  const turns = [{ session: 'a', at: new Date(2026, 11, 14, 9), project: '/p', typed: true, pastes: 0, relay: true, asks: true, command: false }];
  assert.deepEqual(summary(weekly(turns)['2026-W51']['/p']).doorMissing, []);
});

test('one door: the scorecard section has a line per measure with how it is counted, per week, and names days not counted', () => {
  const week = (w, o) => ({ week: w, partial: false, unfinished: false, missing: 0, relays: 0, pasteAsks: 0, commands: 0, runAsks: 0, doorMissing: [], ...o });
  const page = oneDoorLines({
    weeks: [week('2026-W49', { relays: 3, commands: 1, runAsks: 4, doorMissing: ['2026-11-30'] }), week('2026-W50', { pasteAsks: 2 })],
    total: { relays: 3, pasteAsks: 2, commands: 1, runAsks: 4, doorMissing: ['2026-11-30'] },
    coverage: { missing: [] },
  }, 'month').join('\n');
  assert.match(page, /## One Door: nothing to relay \(objective O7\)/);
  assert.match(page, /\*\*3\*\* pastes between tabs, asked "what do I paste\?" \*\*2\*\* times, \*\*1\*\* command typed in an AI tab; AI tabs asked the owner to run something \*\*4\*\* times/);
  assert.match(page, /\| 2026-W49 \(1 day not counted\) \| 3 \| 0 \| 1 \| 4 \|/);
  assert.match(page, /Not counted on 1 day:\*\* 2026-11-30 \(1 saved before these counts existed\)/);
  for (const k of ['relays', 'pasteAsks', 'commands', 'runAsks']) assert.ok(page.includes(`How it is counted: ${ONE_DOOR_HOW[k]}.`), k);
  assert.match(page, /Commands typed or pasted into a Terminal window leave no record that can be read here, so they are NOT counted/);
  assert.equal(page.includes('Commands Bob asked the owner to paste count too'), false);
  assert.match(oneDoorLines(null).join('\n'), /Not counted: the chat records could not be read/);
});

test('one door: the trend compares the four counts page against page, only when both pages counted every day', () => {
  const prev = { measures: { oneDoor: { relays: 4, pasteAsks: 1, commands: 6, runAsks: 5, daysNotCounted: 0 } } };
  assert.deepEqual(trendLines(prev, { oneDoor: { relays: 1, pasteAsks: 1, commands: 2, runAsks: 2, daysNotCounted: 0 } }), ['Pastes between tabs: 4 → 1 (down 3).', 'Asked "what do I paste?": 1 → 1 (no change).', 'Commands typed in an AI tab: 6 → 2 (down 4).', 'Times an AI tab asked the owner to run something: 5 → 2 (down 3).']);
  assert.deepEqual(trendLines(prev, { oneDoor: null }), []);
  // Days not counted on either page: no change is claimed, the line says why.
  const gappy = { measures: { oneDoor: { relays: 0, pasteAsks: 0, commands: 0, runAsks: 0, daysNotCounted: 3 } } };
  const lines = trendLines(gappy, { oneDoor: { relays: 4, pasteAsks: 0, commands: 0, runAsks: 1, daysNotCounted: 0 } });
  assert.deepEqual(lines, ['One Door counts (pastes between tabs, "what do I paste?", commands typed, asks to run): not comparable: 3 days not counted (the earlier page 3, this page 0).']);
  assert.equal(lines.some((l) => /0 → 4|up 4/.test(l)), false);
  assert.match(trendLines(prev, { oneDoor: { relays: 1, pasteAsks: 0, commands: 0, runAsks: 0, daysNotCounted: 1 } })[0], /not comparable: 1 day not counted \(the earlier page 0, this page 1\)/);
});
