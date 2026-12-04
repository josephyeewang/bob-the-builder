// Whether GitHub Actions must have run on a pull request's head before its green checks count. GitHub starts no
// workflow for a commit message carrying a CI skip marker (pr.mjs skipMarker), for a push made with a workflow's
// GITHUB_TOKEN, or for a fork's pull request still waiting for a maintainer's approval; a check that is not Actions (a
// deploy preview, say) can then be all that shows, and look all green. So when a workflow file at the head surely runs
// for this pull request, a GitHub Actions check of that workflow must be among its checks. The head's files are the
// ones read: GitHub runs the merge commit's workflow files for a pull request and the pushed commit's for a push, so a
// pull request that deletes or narrows a workflow is judged by what it leaves.
//
//   triggersOf(text)  → { pull_request?, push? } with each event's filters | null when the `on:` can't be read
//   workflowName(text, file) → the name GitHub shows for the workflow's runs (its `name:`, else its path)
//   surelyRuns(on, { base, branch, sameRepo }) → why | null   a sentence naming the event that surely runs it
//   actionsExpected(io, repo, { head, base, branch, sameRepo }) → { expected, why, names }; throws when unread
//   actionsMissing(checks, expected) → whether none of the expected workflows ran on the head
//
// "Surely" is deliberately narrow, so a workflow that may rightly not run never blocks a merge: one triggered only by a
// push to the default branch (the after-merge template), one filtered by paths (it may not apply to this change), by a
// branch pattern this pull request does not plainly match, or by a list of pull request types without both opened and
// synchronize, or one whose `on:` is written in a way this reading does not follow, is not required. pull_request_target
// is not counted either. Nor is a workflow GitHub lists as not active (disabled), nor any workflow when Actions is off
// for the repository, or when either of those can't be read. A branch filter with a `!` exclusion is not plainly
// matched, so it is not required either.

import { json } from '../../ao/gate/github.mjs';

const short = (sha) => String(sha).slice(0, 7);

const noComment = (s) => String(s).replace(/\s+#.*$/, '').trim();
const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');
const indentOf = (l) => l.length - l.trimStart().length;
const blank = (l) => !l.trim() || /^\s*#/.test(l);

/** A YAML flow list `[a, 'b']` or one scalar → [names] | null when it is anything else (a flow mapping, say). */
function flowList(text) {
  const t = noComment(text);
  if (!t) return [];
  if (t.startsWith('{')) return null;
  if (t.startsWith('[')) {
    if (!t.endsWith(']')) return null;
    return t.slice(1, -1).split(',').map((x) => unquote(x.trim())).filter(Boolean);
  }
  return [unquote(t)];
}

/** The lines under a key at `indent`: those after it that are blank or more indented. */
function blockAfter(lines, i, indent) {
  const out = [];
  for (let j = i + 1; j < lines.length; j += 1) {
    if (!blank(lines[j]) && indentOf(lines[j]) <= indent) break;
    out.push(lines[j]);
  }
  return out;
}

/** A block of `key: value` / `key:` + `- item` lines → { key: [values] } | null when it can't be read. */
function filtersOf(lines) {
  const out = {};
  const real = lines.filter((l) => !blank(l));
  if (!real.length) return out;
  const at = indentOf(real[0]);
  let open = null; // the key whose block list may go on at its own indent (`branches:` then `- main` under it, unindented)
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (blank(l)) continue;
    if (indentOf(l) < at) return null;
    if (indentOf(l) > at) continue;
    const same = /^\s*-\s*(.+)$/.exec(l);
    if (same) {
      if (!open) return null;
      out[open].push(unquote(noComment(same[1])));
      continue;
    }
    const m = /^\s*([A-Za-z_-]+)\s*:(.*)$/.exec(l);
    if (!m) return null;
    const inline = noComment(m[2]);
    let values;
    open = null;
    if (inline) values = flowList(inline);
    else {
      values = [];
      for (const s of blockAfter(lines, i, at)) {
        if (blank(s)) continue;
        const item = /^\s*-\s*(.+)$/.exec(s);
        if (!item) return null;
        values.push(unquote(noComment(item[1])));
      }
      if (!values.length) open = m[1];
    }
    if (values === null) return null;
    out[m[1]] = values;
  }
  return out;
}

/**
 * The `on:` of one workflow file, for the two events that run on a pull request's head: → { pull_request, push } (each
 * present only when the workflow has it, as its filters { branches: [..], paths: [..], ... }) | null when unread.
 */
export function triggersOf(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  // `true:` is how a YAML 1.1 reader writes `on:` back; GitHub takes either.
  const ON = /^(on|"on"|'on'|true)\s*:/;
  const i = lines.findIndex((l) => ON.test(l));
  if (i < 0) return null;
  const rest = noComment(lines[i].replace(ON, ''));
  const out = {};
  const want = (name, filters) => { if (name === 'pull_request' || name === 'push') out[name] = filters; };
  if (rest) {
    const list = flowList(rest);
    if (!list) return null;
    for (const e of list) want(e, {});
    return out;
  }
  let body = blockAfter(lines, i, 0);
  // A block list may sit at the key's own indent: `on:` then `- push` unindented.
  if (!body.some((l) => !blank(l))) {
    body = [];
    for (let j = i + 1; j < lines.length && (blank(lines[j]) || /^-\s/.test(lines[j])); j += 1) body.push(lines[j]);
  }
  const real = body.filter((l) => !blank(l));
  if (!real.length) return null;
  const at = indentOf(real[0]);
  for (let j = 0; j < body.length; j += 1) {
    const l = body[j];
    if (blank(l) || indentOf(l) > at) continue;
    if (indentOf(l) < at) return null;
    const item = /^\s*-\s*(.+)$/.exec(l);
    if (item) { want(unquote(noComment(item[1])), {}); continue; }
    const m = /^\s*([A-Za-z_-]+)\s*:(.*)$/.exec(l);
    if (!m) return null;
    const inline = noComment(m[2]);
    if (inline && inline !== 'null' && inline !== '{}' && inline !== '~') {
      if (m[1] === 'pull_request' || m[1] === 'push') return null;
      continue;
    }
    const filters = filtersOf(blockAfter(body, j, at));
    if (m[1] === 'pull_request' || m[1] === 'push') {
      if (!filters) return null;
      want(m[1], filters);
    }
  }
  return out;
}

/** A branch filter pattern as a test: * (no slash), ** (anything), ? (one character); null for one this does not follow. */
function patternTest(p) {
  if (/[[\]!+\\]/.test(p)) return null;
  const re = p.split(/(\*\*|\*|\?)/).map((x) => (x === '**' ? '.*' : x === '*' ? '[^/]*' : x === '?' ? '[^/]' : x.replace(/[.^$(){}|]/g, '\\$&'))).join('');
  return new RegExp(`^${re}$`);
}
/**
 * Whether a branch filter plainly takes this name. A list with any pattern this does not follow, a `!` exclusion above
 * all (GitHub's last match wins, so `["**", "!main"]` leaves main out), is never plainly matched.
 */
const listed = (patterns, name) => !patterns.some((p) => patternTest(p) === null) && patterns.some((p) => patternTest(p).test(name));

/** The name GitHub shows for a workflow's runs: its top-level `name:`, or else its file's path. */
export function workflowName(text, file) {
  const m = /^name\s*:(.*)$/m.exec(String(text ?? '').replace(/\r/g, ''));
  const name = m ? unquote(noComment(m[1])) : '';
  return name || `.github/workflows/${file}`;
}

/**
 * Whether a workflow with these triggers (triggersOf) surely runs for a pull request from `branch` into `base` → why |
 * null. A push trigger counts only for a head in the same repository (a fork's push runs in the fork).
 */
export function surelyRuns(on, { base, branch, sameRepo }) {
  if (!on) return null;
  const pr = on.pull_request;
  if (pr && !pr.paths && !pr['paths-ignore'] && !pr['branches-ignore']
    && (!pr.branches || listed(pr.branches, base))
    && (!pr.types || (pr.types.includes('opened') && pr.types.includes('synchronize')))) return `it runs on every pull request into ${base}`;
  const push = on.push;
  if (push && sameRepo && branch && !push.paths && !push['paths-ignore'] && !push['branches-ignore']
    && (push.branches ? listed(push.branches, branch) : !push.tags && !push['tags-ignore'])) return `it runs on every push to ${branch}`;
  return null;
}

/**
 * Whether none of the expected workflows (actionsExpected's names) ran on the head: gh names the workflow of a GitHub
 * Actions check (statusCheckRollup's workflowName). Any other Actions run, a pull_request_target one say, does not count.
 */
export const actionsMissing = (checks, expected) => !!expected?.expected
  && !(checks ?? []).some((c) => c?.__typename === 'CheckRun' && expected.names.includes(String(c.workflowName ?? '')));

/**
 * The repository's own word on its workflows → { off: why } when Actions is off for it, or { states: { path: state } };
 * null when either can't be read (then nothing is required: a guess here could block every merge).
 */
async function actionsState(io, repo) {
  const p = await io.gh(['api', `repos/${repo}/actions/permissions`]);
  if (p.code !== 0) return null;
  let perm;
  try { perm = JSON.parse(p.stdout); } catch { return null; }
  if (perm?.enabled === false) return { off: `GitHub Actions is off for ${repo}` };
  const w = await io.gh(['api', '--paginate', `repos/${repo}/actions/workflows?per_page=100`, '--jq', '.workflows[] | {path, state, name}']);
  if (w.code !== 0) return null;
  const states = {};
  const names = {};
  try {
    for (const l of String(w.stdout).split('\n').filter((x) => x.trim())) { const x = JSON.parse(l); states[x.path] = x.state; names[x.path] = x.name; }
  } catch { return null; }
  return { states, names };
}

/** The workflow files at a ref → [{ name, text }] ([] when there is no workflows folder); throws when unread. */
async function workflowFiles(io, repo, ref) {
  const r = await io.gh(['api', `repos/${repo}/contents/.github/workflows?ref=${encodeURIComponent(ref)}`]);
  if (r.code !== 0) {
    if (/\b404\b|Not Found/i.test(String(r.stderr))) return [];
    throw new Error(`read the workflow files of ${repo}: gh failed (${r.code}): ${String(r.stderr).trim().slice(0, 300)}`);
  }
  const list = json(r, `read the workflow files of ${repo}`);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const f of list.filter((x) => x?.type === 'file' && /\.ya?ml$/i.test(String(x.name ?? '')))) {
    const c = json(await io.gh(['api', `repos/${repo}/contents/.github/workflows/${encodeURIComponent(f.name)}?ref=${encodeURIComponent(ref)}`]), `read ${f.name} in ${repo}`);
    if (typeof c?.content !== 'string') throw new Error(`read ${f.name} in ${repo}: GitHub sent no content`);
    out.push({ name: f.name, text: Buffer.from(c.content, c.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8') });
  }
  return out;
}

/**
 * Whether a GitHub Actions run is expected on this pull request's head: an active workflow file at the head surely
 * runs for it (surelyRuns). → { expected, why, names: the names its runs show, any one of which will do }; throws when
 * the head's files are unread.
 */
export async function actionsExpected(io, repo, { head, base, branch, sameRepo }) {
  const sure = (await workflowFiles(io, repo, head)).map((f) => ({ ...f, why: surelyRuns(triggersOf(f.text), { base, branch, sameRepo }) })).filter((f) => f.why);
  if (!sure.length) return { expected: false, why: 'no workflow surely runs for it', names: [] };
  const st = await actionsState(io, repo);
  if (!st) return { expected: false, why: `whether GitHub Actions is on for ${repo} could not be read`, names: [] };
  if (st.off) return { expected: false, why: st.off, names: [] };
  // A workflow GitHub lists as anything but active (disabled by hand, or for inactivity) starts no run. One it does not
  // list yet (new in this pull request) runs.
  const active = sure.filter((f) => (st.states[`.github/workflows/${f.name}`] ?? 'active') === 'active');
  if (!active.length) return { expected: false, why: `${sure.map((f) => f.name).join(', ')} is not active on GitHub`, names: [] };
  const names = [...new Set(active.flatMap((f) => [workflowName(f.text, f.name), st.names[`.github/workflows/${f.name}`]].filter(Boolean)))];
  const f = active[0];
  return { expected: true, why: `the workflow ${f.name} at ${short(head)} is expected (${f.why})${active.length > 1 ? ` (or ${active.slice(1).map((x) => x.name).join(', ')})` : ''}`, names };
}

/** Why green checks with no GitHub Actions run among them are refused (review-pr and merge-pr say the same). */
export const noActionsWhy = (head, expected) => `no GitHub Actions check of an expected workflow ran on ${short(head)}, though ${expected.why}. A push made with a workflow's GITHUB_TOKEN, or a fork's pull request awaiting approval, starts no workflow, so its other checks can look green with no tests run. Push a new commit yourself, or approve the workflow run`;
