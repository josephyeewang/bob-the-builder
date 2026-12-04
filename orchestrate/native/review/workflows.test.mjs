// #712 Minor 2: which workflow files surely run for a pull request, so its green checks must include a GitHub Actions
// run; read narrowly, so a workflow that may rightly not run (push to main only, a paths filter) never blocks a merge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { triggersOf, surelyRuns, actionsMissing, workflowName } from './workflows.mjs';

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

test('#716 Minor 2: only a run of an expected workflow counts; a workflow\'s name is its name:, else its path', () => {
  const expected = { expected: true, names: ['ci'] };
  assert.equal(actionsMissing([{ __typename: 'CheckRun', name: 't', workflowName: 'ci' }], expected), false);
  assert.equal(actionsMissing([{ __typename: 'CheckRun', name: 'triage', workflowName: 'pr-target-triage' }], expected), true);
  assert.equal(actionsMissing([{ __typename: 'CheckRun', name: 'Vercel', workflowName: '' }, { __typename: 'StatusContext', context: 'ci' }], expected), true);
  assert.equal(actionsMissing([], { expected: false, names: [] }), false);
  assert.equal(workflowName('name: "scripts ci" # x\non: push\n', 'ci.yml'), 'scripts ci');
  assert.equal(workflowName('on: push\njobs:\n  t:\n    name: job\n', 'ci.yml'), '.github/workflows/ci.yml');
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
