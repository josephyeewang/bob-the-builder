// The main tab's merge: only a head into the default branch, with green checks and a bob/review success the owner
// posted (and no Material verdict ever), merges, and the merge names that head.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub, REPO, sha, green } from '../../ao/gate/fake-world.test-helper.mjs';
import { failedDescription } from '../../ao/review/review.mjs';
import { main, mayMerge, mergeOne, parseArgs, approvalComment, mergeBody } from './merge-pr.mjs';
import { nativeGh, MERGE_BASE } from './fake-native.test-helper.mjs';
import { passedDescription } from './pr.mjs';

const STAMP = (state) => ({ __typename: 'StatusContext', context: 'bob/review', state });
const RUNNING = { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS' };
const HEAD = sha('a');

/** review: the bob/review statuses on the head, oldest first, as [state, { by, description }]. */
function world(pr, { review = [['success']], ...settings } = {}) {
  const github = new FakeGitHub();
  github.addPr(REPO, { head: HEAD, checks: [...green(), STAMP('SUCCESS')], ...pr });
  const n = nativeGh(github, settings);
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
  assert.match(mayMerge({ state: 'OPEN', draft: false, head: HEAD, base: 'main', title: 't', checks: preview }, { base: 'main', message: 'x' }).why, /whether a GitHub Actions run is expected on its head was not read/);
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
  assert.match(mayMerge(view, { base: 'main', login: 'me', message: 'x', allowNoChecks: true, ci: { present: false }, comments: sibling }).why, /has a findings comment from me/);
});

// Card S (D-045): an ask-first change waits for the owner's yes, read from the pass on exactly the reviewed head.
const PASS_ASK = (ask) => ({ description: passedDescription('reviewer', { base: 'main', mergeBase: MERGE_BASE, ask }) });
const OLD_PASS = { description: `0 Material on this commit (reviewer) base=main@${MERGE_BASE.slice(0, 12)}` };
const YES = 'Yes, go ahead and delete the old page.\nShip it.';
const commentsOn = (w) => w.github.pr(REPO, 1).comments;

test('Card S: a pass naming an ask-first kind is refused without the owner\'s words, in plain words, and nothing is posted', async () => {
  const cases = [
    [{}, PASS_ASK(['deletes']), /\(deletes\)/],
    [{}, PASS_ASK(['public pages', 'messages to people']), /\(public pages; messages to people\)/],
    [{}, PASS_ASK(null), /\(the reviewer did not say whether it is one, so it is treated as one\)/],
    [{}, OLD_PASS, /\(its review was posted before reviews recorded whether a change is one, so it is treated as one\)/],
    [{ labels: ['ask:production'] }, PASS_ASK([]), /\(production settings or data \(label\)\)/],
  ];
  for (const [pr, review, why] of cases) {
    const w = world(pr, { review: [['success', review]] });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, review.description);
    assert.match(w.out[0], /^Not merged: acme\/app#1: This change needs Joe's yes first \(.*\)\. Ask him; then re-run with --owner-approved "his words"\.$/);
    assert.match(w.out[0], why);
    assert.equal(w.github.mergeCalls().length, 0);
    assert.equal(commentsOn(w).length, 0, 'no approval is recorded without his words');
  }
});

test('Card S: with --owner-approved, his words, the date and the head are recorded on the pull request, then it merges', async () => {
  const github = new FakeGitHub({ now: () => new Date('2026-12-07T10:00:00Z') });
  github.addPr(REPO, { head: HEAD, checks: [...green(), STAMP('SUCCESS')] });
  const n = nativeGh(github);
  n.plant(REPO, HEAD, 'success', PASS_ASK(['deletes']));
  const out = [];
  assert.equal(await mergeOne({ io: { gh: n.gh, now: github.now }, repo: REPO, n: 1, ownerApproved: YES, print: (l) => out.push(l) }), 0, out.join('\n'));
  const [c] = github.pr(REPO, 1).comments;
  assert.equal(c.body, approvalComment({ words: YES, head: HEAD, date: '2026-12-07T10:00:00.000Z', reason: 'deletes' }));
  assert.ok(c.body.includes('> Yes, go ahead and delete the old page.\n> Ship it.'), 'his words, verbatim');
  assert.ok(c.body.includes(HEAD) && c.body.includes('2026-12-07T10:00:00.000Z'));
  const i = github.calls.findIndex((x) => x.args[0] === 'pr' && x.args[1] === 'comment');
  const j = github.calls.findIndex((x) => x.args[0] === 'pr' && x.args[1] === 'merge');
  assert.ok(i >= 0 && i < j, 'recorded before the merge');
  assert.equal(github.mergeCalls()[0].args.at(-1), mergeBody(HEAD, 'deletes'));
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

test('Card S: the owner\'s yes that cannot be recorded stops the merge', async () => {
  const w = world({}, { review: [['success', PASS_ASK(['deletes'])]] });
  const io = { gh: async (args, o) => (args[0] === 'pr' && args[1] === 'comment' ? { code: 1, stdout: '', stderr: 'HTTP 502' } : w.n.gh(args, o)) };
  assert.equal(await mergeOne({ io, repo: REPO, n: 1, ownerApproved: YES, print: w.print }), 1);
  assert.match(w.out[0], /the owner's yes could not be recorded on the pull request \(HTTP 502\)/);
  assert.equal(w.github.mergeCalls().length, 0);
});

test('Card S: mayMerge reads the ask-first verdict from the pass it is given', () => {
  const view = { state: 'OPEN', draft: false, head: HEAD, base: 'main', title: 't', number: 1, checks: [STAMP('SUCCESS')], comments: [], labels: [] };
  const facts = { base: 'main', login: 'owner-login', message: 'x', allowNoChecks: true, ci: { present: false } };
  const review = (ask) => ({ state: 'SUCCESS', by: 'owner-login', materialSeen: false, materialVerdicts: [], ...PASS_ASK(ask) });
  assert.equal(mayMerge(view, { ...facts, review: review([]) }).merge, true);
  assert.equal(mayMerge(view, { ...facts, review: review(['deletes']) }).merge, false);
  assert.equal(mayMerge(view, { ...facts, review: review(['deletes']), ownerApproved: 'yes' }).askFirst, 'deletes');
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
