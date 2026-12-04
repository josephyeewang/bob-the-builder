// The reviewer's fixed checklist covers every Quality leg the parked Merge Gate (M6) was to enforce (design §8 I1-I7,
// §15.5 G9, G11, G12), and both the M5 review prompt and the stamp reviewer's prompt state it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKLIST_LINES, checklistText, reviewerPrompt } from '../../modules/M5-review-audit/reviewer-prompt.mjs';
import { VERDICT_CHECKLIST } from '../../shared/record.mjs';
import { stampReviewPrompt, tier1Line } from '../../ao/review/prompt.mjs';
import { DEFAULT_ASK_TYPES } from '../../ao/review/config.mjs';

const HEAD = 'a'.repeat(40);
const PKG = { ok: true, head: HEAD, base: 'b'.repeat(40), files: [{ status: 'M', path: 'app.js' }], diffFile: '/x/diff', diffBytes: 10 };

const LEGS = [
  ['correct', /test that fails without the fix/],
  ['holds_up', /page or route the change adds or touches still loads: no server error/],
  ['well_built', /no new dead code/],
  ['well_built', /no new duplicate code/],
  ['works_for_user', /locked design, if the project has one/],
  ['works_for_user', /accessibility basics/],
  ['works_for_user', /speed budget \(about 1 second by default\)/],
];

test('every leg is a line of the fixed checklist, under the right key', () => {
  assert.deepEqual(Object.keys(CHECKLIST_LINES), [...VERDICT_CHECKLIST]);
  for (const [key, leg] of LEGS) assert.ok(CHECKLIST_LINES[key].some((l) => leg.test(l)), `${key} covers ${leg}`);
});

test('both reviewer prompts state the checklist; the auditor counts Material and is not given it', () => {
  const text = checklistText();
  for (const [, leg] of LEGS) assert.match(text, leg);
  assert.ok(reviewerPrompt({ role: 'reviewer', card: 'C-1', head: HEAD, sessionId: 'S-1', outbox: '/o', pkg: PKG }).includes(text));
  assert.ok(stampReviewPrompt({ role: 'reviewer', repo: 'a/b', pr: 1, head: HEAD, title: 't', pkg: PKG, askTypes: DEFAULT_ASK_TYPES }).includes(text));
  assert.ok(!stampReviewPrompt({ role: 'auditor', repo: 'a/b', pr: 1, head: HEAD, title: 't', pkg: PKG, askTypes: DEFAULT_ASK_TYPES }).includes(text));
});

test('Minor 1: the reviewer (not the auditor) is told a change to numbers people act on without the tier-1 label is Material', () => {
  const reviewer = stampReviewPrompt({ role: 'reviewer', repo: 'a/b', pr: 1, head: HEAD, title: 't', pkg: PKG, askTypes: DEFAULT_ASK_TYPES });
  assert.ok(reviewer.includes(tier1Line('tier-1')));
  assert.match(tier1Line('tier-1'), /displayed number, a score, money or a data pipeline.*Material finding.*"needs the Tier-1 audit; add the tier-1 label"/);
  assert.ok(stampReviewPrompt({ role: 'reviewer', repo: 'a/b', pr: 1, head: HEAD, title: 't', pkg: PKG, askTypes: DEFAULT_ASK_TYPES, tier1Labels: ['numbers'] }).includes('add the numbers label'));
  assert.ok(!stampReviewPrompt({ role: 'auditor', repo: 'a/b', pr: 1, head: HEAD, title: 't', pkg: PKG, askTypes: DEFAULT_ASK_TYPES }).includes('Tier-1 audit; add'));
});

test('#712 Minor 2: the reviewer is not told the checks prove the tests ran, only that the checks shown passed', () => {
  const p = stampReviewPrompt({ role: 'reviewer', repo: 'a/b', pr: 1, head: HEAD, title: 't', pkg: PKG, askTypes: DEFAULT_ASK_TYPES });
  assert.ok(!/checks already passed/.test(p));
  assert.match(p, /Every check GitHub shows on this exact commit passed, and that is all you know of them: a workflow can be filtered out, skipped or never started, and a check need not run the tests/);
});
