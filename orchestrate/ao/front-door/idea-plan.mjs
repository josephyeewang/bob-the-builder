// idea-plan.mjs — the /idea plan: its wording for the planner, its check, its plain read-back, and each card as the
// request that starts it in Orchestrator.inc (AO).
//
// The plan is the Lead's plan file (M3 lead-wording.mjs PLAN_FORMAT, the shape #682's one-shot Lead hands in as
// plan-<idea id>.json), checked by the Lead's own checkPlan and briefed by M3 task-brief.mjs, with three additions a
// card needs to start in AO: a title, and the AI that builds it (harness, model, effort). A card may also name an
// existing roadmap row. The planner is the owner's own Claude Code tab, so it asks the owner instead of filing a card
// that waits: `wait` is refused here.
//
// Permission is never in the plan. It comes from the product's .bob/ao.json per AI, is always sent, and is only
// `auto` or `accept-edits` (config.mjs). AO's API takes it as `approvalMode` (controllers/dto.go:725-726, enum
// default | accept-edits | auto | bypass-permissions; domain/agentconfig.go:16-19, 76-84); left out, AO picks the
// project's or its own default, which for Codex is every safety check off (ADOPTION-PLAN §2.2).

import { createHash } from 'node:crypto';
import { LEAD_WORDING, checkPlan } from '../../modules/M3-lead/lead-wording.mjs';
import { briefText } from '../../modules/M3-lead/task-brief.mjs';
import { READBACK_OPTIONS } from '../../modules/M1-front-door/sort.mjs';
import { makeMasker } from '../../modules/M12-sensors/mask.mjs';
import { SAFE_PERMISSIONS } from './config.mjs';

export const IDEA_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ISO_DAY_IN = /\d{4}-\d{2}-\d{2}/; // a row id carrying one would read as a date the Blueprint owns (fact-twice-check)
export const ROW_REF = /^R-[A-Za-z0-9._-]{1,120}$/;
export const planName = (idea) => `plan-${idea}.json`; // #682 setup/lead.mjs oneShotPlanName
export const planCode = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 12);
export const rowIdOf = (idea, card) => card.row ?? `R-${card.module}-${idea}-${card.id}`;
/** AO replays a start with the same id; a card re-run after its worker ended (go.mjs startReady) is start number `restart` + 1. */
export const clientRequestId = (idea, cardId, restart = 0) => `bob-${idea}-${cardId}${restart ? `-r${restart}` : ''}`;
/** One path part of a git branch name: letters, digits, dots, dashes and underscores; no leading dot or dash, no "..", no ".lock" end. */
const refPart = (s) => String(s ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[.-]+|[.-]+$/g, '').replace(/\.lock$/i, '-lock').slice(0, 64).replace(/[.-]+$/g, '') || 'x';
/**
 * The card's branch, idea/<idea>/<card id> (L1379). Without one AO names the branch from the prompt's first words
 * (ao/you-are-a/...; session_manager/task_naming.go 28, manager.go 1551-1555), so every card's branch looked the same.
 * Both ids are already git-safe by their checks (IDEA_ID; M3 lead-wording ID); refPart keeps it so whatever comes in.
 */
export const cardBranch = (idea, cardId) => `idea/${refPart(idea)}/${refPart(cardId)}`; // AO replays a repeat with the same body (session_manager/manager.go:1130-1141, 1919-1927)

const EXAMPLE = Object.freeze({
  idea: 'csv-export',
  said: 'The owner\'s idea, in their words.',
  milestone: null,
  cards: [
    { id: 'C-1', title: 'Export button on the report page', wave: 1, tier: 2, module: 'M1', depends_on: [],
      ai: { harness: 'claude-code', model: 'opus', effort: 'high' },
      brief: { goal: 'Add an Export button to the report page.', done_when: 'Clicking Export downloads report.csv with every row of the table.', files: ['src/report.js'], not_in_scope: 'The report page layout.' } },
    { id: 'C-2', title: 'Export file matches the table', wave: 2, tier: 1, module: 'M1', depends_on: ['C-1'],
      ai: { harness: 'codex', model: 'gpt-5.6', effort: 'high' },
      brief: { goal: '…', done_when: '…', files: ['src/export.js'], not_in_scope: '…' } },
  ],
});
export const PLAN_EXAMPLE = EXAMPLE;

const leadLine = (head) => {
  const l = LEAD_WORDING.find((x) => x.startsWith(`${head}. `));
  if (!l) throw new Error(`M3 LEAD_WORDING has no "${head}." line`);
  return l;
};

/** What the planner (the owner's own tab) follows to write a plan. The Lead's own lines, then this layer's. */
export const PLANNER_WORDING = Object.freeze([
  'You are planning one idea for the owner. You turn it into small cards that workers build in Orchestrator.inc; you never build, merge or start anything until the owner says Go.',
  leadLine('Plan'),
  leadLine('Brief'),
  leadLine('Waves'),
  'Unclear points. Ask the owner now, in this tab, before you write the plan. No card waits on anyone: never write a "wait".',
  `Plan file. Write the plan as one JSON file named ${planName('<idea id>')} in exactly this shape: ${JSON.stringify(EXAMPLE)}. `
    + 'idea is lowercase letters, digits and dashes (at most 40), and never holds a date. said is the owner\'s words, copied. milestone is a Blueprint milestone id or null. '
    + 'A card id is letters, digits and dashes (at most 64); title is at most 80 characters on one line. tier is 1 for number work someone acts on (money, scores, data, migrations) and 2 otherwise; there is no default. '
    + 'module is the Blueprint module the card belongs to (one of the ids in docs/blueprint/blueprint.yaml modules). depends_on lists the ids of cards in earlier waves. '
    + 'Each file is one plain path from the product\'s top folder, in plain ASCII: no "..", no folder, no pattern. '
    + 'row is optional: the id of an existing roadmap row this card finishes; leave it out and a new row is made.',
  'AI. Every card names its AI: harness (claude-code, codex or gemini, one the product\'s .bob/ao.json allows), model and effort. Use the best model and high effort for building, number work and anything that can be wrong in a way that matters; a cheaper model only for wording or mechanical edits. Never write a permission: it comes from .bob/ao.json.',
  'Before you read the plan back, run the check (`idea.mjs check <plan file>`) and fix everything it lists.',
]);

const text = (v) => typeof v === 'string' && v.trim().length > 0;
const oneLine = (v) => !/[\r\n\u2028\u2029]/.test(v);

/**
 * Problems with an idea plan, in plain sentences. [] when it can be read back and started.
 * `permission` is the product's per-AI permission (config.mjs); `modules` the Blueprint's module ids (null: no Blueprint).
 */
export function checkIdeaPlan(plan, { permission, modules = null }) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return ['the plan is not one JSON object'];
  const out = [];
  if (!IDEA_ID.test(String(plan.idea ?? '')) || ISO_DAY_IN.test(plan.idea)) out.push('"idea" must be lowercase letters, digits and dashes (at most 40), with no date in it');
  if (!text(plan.said)) out.push('"said" must hold the owner\'s words');
  if (plan.milestone != null && !text(plan.milestone)) out.push('"milestone" must be a milestone id or null');
  out.push(...checkPlan(plan));
  const byBranch = new Map();
  for (const c of Array.isArray(plan.cards) ? plan.cards : []) {
    if (!c || typeof c !== 'object') continue;
    const key = cardBranch(plan.idea, c.id).toLowerCase(); // a Mac's disk ignores capitals, so C-1 and c-1 would share a branch
    if (byBranch.has(key) && byBranch.get(key) !== String(c.id)) out.push(`cards ${byBranch.get(key)} and ${String(c.id).slice(0, 64)} would get the same branch (${key}); give one a different id`);
    else byBranch.set(key, String(c.id));
  }
  for (const c of Array.isArray(plan.cards) ? plan.cards : []) {
    if (!c || typeof c !== 'object') continue;
    const id = String(c.id).slice(0, 64);
    if (!text(c.title) || c.title.length > 80 || !oneLine(c.title)) out.push(`card ${id}: the title must be one line of at most 80 characters`);
    if (c.brief?.wait !== undefined) out.push(`card ${id}: no card waits on anyone here; ask the owner now instead`);
    if ('permission' in c || 'approvalMode' in c || 'permission' in (c.ai ?? {})) out.push(`card ${id}: a card never names a permission; it comes from .bob/ao.json`);
    const ai = c.ai;
    if (!ai || typeof ai !== 'object') out.push(`card ${id}: it needs "ai": { harness, model, effort }`);
    else {
      if (!text(ai.harness)) out.push(`card ${id}: the ai needs a harness`);
      else if (!SAFE_PERMISSIONS.includes(permission?.[ai.harness])) out.push(`card ${id}: ${ai.harness} has no safe permission in .bob/ao.json, so it can't be started (allowed: ${Object.keys(permission ?? {}).join(', ') || 'none'})`);
      if (!text(ai.model) || ai.model.length > 256 || /\s/.test(ai.model)) out.push(`card ${id}: the ai needs a model (one word, at most 256 characters)`);
      if (!text(ai.effort) || ai.effort.length > 32 || /\s/.test(ai.effort)) out.push(`card ${id}: the ai needs an effort (one word, at most 32 characters)`);
    }
    if (c.row !== undefined && (!ROW_REF.test(String(c.row)) || ISO_DAY_IN.test(c.row))) out.push(`card ${id}: "row" must be an existing row id like R-M1-3`);
    if (modules && !modules.includes(String(c.module))) out.push(`card ${id}: module "${String(c.module).slice(0, 64)}" isn't a module in docs/blueprint/blueprint.yaml (${modules.join(', ') || 'none listed'})`);
  }
  return out;
}

/** Parses a plan file's text: plain JSON, or one JSON object inside a ```json fence. → { ok, plan } | { ok: false, reason } */
export function parsePlan(src) {
  const s = String(src ?? '');
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/.exec(s);
  try { return { ok: true, plan: JSON.parse(fenced ? fenced[1] : s) }; } catch (e) { return { ok: false, reason: `the plan is not readable JSON (${String(e?.message ?? e).slice(0, 120)})` }; }
}

const { maskSecrets } = makeMasker({ env: {} });
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/**
 * The read-back the owner answers with Go, Change or Not now (M1 sort.mjs READBACK_OPTIONS). Plain words, one block
 * per card. `code` is the plan's code; Go starts exactly the plan with that code. `rows` says, per card, whether its
 * row is new or existing (null when there is no Blueprint).
 */
export function readBackPlan(plan, { code, permission, rowExists = null }) {
  const waves = new Set(plan.cards.map((c) => c.wave)).size;
  const L = [`The plan for: ${clip(plan.said, 160)}`, `${plan.cards.length} card${plan.cards.length === 1 ? '' : 's'} in ${waves} wave${waves === 1 ? '' : 's'}. Plan code ${code}.`, ''];
  plan.cards.forEach((c, i) => {
    const row = rowIdOf(plan.idea, c);
    L.push(`${i + 1}. ${clip(c.title, 80)} (card ${c.id}, wave ${c.wave}, Tier ${c.tier})`);
    L.push(`   What: ${clip(c.brief.goal, 240)}`);
    L.push(`   Done when: ${clip(c.brief.done_when, 240)}`);
    L.push(`   Files: ${c.brief.files.join(', ')}`);
    L.push(`   Built by: ${c.ai.harness}, model ${c.ai.model}, effort ${c.ai.effort}, permission ${permission[c.ai.harness]}`);
    L.push(`   Roadmap: ${rowExists === null ? 'no Blueprint in this product, so no row' : rowExists(row) ? `existing row ${row}` : `new row ${row}`}`);
    L.push(`   Starts: ${c.depends_on?.length ? `after ${c.depends_on.join(' and ')} merge${c.depends_on.length === 1 ? 's' : ''}` : 'on Go'}`);
    if (c.tier === 1) L.push('   Number work (Tier 1): its review repeats until 0 Material before it can merge.');
  });
  L.push('', `${READBACK_OPTIONS.join(', ')}?`);
  return maskSecrets(L.join('\n')).text;
}

export const WORKER_HEAD = (repo) => [
  `You are a worker on ${repo}. Build only the card below, prove it with the product's own checks and tests, then open one pull request against the default branch and stop.`,
  'Never merge a pull request (the one merge you make is bringing the default branch into your own branch), never force-push, never push to the default branch, never edit .github/workflows, and never use a Merge button: the owner\'s review stamp and merge gate do that.',
  'Your standing worker rules are in the attached rules file. Read it first and follow it.',
];

/**
 * The first step of a card that builds on merged cards (`after`: [{ id, sha }], their merge commits). AO v0.15.8 can't
 * be given a base commit, and it cuts a worker's branch from its own copy of the default branch, which it refetches
 * without waiting while its last fetch is under 10 min old (session_manager/manager.go:2386-2500,
 * defaultBranchFreshWindow); its baseBranch names only a branch, and then the worker opens its pull request against that
 * branch (session_manager/prompt.go:62-71). 1 Dec runs 3, 4 and 5: every wave-2 branch started from a main without the
 * card it depended on. So the worker brings its branch up to date itself and checks each merge commit is in it.
 */
export const AFTER_MERGES = (base, after) => `This card builds on cards that have merged: ${after.map((a) => `${a.id} (merge commit ${a.sha})`).join(', ')}. `
  + `Your branch may have been started from an older copy of ${base}, so before anything else run \`git fetch origin ${base}\` and \`git merge origin/${base}\` (a merge, never a rebase, so nothing you pushed is rewritten), `
  + `then check that \`git merge-base --is-ancestor <merge commit> HEAD\` succeeds for each merge commit named here. If one is not in your branch, stop and say so in your report; don't build on the older copy.`;

/**
 * The POST /api/v1/sessions body that starts one card (SpawnSessionRequest, controllers/dto.go:698-764).
 * Throws when the AI has no safe permission, so a card is never started without one.
 */
export function spawnRequest({ idea, card, config, rulesText, restart = 0, after = [] }) {
  const approvalMode = config.permission?.[card.ai?.harness];
  if (!SAFE_PERMISSIONS.includes(approvalMode)) throw new Error(`card ${card.id}: ${card.ai?.harness} has no safe permission, so it is not started`);
  if (!config.aoProjectId) throw new Error('no aoProjectId in .bob/ao.json');
  const row = rowIdOf(idea, card);
  const prompt = [...WORKER_HEAD(config.repo), '',
    ...(after.length ? [AFTER_MERGES(config.base ?? 'main', after), ''] : []),
    briefText(card.id, card.brief).trimEnd(), '',
    `Put this line in the pull request's description: Card: ${idea}/${card.id} (roadmap row ${row}).`].join('\n');
  if (Buffer.byteLength(prompt) > 100 * 1024) throw new Error(`card ${card.id}: its brief is longer than AO takes (100 KiB)`); // sessions.go:50, 383
  return {
    clientRequestId: clientRequestId(idea, card.id, restart),
    projectId: config.aoProjectId,
    branch: cardBranch(idea, card.id),
    kind: 'worker',
    harness: card.ai.harness,
    model: card.ai.model,
    effort: card.ai.effort,
    approvalMode,
    prompt,
    displayName: clip(`${card.id} ${card.title}`, 100),
    displayNameExplicit: true,
    terminateOnPrMerge: true,
    attachments: [{ mimeType: 'text/plain', data: Buffer.from(String(rulesText), 'utf8').toString('base64') }],
    async: true,
  };
}
