// The after-merge flag: every commit a push adds is judged. A merged pull request's head needs a bob/review success
// from an expected login; a commit no pull request made may only be a roadmap tick; a forced push, a push with nothing
// to compare with, or any list too long to read whole is flagged. One issue names every offending commit. The pass must
// be on the diff against this branch, from a merge base in the branch the merge landed on, and an audit for Tier 1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTEXT, COMMITS_MAX, DEFAULT_TICK_PATHS, FILES_MAX, LOOKUPS, PASSED, STATUS_MAX,
  check, commitVerdict, issueFor, isMaterial, noMaterialVerdict, onlyTickFiles, pushProblem, reviewProblem, tickPathsFrom,
} from './after-merge-check.mjs';
import { STATUS_CONTEXT } from '../../ao/review/stamp.mjs';
import { diffConfinedToBlocks } from '../../../scripts/blueprint/rules.mjs';
import { failedDescription } from '../../ao/review/review.mjs';
import { PASSED as PR_PASSED, passedDescription } from './pr.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const sha = (c) => c.repeat(40);
const BEFORE = sha('b');
const MERGE = sha('c');
const HEAD = sha('d');
const TICK = sha('e');
const CODE = sha('f');
const PR = { number: 7, merged_at: '2026-12-01T10:00:00Z', merge_commit_sha: MERGE, head: { sha: HEAD } };
const MB = sha('a');
const PASS = passedDescription('reviewer', { base: 'main', mergeBase: MB });
const ST = (state, login = 'owner', description = state === 'success' ? PASS : '') => ({ context: 'bob/review', state, description, creator: { login } });
const C = (s, parents = 1) => ({ sha: s, parents: Array.from({ length: parents }, () => ({ sha: BEFORE })) });

test('one source: the context, the pass words and the Material words match the reviewer\'s', () => {
  assert.equal(CONTEXT, STATUS_CONTEXT);
  assert.equal(PASSED.source, PR_PASSED.source);
  assert.ok(PASSED.test(passedDescription('auditor', { base: 'release/2.0', mergeBase: MB })));
  assert.equal(reviewProblem([ST('failure', 'owner', failedDescription(2)), ST('success')], 'owner'), 'carries a Material verdict');
});

test('reviewProblem: a success counts only from an expected login (any case), in a review\'s own words, with no Material verdict', () => {
  assert.equal(reviewProblem([ST('success')], 'owner'), null);
  assert.equal(reviewProblem([ST('success', 'Owner')], 'someone, OWNER'), null, 'logins compare in any letter case');
  assert.match(reviewProblem([ST('success', 'github-actions[bot]')], 'owner'), /github-actions\[bot\] posted, not owner/);
  assert.match(reviewProblem([ST('success', 'owner', 'looks fine')], 'owner'), /says "looks fine", not a review's pass/);
  assert.match(reviewProblem([ST('success'), ST('failure', 'owner', failedDescription(1))], 'owner'), /Material verdict/);
  assert.match(reviewProblem([ST('failure'), { context: 'ci', state: 'success' }], 'owner'), /bob\/review: failure/);
  assert.match(reviewProblem([], 'owner'), /bob\/review: none/);
  assert.match(reviewProblem([ST('success')], ''), /no reviewer login is set/);
  assert.match(reviewProblem(Array.from({ length: STATUS_MAX }, () => ST('success')), 'owner'), /100 or more statuses/);
  // A pass on a stacked pull request's diff (against feat-a) does not cover what it merged into main.
  const stacked = passedDescription('reviewer', { base: 'feat-a', mergeBase: MB });
  assert.match(reviewProblem([ST('success', 'owner', stacked)], 'owner'), /passed on its diff against feat-a, not against main, which it merged into/);
  assert.equal(reviewProblem([ST('success', 'owner', stacked)], 'owner', { base: 'feat-a' }), null);
  // A Tier 1 pull request needs the auditor's pass.
  assert.match(reviewProblem([ST('success')], 'owner', { tier1: true }), /Tier 1 label but was passed by the reviewer, not an audit/);
  assert.equal(reviewProblem([ST('success', 'owner', passedDescription('auditor', { base: 'main', mergeBase: MB }))], 'owner', { tier1: true }), null);
});

test('pushProblem and commitVerdict: the push, then each commit', () => {
  const push = { ref: 'refs/heads/main', before: BEFORE, sha: MERGE, forced: 'false' };
  assert.equal(pushProblem(push), null);
  assert.ok(pushProblem({ ...push, ref: 'refs/heads/feature' }).ignore);
  assert.equal(pushProblem({ ...push, ref: 'refs/heads/trunk', branch: 'trunk' }), null, 'the branch is a setting');
  assert.ok(pushProblem({ ...push, sha: sha('0') }).ignore, 'a deleted branch');
  assert.match(pushProblem({ ...push, forced: 'true' }).flag, /forced push/);
  assert.match(pushProblem({ ...push, before: sha('0') }).flag, /no earlier commit/);
  const inPush = new Set([MERGE, TICK]);
  assert.equal(commitVerdict({ commit: C(MERGE), prs: [PR], inPush }).pr, PR);
  assert.equal(commitVerdict({ commit: C(TICK), prs: [], inPush, files: ['docs/blueprint/rows/R-1.yaml', 'docs/blueprint/BLUEPRINT.md'] }).tick, true);
  assert.match(commitVerdict({ commit: C(TICK, 2), prs: [], inPush, files: ['docs/blueprint/BLUEPRINT.md'] }).why, /merge commit/);
  assert.match(commitVerdict({ commit: C(TICK), prs: [], inPush, files: ['docs/blueprint/rows/R-1.yaml', 'src/app.js'] }).why, /without a merged pull request/);
  assert.match(commitVerdict({ commit: C(TICK), prs: [], inPush, files: Array.from({ length: FILES_MAX }, () => 'docs/blueprint/BLUEPRINT.md') }).why, /300 or more files/);
  assert.ok(commitVerdict({ commit: C(TICK), prs: [{ ...PR, merge_commit_sha: sha('9') }], inPush, files: [] }).why, 'a pull request merged outside this push does not cover it');
  assert.equal(onlyTickFiles(['docs/blueprint/BLUEPRINT.md.bak'], DEFAULT_TICK_PATHS), false, 'a file path matches exactly');
  assert.equal(onlyTickFiles([], DEFAULT_TICK_PATHS), false, 'an empty list proves nothing');
  assert.equal(issueFor([], {}), null);
});

/** commits: the push's, oldest first; pulls[sha] and files[sha] per commit; statuses: the pull request head's. */
/** ancestry: "from...to" comparisons that answer 'ahead' (the pass's merge base is in the branch the merge landed on). */
/** runs: the head shas of the workflow's successful runs, newest first (null: the lookup fails); behind: "from...to" pairs answering 'ahead'. */
function fakeRun({ commits = [C(MERGE)], status = 'ahead', total = null, pulls = { [MERGE]: [PR] }, files = {}, statuses = [], open = [], fail = null, lateBy = 0, ancestry = [`${MB.slice(0, 12)}...${BEFORE}`], runs = null, behind = [], contents = {} } = {}) {
  const calls = [];
  const lookups = {};
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (fail && a.includes(fail)) throw Object.assign(new Error('boom'), { stderr: 'HTTP 502' });
    let m = /^api repos\/acme\/app\/actions\/workflows\/after-merge-check\.yml\/runs\?branch=main&event=push&status=success&per_page=1$/.exec(a);
    if (m) { if (!runs) throw Object.assign(new Error('no runs'), { stderr: 'HTTP 404' }); return JSON.stringify({ workflow_runs: runs.map((head_sha) => ({ head_sha })) }); }
    m = /^api repos\/acme\/app\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(a);
    if (m && m[2] === BEFORE && m[1] !== BEFORE) return JSON.stringify({ status: behind.includes(`${m[1]}...${m[2]}`) ? 'ahead' : 'diverged' });
    if (m) return JSON.stringify({ status, total_commits: total ?? commits.length, commits });
    m = /^api repos\/acme\/app\/compare\/([0-9a-f]{12})\.\.\.([0-9a-f]{40})$/.exec(a);
    if (m) return JSON.stringify({ status: ancestry.includes(`${m[1]}...${m[2]}`) ? 'ahead' : 'diverged' });
    m = /^api repos\/acme\/app\/commits\/([0-9a-f]{40})\/pulls$/.exec(a);
    if (m) { lookups[m[1]] = (lookups[m[1]] ?? 0) + 1; return JSON.stringify(lookups[m[1]] > lateBy ? pulls[m[1]] ?? [] : []); }
    m = /^api repos\/acme\/app\/commits\/([0-9a-f]{40})\/statuses\?per_page=100$/.exec(a);
    if (m) return JSON.stringify(statuses);
    m = /^api repos\/acme\/app\/commits\/([0-9a-f]{40})$/.exec(a);
    if (m) return JSON.stringify({ files: (files[m[1]] ?? ['src/app.js']).map((f) => (typeof f === 'string' ? { filename: f } : f)) });
    m = /^api -H Accept: application\/vnd\.github\.raw repos\/acme\/app\/contents\/(.+)\?ref=([0-9a-f]{40})$/.exec(a);
    if (m) { const t = contents[`${decodeURIComponent(m[1])}@${m[2]}`]; if (t === undefined) throw Object.assign(new Error('not found'), { stderr: 'HTTP 404' }); return t; }
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(open);
    if (args[0] === 'issue' && args[1] === 'create') return '';
    throw new Error(`unknown call ${a}`);
  };
  const created = () => calls.filter((c) => c[1] === 'issue' && c[2] === 'create').map((c) => ({ title: c[c.indexOf('--title') + 1], body: c[c.indexOf('--body') + 1] }));
  return { run, calls, created };
}
const ENV = { GITHUB_REPOSITORY: 'acme/app', CHECK_REF: 'refs/heads/main', CHECK_SHA: MERGE, CHECK_BEFORE: BEFORE, CHECK_FORCED: 'false', CHECK_RUN_URL: 'https://example.invalid/run/1', REVIEW_LOGINS: 'owner' };
const TICK_FILES = ['docs/blueprint/rows/R-1.yaml', 'docs/blueprint/BLUEPRINT.md'];

test('check: a reviewed merge, then a roadmap tick, is fine; the pull request head\'s statuses are read, not the merge commit\'s', () => {
  const f = fakeRun({ commits: [C(MERGE), C(TICK)], files: { [TICK]: TICK_FILES }, statuses: [ST('success')] });
  assert.equal(check({ ...ENV, CHECK_SHA: TICK }, { run: f.run }), 0);
  assert.deepEqual(f.created(), []);
  assert.ok(f.calls.some((c) => c[2] === `repos/acme/app/compare/${BEFORE}...${TICK}`));
  assert.ok(f.calls.some((c) => c[2] === `repos/acme/app/commits/${HEAD}/statuses?per_page=100`));
});

test('Material: a product\'s older workflow copy setting TICK_PATHS to the two old paths still lets a tick that writes the deck through', () => {
  const OLD = 'docs/blueprint/rows/ docs/blueprint/BLUEPRINT.md';
  assert.equal(tickPathsFrom(OLD), DEFAULT_TICK_PATHS, 'the defaults stay; the old list adds nothing');
  assert.equal(tickPathsFrom(''), DEFAULT_TICK_PATHS);
  assert.equal(tickPathsFrom('docs/extra.md'), `${DEFAULT_TICK_PATHS} docs/extra.md`, 'TICK_PATHS adds to the defaults');
  const withDeck = [...TICK_FILES, 'docs/blueprint/BLUEPRINT-deck.html'];
  const f = fakeRun({ commits: [C(TICK)], pulls: {}, files: { [TICK]: withDeck } });
  assert.equal(check({ ...ENV, CHECK_SHA: TICK, TICK_PATHS: OLD }, { run: f.run, wait: () => {} }), 0);
  assert.deepEqual(f.created(), [], 'no false skipped-review issue');
  const g = fakeRun({ commits: [C(TICK)], pulls: {}, files: { [TICK]: [...withDeck, 'src/app.js'] } });
  check({ ...ENV, CHECK_SHA: TICK, TICK_PATHS: OLD }, { run: g.run, wait: () => {} });
  assert.equal(g.created().length, 1, 'code beside the tick files is still flagged');
});

test('Material: code pushed straight to main and then a roadmap tick is flagged, naming the code commit, not passed on the last one', () => {
  const f = fakeRun({ commits: [C(CODE), C(TICK)], pulls: {}, files: { [TICK]: TICK_FILES } });
  assert.equal(check({ ...ENV, CHECK_SHA: TICK }, { run: f.run, wait: () => {} }), 0);
  const [issue] = f.created();
  assert.ok(issue, 'an issue is opened');
  assert.match(issue.title, /main got 1 unreviewed change\(s\) \(bbbbbbb\.\.eeeeeee\)/);
  assert.match(issue.body, /\[`fffffff`\]\(https:\/\/github\.com\/acme\/app\/commit\/f{40}\): reached the branch without a merged pull request/);
  assert.ok(!issue.body.includes('`eeeeeee`'), 'the tick itself is fine');
});

test('check: every offending commit is named in one issue; a forced push or a new branch is flagged whole', () => {
  const f = fakeRun({ commits: [C(CODE), C(MERGE), C(TICK, 2)], statuses: [ST('success', 'github-actions[bot]')] });
  assert.equal(check({ ...ENV, CHECK_SHA: TICK }, { run: f.run, wait: () => {} }), 0);
  const [issue] = f.created();
  assert.match(issue.title, /3 unreviewed change/);
  assert.match(issue.body, /`fffffff`.*without a merged pull request/);
  assert.match(issue.body, /`eeeeeee`.*merge commit/);
  assert.match(issue.body, /`ccccccc`\S* \(#7\): merged with its head ddddddd, which has a bob\/review success that github-actions\[bot\] posted/);

  for (const [env, why] of [[{ CHECK_FORCED: 'true' }, /forced push/], [{ CHECK_BEFORE: sha('0') }, /no earlier commit/]]) {
    const g = fakeRun();
    assert.equal(check({ ...ENV, ...env }, { run: g.run }), 0);
    assert.match(g.created()[0].body, /- The push: /);
    assert.match(g.created()[0].body, why);
    assert.ok(!g.calls.some((c) => String(c[2]).includes('/compare/')), 'nothing to compare');
  }
});

test('check: too many commits, or a branch that did not simply move ahead, is flagged, never passed', () => {
  const many = fakeRun({ commits: Array.from({ length: COMMITS_MAX }, () => C(MERGE)), statuses: [ST('success')] });
  assert.equal(check(ENV, { run: many.run }), 0);
  assert.match(many.created()[0].body, /one comparison lists at most 250/);
  const cut = fakeRun({ total: 3, statuses: [ST('success')] });
  check(ENV, { run: cut.run });
  assert.match(cut.created()[0].body, /holds 3 commit\(s\)/);
  const diverged = fakeRun({ status: 'diverged' });
  check(ENV, { run: diverged.run });
  assert.match(diverged.created()[0].body, /did not simply move ahead/);
});

test('check: GitHub\'s lag linking a merge to its pull request is waited out; a tick is not waited on', () => {
  const waits = [];
  const late = fakeRun({ statuses: [ST('success')], lateBy: 2 });
  assert.equal(check(ENV, { run: late.run, wait: (ms) => waits.push(ms) }), 0);
  assert.equal(waits.length, 2);
  assert.deepEqual(late.created(), []);
  const tick = fakeRun({ commits: [C(TICK)], pulls: {}, files: { [TICK]: TICK_FILES } });
  const w2 = [];
  assert.equal(check({ ...ENV, CHECK_SHA: TICK }, { run: tick.run, wait: (ms) => w2.push(ms) }), 0);
  assert.deepEqual([w2.length, tick.calls.filter((c) => String(c[2]).endsWith('/pulls')).length], [0, 1]);
  assert.deepEqual(tick.created(), []);
  const code = fakeRun({ commits: [C(CODE)], pulls: {} });
  check({ ...ENV, CHECK_SHA: CODE }, { run: code.run, wait: () => {} });
  assert.equal(code.calls.filter((c) => String(c[2]).endsWith('/pulls')).length, LOOKUPS);
  // A long direct push waits no longer than a short one: the commits still unlinked are looked up together.
  const long = fakeRun({ commits: Array.from({ length: 40 }, (_, i) => C(i.toString(16).padStart(2, '0').repeat(20))), pulls: {} });
  const w3 = [];
  check({ ...ENV, CHECK_SHA: sha('9') }, { run: long.run, wait: (ms) => w3.push(ms) });
  assert.equal(w3.length, LOOKUPS - 1);
  assert.match(long.created()[0].title, /40 unreviewed change/);
});

test('M1: a stacked pull request passed against feat-a and merged into main, a pass from a merge base not in main, or a Tier 1 reviewer pass is flagged', () => {
  const stacked = fakeRun({ statuses: [ST('success', 'owner', passedDescription('reviewer', { base: 'feat-a', mergeBase: MB }))] });
  check(ENV, { run: stacked.run });
  assert.match(stacked.created()[0].body, /\(#7\): merged with its head ddddddd, which was passed on its diff against feat-a, not against main/);
  const rewritten = fakeRun({ statuses: [ST('success')], ancestry: [] });
  check(ENV, { run: rewritten.run });
  assert.match(rewritten.created()[0].body, /which was passed on its diff from aaaaaaa, which is not in the main it merged onto/);
  assert.ok(rewritten.calls.some((c) => c[2] === `repos/acme/app/compare/${MB.slice(0, 12)}...${BEFORE}`), 'checked against the merge commit\'s first parent');
  const tier1 = fakeRun({ pulls: { [MERGE]: [{ ...PR, labels: [{ name: 'tier-1' }] }] }, statuses: [ST('success')] });
  check(ENV, { run: tier1.run });
  assert.match(tier1.created()[0].body, /Tier 1 label but was passed by the reviewer, not an audit/);
  const audited = fakeRun({ pulls: { [MERGE]: [{ ...PR, labels: [{ name: 'tier-1' }] }] }, statuses: [ST('success', 'owner', passedDescription('auditor', { base: 'main', mergeBase: MB }))] });
  assert.equal(check(ENV, { run: audited.run }), 0);
  assert.deepEqual(audited.created(), []);
});

test('check: an open issue with the same title is not opened twice; a failure to read or post is a red run', () => {
  const first = fakeRun();
  check(ENV, { run: first.run });
  const dup = fakeRun({ open: [{ title: first.created()[0].title }] });
  assert.equal(check(ENV, { run: dup.run }), 0);
  assert.deepEqual(dup.created(), []);
  assert.equal(check(ENV, { run: fakeRun({ fail: '/compare/' }).run }), 1);
  assert.equal(check(ENV, { run: fakeRun({ fail: 'create' }).run }), 1);
  assert.equal(check({ ...ENV, CHECK_REF: 'refs/heads/feature' }, { run: fakeRun({ fail: 'api' }).run }), 0, 'another branch is ignored');
});

test('Minor 3: a push no run checked (a CI skip marker) is examined by the next run, from the last commit a run checked', () => {
  const SKIPPED = sha('9');
  const W = Object.assign({}, ENV, { CHECK_WORKFLOW: 'after-merge-check.yml' });
  // The last successful run checked SKIPPED; the push after it (ending at BEFORE) started no run; this run compares from SKIPPED.
  const f = fakeRun({ statuses: [ST('success')], runs: [SKIPPED], behind: [`${SKIPPED}...${BEFORE}`] });
  const lines = [];
  assert.equal(check(W, { run: f.run, log: (l) => lines.push(l) }), 0);
  assert.ok(f.calls.some((c) => c[2] === `repos/acme/app/compare/${SKIPPED}...${MERGE}`), 'compared from the last checked commit');
  assert.ok(!f.calls.some((c) => c[2] === `repos/acme/app/compare/${BEFORE}...${MERGE}`));
  assert.match(lines.join('\n'), /examining from 9999999, the last commit a run checked/);
  // The last checked commit is not behind the push (a rewritten branch), there is none, or it can't be read: this push only.
  for (const o of [{ runs: [SKIPPED] }, { runs: [] }, { runs: null }]) {
    const g = fakeRun({ statuses: [ST('success')], ...o });
    assert.equal(check(W, { run: g.run }), 0);
    assert.ok(g.calls.some((c) => c[2] === `repos/acme/app/compare/${BEFORE}...${MERGE}`), JSON.stringify(o));
  }
  // Without CHECK_WORKFLOW nothing is looked up.
  const h = fakeRun({ statuses: [ST('success')], runs: [SKIPPED], behind: [`${SKIPPED}...${BEFORE}`] });
  check(ENV, { run: h.run });
  assert.ok(!h.calls.some((c) => String(c[2]).includes('/actions/')));
});

test('the workflow template: env values only, no kept credentials, the push range, the branch, the logins and the tick paths', () => {
  const yml = readFileSync(join(HERE, 'after-merge-check.yml'), 'utf8');
  assert.match(yml, /branches: \[main\]/);
  assert.match(yml, /CHECK_BRANCH: main/);
  assert.match(yml, /CHECK_BEFORE: \$\{\{ github\.event\.before \}\}/);
  assert.match(yml, /CHECK_FORCED: \$\{\{ github\.event\.forced \}\}/);
  assert.match(yml, /run: node \.github\/workflows\/after-merge-check\.mjs/);
  assert.match(yml, /issues: write/);
  assert.match(yml, /persist-credentials: false/);
  assert.match(yml, /REVIEW_LOGINS: \$\{\{ vars\.BOB_REVIEW_LOGINS \}\}/);
  assert.ok(yml.includes(`TICK_PATHS: ${DEFAULT_TICK_PATHS}`));
  assert.match(yml, /TIER1_LABELS: tier-1/);
  assert.match(yml, /CHECK_WORKFLOW: after-merge-check\.yml/);
  assert.match(yml, /actions: read/);
  assert.match(yml, /timeout-minutes: 15/);
  assert.ok(!/run:.*\$\{\{/.test(yml), 'no value is pasted into the shell line');
});

test("Bob's own after-merge workflow is the template, apart from its header and running the script in place", () => {
  const body = (text) => { const at = text.indexOf('\nname: after-merge-check'); assert.ok(at > 0); return text.slice(at); };
  const template = readFileSync(join(HERE, 'after-merge-check.yml'), 'utf8');
  const live = readFileSync(join(HERE, '../../../.github/workflows/after-merge-check.yml'), 'utf8');
  assert.equal(
    body(live),
    body(template).replace('run: node .github/workflows/after-merge-check.mjs', 'run: node orchestrate/native/review/after-merge-check.mjs'),
  );
});

test('R-RG-2: a merged roadmap tick pull request (only the tick paths, one squash commit) needs no review; anything more is flagged', () => {
  const TICK_PR = { number: 9, merged_at: '2026-12-16T10:00:00Z', merge_commit_sha: TICK, head: { sha: sha('9'), ref: 'bob/tick-R-1-7', repo: { full_name: 'Acme/App' } } };
  // Reviewed change, then its tick merged as a pull request with no bob/review status at all.
  const ok = fakeRun({ commits: [C(MERGE), C(TICK)], pulls: { [MERGE]: [PR], [TICK]: [TICK_PR] }, files: { [TICK]: TICK_FILES }, statuses: [ST('success')] });
  const okRun = (cmd, args) => (args.join(' ') === `api repos/acme/app/commits/${sha('9')}/statuses?per_page=100` ? '[]' : ok.run(cmd, args));
  const log = [];
  assert.equal(check({ ...ENV, CHECK_SHA: TICK }, { run: okRun, log: (m) => log.push(m) }), 0);
  assert.deepEqual(ok.created(), []);
  assert.ok(log.some((l) => /#9 is a roadmap tick/.test(l)), log.join('\n'));
  // The same pull request carrying code is flagged as unreviewed.
  const code = fakeRun({ commits: [C(TICK)], pulls: { [TICK]: [TICK_PR] }, files: { [TICK]: [...TICK_FILES, 'src/app.js'] }, statuses: [] });
  assert.equal(check({ ...ENV, CHECK_SHA: TICK }, { run: code.run }), 0);
  assert.match(code.created()[0].body, /\(#9\): merged with its head 9999999, which is not reviewed/);
  // docs/blueprint/ beyond the tick paths is not a tick either.
  const wider = fakeRun({ commits: [C(TICK)], pulls: { [TICK]: [TICK_PR] }, files: { [TICK]: ['docs/blueprint/blueprint.yaml'] }, statuses: [] });
  check({ ...ENV, CHECK_SHA: TICK }, { run: wider.run });
  assert.equal(wider.created().length, 1);
  // A pull request that put two commits into the push (a rebase merge) is not judged by its last commit alone.
  const two = fakeRun({ commits: [C(CODE), C(TICK)], pulls: { [CODE]: [TICK_PR], [TICK]: [TICK_PR] }, files: { [TICK]: TICK_FILES }, statuses: [] });
  check({ ...ENV, CHECK_SHA: TICK }, { run: two.run });
  assert.equal(two.created().length, 1);
  // Only this repository's own bob/tick- branch: a fork's, or another branch, touching only rows is flagged.
  for (const head of [{ ...TICK_PR.head, repo: { full_name: 'someone/app' } }, { ...TICK_PR.head, ref: 'edit-rows' }]) {
    const other = fakeRun({ commits: [C(TICK)], pulls: { [TICK]: [{ ...TICK_PR, head }] }, files: { [TICK]: TICK_FILES }, statuses: [] });
    check({ ...ENV, CHECK_SHA: TICK }, { run: other.run });
    assert.equal(other.created().length, 1, JSON.stringify(head));
  }
  // A file renamed into rows/ from elsewhere, or a removed one, is not a tick (as merge-pr --tick).
  for (const f of [{ filename: 'docs/blueprint/rows/R-2.yaml', status: 'renamed', previous_filename: 'src/app.js' }, { filename: 'docs/blueprint/rows/R-2.yaml', status: 'removed' }]) {
    const moved = fakeRun({ commits: [C(TICK)], pulls: { [TICK]: [TICK_PR] }, files: { [TICK]: [...TICK_FILES, f] }, statuses: [] });
    check({ ...ENV, CHECK_SHA: TICK }, { run: moved.run });
    assert.equal(moved.created().length, 1, JSON.stringify(f));
  }
  // A Material verdict on it is never waved through as a tick.
  const red = fakeRun({ commits: [C(TICK)], pulls: { [TICK]: [TICK_PR] }, files: { [TICK]: TICK_FILES }, statuses: [ST('failure', 'owner', failedDescription(1))] });
  check({ ...ENV, CHECK_SHA: TICK }, { run: red.run });
  assert.match(red.created()[0].body, /carries a Material verdict/);
  // Nor when the statuses can't all be read, where reviewProblem stops before it looks for a Material verdict:
  // no reviewer login set, 100 or more statuses (one of them Material), or a list that could not be read.
  const MAT = ST('failure', 'owner', failedDescription(1));
  const unread = [
    [{ REVIEW_LOGINS: '' }, { statuses: [MAT] }, /no reviewer login is set/],
    [{}, { statuses: [MAT, ...Array.from({ length: 99 }, () => ({ context: 'ci', state: 'success' }))] }, /100 or more statuses/],
    [{}, { statuses: { message: 'Server Error' } }, /statuses that could not be read/], // a failed call stops the whole check (exit 1)
  ];
  for (const [env, o, said] of unread) {
    const f = fakeRun({ commits: [C(TICK)], pulls: { [TICK]: [TICK_PR] }, files: { [TICK]: TICK_FILES }, ...o });
    check({ ...ENV, ...env, CHECK_SHA: TICK }, { run: f.run });
    assert.equal(f.created().length, 1, String(said));
    assert.match(f.created()[0].body, said);
  }
  assert.equal(noMaterialVerdict([]), true);
  assert.equal(noMaterialVerdict([MAT]), false);
  assert.equal(noMaterialVerdict(null), false);
  assert.equal(isMaterial(MAT), true);
  assert.equal(isMaterial({ ...MAT, context: 'ci' }), false, 'only bob/review');
  assert.equal(isMaterial(ST('failure', 'owner', 'review could not finish')), false, 'a failure that is not a verdict');
  assert.equal(noMaterialVerdict(Array.from({ length: 100 }, () => ({ context: 'ci', state: 'success' }))), false);
  // A merge commit (two parents) is not a tick.
  const merged = fakeRun({ commits: [C(TICK, 2)], pulls: { [TICK]: [TICK_PR] }, files: { [TICK]: TICK_FILES }, statuses: [] });
  check({ ...ENV, CHECK_SHA: TICK }, { run: merged.run });
  assert.equal(merged.created().length, 1);
});

// D-060: the page builder refills <!-- blueprint:<kind> --> blocks in hand-written files, so a tick may carry such a
// file, but only when every change in it sits inside its blocks (rules.mjs diffConfinedToBlocks). TICK_PATHS is not widened.
const SPEC = 'docs/product-spec.md';
const specText = (rows, extra = '') => `# Product\n\nWhy it exists.${extra}\n\n<!-- blueprint:roadmap -->\n${rows}\n<!-- /blueprint:roadmap -->\n`;
test('D-060: a tick that refills a spec\'s roadmap block passes; one that edits outside the block, or adds a block, is flagged', () => {
  const before = specText('| R-1 | Drag | planned |');
  const cases = [
    ['refill only', specText('_No open roadmap row yet._'), 0],
    ['a line outside the block', specText('_No open roadmap row yet._', ' And a new claim.'), 1],
    ['a new block', `${specText('_No open roadmap row yet._')}\n<!-- blueprint:goal -->\nx\n<!-- /blueprint:goal -->\n`, 1],
  ];
  for (const [name, after, flagged] of cases) {
    // A direct push (no pull request)...
    const push = fakeRun({ commits: [C(TICK)], pulls: {}, files: { [TICK]: [...TICK_FILES, SPEC] }, contents: { [`${SPEC}@${BEFORE}`]: before, [`${SPEC}@${TICK}`]: after } });
    assert.equal(check({ ...ENV, CHECK_SHA: TICK }, { run: push.run, judge: diffConfinedToBlocks }), 0);
    assert.equal(push.created().length, flagged, `direct push, ${name}`);
    // ...and a merged tick pull request.
    const TICK_PR = { number: 9, merged_at: '2026-12-16T10:00:00Z', merge_commit_sha: TICK, head: { sha: sha('9'), ref: 'bob/tick-R-1-7', repo: { full_name: 'Acme/App' } } };
    const pr = fakeRun({ commits: [C(TICK)], pulls: { [TICK]: [TICK_PR] }, files: { [TICK]: [...TICK_FILES, SPEC] }, statuses: [], contents: { [`${SPEC}@${BEFORE}`]: before, [`${SPEC}@${TICK}`]: after } });
    check({ ...ENV, CHECK_SHA: TICK }, { run: pr.run, judge: diffConfinedToBlocks });
    assert.equal(pr.created().length, flagged, `tick pull request, ${name}`);
  }
  // A spec that could not be read is never a tick.
  const unread = fakeRun({ commits: [C(TICK)], pulls: {}, files: { [TICK]: [...TICK_FILES, SPEC] } });
  check({ ...ENV, CHECK_SHA: TICK }, { run: unread.run, judge: diffConfinedToBlocks });
  assert.equal(unread.created().length, 1);
  // With no judge (a product whose checkout has no rules.mjs), even a refill is not a tick.
  const nojudge = fakeRun({ commits: [C(TICK)], pulls: {}, files: { [TICK]: [...TICK_FILES, SPEC] }, contents: { [`${SPEC}@${BEFORE}`]: before, [`${SPEC}@${TICK}`]: specText('_No open roadmap row yet._') } });
  check({ ...ENV, CHECK_SHA: TICK }, { run: nojudge.run });
  assert.equal(nojudge.created().length, 1);
  assert.equal(tickPathsFrom(''), DEFAULT_TICK_PATHS, 'TICK_PATHS is not widened');
});
