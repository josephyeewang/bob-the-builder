// The main tab's merge: only a head into the default branch, with green checks and a bob/review success the owner
// posted (and no Material verdict ever), merges, and the merge names that head.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../../shared/test-tmp.mjs';
import { sh } from '../../ao/blueprint/land-scenarios.test-helper.mjs';
import { FakeGitHub, REPO, sha, green, fakeIo } from '../../ao/gate/fake-world.test-helper.mjs';
import { failedDescription } from '../../ao/review/review.mjs';
import { main, mayMerge, mergeOne, parseArgs, approvalComment, mergeBody, rowsNamed, tickAfterMerge, rowClaim, rowProblem, tickFilesProblem, tickMergeBody, blockOnlyEdits, NO_ROW_MIN } from './merge-pr.mjs';
import { tickBranch, tickNoRow, isPushRefused, MERGE_MAY_CLEAR } from './tick-pr.mjs';
import { READY_SCRIPT, mergedArg, readyNext, runReady } from './ready-next.mjs';
import { nativeGh, MERGE_BASE } from './fake-native.test-helper.mjs';
import { passedDescription } from './pr.mjs';
import { spawnSync } from 'node:child_process';
import { landRoadmap } from '../../ao/blueprint/land-roadmap.mjs';
import { copyBlueprintTemplate } from '../../shared/blueprint-template.test-helper.mjs';

const STAMP = (state) => ({ __typename: 'StatusContext', context: 'bob/review', state });
const RUNNING = { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS' };
const HEAD = sha('a');

/** review: the bob/review statuses on the head, oldest first, as [state, { by, description }]. */
/** Every merge names its roadmap row, or says why it has none: the worlds below say "No row" unless a test gives a body. */
const NO_ROW = 'No row: a test change on no roadmap row';
function world(pr, { review = [['success']], ...settings } = {}) {
  const github = new FakeGitHub();
  github.addPr(REPO, { head: HEAD, checks: [...green(), STAMP('SUCCESS')], ...pr });
  const n = nativeGh(github, { body: NO_ROW, ...settings });
  for (const [state, o] of review) n.plant(REPO, HEAD, state, o);
  const out = [];
  return { github, n, io: { gh: n.gh }, out, print: (l) => out.push(l) };
}

test('green checks and the owner\'s bob/review success on the head: squash-merged with --match-head-commit that head', async () => {
  const w = world();
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
  const [call] = w.github.mergeCalls();
  // Minor 3: the squash commit's subject and body are named, so no commit message of the branch is carried into main.
  assert.deepEqual(call.args, ['pr', 'merge', '1', '--repo', REPO, '--squash', '--match-head-commit', HEAD, '--subject', 'A change (#1)', '--body', `Reviewed at ${HEAD.slice(0, 12)} (bob/review).`]);
  assert.match(w.out[0], /^Merged acme\/app#1 at aaaaaaa/);
});

test('M2: a bob/review success posted by any other login, such as the pull request\'s own workflow, is not trusted', async () => {
  for (const by of ['github-actions[bot]', 'a-collaborator']) {
    const w = world({}, { review: [['success', { by }]] });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.match(w.out[0], new RegExp(`posted by ${by.replace(/[[\]]/g, '\\$&')}, not by ${w.github.login}, so it is not trusted`));
    assert.equal(w.github.mergeCalls().length, 0);
  }
  // A forged success after the owner's red verdict can't hide it.
  const w = world({}, { review: [['failure', { description: failedDescription(1) }], ['success', { by: 'github-actions[bot]' }]] });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /has a Material verdict/);
});

test('a success counts only in a review\'s own words; a Tier 1 label asks for the auditor\'s pass', async () => {
  const words = world({}, { review: [['success', { description: 'all good' }]] });
  assert.equal(await mergeOne({ io: words.io, repo: REPO, n: 1, print: words.print }), 1);
  assert.match(words.out[0], /says "all good", not a review's pass/);
  const t1 = world({ labels: ['tier-1'] });
  assert.equal(await mergeOne({ io: t1.io, repo: REPO, n: 1, print: t1.print }), 1);
  assert.match(t1.out[0], /carries a Tier 1 label but was passed by the reviewer, not an audit: run review-pr\.mjs/);
  const audited = world({ labels: ['tier-1'] }, { review: [['success', { description: passedDescription('auditor', { base: 'main', mergeBase: MERGE_BASE }) }]] });
  assert.equal(await mergeOne({ io: audited.io, repo: REPO, n: 1, print: audited.print }), 0, audited.out.join('\n'));
});

test('refused, with the reason printed, when the head is unreviewed, failed, not green, cut, a draft, closed or off the default branch', async () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ __typename: 'CheckRun', name: `c${i}`, status: 'COMPLETED', conclusion: 'SUCCESS' }));
  const cases = [
    [{ checks: green() }, { review: [] }, /has not been reviewed: run review-pr\.mjs first/],
    [{}, { review: [['failure', { description: failedDescription(2) }]] }, /has a Material verdict: fix the findings/],
    [{}, { review: [['pending']] }, /is pending, not passed/],
    [{ checks: [RUNNING, STAMP('SUCCESS')] }, {}, /checks are not green on aaaaaaa: test is still running/],
    [{ checks: [STAMP('SUCCESS')] }, {}, /no checks have run on this commit/],
    [{ checks: many }, {}, /gh reads at most 100, so some may be missing/],
    [{ draft: true }, {}, /is a draft/],
    [{ state: 'MERGED' }, {}, /is merged, not open/],
    [{ base: 'release' }, {}, /targets release, not main \(pass --base release/],
  ];
  for (const [pr, settings, why] of cases) {
    const w = world(pr, settings);
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, JSON.stringify(pr));
    assert.match(w.out[0], why);
    assert.equal(w.github.mergeCalls().length, 0);
  }
  const w = world({ base: 'release' }, { review: [['success', { description: passedDescription('reviewer', { base: 'release', mergeBase: MERGE_BASE }) }]] });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, base: 'release', print: w.print }), 0, '--base names another target');
});

test('M1: a pass given on a stacked pull request\'s diff does not survive a retarget to main, nor a rewritten base', async () => {
  // #2 was passed on feat-a..feat-b, then retargeted to main, where it would merge all of feat-a too.
  const stacked = world({ base: 'main' }, { review: [['success', { description: passedDescription('reviewer', { base: 'feat-a', mergeBase: MERGE_BASE }) }]] });
  assert.equal(await mergeOne({ io: stacked.io, repo: REPO, n: 1, print: stacked.print }), 1);
  assert.match(stacked.out[0], /was passed on its diff against feat-a, not against main, which it targets now: run review-pr\.mjs/);
  assert.equal(stacked.github.mergeCalls().length, 0);
  // main moved on with other work: the diff that merges now starts later, inside the reviewed one.
  const later = sha('d');
  const moved = world({}, { mergeBases: { main: later }, ahead: [`${MERGE_BASE.slice(0, 12)}...${later}`] });
  assert.equal(await mergeOne({ io: moved.io, repo: REPO, n: 1, print: moved.print }), 0, moved.out.join('\n'));
  // main was rewritten: the merge base the pass names is no longer behind what would merge.
  const rewritten = world({}, { mergeBases: { main: later } });
  assert.equal(await mergeOne({ io: rewritten.io, repo: REPO, n: 1, print: rewritten.print }), 1);
  assert.match(rewritten.out[0], /was passed on its diff from ccccccc, which is not in what main would merge now \(from ddddddd\): run review-pr\.mjs/);
  assert.equal(rewritten.github.mergeCalls().length, 0);
});

test('--allow-no-checks: merges on the review alone only where no checks can appear', async () => {
  const w = world({ checks: [STAMP('SUCCESS')] });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, allowNoChecks: true, print: w.print }), 0, w.out.join('\n'));
  assert.equal(w.github.merges.length, 1);
  for (const [settings, why] of [[{ workflows: ['ci.yml'] }, /has workflow files at aaaaaaa/], [{ baseWorkflows: ['ci.yml'] }, /has workflow files on main/], [{ suites: 1 }, /1 check suite\(s\), so checks may still appear/]]) {
    const r = world({ checks: [STAMP('SUCCESS')] }, settings);
    assert.equal(await mergeOne({ io: r.io, repo: REPO, n: 1, allowNoChecks: true, print: r.print }), 1);
    assert.match(r.out[0], why);
    assert.equal(r.github.mergeCalls().length, 0);
  }
  assert.equal(mayMerge({ state: 'OPEN', draft: false, head: sha('b'), base: 'main', checks: [] }, { allowNoChecks: true, base: 'main', ci: { present: false } }).merge, false, 'still needs the review');
});

test('Material 1: a head whose commit message carries a CI skip marker is refused, though its checks look green', async () => {
  // A preview deploy's check is green, but GitHub ran no workflow on the head because of the marker.
  const preview = [{ __typename: 'StatusContext', context: 'Vercel', state: 'SUCCESS' }, STAMP('SUCCESS')];
  for (const message of ['Fix the total\n\n[Skip CI]', 'x [ci skip]', '[no ci] x', 'x [skip actions]', 'x [ACTIONS SKIP]', 'Fix\n\nskip-checks: true']) {
    const w = world({ checks: preview }, { messages: { [HEAD]: message } });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, message);
    assert.match(w.out[0], /the head commit aaaaaaa's message carries the CI skip marker .*Push a commit without the marker/);
    assert.equal(w.github.mergeCalls().length, 0);
  }
  const ok = world({ checks: preview }, { messages: { [HEAD]: 'skip ci for docs, no brackets; skip-checks: false' } });
  assert.equal(await mergeOne({ io: ok.io, repo: REPO, n: 1, print: ok.print }), 0, ok.out.join('\n'));
});

test('Minor 3: a title carrying a CI skip marker is refused, since the squash subject would carry it into main', async () => {
  const w = world({ title: 'Docs only [skip ci]' });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /its title carries the CI skip marker "\[skip ci\]".*Take the marker out of the title/);
  assert.equal(w.github.mergeCalls().length, 0);
});

test('GitHub refusing the merge (the head moved) is told, exit 1', async () => {
  const w = world();
  w.github.refuseMerge = true;
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /^Not merged: GitHub refused/);
});

test('arguments: owner/repo, a pull request number, --allow-no-checks and --base', async () => {
  assert.deepEqual(parseArgs(['a/b', '3', '--allow-no-checks']), { repo: 'a/b', n: 3, allowNoChecks: true });
  assert.deepEqual(parseArgs(['a/b', '3', '--base', 'release']), { repo: 'a/b', n: 3, allowNoChecks: false, base: 'release' });
  for (const bad of [[], ['a/b'], ['nope', '1'], ['a/b', '0'], ['a/b', '1', '--base'], ['a/b', '1', '--base', '--x']]) assert.ok(parseArgs(bad).error, JSON.stringify(bad));
  const w = world();
  assert.equal(await main(['x'], { io: w.io, print: w.print }), 1);
  assert.match(w.out[0], /usage: merge-pr\.mjs/);
});

const CI_ON_PRS = 'name: ci\non:\n  pull_request:\n  push:\n    branches: [main]\njobs: {}\n';
const ACTIONS_RUN = { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', workflowName: 'ci' };
/** The run GitHub lists for ci.yml on the head, for the pull_request event (actions/runs?head_sha=). */
const CI_RUN = { path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'success' };

test('#712 Minor 2: when a workflow at the head surely runs for the pull request, green checks with no run of it are refused', async () => {
  // A deploy preview's status is green, but no workflow started (a GITHUB_TOKEN push, or a fork awaiting approval).
  const preview = [{ __typename: 'StatusContext', context: 'Vercel', state: 'SUCCESS' }, STAMP('SUCCESS')];
  const w = world({ checks: preview }, { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS } });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /GitHub lists no finished, successful run of an expected workflow file on aaaaaaa for the event that runs it, from this pull request's own head branch and repository, though the workflow ci\.yml at aaaaaaa is expected \(it runs on every pull request into main\)/);
  assert.equal(w.github.mergeCalls().length, 0);
  const ran = world({ checks: [ACTIONS_RUN, ...preview], headOwner: 'acme' }, { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS }, runs: [CI_RUN] });
  assert.equal(await mergeOne({ io: ran.io, repo: REPO, n: 1, print: ran.print }), 0, ran.out.join('\n'));
  // A workflow that may rightly not run never blocks: push to main only (the after-merge template), or a paths filter.
  for (const text of ['on:\n  push:\n    branches: [main]\n', 'on:\n  pull_request:\n    paths:\n      - "skills/**"\n']) {
    const x = world({ checks: preview }, { workflows: ['x.yml'], workflowText: { 'x.yml': text } });
    assert.equal(await mergeOne({ io: x.io, repo: REPO, n: 1, print: x.print }), 0, `${text}\n${x.out.join('\n')}`);
  }
  assert.match(mayMerge({ state: 'OPEN', draft: false, head: HEAD, base: 'main', title: 't', checks: preview }, { base: 'main', message: 'x', body: NO_ROW }).why, /whether a GitHub Actions run is expected on its head was not read/);
});

test('#716 Material 2: a workflow only the base branch has requires no run, so a pull request that removes one is not deadlocked', async () => {
  const preview = [{ __typename: 'StatusContext', context: 'Vercel', state: 'SUCCESS' }, STAMP('SUCCESS')];
  const w = world({ checks: preview }, { baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS } });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
});

test('#716 Minor 1: a disabled workflow, Actions off for the repository, or either unread, requires no run', async () => {
  const preview = [{ __typename: 'StatusContext', context: 'Vercel', state: 'SUCCESS' }, STAMP('SUCCESS')];
  for (const settings of [{ workflowStates: { 'ci.yml': 'disabled_manually' } }, { actionsEnabled: false }, { actionsUnread: true }]) {
    const w = world({ checks: preview }, { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS }, ...settings });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, `${JSON.stringify(settings)}\n${w.out.join('\n')}`);
  }
});

test('#716 Minor 2, 3rd review Material: only a run of the expected file, for the event that runs it, finished well, counts', async () => {
  // A fork renamed ci.yml to `name: labeler`, the name of the base's pull_request_target workflow, which runs without
  // approval: its green run, and a check named like ci, stand in for nothing. Real CI is still awaiting approval.
  const settings = { workflows: ['ci.yml'], baseWorkflows: ['ci.yml', 'labeler.yml'], workflowText: { 'ci.yml': 'name: labeler\non: pull_request\n', 'labeler.yml': 'name: labeler\non: pull_request_target\n' } };
  const borrowed = { __typename: 'CheckRun', name: 'label', status: 'COMPLETED', conclusion: 'SUCCESS', workflowName: 'labeler' };
  const notThese = [
    [{ path: '.github/workflows/labeler.yml', event: 'pull_request_target' }],
    [{ path: '.github/workflows/ci.yml', event: 'pull_request_target' }],
    [{ path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'action_required' }],
    [{ path: '.github/workflows/ci.yml', event: 'pull_request', status: 'queued', conclusion: null }],
    [{ path: '.github/workflows/ci.yml', event: 'push' }],
  ];
  for (const runs of notThese) {
    // the head is known (headOwner), so each run is refused for its own path, event or status, not for want of a head
    const w = world({ checks: [borrowed, STAMP('SUCCESS')], headOwner: 'acme' }, { ...settings, runs });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, JSON.stringify(runs));
    assert.match(w.out[0], /GitHub lists no finished, successful run of an expected workflow file on aaaaaaa/);
    assert.equal(w.github.mergeCalls().length, 0);
  }
  // The run of ci.yml itself, for pull_request (its path may carry an @ref), does.
  const ok = world({ checks: [borrowed, STAMP('SUCCESS')], headOwner: 'acme' }, { ...settings, runs: [{ path: '.github/workflows/ci.yml@refs/pull/1/merge', event: 'pull_request' }] });
  assert.equal(await mergeOne({ io: ok.io, repo: REPO, n: 1, print: ok.print }), 0, ok.out.join('\n'));
  // Runs that can't be read refuse: the guard does not pass on a guess.
  const unread = world({ checks: [borrowed, STAMP('SUCCESS')] }, { ...settings, runsUnread: true });
  assert.equal(await mergeOne({ io: unread.io, repo: REPO, n: 1, print: unread.print }), 1);
  assert.match(unread.out[0], /read the workflow runs on aaaaaaa in acme\/app: gh failed/);
});

test('#716 Minor 3: a Material verdict posted while the pull request was checked stops the merge', async () => {
  const w = world();
  let views = 0;
  const gh = w.io.gh;
  w.io.gh = async (args, o) => {
    if (args[0] === 'pr' && args[1] === 'view' && args.at(-1).includes('baseRefName') && (views += 1) === 2) w.n.plant(REPO, HEAD, 'failure', { description: failedDescription(1) });
    return gh(args, o);
  };
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /aaaaaaa has a Material verdict: .*on a second reading, right before the merge\)\. Run this again\./);
  assert.equal(w.github.mergeCalls().length, 0);
});

test('#712 Minor 5: a retarget or a label change while the pull request was checked stops the merge', async () => {
  for (const [change, why] of [[(p) => { p.base = 'release'; }, /was retargeted from main to release while it was checked/], [(p) => { p.labels = ['tier-1']; }, /labels changed while it was checked/]]) {
    const w = world();
    let views = 0;
    const gh = w.io.gh;
    w.io.gh = async (args, o) => {
      const r = await gh(args, o);
      if (args[0] === 'pr' && args[1] === 'view' && args.at(-1).includes('baseRefName') && (views += 1) === 1) change(w.github.pr(REPO, 1));
      return r;
    };
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.match(w.out[0], why);
    assert.equal(w.github.mergeCalls().length, 0);
  }
});

const PREVIEW = [{ __typename: 'StatusContext', context: 'Vercel', state: 'SUCCESS' }, STAMP('SUCCESS')];

test('#716 2nd review Material: the pull_request trigger counts only when the base branch\'s copy says so too', async () => {
  // main narrowed ci.yml to a paths filter, or deleted it, after the pull request branched: the merge GitHub runs has
  // no such workflow for this change, so no run is required (and none will come).
  for (const settings of [{ baseWorkflowText: { 'ci.yml': 'on:\n  pull_request:\n    paths: ["src/**"]\n' }, baseWorkflows: ['ci.yml'] }, { baseWorkflows: [] }]) {
    const w = world({ checks: PREVIEW }, { workflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS }, ...settings });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, `${JSON.stringify(settings)}\n${w.out.join('\n')}`);
  }
  // Both copies say so: required, and the refusal says the base branch can be brought in.
  const both = world({ checks: PREVIEW }, { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS } });
  assert.equal(await mergeOne({ io: both.io, repo: REPO, n: 1, print: both.print }), 1);
  assert.match(both.out[0], /bring the base branch in/);
  // A push trigger is the head's alone: a same-repository head pushed to its branch needs a run whatever the base says.
  const push = world({ checks: PREVIEW, headOwner: 'acme' }, { workflows: ['ci.yml'], workflowText: { 'ci.yml': 'name: ci\non: push\n' } });
  assert.equal(await mergeOne({ io: push.io, repo: REPO, n: 1, print: push.print }), 1);
  assert.match(push.out[0], /it runs on every push to feature/);
});

test('#716 2nd review Minor 1: the owner\'s Material findings comment on the exact head stops the merge, at either reading', async () => {
  const comment = (head) => ({ author: { login: 'owner-login' }, body: `**Bob audit: 2 Material finding(s) on \`${head.slice(0, 7)}\`.** Fix what is below and push.\n\n1. **material**: x\n` });
  const w = world({ comments: [comment(HEAD)] });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /aaaaaaa has a findings comment from owner-login with 2 Material finding\(s\)/);
  const other = world({ comments: [comment(sha('b')), { author: { login: 'someone' }, body: comment(HEAD).body }] });
  assert.equal(await mergeOne({ io: other.io, repo: REPO, n: 1, print: other.print }), 0, 'another head\'s, or another login\'s, does not count');
  // Posted between the two readings.
  const late = world();
  let views = 0;
  const gh = late.io.gh;
  late.io.gh = async (args, o) => {
    if (args[0] === 'pr' && args[1] === 'view' && args.at(-1).includes('baseRefName') && (views += 1) === 2) late.github.pr(REPO, 1).comments = [comment(HEAD)];
    return gh(args, o);
  };
  assert.equal(await mergeOne({ io: late.io, repo: REPO, n: 1, print: late.print }), 1);
  assert.match(late.out[0], /aaaaaaa got a Material findings comment while it was checked/);
  assert.equal(late.github.mergeCalls().length, 0);
});

test('#716 2nd review Minor 2: a check gone red, or a base rewritten, between the readings stops the merge', async () => {
  for (const [change, why] of [
    [(w) => { w.github.pr(REPO, 1).checks = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }, STAMP('SUCCESS')]; }, /checks are not green.*on a second reading/],
    [(w) => { w.n.set.mergeBases.main = sha('d'); }, /which is not in what main would merge now.*on a second reading/],
  ]) {
    const w = world();
    let views = 0;
    const gh = w.io.gh;
    w.io.gh = async (args, o) => {
      if (args[0] === 'pr' && args[1] === 'view' && args.at(-1).includes('baseRefName') && (views += 1) === 2) change(w);
      return gh(args, o);
    };
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.match(w.out[0], why);
    assert.equal(w.github.mergeCalls().length, 0);
  }
});

test('#716 3rd review Minor 1: the very last reading before the merge must be the one decided on', async () => {
  const red = (w) => { w.github.pr(REPO, 1).checks = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }, STAMP('SUCCESS')]; };
  const comment = (w) => { w.github.pr(REPO, 1).comments = [{ author: { login: 'owner-login' }, body: '**Bob review: 1 Material finding(s) on `aaaaaaa`.** Fix.\n\n1. **material**: x\n' }]; };
  const retarget = (w) => { w.github.pr(REPO, 1).base = 'release'; };
  for (const [change, why] of [[red, /the checks on aaaaaaa changed just before the merge/], [comment, /got a Material findings comment just before the merge/], [retarget, /retargeted from main to release just before the merge/]]) {
    const w = world();
    let views = 0;
    const gh = w.io.gh;
    w.io.gh = async (args, o) => {
      if (args[0] === 'pr' && args[1] === 'view' && args.at(-1).includes('baseRefName') && (views += 1) === 3) change(w);
      return gh(args, o);
    };
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
    assert.match(w.out[0], why);
    assert.equal(w.github.mergeCalls().length, 0);
    // That reading is the very last call before the merge.
    const views3 = w.github.calls.map((c, k) => [c.args, k]).filter(([a]) => a[0] === 'pr' && a[1] === 'view');
    assert.equal(views3.length, 3);
  }
  const w = world();
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
  const calls = w.github.calls.map((c) => c.args.slice(0, 2).join(' '));
  assert.deepEqual(calls.slice(-2), ['pr view', 'pr merge'], 'the last reading comes right before the merge');
});

test('#716 2nd review Minor 3: a fork\'s pull request into a private repository needs a run only if forks may run workflows', async () => {
  const fork = { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS }, private: true };
  for (const forkRuns of [undefined, false]) {
    const w = world({ checks: PREVIEW, headOwner: 'someone-else' }, { ...fork, forkRuns });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, `${forkRuns}\n${w.out.join('\n')}`);
  }
  const allowed = world({ checks: PREVIEW, headOwner: 'someone-else' }, { ...fork, forkRuns: true });
  assert.equal(await mergeOne({ io: allowed.io, repo: REPO, n: 1, print: allowed.print }), 1);
  assert.match(allowed.out[0], /GitHub lists no finished, successful run of an expected workflow file/);
});

test('#716 review Minor 1: a run on the same head from another pull request (another branch) does not count for this one', async () => {
  const settings = { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': CI_ON_PRS } };
  const other = world({ checks: PREVIEW, headOwner: 'acme' }, { ...settings, runs: [{ ...CI_RUN, head_branch: 'feature-into-release' }] });
  assert.equal(await mergeOne({ io: other.io, repo: REPO, n: 1, print: other.print }), 1);
  assert.match(other.out[0], /GitHub lists no finished, successful run of an expected workflow file on aaaaaaa/);
  assert.equal(other.github.mergeCalls().length, 0);
  const own = world({ checks: PREVIEW, headOwner: 'acme' }, { ...settings, runs: [CI_RUN] });
  assert.equal(await mergeOne({ io: own.io, repo: REPO, n: 1, print: own.print }), 0, own.out.join('\n'));
});

test('#716 review Minor 2: the owner\'s findings comment on the head in a sibling pull request from the same branch stops the merge', async () => {
  // The head was reviewed in #2 (closed since), from the same branch; review-pr reads #2's comments, and so must merge.
  const w = world();
  w.github.addPr(REPO, { number: 2, state: 'CLOSED', head: HEAD, comments: [{ author: { login: w.github.login }, body: '**Bob review: 1 Material finding(s) on `aaaaaaa`.** Fix what is below and push.\n\n1. **material**: x\n' }] });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /aaaaaaa has a findings comment from owner-login with 1 Material finding\(s\)/);
  assert.equal(w.github.mergeCalls().length, 0);
  // Another owner's fork with a branch of the same name is another change: its comments do not count.
  const fork = world();
  fork.github.addPr(REPO, { number: 2, state: 'CLOSED', head: HEAD, headOwner: 'someone-else', comments: [{ author: { login: fork.github.login }, body: '**Bob review: 1 Material finding(s) on `aaaaaaa`.** Fix.\n\n1. **material**: x\n' }] });
  assert.equal(await mergeOne({ io: fork.io, repo: REPO, n: 1, print: fork.print }), 0, fork.out.join('\n'));
});

test('#716 review Cosmetic: mayMerge reads the comments it is given (the same-branch set), else the view\'s own', () => {
  const view = { state: 'OPEN', draft: false, head: HEAD, base: 'main', title: 't', number: 1, checks: [STAMP('SUCCESS')], comments: [] };
  const sibling = [{ author: 'me', body: '**Bob review: 1 Material finding(s) on `aaaaaaa`.** Fix.\n\n1. **material**: x\n' }];
  assert.match(mayMerge(view, { base: 'main', login: 'me', message: 'x', allowNoChecks: true, ci: { present: false }, comments: sibling, body: NO_ROW }).why, /has a findings comment from me/);
});

// Card S (D-045): an ask-first change waits for the owner's yes, read from the pass on exactly the reviewed head.
const PASS_ASK = (ask) => ({ description: passedDescription('reviewer', { base: 'main', mergeBase: MERGE_BASE, ask }) });
const OLD_PASS = { description: `0 Material on this commit (reviewer) base=main@${MERGE_BASE.slice(0, 12)}` };
const YES = 'Yes, go ahead and delete the old page.\nShip it.';
const commentsOn = (w) => w.github.pr(REPO, 1).comments;

test('Card S: a pass naming an ask-first kind is refused without the owner\'s words, in plain words, and nothing is posted', async () => {
  const cases = [
    [{}, PASS_ASK(['deletes']), /\(deletes \(the reviewer says so\)\)/],
    [{}, PASS_ASK(['public pages', 'messages to people']), /\(public pages \(the reviewer says so\); messages to people \(the reviewer says so\)\)/],
    [{}, PASS_ASK(null), /\(unclassified \(the reviewer did not say whether it is ask-type\)\)/],
    [{}, OLD_PASS, /\(unclassified \(the reviewer did not say whether it is ask-type\); its review was posted before reviews recorded the ask-first kinds\)/],
    [{ labels: ['ask:production'] }, PASS_ASK([]), /\(production settings or data \(label ask:production\)\)/],
    // Minor 2 / review Material: the reviewer's ask=none does not clear a change the shared definition calls ask-first.
    [{ files: [{ status: 'removed', filename: 'docs/old.md' }, { status: 'modified', filename: 'src/app.js' }] }, PASS_ASK([]), /\(deletes \(removes docs\/old\.md\)\)/],
    [{ files: [{ status: 'added', filename: 'db/migrations/0042_add_total.sql' }] }, PASS_ASK([]), /\(production settings or data \(touches db\/migrations\/0042_add_total\.sql\)\)/],
    [{ files: [{ status: 'modified', filename: 'vercel.json' }] }, PASS_ASK([]), /\(production settings or data \(touches vercel\.json\)\)/],
  ];
  for (const [pr, review, why] of cases) {
    const w = world(pr, { review: [['success', review]] });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, review.description);
    assert.match(w.out[0], /^Not merged: acme\/app#1: This change needs the owner's yes first \(.*\)\. Ask the owner; then re-run with --owner-approved "the owner's words"\.$/);
    assert.match(w.out[0], why);
    assert.equal(w.github.mergeCalls().length, 0);
    assert.equal(commentsOn(w).length, 0, 'no approval is recorded without his words');
  }
});

test('Card S: with --owner-approved, his words, the date and the head are recorded on the pull request, then it merges', async () => {
  const github = new FakeGitHub({ now: () => new Date('2026-12-07T10:00:00Z') });
  github.addPr(REPO, { head: HEAD, checks: [...green(), STAMP('SUCCESS')] });
  const n = nativeGh(github, { body: NO_ROW });
  n.plant(REPO, HEAD, 'success', PASS_ASK(['deletes']));
  const out = [];
  assert.equal(await mergeOne({ io: { gh: n.gh, now: github.now }, repo: REPO, n: 1, ownerApproved: YES, print: (l) => out.push(l) }), 0, out.join('\n'));
  const [c] = github.pr(REPO, 1).comments;
  assert.equal(c.body, approvalComment({ words: YES, head: HEAD, date: '2026-12-07T10:00:00.000Z', reason: 'deletes (the reviewer says so)' }));
  assert.ok(c.body.includes('> Yes, go ahead and delete the old page.\n> Ship it.'), 'his words, verbatim');
  assert.ok(c.body.includes(HEAD) && c.body.includes('2026-12-07T10:00:00.000Z'));
  const i = github.calls.findIndex((x) => x.args[0] === 'pr' && x.args[1] === 'comment');
  const j = github.calls.findIndex((x) => x.args[0] === 'pr' && x.args[1] === 'merge');
  assert.ok(i >= 0 && i < j, 'recorded before the merge');
  assert.equal(github.mergeCalls()[0].args.at(-1), mergeBody(HEAD, 'deletes (the reviewer says so)'));
  assert.match(out[0], /^Merged acme\/app#1 at aaaaaaa \(reviewed, checks green, the owner's yes recorded\)/);
});

test('Card S: a pass that names no ask-first kind merges as before, and --owner-approved then posts nothing', async () => {
  for (const ownerApproved of [null, YES]) {
    const w = world({}, { review: [['success', PASS_ASK([])]] });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, ownerApproved, print: w.print }), 0, w.out.join('\n'));
    assert.equal(commentsOn(w).length, 0);
    assert.equal(w.github.mergeCalls()[0].args.at(-1), mergeBody(HEAD));
  }
});

test('Card S review Material: a change that removes a file, or adds a migration, passed with ask=none, merges only with the owner\'s words', async () => {
  for (const [files, reason] of [
    [[{ status: 'removed', filename: 'docs/old.md' }], 'deletes (removes docs/old.md)'],
    [[{ status: 'added', filename: 'db/migrations/0042_add_total.sql' }], 'production settings or data (touches db/migrations/0042_add_total.sql)'],
  ]) {
    const refused = world({ files }, { review: [['success', PASS_ASK([])]] });
    assert.equal(await mergeOne({ io: refused.io, repo: REPO, n: 1, print: refused.print }), 1);
    assert.match(refused.out[0], /This change needs the owner's yes first/);
    assert.equal(refused.github.mergeCalls().length, 0);
    const w = world({ files }, { review: [['success', PASS_ASK([])]] });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, ownerApproved: YES, print: w.print }), 0, w.out.join('\n'));
    assert.ok(commentsOn(w)[0].body.includes(`Why it needed his yes: ${reason}.`), commentsOn(w)[0].body);
    assert.equal(w.github.mergeCalls()[0].args.at(-1), mergeBody(HEAD, reason));
  }
  // The list of changed files that can't be read counts as ask-first, never as routine.
  const unread = world({}, { review: [['success', PASS_ASK([])]] });
  const io = { gh: async (args, o) => (/\/pulls\/\d+\/files/.test(args[2] ?? '') ? { code: 1, stdout: '', stderr: 'HTTP 502' } : unread.n.gh(args, o)) };
  assert.equal(await mergeOne({ io, repo: REPO, n: 1, print: unread.print }), 1);
  assert.match(unread.out[0], /unknown \(the list of changed files could not be read: files of acme\/app#1: gh failed \(1\)\)/);
});

test('Card S: the owner\'s yes that cannot be recorded stops the merge', async () => {
  const w = world({}, { review: [['success', PASS_ASK(['deletes'])]] });
  const io = { gh: async (args, o) => (args[0] === 'pr' && args[1] === 'comment' ? { code: 1, stdout: '', stderr: 'HTTP 502' } : w.n.gh(args, o)) };
  assert.equal(await mergeOne({ io, repo: REPO, n: 1, ownerApproved: YES, print: w.print }), 1);
  assert.match(w.out[0], /the owner's yes could not be recorded on the pull request \(HTTP 502\)/);
  assert.equal(w.github.mergeCalls().length, 0);
});

test('Card S: mayMerge waits on the ask-first reasons it is given, and refuses when they were not read', () => {
  const view = { state: 'OPEN', draft: false, head: HEAD, base: 'main', title: 't', number: 1, checks: [STAMP('SUCCESS')], comments: [], labels: [] };
  const facts = { base: 'main', login: 'owner-login', message: 'x', allowNoChecks: true, ci: { present: false }, body: NO_ROW, review: { state: 'SUCCESS', by: 'owner-login', materialSeen: false, materialVerdicts: [], ...PASS_ASK([]) } };
  assert.equal(mayMerge(view, { ...facts, ask: [] }).merge, true);
  assert.equal(mayMerge(view, { ...facts, ask: ['deletes (removes a)'] }).merge, false);
  assert.equal(mayMerge(view, { ...facts, ask: ['deletes (removes a)', 'x'], ownerApproved: 'yes' }).askFirst, 'deletes (removes a); x');
  assert.match(mayMerge(view, facts).why, /whether it is a change the owner asks to approve first was not read/);
});

test('Card S: --owner-approved takes the owner\'s words; empty, missing, a flag or given twice is refused', async () => {
  assert.deepEqual(parseArgs(['a/b', '3', '--owner-approved', YES]), { repo: 'a/b', n: 3, allowNoChecks: false, ownerApproved: YES });
  assert.deepEqual(parseArgs(['--owner-approved=yes do it', 'a/b', '3', '--base', 'release']), { repo: 'a/b', n: 3, allowNoChecks: false, base: 'release', ownerApproved: 'yes do it' });
  for (const bad of [['a/b', '1', '--owner-approved'], ['a/b', '1', '--owner-approved', '  '], ['a/b', '1', '--owner-approved', '--base', 'x'], ['a/b', '1', '--owner-approved='], ['a/b', '1', '--owner-approved', 'a', '--owner-approved', 'b']]) {
    assert.match(parseArgs(bad).error ?? '', /owner-approved/, JSON.stringify(bad));
  }
  const w = world({}, { review: [['success', PASS_ASK(['deletes'])]] });
  assert.equal(await main(['acme/app', '1', '--owner-approved', YES], { io: w.io, print: w.print }), 0, w.out.join('\n'));
  assert.equal(commentsOn(w).length, 1);
});

// ── tick on merge: the row the description names is marked done on main in one follow-up commit ──────────────────────
const MERGED = sha('9');
const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** A merge world whose repository is a real bare git remote: with the Blueprint template, or (blueprint: false) without. */
async function tickWorld({ body, blueprint = true, extraRows = [], refuseMain = false, spec = false } = {}) {
  const w = world({}, { body });
  w.github.mergeCommitFor = () => MERGED;
  const t = tempDir('orch-native-mergetick-');
  const bare = join(t, 'remotes', 'acme', 'app');
  mkdirSync(bare, { recursive: true });
  await sh(['init', '-q', '--bare', '-b', 'main', bare]);
  const seed = join(t, 'seed');
  await sh(['init', '-q', '-b', 'main', seed]);
  if (spec) {
    // D-060: a project whose spec shows the open rows through a blueprint:roadmap block, filled by the page builder.
    copyBlueprintTemplate(seed);
    const row = join(seed, 'docs', 'blueprint', 'rows', 'R-M1-1.yaml');
    writeFileSync(row, readFileSync(row, 'utf8').replace(/^what: .*$/m, 'what: "Drag a task to another day"'));
    writeFileSync(join(seed, 'docs', 'product-spec.md'), '# Product\n\nWhy it exists.\n\n<!-- blueprint:roadmap -->\n<!-- /blueprint:roadmap -->\n');
    const r = spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'render-blueprint.mjs'), seed, '--now', '2026-12-07T09:00:00.000Z', '--out', join(t, 'pages')], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  } else if (blueprint) cpSync(join(BOB, 'templates', 'blueprint-roadmap'), join(seed, 'docs', 'blueprint'), { recursive: true });
  for (const id of extraRows) {
    const rows = join(seed, 'docs', 'blueprint', 'rows');
    writeFileSync(join(rows, `${id}.yaml`), readFileSync(join(rows, 'R-M1-1.yaml'), 'utf8').replace('id: R-M1-1', `id: ${id}`));
  }
  writeFileSync(join(seed, 'app.js'), 'export const x = 1;\n');
  await sh(['-C', seed, 'add', '.']);
  await sh(['-C', seed, 'commit', '-q', '-m', 'base']);
  await sh(['-C', seed, 'push', '-q', bare, 'main:main']);
  // A repository rule, as GitHub's "main needs a pull request": every push to main is refused; other branches take pushes.
  if (refuseMain) {
    writeFileSync(join(bare, 'hooks', 'pre-receive'), '#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = "refs/heads/main" ]; then echo "GH013: Repository rule violations found for refs/heads/main" >&2; exit 1; fi\ndone\nexit 0\n');
    chmodSync(join(bare, 'hooks', 'pre-receive'), 0o755);
  }
  const io = { ...fakeIo({ github: w.github }), gh: w.n.gh, tmpdir: () => t };
  const head = () => sh(['-C', bare, 'rev-parse', 'main']);
  return { ...w, io, bare, head, before: await head(), tick: { gitUrl: join(t, 'remotes', '{repo}'), now: () => '2026-12-07T10:00:00.000Z' } };
}

test('tick on merge: a "Row: R-…" line in the description marks that row done on main, in one roadmap-only commit', async () => {
  const w = await tickWorld({ body: 'Builds the export.\n\nRow: R-M1-1\n' });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick: w.tick }), 0, w.out.join('\n'));
  assert.equal(w.github.mergeCalls().length, 1);
  assert.match(w.out[1], new RegExp(`^Row R-M1-1 ticked done on main: merged acme/app#1 at ${MERGED.slice(0, 12)} \\(commit [0-9a-f]{7}\\)`));
  const row = await sh(['-C', w.bare, 'show', 'main:docs/blueprint/rows/R-M1-1.yaml']);
  assert.match(row, /^status: "done"$/m);
  assert.match(row, /^date: "2026-12-07"$/m);
  assert.ok(row.includes(`- "merged acme/app#1 at ${MERGED.slice(0, 12)}"`), row);
  const changed = (await sh(['-C', w.bare, 'diff', '--name-only', w.before, 'main'])).split('\n').sort();
  assert.deepEqual(changed, ['docs/blueprint/BLUEPRINT-deck.html', 'docs/blueprint/BLUEPRINT.md', 'docs/blueprint/rows/R-M1-1.yaml'], 'only the files after-merge-check lets through (TICK_PATHS)');
  assert.equal(await sh(['-C', w.bare, 'log', '-1', '--format=%s', 'main']), 'Roadmap: R-M1-1 done (acme/app#1)');
  // Ticking the same pull request again changes nothing.
  const again = [];
  assert.deepEqual(await tickAfterMerge({ io: w.io, repo: REPO, n: 1, into: 'main', print: (l) => again.push(l), tick: w.tick }), { ticked: true, id: 'R-M1-1', ids: ['R-M1-1'], already: true });
  assert.match(again[0], /^Row R-M1-1 was already done for acme\/app#1; nothing changed\.$/);
});

test('tick on merge: a row that is not there, or none named, never blocks the merge, and one line says no row was ticked', async () => {
  const missing = await tickWorld({ body: 'Row: R-M9-9' });
  assert.equal(await mergeOne({ io: missing.io, repo: REPO, n: 1, print: missing.print, tick: missing.tick }), 0);
  assert.equal(missing.github.mergeCalls().length, 1);
  assert.match(missing.out[0], /^Merged acme\/app#1/);
  assert.match(missing.out[1], /^Row R-M9-9 not ticked: the roadmap row R-M9-9 isn't in docs\/blueprint\/rows\. The merge stands; tick it by hand: node orchestrate\/native\/review\/tick-row-native\.mjs .* R-M9-9 --pr acme\/app#1 --sha 9{40}$/);
  assert.equal(await missing.head(), missing.before, 'nothing pushed');
  // The merge itself needs a row line now; a tick that finds none (the description changed after the merge) says so.
  const none = await tickWorld({ body: 'No row here.' });
  const out = [];
  assert.deepEqual(await tickAfterMerge({ io: none.io, repo: REPO, n: 1, into: 'main', print: (l) => out.push(l), tick: none.tick }), { ticked: false, why: 'none' });
  assert.deepEqual(out, ['No roadmap row ticked: acme/app#1 names none (a "Row: R-…" line in its description).']);
  const reasoned = await tickWorld({ body: 'No row: a fix to the review timer itself' });
  assert.equal(await mergeOne({ io: reasoned.io, repo: REPO, n: 1, print: reasoned.print, tick: reasoned.tick }), 0);
  assert.equal(reasoned.out[1], 'No roadmap row: a fix to the review timer itself');
  assert.equal(await reasoned.head(), reasoned.before);
});

test('tick on merge: a product with no Blueprint merges, with a clear note to run /bob UPGRADE first', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1', blueprint: false });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick: w.tick }), 0);
  assert.equal(w.github.mergeCalls().length, 1);
  assert.equal(w.out[1], 'No roadmap row ticked: acme/app has no Blueprint (docs/blueprint/blueprint.yaml), so there is no roadmap to add a row to. Run /bob UPGRADE in that project first.');
  assert.equal(await w.head(), w.before);
});

test('tick on merge: GitHub naming no merge commit, or an unreadable description, leaves the merge and prints the hand command', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1' });
  w.github.mergeCommitFor = () => null;
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick: w.tick }), 0);
  assert.match(w.out[1], /^Row R-M1-1 not ticked: GitHub did not name acme\/app#1's merge commit\. Tick it by hand: /);
  const out = [];
  const r = await tickAfterMerge({ io: { gh: async () => ({ code: 1, stdout: '', stderr: 'HTTP 502' }) }, repo: REPO, n: 1, into: 'main', print: (l) => out.push(l) });
  assert.equal(r.ticked, false);
  assert.match(out[0], /^No roadmap row ticked: .*If it names a row, tick it by hand/);
});

test('the row line: "Row: R-…" on a line of its own, any letter case, each id once', () => {
  assert.deepEqual(rowsNamed('Row: R-M1-2\n  row:R-M1-2  \nRow: R-M2-1 and more\nThe Row: R-M3-1\nRow: R-M4-x_1.b'), ['R-M1-2', 'R-M4-x_1.b']);
  assert.deepEqual(rowsNamed(''), []);
  assert.deepEqual(rowsNamed('Card: idea/C-1 (roadmap row R-M1-1).'), [], 'the AO card line is not the native convention');
});

// ── every merge names its roadmap row (R-RG-2) ─────────────────────────────────────────────────────────────────────────
test('R-RG-2: a description with no "Row: R-…" line is refused, saying exactly what to add; "No row: <reason>" is the way out', async () => {
  for (const body of ['Builds the export.', '', 'Row: none', 'No row: n/a', 'The Row: R-M1-1 inline']) {
    const w = world({}, { body });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, body);
    assert.match(w.out[0], /Add a line of its own to the pull request's description: "Row: R-<id>" .*or, for work on no row, "No row: <why, in at least 10 characters>"/, body);
    assert.equal(w.github.mergeCalls().length, 0);
  }
  const short = world({}, { body: 'No row: tiny' });
  await mergeOne({ io: short.io, repo: REPO, n: 1, print: short.print });
  assert.match(short.out[0], /its "No row:" line gives too short a reason \("tiny"\)/);
  // A reason of NO_ROW_MIN characters or more merges, and the merge prints it.
  const ok = world({}, { body: 'Fixes a typo.\n\nNo row: a typo fix in the README' });
  assert.equal(await mergeOne({ io: ok.io, repo: REPO, n: 1, print: ok.print, next: { exists: () => false } }), 0, ok.out.join('\n'));
  assert.deepEqual(ok.out.slice(1), ['No roadmap row: a typo fix in the README']);
  assert.equal(NO_ROW_MIN, 10);
  assert.deepEqual(rowClaim('Row: R-A-1\nNo row: also something else'), { rows: ['R-A-1'], noRow: 'also something else', short: null });
  assert.equal(rowProblem('Row: R-A-1'), null);
  assert.match(rowProblem(null), /description was not read/);
  // The description is read on each decision, so it counts as it stands right before the merge.
  assert.match(mayMerge({ state: 'OPEN', draft: false, head: HEAD, base: 'main', title: 't', checks: [] }, { base: 'main', message: 'x', body: 'nothing' }).why, /names no roadmap row/);
});

test('R-RG-2: every row the description names is ticked, in one roadmap-only commit', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1\nRow: R-M1-2', extraRows: ['R-M1-2'] });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick: w.tick, next: { exists: () => false } }), 0, w.out.join('\n'));
  const lines = w.out[1].split('\n');
  assert.match(lines[0], /^Row R-M1-1 ticked done on main: merged acme\/app#1 at 9{12} \(commit [0-9a-f]{7}\)/);
  assert.match(lines[1], /^Row R-M1-2 ticked done on main: /);
  for (const id of ['R-M1-1', 'R-M1-2']) assert.match(await sh(['-C', w.bare, 'show', `main:docs/blueprint/rows/${id}.yaml`]), /^status: "done"$/m);
  assert.equal(await sh(['-C', w.bare, 'rev-list', '--count', `${w.before}..main`]), '1');
  assert.equal(await sh(['-C', w.bare, 'log', '-1', '--format=%s', 'main']), 'Roadmap: R-M1-1, R-M1-2 done (acme/app#1)');
  // One row that is not there never stops the others.
  const part = await tickWorld({ body: 'Row: R-M1-1\nRow: R-M9-9' });
  assert.equal(await mergeOne({ io: part.io, repo: REPO, n: 1, print: part.print, tick: part.tick, next: { exists: () => false } }), 0);
  assert.match(part.out[1], /^Row R-M1-1 ticked done on main: [\s\S]*\nRow R-M9-9 not ticked: the roadmap row R-M9-9 isn't in docs\/blueprint\/rows\. The merge stands; tick it by hand: /);
});

// ── the tick lands even when main refuses direct pushes (R-RG-2) ──────────────────────────────────────────────────────
/**
 * The gh calls of a tick pull request, on a tick world: main's head and a new branch read and made in the bare remote,
 * the pull request opened in the fake (its files from git, its checks `checks()` on each reading).
 */
function tickPrGh(w, { checks = () => green(), mergeRefusal = null } = {}) {
  const base = w.io.gh;
  const made = {};
  const ok = (v) => ({ code: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
  w.io.gh = async (args, o) => {
    const opt = (k) => args[args.indexOf(k) + 1];
    if (args[0] === 'api' && args[1] === `repos/${REPO}/git/ref/heads/main`) return ok(`${await sh(['-C', w.bare, 'rev-parse', 'main'])}\n`);
    if (args[0] === 'api' && args[2] === 'POST' && args[3] === `repos/${REPO}/git/refs`) {
      const ref = args[5].slice('ref='.length);
      if ((await sh(['-C', w.bare, 'for-each-ref', ref])).trim()) return { code: 1, stdout: '', stderr: 'gh: Reference already exists (HTTP 422)' };
      await sh(['-C', w.bare, 'update-ref', ref, args[7].slice('sha='.length)]);
      made.branch = ref.slice('refs/heads/'.length);
      return ok('{}');
    }
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('--head') && opt('--state') === 'open') return ok([]);
    if (args[0] === 'pr' && args[1] === 'create') {
      const branch = opt('--head');
      const head = await sh(['-C', w.bare, 'rev-parse', branch]);
      const files = (await sh(['-C', w.bare, 'diff', '--name-status', 'main', branch])).split('\n').map((l) => l.split('\t')).map(([st, filename]) => ({ status: st === 'D' ? 'removed' : 'modified', filename }));
      w.github.addPr(REPO, { number: 2, head, branch, headOwner: 'acme', title: opt('--title'), checks: [], files });
      Object.defineProperty(w.github.pr(REPO, 2), 'checks', { get: checks, configurable: true });
      made.body = o.input;
      made.args = args;
      return ok(`https://github.com/${REPO}/pull/2\n`);
    }
    if (args[0] === 'pr' && args[1] === 'view' && args[2] === '2' && args.at(-1) === 'body') return ok({ body: made.body });
    if (mergeRefusal && args[0] === 'pr' && args[1] === 'merge' && args[2] === '2') { made.refused = (made.refused ?? 0) + 1; return { code: 1, stdout: '', stderr: mergeRefusal }; }
    return base(args, o);
  };
  return made;
}

test('R-RG-2: main refuses the direct push, so the tick goes to a pull request that merges on green checks, with no review', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1', refuseMain: true });
  const made = tickPrGh(w);
  let t = 0;
  const tick = { ...w.tick, sleep: async (ms) => { t += ms; }, clock: () => t };
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick, next: { exists: () => false } }), 0, w.out.join('\n'));
  assert.equal(await w.head(), w.before, 'nothing was pushed to main');
  assert.equal(made.branch, tickBranch(['R-M1-1'], 1));
  assert.equal(made.branch, 'bob/tick-R-M1-1-1');
  assert.match(await sh(['-C', w.bare, 'show', `${made.branch}:docs/blueprint/rows/R-M1-1.yaml`]), /^status: "done"$/m);
  assert.deepEqual((await sh(['-C', w.bare, 'diff', '--name-only', 'main', made.branch])).split('\n').sort(), ['docs/blueprint/BLUEPRINT-deck.html', 'docs/blueprint/BLUEPRINT.md', 'docs/blueprint/rows/R-M1-1.yaml']);
  assert.ok(made.body.split('\n').includes(tickNoRow(1)), made.body);
  assert.equal(tickNoRow(1), 'No row: roadmap tick for #1');
  assert.deepEqual(made.args.slice(0, 8), ['pr', 'create', '--repo', REPO, '--base', 'main', '--head', made.branch]);
  const merges = w.github.mergeCalls();
  assert.equal(merges.length, 2, 'the change, then its tick');
  const tickHead = await sh(['-C', w.bare, 'rev-parse', made.branch]);
  assert.deepEqual(merges[1].args, ['pr', 'merge', '2', '--repo', REPO, '--squash', '--match-head-commit', tickHead, '--subject', 'Roadmap: R-M1-1 done (acme/app#1) (#2)', '--body', tickMergeBody(tickHead)]);
  const said = w.out.join('\n');
  assert.match(said, /main refuses direct pushes, so the tick went to acme\/app#2 \(branch bob\/tick-R-M1-1-1\); waiting up to 45 minutes for its checks\./);
  assert.match(said, /Merged acme\/app#2 at [0-9a-f]{7} \(a roadmap tick, checks green\)\./);
  assert.match(said, /Row R-M1-1 ticked done on main: merged acme\/app#1 at 9{12} through acme\/app#2\./);
  assert.equal(t, 0, 'green at once: no wait');
});

test('R-RG-2: a tick pull request whose checks keep running is left open after 45 minutes, its number and the command said', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1', refuseMain: true });
  tickPrGh(w, { checks: () => [RUNNING] });
  let t = 0;
  let naps = 0;
  const tick = { ...w.tick, sleep: async (ms) => { t += ms; naps += 1; }, clock: () => t };
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick, next: { exists: () => false } }), 0, 'the merge itself stands');
  assert.equal(w.github.mergeCalls().length, 1, 'only the change merged');
  assert.ok(t <= 45 * 60_000 && naps === 90, `${t} ${naps}`);
  assert.match(w.out.at(-1), /^Row R-M1-1 not ticked yet: acme\/app#2 was not merged within 45 minutes \(test is still running\)\. The merge stands\. The tick pull request acme\/app#2 is left open: merge it once its checks pass with node orchestrate\/native\/review\/merge-pr\.mjs acme\/app 2 --tick$/);
});

test('R-RG-2: a tick pull request with a failed check is left open at once', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1', refuseMain: true });
  tickPrGh(w, { checks: () => [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] });
  let t = 0;
  const tick = { ...w.tick, sleep: async (ms) => { t += ms; }, clock: () => t };
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick, next: { exists: () => false } }), 0);
  assert.equal(t, 0);
  assert.match(w.out.at(-1), /^Row R-M1-1 not ticked yet: acme\/app#2 has a failed check \(test ended failure\)\. The merge stands\. The tick pull request acme\/app#2 is left open/);
  assert.equal(isPushRefused('the push to main was refused: ! [remote rejected] HEAD -> main (push declined due to repository rule violations)'), true);
  assert.equal(isPushRefused('main kept moving: the push was refused 4 times'), false, 'a race is retried by land-roadmap itself, not sent to a pull request');
});

test('R-RG-2: a merge refusal that waiting will not change (a required review) stops at once, with its reason', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1', refuseMain: true });
  const made = tickPrGh(w, { mergeRefusal: 'GraphQL: At least 1 approving review is required by reviewers with write access. (mergePullRequest)' });
  let t = 0;
  const tick = { ...w.tick, sleep: async (ms) => { t += ms; }, clock: () => t };
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick, next: { exists: () => false } }), 0, 'the merge itself stands');
  assert.equal(t, 0, 'no wait');
  assert.equal(made.refused, 1, 'tried once');
  assert.match(w.out.at(-1), /^Row R-M1-1 not ticked yet: acme\/app#2 could not be merged: Not merged: GitHub refused acme\/app#2 at [0-9a-f]{7}: GraphQL: At least 1 approving review is required .*\. The merge stands\. The tick pull request acme\/app#2 is left open/);
  // One that may clear is tried again until the wait is up.
  assert.ok(MERGE_MAY_CLEAR.test('Not merged: acme/app#2: its head moved while it was checked. Run this again.'));
  assert.ok(MERGE_MAY_CLEAR.test('GraphQL: Base branch was modified. Review and try the merge again.'));
  assert.ok(!MERGE_MAY_CLEAR.test('Not merged: acme/app#2: it carries a Material verdict.'));
});

test('R-RG-2: --tick skips the review only for a pull request that changes nothing but the roadmap tick\'s files', async () => {
  assert.equal(tickFilesProblem({ paths: ['docs/blueprint/rows/R-1.yaml', 'docs/blueprint/BLUEPRINT.md'], removed: [] }), null);
  assert.equal(tickFilesProblem({ paths: ['docs/blueprint/rows/R-1.yaml', 'src/app.js'], removed: [] }), 'it changes src/app.js');
  assert.equal(tickFilesProblem({ paths: ['docs/blueprint/blueprint.yaml'], removed: [] }), 'it changes docs/blueprint/blueprint.yaml', 'narrow: the tick paths, not all of docs/blueprint/');
  assert.equal(tickFilesProblem({ paths: ['docs/blueprint/rows/R-1.yaml'], removed: ['docs/blueprint/rows/R-1.yaml'] }), 'it removes docs/blueprint/rows/R-1.yaml');
  assert.equal(tickFilesProblem(null), 'its list of changed files was not read');
  assert.match(tickFilesProblem({ paths: ['docs/blueprint/rows/R-1.yaml'], removed: [], files: [{ path: 'docs/blueprint/rows/R-1.yaml', previous_path: 'src/app.js' }] }), /it moves src\/app\.js to docs\/blueprint\/rows\/R-1\.yaml/);
  // Through the gate: an unreviewed tick pull request of roadmap files, from this repository's own bob/tick- branch,
  // merges with --tick; one with code does not.
  const OWN = { branch: 'bob/tick-R-1-5', headOwner: 'acme' };
  const tick = world({ ...OWN, files: [{ status: 'modified', filename: 'docs/blueprint/rows/R-1.yaml' }] }, { review: [], body: tickNoRow(5) });
  assert.equal(await mergeOne({ io: tick.io, repo: REPO, n: 1, tickPr: true, print: tick.print }), 0, tick.out.join('\n'));
  assert.equal(tick.out.length, 1, 'a tick runs nothing after it');
  assert.equal(tick.github.mergeCalls()[0].args.at(-1), tickMergeBody(HEAD));
  const code = world({ ...OWN, files: [{ status: 'modified', filename: 'docs/blueprint/rows/R-1.yaml' }, { status: 'modified', filename: 'src/app.js' }] }, { review: [], body: tickNoRow(5) });
  assert.equal(await mergeOne({ io: code.io, repo: REPO, n: 1, tickPr: true, print: code.print }), 1);
  assert.match(code.out[0], /it was sent as a roadmap tick \(--tick\), but it changes src\/app\.js\. A tick may change only docs\/blueprint\/rows\/ docs\/blueprint\/BLUEPRINT\.md docs\/blueprint\/BLUEPRINT-deck\.html, and inside another file's Blueprint blocks; anything else needs a normal review/);
  // Without --tick the same roadmap-only pull request still needs its review.
  const plain = world({ files: [{ status: 'modified', filename: 'docs/blueprint/rows/R-1.yaml' }] }, { review: [], body: tickNoRow(5) });
  assert.equal(await mergeOne({ io: plain.io, repo: REPO, n: 1, print: plain.print }), 1);
  assert.match(plain.out[0], /has not been reviewed/);
  // A Material verdict on a tick still stops it.
  const red = world({ ...OWN, files: [{ status: 'modified', filename: 'docs/blueprint/rows/R-1.yaml' }] }, { review: [['failure', { description: failedDescription(1) }]], body: tickNoRow(5) });
  assert.equal(await mergeOne({ io: red.io, repo: REPO, n: 1, tickPr: true, print: red.print }), 1);
  assert.match(red.out[0], /carries a Material verdict/);
  // Only merge-pr's own tick branch in this repository: a fork's, or another branch, touching only rows needs a review.
  for (const from of [{ branch: 'bob/tick-R-1-5', headOwner: 'someone' }, { branch: 'edit-rows', headOwner: 'acme' }]) {
    const other = world({ ...from, files: [{ status: 'modified', filename: 'docs/blueprint/rows/R-1.yaml' }] }, { review: [], body: tickNoRow(5) });
    assert.equal(await mergeOne({ io: other.io, repo: REPO, n: 1, tickPr: true, print: other.print }), 1, JSON.stringify(from));
    assert.match(other.out[0], /it was sent as a roadmap tick \(--tick\), but it comes from .*'s branch .*, not acme\/app's own bob\/tick-… branch that merge-pr makes; it needs a normal review/);
    assert.equal(other.github.mergeCalls().length, 0);
  }
  assert.deepEqual(parseArgs(['a/b', '3', '--tick', '--path', '/x/app']), { repo: 'a/b', n: 3, allowNoChecks: false, tickPr: true, path: '/x/app' });
  assert.match(parseArgs(['a/b', '3', '--path']).error, /--path needs/);
});

// ── after the merge: what is ready next ───────────────────────────────────────────────────────────────────────────────
test('after a merge, ready.mjs (when Bob has it) runs on the product checkout and its output is printed under "Ready next"', async () => {
  const w = world();
  const runs = [];
  const next = { exists: () => true, here: () => '/x/app', run: async (checkoutDir) => { runs.push(checkoutDir); return { code: 0, stdout: 'R-M2-1 is ready: its inputs merged.\n', stderr: '' }; } };
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, next }), 0, w.out.join('\n'));
  assert.deepEqual(w.out.slice(-2), ['Ready next', 'R-M2-1 is ready: its inputs merged.']);
  assert.deepEqual(runs, ['/x/app']);
  // --path wins over the folder this runs in.
  const p = world();
  const seen = [];
  await mergeOne({ io: p.io, repo: REPO, n: 1, path: '/given', print: p.print, next: { ...next, run: async (checkoutDir) => { seen.push(checkoutDir); return { code: 0, stdout: 'x', stderr: '' }; } } });
  assert.deepEqual(seen, ['/given']);
  // No ready.mjs: nothing printed. No checkout known: one line.
  assert.match(READY_SCRIPT, /orchestrate\/native\/next\/ready\.mjs$/);
  const quiet = world();
  await mergeOne({ io: quiet.io, repo: REPO, n: 1, print: quiet.print, next: { exists: () => false } });
  assert.ok(!quiet.out.some((l) => /Ready next/.test(l)));
  const none = world();
  await mergeOne({ io: none.io, repo: REPO, n: 1, print: none.print, next: { exists: () => true, here: () => null } });
  assert.match(none.out.at(-1), /^Ready next: not read, since no checkout of acme\/app is known here/);
  // A refused merge runs nothing after it.
  const refused = world({}, { body: 'none' });
  await mergeOne({ io: refused.io, repo: REPO, n: 1, print: refused.print, next });
  assert.equal(refused.out.length, 1);
});

test('Ready next runs the real next/ready.mjs on a checkout folder, as it takes its arguments, and prints its list', async () => {
  // A throwaway git checkout with a Blueprint and one building row, and no GitHub remote, so nothing goes to GitHub.
  const dir = tempDir('orch-readynext-');
  mkdirSync(join(dir, 'docs', 'blueprint', 'rows'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'blueprint', 'blueprint.yaml'), 'product: "Sample"\n');
  writeFileSync(join(dir, 'docs', 'blueprint', 'rows', 'R-SM-1.yaml'), 'id: "R-SM-1"\nwhat: "work R-SM-1"\nmodule: "SM"\ndate:\nstatus: "building"\nreceipts: []\n');
  await sh(['init', '-q', '-b', 'main', dir]);
  const out = [];
  // A throwaway HOME, so the script never reads the real ~/.bob/review/stuck.json.
  const home = tempDir('orch-readynext-home-');
  const r = await readyNext({ repo: REPO, path: dir, print: (l) => out.push(l), run: (d) => runReady(d, { env: { ...process.env, HOME: home } }) });
  assert.equal(r.ran, true);
  assert.equal(out[0], 'Ready next');
  const text = out.slice(1).join('\n');
  assert.match(text, /READY TO START\n {2}1\. R-SM-1 {2}work R-SM-1/, text);
  assert.match(text, /GitHub not reachable \(this checkout has no GitHub origin remote\)/);
  assert.ok(!out.some((l) => /ready\.mjs ended/.test(l)), out.join('\n'));
});

// The checkout has not pulled the tick when ready.mjs runs after a merge: without this the row just merged, still
// `building` in its file, topped "ready to start".
test('Ready next leaves out the rows the merge just ticked, says so, and offers a row that waited on one', async () => {
  // merge-pr hands the ticked rows to the run.
  const w = await tickWorld({ body: 'Builds the export.\n\nRow: R-M1-1\n' });
  const runs = [];
  const next = { exists: () => true, here: () => '/x/app', run: async (checkoutDir, o) => { runs.push([checkoutDir, o]); return { code: 0, stdout: 'x', stderr: '' }; } };
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick: w.tick, next }), 0, w.out.join('\n'));
  assert.deepEqual(runs, [['/x/app', { merged: ['R-M1-1'] }]]);
  // A row whose tick does not land (here the Blueprint check fails with it ticked) is handed over too: its work
  // merged, so it must not be offered for a fresh start. Only the ids that ticked were handed over before.
  const b = await tickWorld({ body: 'Row: R-M1-1\n' });
  const bruns = [];
  const failing = (name) => (name === 'render-blueprint.mjs' ? { status: 1, stdout: '', stderr: 'schema-check: no' } : { status: 0, stdout: '', stderr: '' });
  assert.equal(await mergeOne({ io: b.io, repo: REPO, n: 1, print: b.print, tick: { ...b.tick, run: failing }, next: { ...next, run: async (d, o) => { bruns.push(o); return { code: 0, stdout: 'x', stderr: '' }; } } }), 0, b.out.join('\n'));
  assert.match(b.out.join('\n'), /Row R-M1-1 not ticked/);
  assert.deepEqual(bruns, [{ merged: ['R-M1-1'] }]);
  // A pull request on no row hands none.
  const none = world();
  const seen = [];
  await mergeOne({ io: none.io, repo: REPO, n: 1, print: none.print, next: { ...next, run: async (d, o) => { seen.push(o); return { code: 0, stdout: 'x', stderr: '' }; } } });
  assert.deepEqual(seen, [{ merged: [] }]);
  assert.equal(mergedArg(['R-A-1', ' R-B-2 ', 'R-A-1', '--json', 'x y']), 'R-A-1,R-B-2', 'only row ids reach the command line');

  // The real ready.mjs on a checkout that has not pulled the tick: R-SM-1 still says building, R-SM-2 waits on it.
  const dir = tempDir('orch-readynext-merged-');
  mkdirSync(join(dir, 'docs', 'blueprint', 'rows'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'blueprint', 'blueprint.yaml'), 'product: "Sample"\n');
  writeFileSync(join(dir, 'docs', 'blueprint', 'rows', 'R-SM-1.yaml'), 'id: "R-SM-1"\nwhat: "work R-SM-1"\nmodule: "SM"\ndate:\nstatus: "building"\nreceipts: []\n');
  writeFileSync(join(dir, 'docs', 'blueprint', 'rows', 'R-SM-2.yaml'), 'id: "R-SM-2"\nwhat: "work R-SM-2"\nmodule: "SM"\ndate:\nafter:\n  - "R-SM-1"\nstatus: "building"\nreceipts: []\n');
  await sh(['init', '-q', '-b', 'main', dir]);
  const home = tempDir('orch-readynext-merged-home-');
  const look = async (merged) => {
    const out = [];
    await readyNext({ repo: REPO, path: dir, merged, print: (l) => out.push(l), run: (d, o) => runReady(d, { ...o, env: { ...process.env, HOME: home } }) });
    return out.slice(1).join('\n');
  };
  const stale = await look([]);
  assert.match(stale, /READY TO START\n {2}1\. R-SM-1 {2}work R-SM-1/, 'with nothing handed over, the stale row tops the list (the old fault)');
  assert.doesNotMatch(stale, /left out/);
  const text = await look(['R-SM-1']);
  assert.match(text, /READY TO START\n {2}1\. R-SM-2 {2}work R-SM-2/, text);
  assert.doesNotMatch(text, /\d\. R-SM-1 /, text);
  assert.match(text, /^ {2}left out: R-SM-1 \(just merged; its tick is not in this checkout yet, so it counts as done here\)$/m, text);
  assert.doesNotMatch(text, /waiting: R-SM-2/);
});

test('Ready next after a merge writes no top-card line (the checkout has not pulled the tick); ready.mjs run by hand does', async () => {
  // A checkout with a GitHub origin, and a gh on PATH that always fails, so nothing reaches GitHub but the repository
  // is known (the record needs it).
  const dir = tempDir('orch-readynext-rec-');
  mkdirSync(join(dir, 'docs', 'blueprint', 'rows'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'blueprint', 'blueprint.yaml'), 'product: "Sample"\n');
  writeFileSync(join(dir, 'docs', 'blueprint', 'rows', 'R-SM-1.yaml'), 'id: "R-SM-1"\nwhat: "work R-SM-1"\nmodule: "SM"\ndate:\nstatus: "building"\nreceipts: []\n');
  await sh(['init', '-q', '-b', 'main', dir]);
  await sh(['-C', dir, 'remote', 'add', 'origin', 'https://github.com/o/r.git']);
  const bin = tempDir('orch-readynext-bin-');
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "gh is off in this test" >&2\nexit 1\n');
  chmodSync(join(bin, 'gh'), 0o755);
  const home = tempDir('orch-readynext-rechome-');
  const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` };
  const record = join(home, '.bob', 'next', 'ready-top.jsonl');
  const r = await runReady(dir, { env });
  assert.equal(r.code, 0, r.stderr);
  assert.throws(() => readFileSync(record, 'utf8'), /ENOENT/);
  // The same script with no flag (the front door's own run) writes its line.
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, [READY_SCRIPT, dir], { env, encoding: 'utf8' });
  const line = JSON.parse(readFileSync(record, 'utf8').trim());
  assert.deepEqual([line.repo, line.top, line.prsKnown], ['o/r', 'R-SM-1', false]);
});

// D-060: merge-pr --tick lets a file outside the tick paths through only when its change sits inside its Blueprint blocks.
test('D-060: --tick accepts a spec whose change is only a block refill; an edit outside the block or a new block refuses', async () => {
  const SPEC = 'docs/product-spec.md';
  const spec = (rows, extra = '') => `# Product\n\nWhy.${extra}\n\n<!-- blueprint:roadmap -->\n${rows}\n<!-- /blueprint:roadmap -->\n`;
  const BASE = 'a'.repeat(40), TIP = 'b'.repeat(40);
  const before = spec('| R-1 | Drag | planned |');
  const cases = [
    ['refill only', spec('_none_'), null],
    ['a line outside the block', spec('_none_', ' New claim.'), `it changes ${SPEC}`],
    ['a new block', `${spec('_none_')}<!-- blueprint:goal -->\nx\n<!-- /blueprint:goal -->\n`, `it changes ${SPEC}`],
  ];
  for (const [name, after, want] of cases) {
    const io = { gh: async (args) => {
      const a = args.join(' ');
      if (a.startsWith('api repos/acme/app/compare/main...')) return { code: 0, stdout: `${BASE}\n` };
      const m = /contents\/(.+)\?ref=([0-9a-f]{40})$/.exec(a);
      if (m) return { code: 0, stdout: m[2] === BASE ? before : after };
      return { code: 1, stdout: '', stderr: `unknown ${a}` };
    } };
    const files = { paths: ['docs/blueprint/rows/R-1.yaml', SPEC], removed: [], files: [{ path: 'docs/blueprint/rows/R-1.yaml', status: 'modified' }, { path: SPEC, status: 'modified' }] };
    files.confined = await blockOnlyEdits(io, 'acme/app', { base: 'main', head: TIP }, files);
    assert.equal(tickFilesProblem(files), want, name);
  }
  // Not read, or an added file: refused.
  assert.equal(tickFilesProblem({ paths: [SPEC], removed: [], confined: {} }), `it changes ${SPEC}`);
  assert.equal(tickFilesProblem({ paths: [SPEC], removed: [] }), `it changes ${SPEC}`);
});

// D-060: the tick lands the refilled spec with the row, through land-roadmap, and a change outside the block is refused.
test('tick on merge: a spec with a roadmap block is refilled and landed with the row; an edit outside the block is refused', async () => {
  const w = await tickWorld({ body: 'Builds the drag.\n\nRow: R-M1-1\n', spec: true });
  assert.match(await sh(['-C', w.bare, 'show', 'main:docs/product-spec.md']), /^\| R-M1-1 \| Drag a task to another day \| planned \|/m, 'the block shows the open row before the tick');
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print, tick: w.tick }), 0, w.out.join('\n'));
  assert.match(w.out[1], /^Row R-M1-1 ticked done on main/, w.out.join('\n'));
  const changed = (await sh(['-C', w.bare, 'diff', '--name-only', w.before, 'main'])).split('\n').sort();
  assert.deepEqual(changed, ['docs/blueprint/BLUEPRINT-deck.html', 'docs/blueprint/BLUEPRINT.md', 'docs/blueprint/rows/R-M1-1.yaml', 'docs/product-spec.md']);
  const spec = await sh(['-C', w.bare, 'show', 'main:docs/product-spec.md']);
  assert.doesNotMatch(spec, /R-M1-1/, 'the done row left the open-rows block');
  assert.match(spec, /^Why it exists\.$/m, 'nothing outside the block moved');
  // The landed main passes the stale-block check.
  const check = tempDir('orch-native-mergetick-check-');
  await sh(['clone', '-q', w.bare, check]);
  const ft = spawnSync(process.execPath, [join(BOB, 'scripts', 'blueprint', 'fact-twice-check.mjs'), check], { encoding: 'utf8' });
  assert.equal(ft.status, 0, ft.stdout + ft.stderr);
  // A landing that also edits the spec outside its block is refused, and nothing is pushed.
  const head = await w.head();
  const files = async (dir) => {
    const p = join(dir, 'docs', 'product-spec.md');
    writeFileSync(p, readFileSync(p, 'utf8').replace('Why it exists.', 'Why it exists, now reworded.'));
    return { ok: true, paths: ['docs/product-spec.md'] };
  };
  const r = await landRoadmap({ repo: REPO, base: 'main', files, message: 'Roadmap: sneak', io: w.io, gitUrl: w.tick.gitUrl });
  assert.equal(r.ok, false);
  assert.match(r.reason, /is not a roadmap file .*only a change wholly inside a file's Blueprint blocks/);
  assert.equal(await w.head(), head, 'nothing pushed');
  // So is a landing that adds a new block.
  const adds = async (dir) => {
    const p = join(dir, 'docs', 'product-spec.md');
    writeFileSync(p, `${readFileSync(p, 'utf8')}\n<!-- blueprint:goal -->\nx\n<!-- /blueprint:goal -->\n`);
    return { ok: true, paths: ['docs/product-spec.md'] };
  };
  assert.equal((await landRoadmap({ repo: REPO, base: 'main', files: adds, message: 'Roadmap: sneak', io: w.io, gitUrl: w.tick.gitUrl })).ok, false);
  assert.equal(await w.head(), head);
});

// D-060: a refilled file that can't be judged (a broken block elsewhere in it, or reached through a link) is left out
// with a note; the rows and pages still land, so the tick is never blocked by it.
test('land-roadmap: a file whose blocks can\'t be judged is left out with a note, and the rest lands', async () => {
  const w = await tickWorld({ body: 'Row: R-M1-1\n', spec: true });
  const refill = (dir, rel, extra = '') => {
    const p = join(dir, rel);
    writeFileSync(p, readFileSync(p, 'utf8').replace(/<!-- blueprint:roadmap -->\n[\s\S]*?<!-- \/blueprint:roadmap -->/, '<!-- blueprint:roadmap -->\n_No open roadmap row yet._\n<!-- /blueprint:roadmap -->') + extra);
  };
  const row = 'docs/blueprint/rows/R-M1-1.yaml';
  const touchRow = (dir, status) => writeFileSync(join(dir, row), readFileSync(join(dir, row), 'utf8').replace(/^status: .*$/m, `status: "${status}"`));
  // A broken block elsewhere in the spec: on main first (a hand edit that left a block unclosed).
  const seed = tempDir('orch-native-land-broken-');
  await sh(['clone', '-q', w.bare, seed]);
  writeFileSync(join(seed, 'docs', 'product-spec.md'), `${readFileSync(join(seed, 'docs', 'product-spec.md'), 'utf8')}\n<!-- blueprint:goal -->\nunclosed\n`);
  await sh(['-C', seed, '-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-qam', 'hand edit']);
  await sh(['-C', seed, 'push', '-q', 'origin', 'HEAD:main']);
  const r = await landRoadmap({ repo: REPO, base: 'main', io: w.io, gitUrl: w.tick.gitUrl, message: 'Roadmap: tick', files: async (dir) => {
    refill(dir, 'docs/product-spec.md'); touchRow(dir, 'building');
    return { ok: true, paths: [row, 'docs/product-spec.md'] };
  } });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.paths, [row], 'the row lands, the spec does not');
  assert.match(r.notes.join('\n'), /docs\/product-spec\.md was not landed: a Blueprint block in it is broken/);
  // A spec reached through a link: left out the same way.
  const seed2 = tempDir('orch-native-land-link-');
  await sh(['clone', '-q', w.bare, seed2]);
  await sh(['-C', seed2, 'rm', '-q', 'docs/product-spec.md']);
  writeFileSync(join(seed2, 'docs', 'real-spec.md'), '# Product\n\n<!-- blueprint:roadmap -->\nx\n<!-- /blueprint:roadmap -->\n');
  await sh(['-C', seed2, 'add', 'docs/real-spec.md']);
  await sh(['-C', seed2, '-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-qm', 'real spec']);
  const { symlinkSync } = await import('node:fs');
  symlinkSync('real-spec.md', join(seed2, 'docs', 'product-spec.md'));
  await sh(['-C', seed2, 'add', 'docs/product-spec.md']);
  await sh(['-C', seed2, '-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-qm', 'link']);
  await sh(['-C', seed2, 'push', '-q', 'origin', 'HEAD:main']);
  const l = await landRoadmap({ repo: REPO, base: 'main', io: w.io, gitUrl: w.tick.gitUrl, message: 'Roadmap: tick', files: async (dir) => {
    refill(dir, 'docs/product-spec.md'); touchRow(dir, 'planned');
    return { ok: true, paths: [row, 'docs/product-spec.md'] };
  } });
  assert.equal(l.ok, true, l.reason);
  assert.deepEqual(l.paths, [row]);
  assert.match(l.notes.join('\n'), /docs\/product-spec\.md was not landed: it is reached through a link/);
});
