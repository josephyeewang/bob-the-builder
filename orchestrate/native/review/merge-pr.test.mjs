// The main tab's merge: only a head with green checks and a bob/review success merges, and the merge names that head.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub, REPO, sha, green } from '../../ao/gate/fake-world.test-helper.mjs';
import { main, mayMerge, mergeOne, parseArgs } from './merge-pr.mjs';

const STAMP = (state) => ({ __typename: 'StatusContext', context: 'bob/review', state });
const RUNNING = { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS' };

function world(pr) {
  const github = new FakeGitHub();
  github.addPr(REPO, { head: sha('a'), checks: [...green(), STAMP('SUCCESS')], ...pr });
  const out = [];
  return { github, io: { gh: github.gh }, out, print: (l) => out.push(l) };
}

test('green checks and a bob/review success on the head: squash-merged with --match-head-commit that head', async () => {
  const w = world();
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0);
  const [call] = w.github.mergeCalls();
  assert.deepEqual(call.args, ['pr', 'merge', '1', '--repo', REPO, '--squash', '--match-head-commit', sha('a')]);
  assert.match(w.out[0], /^Merged acme\/app#1 at aaaaaaa/);
});

test('refused, with the reason printed, when the head is unreviewed, failed, not green, a draft or closed', async () => {
  const cases = [
    [{ checks: green() }, /has not been reviewed: run review-pr\.mjs first/],
    [{ checks: [...green(), STAMP('FAILURE')] }, /review of aaaaaaa is failure, not passed: fix the findings/],
    [{ checks: [...green(), STAMP('PENDING')] }, /is pending, not passed/],
    [{ checks: [RUNNING, STAMP('SUCCESS')] }, /checks are not green on aaaaaaa: test is still running/],
    [{ checks: [STAMP('SUCCESS')] }, /no checks have run on this commit/],
    [{ draft: true }, /is a draft/],
    [{ state: 'MERGED' }, /is merged, not open/],
  ];
  for (const [pr, why] of cases) {
    const w = world(pr);
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, JSON.stringify(pr));
    assert.match(w.out[0], why);
    assert.equal(w.github.mergeCalls().length, 0);
  }
});

test('--allow-no-checks: a repository with no checks merges on the review alone', async () => {
  const w = world({ checks: [STAMP('SUCCESS')] });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, allowNoChecks: true, print: w.print }), 0);
  assert.equal(w.github.merges.length, 1);
  assert.equal(mayMerge({ state: 'OPEN', draft: false, head: sha('b'), checks: [] }, { allowNoChecks: true }).merge, false, 'still needs the review');
});

test('GitHub refusing the merge (the head moved) is told, exit 1', async () => {
  const w = world();
  w.github.refuseMerge = true;
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1);
  assert.match(w.out[0], /^Not merged: GitHub refused/);
});

test('arguments: owner/repo and a pull request number', async () => {
  assert.deepEqual(parseArgs(['a/b', '3', '--allow-no-checks']), { repo: 'a/b', n: 3, allowNoChecks: true });
  for (const bad of [[], ['a/b'], ['nope', '1'], ['a/b', '0']]) assert.ok(parseArgs(bad).error);
  const w = world();
  assert.equal(await main(['x'], { io: w.io, print: w.print }), 1);
  assert.match(w.out[0], /usage: merge-pr\.mjs/);
});
