// The after-merge flag: every commit a push adds is judged. A merged pull request's head needs a bob/review success
// from an expected login; a commit no pull request made may only be a roadmap tick; a forced push, a push with nothing
// to compare with, or any list too long to read whole is flagged. One issue names every offending commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTEXT, COMMITS_MAX, DEFAULT_TICK_PATHS, FILES_MAX, LOOKUPS, PASSED, STATUS_MAX,
  check, commitVerdict, issueFor, onlyTickFiles, pushProblem, reviewProblem,
} from './after-merge-check.mjs';
import { STATUS_CONTEXT } from '../../ao/review/stamp.mjs';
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
const PASS = passedDescription('reviewer');
const ST = (state, login = 'owner', description = state === 'success' ? PASS : '') => ({ context: 'bob/review', state, description, creator: { login } });
const C = (s, parents = 1) => ({ sha: s, parents: Array.from({ length: parents }, () => ({ sha: BEFORE })) });

test('one source: the context, the pass words and the Material words match the reviewer\'s', () => {
  assert.equal(CONTEXT, STATUS_CONTEXT);
  assert.equal(PASSED.source, PR_PASSED.source);
  assert.ok(PASSED.test(passedDescription('auditor')));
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
function fakeRun({ commits = [C(MERGE)], status = 'ahead', total = null, pulls = { [MERGE]: [PR] }, files = {}, statuses = [], open = [], fail = null, lateBy = 0 } = {}) {
  const calls = [];
  const lookups = {};
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (fail && a.includes(fail)) throw Object.assign(new Error('boom'), { stderr: 'HTTP 502' });
    let m = /^api repos\/acme\/app\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(a);
    if (m) return JSON.stringify({ status, total_commits: total ?? commits.length, commits });
    m = /^api repos\/acme\/app\/commits\/([0-9a-f]{40})\/pulls$/.exec(a);
    if (m) { lookups[m[1]] = (lookups[m[1]] ?? 0) + 1; return JSON.stringify(lookups[m[1]] > lateBy ? pulls[m[1]] ?? [] : []); }
    m = /^api repos\/acme\/app\/commits\/([0-9a-f]{40})\/statuses\?per_page=100$/.exec(a);
    if (m) return JSON.stringify(statuses);
    m = /^api repos\/acme\/app\/commits\/([0-9a-f]{40})$/.exec(a);
    if (m) return JSON.stringify({ files: (files[m[1]] ?? ['src/app.js']).map((filename) => ({ filename })) });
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
  assert.ok(!/run:.*\$\{\{/.test(yml), 'no value is pasted into the shell line');
});
