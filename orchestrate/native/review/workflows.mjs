// Whether GitHub Actions must have run on a pull request's head before its green checks count. GitHub starts no
// workflow for a commit message carrying a CI skip marker (pr.mjs skipMarker), for a push made with a workflow's
// GITHUB_TOKEN, or for a fork's pull request still waiting for a maintainer's approval; a check that is not Actions (a
// deploy preview, say) can then be all that shows, and look all green. So when a workflow surely runs for this pull
// request, GitHub must list a finished, successful run on the head of that workflow file, for that event (pull_request
// or push), from this pull request's head branch and head repository. Runs are matched by the file's path, the event,
// the head branch and the head repository's full name, never by a name: a fork's author controls the head's `name:`,
// and a pull_request_target workflow on the base runs without approval, so a name could be borrowed; and a run on the
// same commit from another pull request (the same commit sent from another branch or fork, into another base) is about
// that pull request, not this one. Which
// files say a workflow surely runs depends on the event:
// for a push GitHub runs the pushed commit's workflow files, so the head's copy alone decides; for a pull request it
// runs the files of the merge of head and base, which is not read here, so the pull_request trigger counts only when
// the head's copy and the base branch's copy of the same file both say it surely runs. A pull request that deletes or
// narrows a workflow, or a base branch that did so after the pull request branched, then requires nothing.
//
//   triggersOf(text)  → { pull_request?, push? } with each event's filters | null when the `on:` can't be read
//   surelyRuns(on, { base, branch, sameRepo }, events) → why | null   a sentence naming the event that surely runs it
//   actionsExpected(io, repo, { head, base, branch, sameRepo, headRepo }) → { expected, ran, why, files }; throws when
//                         unread, the head's runs and the head commit's files included: an unread run list refuses
//                         rather than passes
//
// "Surely" is deliberately narrow, so a workflow that may rightly not run never blocks a merge: one triggered only by a
// push to the default branch (the after-merge template), one filtered by paths (it may not apply to this change), by a
// branch pattern this pull request does not plainly match, or by a list of pull request types without both opened and
// synchronize, or one whose `on:` is written in a way this reading does not follow, is not required. pull_request_target
// is not counted either. Nor is a workflow GitHub lists as not active (disabled), nor any workflow when Actions is off
// for the repository, or when either of those can't be read. A branch filter with a `!` exclusion is not plainly
// matched, so it is not required either. For a pull request from a fork into a private repository, a run is required
// only when the repository lets fork pull requests run workflows (and that could be read).

import { json } from '../../ao/gate/github.mjs';

const short = (sha) => String(sha).slice(0, 7);

const noComment = (s) => String(s).replace(/\s+#.*$/, '').trim();
const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');
/**
 * One item of a filter list → its value | null when it is a YAML alias (`*b`) or carries an anchor (`&b main`): an
 * unquoted `*` starts an alias to text written elsewhere, never a glob (a glob starting with `*` must be quoted), so
 * such an item is unread rather than taken as a pattern.
 */
const scalar = (raw) => (/^[*&]/.test(String(raw).trim()) ? null : unquote(String(raw).trim()));
const indentOf = (l) => l.length - l.trimStart().length;
const blank = (l) => !l.trim() || /^\s*#/.test(l);

/** A YAML flow list `[a, 'b']` or one scalar → [names] | null when it is anything else (a flow mapping, say). */
function flowList(text) {
  const t = noComment(text);
  if (!t) return [];
  if (t.startsWith('{')) return null;
  if (t.startsWith('[')) {
    if (!t.endsWith(']')) return null;
    // Split at commas outside quotes, so ["a, b", c] is two items.
    const items = [];
    let cur = '';
    let q = null;
    for (const ch of t.slice(1, -1)) {
      if (q) { if (ch === q) q = null; cur += ch; } else if (ch === '"' || ch === "'") { q = ch; cur += ch; } else if (ch === ',') { items.push(cur); cur = ''; } else cur += ch;
    }
    if (q) return null;
    items.push(cur);
    const values = items.map((x) => x.trim()).filter(Boolean).map(scalar);
    return values.includes(null) ? null : values;
  }
  const one = scalar(t);
  return one === null ? null : [one];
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
      const v = scalar(noComment(same[1]));
      if (v === null) return null;
      out[open].push(v);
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
        const v = scalar(noComment(item[1]));
        if (v === null) return null;
        values.push(v);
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

/**
 * Whether a workflow with these triggers (triggersOf) surely runs for a pull request from `branch` into `base` → why |
 * null. A push trigger counts only for a head in the same repository (a fork's push runs in the fork).
 */
export function surelyRuns(on, { base, branch, sameRepo }, events = ['pull_request', 'push']) {
  if (!on) return null;
  const pr = events.includes('pull_request') && on.pull_request;
  if (pr && !pr.paths && !pr['paths-ignore'] && !pr['branches-ignore']
    && (!pr.branches || listed(pr.branches, base))
    && (!pr.types || (pr.types.includes('opened') && pr.types.includes('synchronize')))) return `it runs on every pull request into ${base}`;
  const push = events.includes('push') && on.push;
  if (push && sameRepo && branch && !push.paths && !push['paths-ignore'] && !push['branches-ignore']
    && (push.branches ? listed(push.branches, branch) : !push.tags && !push['tags-ignore'])) return `it runs on every push to ${branch}`;
  return null;
}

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
  const w = await io.gh(['api', '--paginate', `repos/${repo}/actions/workflows?per_page=100`, '--jq', '.workflows[] | {path, state}']);
  if (w.code !== 0) return null;
  const states = {};
  try {
    for (const l of String(w.stdout).split('\n').filter((x) => x.trim())) { const x = JSON.parse(l); states[x.path] = x.state; }
  } catch { return null; }
  return { states };
}

/**
 * The workflow files at a ref → [{ name, text }] ([] when there is no workflows folder); throws when unread. A commit's
 * files never change, so they are read once per io (one run) and kept; a branch's are read each time. GitHub answers 404
 * both for a commit with no workflows folder and for a commit it can't find (a fork's head it has not fetched, say).
 * The second is unread, never "no workflow", so a 404 at a commit counts as no folder only when the commit itself reads.
 */
const kept = new WeakMap();
function workflowFiles(io, repo, ref) {
  if (!/^[0-9a-f]{40}$/.test(ref)) return readWorkflowFiles(io, repo, ref);
  if (!kept.has(io)) kept.set(io, new Map());
  const mine = kept.get(io);
  const key = `${repo}@${ref}`;
  if (!mine.has(key)) mine.set(key, readWorkflowFiles(io, repo, ref).catch((e) => { mine.delete(key); throw e; }));
  return mine.get(key);
}
async function readWorkflowFiles(io, repo, ref) {
  const r = await io.gh(['api', `repos/${repo}/contents/.github/workflows?ref=${encodeURIComponent(ref)}`]);
  if (r.code !== 0) {
    if (/\b404\b|Not Found/i.test(String(r.stderr))) {
      if (!/^[0-9a-f]{40}$/.test(ref)) return [];
      const c = await io.gh(['api', `repos/${repo}/commits/${ref}`]);
      let found = null;
      try { found = c.code === 0 ? JSON.parse(c.stdout)?.sha : null; } catch { found = null; }
      if (found === ref) return [];
      throw new Error(`read the workflow files of ${repo} at ${short(ref)}: GitHub found no workflows folder there and could not read the commit itself, so whether a workflow runs on it is unread`);
    }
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
 * Whether a GitHub Actions run is expected on this pull request's head, and whether one came: an active workflow surely
 * runs for it (surelyRuns: its push trigger by the head's copy, its pull_request trigger by both the head's and the
 * base branch's copy), and GitHub lists a run on the head of one such file, for one of the events that surely run it,
 * finished well. → { expected, ran, why, files: [{ path, events }] }; throws when the files or the runs are unread.
 */
export async function actionsExpected(io, repo, { head, base, branch, sameRepo, headRepo }) {
  const ctx = { base, branch, sameRepo };
  const none = (why) => ({ expected: false, ran: false, why, files: [] });
  const [atHead, onBase] = await Promise.all([workflowFiles(io, repo, head), workflowFiles(io, repo, base)]);
  const baseText = new Map(onBase.map((f) => [f.name, f.text]));
  // push: the head's copy alone. pull_request: the head's and the base's copy must both say so (the merge is not read).
  const sure = atHead.map((f) => {
    const push = surelyRuns(triggersOf(f.text), ctx, ['push']);
    const pr = baseText.has(f.name) && surelyRuns(triggersOf(baseText.get(f.name)), ctx, ['pull_request']) ? surelyRuns(triggersOf(f.text), ctx, ['pull_request']) : null;
    return { ...f, path: `.github/workflows/${f.name}`, why: pr ?? push, events: [...(pr ? ['pull_request'] : []), ...(push ? ['push'] : [])] };
  }).filter((f) => f.why);
  if (!sure.length) return none('no workflow surely runs for it');
  // A fork's head has no push trigger that surely runs here (surelyRuns), so its every file hangs on pull_request.
  if (!sameRepo) {
    const forks = await forkRunsAllowed(io, repo);
    if (!forks.allowed) return none(forks.why);
  }
  const st = await actionsState(io, repo);
  if (!st) return none(`whether GitHub Actions is on for ${repo} could not be read`);
  if (st.off) return none(st.off);
  // A workflow GitHub lists as anything but active (disabled by hand, or for inactivity) starts no run. One it does not
  // list yet (new in this pull request) runs.
  const active = sure.filter((f) => (st.states[f.path] ?? 'active') === 'active');
  if (!active.length) return none(`${sure.map((f) => f.name).join(', ')} is not active on GitHub`);
  const runs = await headRuns(io, repo, head);
  // Only a run from this pull request's own head counts: the same commit may be the head of another pull request (from
  // another branch or fork, into another base), whose run says nothing about this one. An unknown head repository
  // matches no run, so it refuses rather than passes.
  const mine = (r) => !!headRepo && r.branch === branch && r.repo.toLowerCase() === String(headRepo).toLowerCase();
  const ran = active.some((f) => runs.some((r) => mine(r) && r.path === f.path && f.events.includes(r.event) && r.status === 'completed' && RUN_OK.has(r.conclusion)));
  const f = active[0];
  return {
    expected: true,
    ran,
    why: `the workflow ${f.name} at ${short(head)} is expected (${f.why})${active.length > 1 ? ` (or ${active.slice(1).map((x) => x.name).join(', ')})` : ''}`,
    files: active.map((x) => ({ path: x.path, events: x.events })),
  };
}

// A run that finished well: as checksGreen takes a check (ao/gate/github.mjs), in the lower case the REST API writes.
const RUN_OK = new Set(['success', 'neutral', 'skipped']);

/**
 * Every workflow run GitHub lists on a commit → [{ path, event, status, conclusion, branch, repo }], its path without
 * the @ref GitHub may add, `branch` its head branch and `repo` its head repository's full name. Throws when unread:
 * whether a run came is then not known, and the guard must not pass on a guess (reading the runs needs no more than
 * reading the repository, so a refusal here is one to try again, not a deadlock). GitHub lists at most 1,000 runs for
 * one query, paged or not; a cut can only leave a run out, so on a commit with more it refuses rather than passes.
 */
async function headRuns(io, repo, head) {
  const r = await io.gh(['api', '--paginate', `repos/${repo}/actions/runs?head_sha=${head}&per_page=100`, '--jq', '.workflow_runs[] | {path, event, status, conclusion, head_branch, head_repo: .head_repository.full_name}']);
  if (r.code !== 0) throw new Error(`read the workflow runs on ${short(head)} in ${repo}: gh failed (${r.code}): ${String(r.stderr).trim().slice(0, 300)}`);
  return String(r.stdout).split('\n').filter((l) => l.trim()).map((l) => {
    const x = json({ code: 0, stdout: l, stderr: '' }, `read the workflow runs on ${short(head)} in ${repo}`);
    return { path: String(x?.path ?? '').replace(/@.*$/, ''), event: String(x?.event ?? ''), status: String(x?.status ?? ''), conclusion: String(x?.conclusion ?? ''), branch: String(x?.head_branch ?? ''), repo: String(x?.head_repo ?? '') };
  });
}

/**
 * Whether a fork's pull request may run workflows here: always in a public repository; in a private one only when its
 * settings say so. → { allowed, why }; not allowed when that can't be read (then nothing is required).
 */
async function forkRunsAllowed(io, repo) {
  const r = await io.gh(['api', `repos/${repo}`]);
  let info;
  try { info = r.code === 0 ? JSON.parse(r.stdout) : null; } catch { info = null; }
  if (!info || typeof info.private !== 'boolean') return { allowed: false, why: `whether ${repo} is private could not be read` };
  if (!info.private) return { allowed: true };
  const f = await io.gh(['api', `repos/${repo}/actions/permissions/fork-pr-workflows-private-repos`]);
  let set;
  try { set = f.code === 0 ? JSON.parse(f.stdout) : null; } catch { set = null; }
  if (set?.run_workflows_from_fork_pull_requests === true) return { allowed: true };
  return { allowed: false, why: set ? `${repo} is private and does not run workflows for pull requests from forks` : `whether ${repo} runs workflows for pull requests from forks could not be read` };
}

/** Why green checks with no run of an expected workflow are refused (review-pr and merge-pr say the same). */
export const noActionsWhy = (head, expected) => `GitHub lists no finished, successful run of an expected workflow file on ${short(head)} for the event that runs it, from this pull request's own head branch and repository, though ${expected.why}. A run from another branch or fork at the same commit does not count, and none can when the head repository is gone (a deleted fork): open the pull request again from a live branch. A push made with a workflow's GITHUB_TOKEN, or a fork's pull request awaiting approval, starts no workflow, so its other checks can look green with no tests run. Push a new commit yourself, approve the workflow run, or bring the base branch in (merge or rebase onto it) if it changed the workflow`;
