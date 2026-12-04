// #712 Minor 2: which workflow files surely run for a pull request, so its green checks must include a GitHub Actions
// run; read narrowly, so a workflow that may rightly not run (push to main only, a paths filter) never blocks a merge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { triggersOf, surelyRuns, actionsExpected } from './workflows.mjs';
import { FakeGitHub, REPO, sha } from '../../ao/gate/fake-world.test-helper.mjs';
import { nativeGh } from './fake-native.test-helper.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PR = { base: 'main', branch: 'feature', sameRepo: true };
const runs = (text, pr = PR) => surelyRuns(triggersOf(text), pr);

test('the forms of `on:` are read: one event, a list, a block list, a block mapping, quoted, with comments', () => {
  assert.deepEqual(triggersOf('on: pull_request\n'), { pull_request: {} });
  assert.deepEqual(triggersOf('"on": [push, "pull_request"] # both\n'), { push: {}, pull_request: {} });
  assert.deepEqual(triggersOf('on:\n  - push\n  - workflow_dispatch\n'), { push: {} });
  assert.deepEqual(triggersOf('on:\n  # every PR\n  pull_request:\n    branches:\n      - main\n      - "release/**"\n    types: [opened, synchronize]\n  push:\n    branches: [main]\n  workflow_dispatch:\njobs:\n  t:\n    on: x\n'),
    { pull_request: { branches: ['main', 'release/**'], types: ['opened', 'synchronize'] }, push: { branches: ['main'] } });
  // What this reading does not follow is unread (null), never guessed: a flow mapping, a missing `on:`.
  for (const text of ['on: {push: {branches: [main]}}\n', 'on:\n  push: {branches: [main]}\n', 'name: x\njobs: {}\n', 'on:\n']) assert.equal(triggersOf(text), null, text);
});

test('surely runs: every pull request into the base, or every push to a same-repository head branch', () => {
  assert.match(runs('on: pull_request\n'), /every pull request into main/);
  assert.match(runs('on:\n  pull_request:\n    branches: [main]\n'), /every pull request into main/);
  assert.match(runs('on:\n  pull_request:\n    branches: ["**"]\n', { ...PR, base: 'release/1' }), /into release\/1/);
  assert.match(runs('on: push\n'), /every push to feature/);
  assert.match(runs('on:\n  push:\n    branches: ["*"]\n'), /every push to feature/);
  // Not sure, so not required: push to the default branch only (the after-merge template), paths filters, another base,
  // types without opened and synchronize, branches-ignore, tags only, a fork's push, a pattern this does not follow.
  const notSure = [
    'on:\n  push:\n    branches: [main]\n',
    'on:\n  pull_request:\n    paths:\n      - "skills/**"\n',
    'on:\n  pull_request:\n    paths-ignore: ["**.md"]\n',
    'on:\n  pull_request:\n    branches: [release]\n',
    'on:\n  pull_request:\n    types: [labeled]\n',
    'on:\n  pull_request:\n    branches-ignore: [wip]\n',
    'on:\n  push:\n    tags: ["v*"]\n',
    'on:\n  pull_request:\n    branches: ["!main"]\n',
    'on: pull_request_target\n',
  ];
  for (const text of notSure) assert.equal(runs(text), null, text);
  assert.equal(runs('on: push\n', { ...PR, sameRepo: false }), null, 'a fork\'s push runs in the fork');
  assert.equal(runs(readFileSync(join(HERE, 'after-merge-check.yml'), 'utf8')), null, 'the after-merge template never deadlocks a merge');
});

test('#716 3rd review Material: runs are matched by file path and event, never by a name the head can choose', async () => {
  const github = new FakeGitHub();
  github.addPr(REPO, {});
  const text = 'name: labeler\non:\n  pull_request:\n  push:\n';
  const ask = { head: sha('a'), base: 'main', branch: 'feature', sameRepo: true };
  const expect = async (runs) => actionsExpected({ gh: nativeGh(github, { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': text }, runs }).gh }, REPO, ask);
  const e = await expect([{ path: '.github/workflows/labeler.yml', event: 'pull_request' }]);
  assert.deepEqual([e.expected, e.ran, e.files], [true, false, [{ path: '.github/workflows/ci.yml', events: ['pull_request', 'push'] }]]);
  assert.equal((await expect([{ path: '.github/workflows/ci.yml', event: 'push' }])).ran, true, 'a push run counts where push surely runs it');
  assert.equal((await expect([{ path: '.github/workflows/ci.yml', event: 'workflow_dispatch' }])).ran, false);
  assert.equal((await expect([{ path: '.github/workflows/ci.yml', event: 'pull_request', conclusion: 'skipped' }])).ran, true, 'as a skipped check is green');
  assert.equal((await expect([{ path: '.github/workflows/ci.yml', event: 'pull_request', conclusion: 'failure' }])).ran, false);
});

test('#716 3rd review Cosmetic: a quoted comma in a flow list is part of its item', () => {
  assert.deepEqual(triggersOf('on:\n  pull_request:\n    branches: ["a, b", \'c\']\n'), { pull_request: { branches: ['a, b', 'c'] } });
  assert.equal(triggersOf('on:\n  pull_request:\n    branches: ["a, b]\n'), null, 'an unclosed quote is unread');
});

test('#716 Material 1: a branch filter with a ! exclusion is never plainly matched (GitHub\'s last match wins)', () => {
  assert.equal(runs('on:\n  push:\n    branches: ["**", "!dependabot/**"]\n', { ...PR, branch: 'dependabot/npm/x' }), null);
  assert.equal(runs('on:\n  pull_request:\n    branches: ["**", "!main"]\n'), null);
  assert.equal(runs('on:\n  pull_request:\n    branches:\n      - "**"\n      - "!release/**"\n', { ...PR, base: 'feature-x' }), null, 'not required even where it would run');
});

test('#716 Cosmetic 2: a block list at its key\'s own indent, and `true:` for `on:`, are read', () => {
  assert.deepEqual(triggersOf('on:\n  pull_request:\n    branches:\n    - main\n    - release\n    types:\n    - opened\n'), { pull_request: { branches: ['main', 'release'], types: ['opened'] } });
  assert.deepEqual(triggersOf('on:\n- push\n- pull_request\njobs: {}\n'), { push: {}, pull_request: {} });
  assert.deepEqual(triggersOf('true:\n  pull_request:\n'), { pull_request: {} });
  assert.equal(triggersOf('on:\n  pull_request:\n    - main\n'), null, 'a list with no key is unread');
});

test('#716 2nd review Cosmetic 2: a commit\'s workflow files are read once per run; a branch\'s each time', async () => {
  const github = new FakeGitHub();
  github.addPr(REPO, {});
  const n = nativeGh(github, { workflows: ['ci.yml'], baseWorkflows: ['ci.yml'], workflowText: { 'ci.yml': 'name: ci\non: pull_request\n' } });
  const reads = [];
  const io = { gh: async (args, o) => { if (/\/contents\//.test(args[1] ?? '')) reads.push(args[1]); return n.gh(args, o); } };
  const ask = { head: sha('a'), base: 'main', branch: 'feature', sameRepo: true };
  for (let i = 0; i < 2; i += 1) assert.equal((await actionsExpected(io, REPO, ask)).expected, true);
  assert.equal(reads.filter((r) => r.includes(sha('a'))).length, 2, 'the head\'s list and its one file, once');
  assert.equal(reads.filter((r) => r.endsWith('ref=main')).length, 4, 'the base branch\'s, twice');
});
