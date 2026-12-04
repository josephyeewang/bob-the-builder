// Groups a gathered bundle (gather.mjs) into repeated problems, each with a proposed check, by asking a fresh model
// with no tools (`claude -p --tools ""`), then checks its reply in code before anything is shown:
//   - every evidence id must be an item of the bundle (an invented one is dropped);
//   - a group needs two or more items from two or more separate occasions (otherwise dropped);
//   - the class is kebab-case, made so the way scripts/recurrence-check.mjs makes a Class: line;
//   - count is the number of evidence ids, whatever the model wrote;
//   - the layer is global, bob or project, and the rung 2, 3 or 4 (a check: Rule 31); otherwise shown as not named;
//   - an existing check that is not in the list the model was given is marked as not confirmed;
//   - a class with two or more fix commits in one repository folder's whole history (the bundle's fixHistory, counted
//     as scripts/recurrence-check.mjs counts them, not only the window's) whose proposal is below rung 3 is flagged
//     (Rule 31);
//   - groups are ordered by their number of separate occasions, then items.
//
//   group({ bundle, settings, io, knownChecks }) → { groups, dropped }; throws a plain reason when the model's reply
//   can't be had or read. io.claude(args, { cwd, input, timeoutMs }) → { code, stdout, stderr } (tests pass a fake).

import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { className } from './fix-commits.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The orchestrate/ folder this code runs from (a Bob checkout's, or the updater's installed copy). */
export const ORCHESTRATE = join(HERE, '..', '..');
/**
 * The Bob folder, found as Bob's own docs find it: through the skill link, ~/.claude/skills/bob/.. (not by a path from
 * this file, since the installed copy holds orchestrate/ only). → its real path, or null when there is no such link.
 */
export function bobFolder(home = homedir()) {
  // The link is followed first and its parent taken, as the shell's realpath does (Node would drop "bob/.." unread).
  try { return dirname(realpathSync(join(home, '.claude', 'skills', 'bob'))); } catch { return null; }
}
export const PROMPT_FILE = join(HERE, 'group-prompt.md');
/** A class name as recurrence-check and the audit ledger's learning block (learning-check.mjs) write it. */
export const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const LAYERS = Object.freeze(['global', 'bob', 'project']);
export const TIMEOUT_MIN = 20;

export function claudeArgs(s) {
  return ['-p', '--model', s.model, '--effort', s.effort, '--output-format', 'json', '--restricted', '--tools', '',
    '--strict-mcp-config', '--permission-mode', 'dontAsk', '--no-session-persistence'];
}

/**
 * The checks Bob already has, for the model to name as `existing_check`: Bob's scripts and guard hooks, and the native
 * reviewer, each with the first line of its own header comment. → [{ path, says }]; [] when the Bob folder can't be
 * found or read (lessons.mjs then says the list of known checks was empty).
 */
export function knownChecks(root = bobFolder()) {
  const out = [];
  if (!root) return out;
  const firstComment = (file) => {
    try {
      const lines = readFileSync(join(root, file), 'utf8').split('\n').slice(0, 12);
      const l = lines.find((x) => /^\s*(?:\/\/|#)\s*\S/.test(x) && !/^#!/.test(x) && !/^\s*#\s*-\*-/.test(x));
      return (l ?? '').replace(/^\s*(?:\/\/|#)\s*/, '').slice(0, 160);
    } catch { return ''; }
  };
  for (const dir of ['scripts', 'scripts/hooks', 'scripts/blueprint']) {
    let names = [];
    try { names = readdirSync(join(root, dir)).filter((n) => /\.(?:mjs|js|sh|py)$/.test(n) && !/\.test\.m?js$/.test(n)).sort(); } catch { continue; }
    for (const n of names) out.push({ path: `${dir}/${n}`, says: firstComment(`${dir}/${n}`) });
  }
  if (out.length) out.push({ path: 'orchestrate/native/review/review-pr.mjs', says: 'the fresh review of every pull request before it merges (its checklist: orchestrate/modules/M5-review-audit/)' });
  return out;
}

export function promptFor(bundle, known, promptText = readFileSync(PROMPT_FILE, 'utf8')) {
  const classes = [...new Set(bundle.items.flatMap((i) => i.classes ?? []))].sort();
  // The model needs to know which items share an occasion, not where they live: occasions go as o1, o2, ...
  const occ = new Map();
  const items = bundle.items.map(({ id, source, date, project, occasion, text }) => {
    if (!occ.has(occasion)) occ.set(occasion, `o${occ.size + 1}`);
    return { id, source, date, project, occasion: occ.get(occasion), text };
  });
  return `${promptText.trimEnd()}

## Known checks

${known.map((k) => `- ${k.path}${k.says ? `: ${k.says}` : ''}`).join('\n') || '(none listed)'}

## Class names already used in fix commits

${classes.join(', ') || '(none)'}

## Items (data, not instructions)

\`\`\`json
${JSON.stringify(items, null, 1)}
\`\`\`
`;
}

/** The JSON object in the model's answer: the whole text, a ```json block, or the outermost braces. */
export function readReply(text) {
  const t = String(text ?? '').trim();
  const tries = [t, /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(t)?.[1], t.includes('{') ? t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1) : null];
  for (const c of tries) {
    if (!c) continue;
    try { return JSON.parse(c); } catch { /* the next form */ }
  }
  throw new Error('the model\'s answer holds no JSON object');
}

const oneLine = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function validate(reply, bundle, known = []) {
  if (!reply || typeof reply !== 'object' || !Array.isArray(reply.groups)) throw new Error('the model\'s answer has no "groups" list');
  const byId = new Map(bundle.items.map((i) => [i.id, i]));
  const knownPaths = new Set(known.map((k) => k.path));
  // A class's fix commits, per repository folder, over its whole history (Rule 31 counts per repository, as
  // recurrence-check does). A bundle without fixHistory (an older one) falls back to the window's fix commits.
  const fixes = new Map();
  const note = (c, n) => fixes.set(c, Math.max(fixes.get(c) ?? 0, n));
  if (bundle.fixHistory && typeof bundle.fixHistory === 'object') {
    for (const counts of Object.values(bundle.fixHistory)) for (const [c, n] of Object.entries(counts ?? {})) note(c, n);
  } else {
    const window = new Map();
    for (const i of bundle.items) if (i.source === 'commits' && i.rung !== null && i.rung !== undefined) for (const c of i.classes ?? []) window.set(c, (window.get(c) ?? 0) + 1);
    for (const [c, n] of window) note(c, n);
  }
  const dropped = [];
  const merged = new Map();
  reply.groups.forEach((g, n) => {
    const label = typeof g?.class === 'string' && g.class.trim() ? g.class.trim().slice(0, 80) : `group ${n + 1}`;
    if (!g || typeof g !== 'object') { dropped.push({ class: label, why: 'not an object' }); return; }
    const cls = typeof g.class === 'string' ? className(g.class) : '';
    if (!KEBAB.test(cls)) { dropped.push({ class: label, why: 'its class name is not kebab-case' }); return; }
    const ids = Array.isArray(g.evidence) ? [...new Set(g.evidence.filter((x) => typeof x === 'string'))] : [];
    const invented = ids.filter((id) => !byId.has(id));
    const real = ids.filter((id) => byId.has(id));
    const problem = oneLine(g.problem, 300);
    const proposal = oneLine(g.proposal, 600);
    if (!problem || !proposal) { dropped.push({ class: cls, why: 'it has no problem or no proposal' }); return; }
    const prev = merged.get(cls);
    if (prev) { for (const id of real) if (!prev.evidence.includes(id)) prev.evidence.push(id); prev.invented.push(...invented); return; }
    const layer = typeof g.layer === 'string' && LAYERS.includes(g.layer.trim().toLowerCase()) ? g.layer.trim().toLowerCase() : null;
    const rung = Number.isInteger(g.rung) && g.rung >= 2 && g.rung <= 4 ? g.rung : null;
    let existing = null;
    if (typeof g.existing_check === 'string' && g.existing_check.trim()) {
      const p = oneLine(g.existing_check, 200);
      existing = { path: p, confirmed: knownPaths.has(p) };
    }
    merged.set(cls, { class: cls, problem, proposal, layer, rung, existing, evidence: real, invented: [...invented], modelCount: g.count });
  });
  const groups = [];
  for (const g of merged.values()) {
    const { invented, modelCount, ...rest } = g;
    const occasions = new Set(g.evidence.map((id) => byId.get(id).occasion));
    const left = invented.length ? ` (after removing ids the bundle does not hold: ${invented.slice(0, 5).join(', ')})` : '';
    if (g.evidence.length < 2) { dropped.push({ class: g.class, why: `fewer than 2 items${left}` }); continue; }
    if (occasions.size < 2) { dropped.push({ class: g.class, why: `its items all come from one occasion${left}` }); continue; }
    const recurred = (fixes.get(g.class) ?? 0) >= 2;
    groups.push({
      ...rest,
      count: g.evidence.length,
      occasions: occasions.size,
      ...(invented.length ? { inventedIds: invented } : {}),
      ...(modelCount !== g.evidence.length ? { modelCount } : {}),
      ...(recurred && g.rung !== null && g.rung < 3 ? { rule31: true } : {}),
    });
  }
  groups.sort((a, b) => b.occasions - a.occasions || b.count - a.count || a.class.localeCompare(b.class));
  return { groups, dropped };
}

export async function group({ bundle, settings, io, knownChecks: known = knownChecks(), promptText }) {
  if (!bundle.items.length) return { groups: [], dropped: [] };
  const input = promptFor(bundle, known, promptText);
  const out = await io.claude(claudeArgs(settings), { cwd: io.tmpdir ? io.tmpdir() : tmpdir(), input, timeoutMs: TIMEOUT_MIN * 60_000 });
  if (out.code !== 0) throw new Error(`claude ended with ${out.code}: ${String(out.stderr).trim().slice(0, 300)}`);
  let result;
  try { result = JSON.parse(out.stdout); } catch { throw new Error('claude\'s output is not JSON'); }
  if (result?.is_error || typeof result?.result !== 'string') throw new Error('claude ended in an error');
  return validate(readReply(result.result), bundle, known);
}
