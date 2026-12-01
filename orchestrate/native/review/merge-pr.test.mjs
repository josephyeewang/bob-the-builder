// The main tab's merge: only a head into the default branch, with green checks and a bob/review success the owner
// posted (and no Material verdict ever), merges, and the merge names that head.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub, REPO, sha, green } from '../../ao/gate/fake-world.test-helper.mjs';
import { failedDescription } from '../../ao/review/review.mjs';
import { main, mayMerge, mergeOne, parseArgs } from './merge-pr.mjs';
import { nativeGh } from './fake-native.test-helper.mjs';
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
  assert.deepEqual(call.args, ['pr', 'merge', '1', '--repo', REPO, '--squash', '--match-head-commit', HEAD]);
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
  const audited = world({ labels: ['tier-1'] }, { review: [['success', { description: passedDescription('auditor') }]] });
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
  const w = world({ base: 'release' });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, base: 'release', print: w.print }), 0, '--base names another target');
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
