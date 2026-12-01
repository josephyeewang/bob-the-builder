// The after-merge flag: a merge whose head had no bob/review success, or a commit no pull request made, opens one issue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTEXT, MAIN_REF, check, decide, issueFor } from './after-merge-check.mjs';
import { STATUS_CONTEXT } from '../../ao/review/stamp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHA = 'c'.repeat(40);
const HEAD = 'd'.repeat(40);
const PR = { number: 7, merged_at: '2026-12-01T10:00:00Z', merge_commit_sha: SHA, head: { sha: HEAD } };

test('decide: reviewed, unreviewed, no pull request, not main', () => {
  assert.equal(CONTEXT, STATUS_CONTEXT);
  assert.equal(decide({ ref: MAIN_REF, sha: SHA, prs: [PR], statuses: [{ context: 'bob/review', state: 'success' }] }).action, 'ok');
  const d = decide({ ref: MAIN_REF, sha: SHA, prs: [PR], statuses: [{ context: 'bob/review', state: 'failure' }, { context: 'ci', state: 'success' }] });
  assert.deepEqual([d.action, d.pr, d.head], ['unreviewed', 7, HEAD]);
  assert.match(d.reason, /bob\/review: failure/);
  assert.match(decide({ ref: MAIN_REF, sha: SHA, prs: [PR], statuses: [] }).reason, /bob\/review: none/);
  assert.equal(decide({ ref: MAIN_REF, sha: SHA, prs: [{ ...PR, merge_commit_sha: 'e'.repeat(40) }] }).action, 'no-pr');
  assert.equal(decide({ ref: MAIN_REF, sha: SHA, prs: [{ ...PR, merged_at: null }] }).action, 'no-pr');
  assert.equal(decide({ ref: 'refs/heads/feature', sha: SHA }).action, 'ignore');
  assert.equal(decide({ ref: MAIN_REF, sha: '0'.repeat(39) }).action, 'ignore');
  assert.equal(issueFor({ action: 'ok' }, {}), null);
});

function fakeRun({ prs = [PR], statuses = [], open = [], fail = null } = {}) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (fail && args.join(' ').includes(fail)) throw Object.assign(new Error('boom'), { stderr: 'HTTP 502' });
    if (args[0] === 'api' && args[1].endsWith('/pulls')) return JSON.stringify(prs);
    if (args[0] === 'api' && args[1].endsWith('/status')) return JSON.stringify({ state: 'success', statuses });
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(open);
    if (args[0] === 'issue' && args[1] === 'create') return '';
    throw new Error(`unknown call ${args.join(' ')}`);
  };
  return { run, calls };
}
const ENV = { GITHUB_REPOSITORY: 'acme/app', CHECK_REF: MAIN_REF, CHECK_SHA: SHA, CHECK_RUN_URL: 'https://example.invalid/run/1' };

test('check: an unreviewed merge opens one issue naming the pull request and head; a reviewed one opens none', () => {
  const bad = fakeRun();
  assert.equal(check(ENV, { run: bad.run }), 0);
  const created = bad.calls.find((c) => c[1] === 'issue' && c[2] === 'create');
  assert.ok(created);
  assert.match(created[created.indexOf('--title') + 1], /#7 merged without a passing review \(ddddddd\)/);
  assert.ok(bad.calls.some((c) => c[2] === `repos/acme/app/commits/${HEAD}/status`), 'the head of the pull request is read, not the merge commit');

  const good = fakeRun({ statuses: [{ context: 'bob/review', state: 'success' }] });
  assert.equal(check(ENV, { run: good.run }), 0);
  assert.ok(!good.calls.some((c) => c[1] === 'issue'));
});

test('check: an open issue with the same title is not opened twice; a failure to read or post is a red run', () => {
  const title = issueFor(decide({ ref: MAIN_REF, sha: SHA, prs: [PR], statuses: [] }), { repo: 'acme/app', sha: SHA }).title;
  const dup = fakeRun({ open: [{ title }] });
  assert.equal(check(ENV, { run: dup.run }), 0);
  assert.ok(!dup.calls.some((c) => c[2] === 'create'));
  assert.equal(check(ENV, { run: fakeRun({ fail: '/pulls' }).run }), 1);
  assert.equal(check(ENV, { run: fakeRun({ fail: 'create' }).run }), 1);
  const none = fakeRun({ prs: [] });
  assert.equal(check(ENV, { run: none.run }), 0);
  const made = none.calls.find((c) => c[2] === 'create');
  assert.match(made[made.indexOf('--title') + 1], /reached main without a reviewed pull request/);
});

test('the workflow template runs the copied script with values from the environment only, on pushes to main', () => {
  const yml = readFileSync(join(HERE, 'after-merge-check.yml'), 'utf8');
  assert.match(yml, /branches: \[main\]/);
  assert.match(yml, /run: node \.github\/workflows\/after-merge-check\.mjs/);
  assert.match(yml, /issues: write/);
  assert.ok(!/run:.*\$\{\{/.test(yml), 'no value is pasted into the shell line');
});
