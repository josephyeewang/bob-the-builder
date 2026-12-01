// The after-merge flag: a merge whose head had no bob/review success from an expected login, or a commit no pull
// request made, opens one issue; a push of only the roadmap tick's files does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTEXT, DEFAULT_TICK_PATHS, LOOKUPS, MAIN_REF, check, decide, issueFor, onlyTickFiles } from './after-merge-check.mjs';
import { STATUS_CONTEXT } from '../../ao/review/stamp.mjs';
import { failedDescription } from '../../ao/review/review.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHA = 'c'.repeat(40);
const HEAD = 'd'.repeat(40);
const PR = { number: 7, merged_at: '2026-12-01T10:00:00Z', merge_commit_sha: SHA, head: { sha: HEAD } };
const ST = (state, login = 'owner', description = '') => ({ context: 'bob/review', state, description, creator: { login } });
const OK = { ref: MAIN_REF, sha: SHA, prs: [PR], logins: 'owner' };

test('decide: a success counts only from an expected login, and no Material verdict may sit on the head', () => {
  assert.equal(CONTEXT, STATUS_CONTEXT);
  assert.equal(decide({ ...OK, statuses: [ST('success')] }).action, 'ok');
  assert.equal(decide({ ...OK, logins: 'someone, owner', statuses: [ST('success')] }).action, 'ok');
  const forged = decide({ ...OK, statuses: [ST('success', 'github-actions[bot]')] });
  assert.deepEqual([forged.action, forged.pr, forged.head], ['unreviewed', 7, HEAD]);
  assert.match(forged.reason, /github-actions\[bot\] posted, not owner/);
  assert.match(decide({ ...OK, statuses: [ST('success'), ST('failure', 'owner', failedDescription(2))] }).reason, /Material verdict/);
  assert.match(decide({ ...OK, statuses: [ST('failure'), { context: 'ci', state: 'success' }] }).reason, /bob\/review: failure/);
  assert.match(decide({ ...OK, statuses: [] }).reason, /bob\/review: none/);
  assert.match(decide({ ...OK, logins: '', statuses: [ST('success')] }).reason, /no reviewer login is set/);
});

test('decide: no pull request, not main, and a direct push of only the roadmap tick files', () => {
  assert.equal(decide({ ...OK, prs: [{ ...PR, merge_commit_sha: 'e'.repeat(40) }] }).action, 'no-pr');
  assert.equal(decide({ ...OK, prs: [{ ...PR, merged_at: null }] }).action, 'no-pr');
  assert.equal(decide({ ...OK, prs: [], files: ['docs/blueprint/rows/R-1.yaml', 'docs/blueprint/BLUEPRINT.md'] }).action, 'ignore');
  assert.equal(decide({ ...OK, prs: [], files: ['docs/blueprint/rows/R-1.yaml', 'src/app.js'] }).action, 'no-pr');
  assert.equal(decide({ ...OK, prs: [], files: [] }).action, 'no-pr', 'an empty list proves nothing');
  assert.equal(onlyTickFiles(['docs/blueprint/BLUEPRINT.md.bak'], DEFAULT_TICK_PATHS), false, 'a file path matches exactly');
  assert.equal(decide({ ref: 'refs/heads/feature', sha: SHA }).action, 'ignore');
  assert.equal(decide({ ref: MAIN_REF, sha: '0'.repeat(39) }).action, 'ignore');
  assert.equal(issueFor({ action: 'ok' }, {}), null);
});

function fakeRun({ prs = [PR], statuses = [], open = [], fail = null, files = ['src/app.js'], lateBy = 0 } = {}) {
  const calls = [];
  let lookups = 0;
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (fail && args.join(' ').includes(fail)) throw Object.assign(new Error('boom'), { stderr: 'HTTP 502' });
    if (args[0] === 'api' && args[1].endsWith('/pulls')) { lookups += 1; return JSON.stringify(lookups > lateBy ? prs : []); }
    if (args[0] === 'api' && args[1].endsWith('/statuses?per_page=100')) return JSON.stringify(statuses);
    if (args[0] === 'api' && /\/commits\/[0-9a-f]{40}$/.test(args[1])) return JSON.stringify({ files: files.map((filename) => ({ filename })) });
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(open);
    if (args[0] === 'issue' && args[1] === 'create') return '';
    throw new Error(`unknown call ${args.join(' ')}`);
  };
  return { run, calls };
}
const ENV = { GITHUB_REPOSITORY: 'acme/app', CHECK_REF: MAIN_REF, CHECK_SHA: SHA, CHECK_RUN_URL: 'https://example.invalid/run/1', REVIEW_LOGINS: 'owner' };

test('check: an unreviewed merge opens one issue naming the pull request and head; a trusted review opens none', () => {
  const bad = fakeRun();
  assert.equal(check(ENV, { run: bad.run }), 0);
  const created = bad.calls.find((c) => c[1] === 'issue' && c[2] === 'create');
  assert.ok(created);
  assert.match(created[created.indexOf('--title') + 1], /#7 merged without a passing review \(ddddddd\)/);
  assert.ok(bad.calls.some((c) => c[2] === `repos/acme/app/commits/${HEAD}/statuses?per_page=100`), 'the head of the pull request is read, not the merge commit');

  const good = fakeRun({ statuses: [ST('success')] });
  assert.equal(check(ENV, { run: good.run }), 0);
  assert.ok(!good.calls.some((c) => c[1] === 'issue'));

  const forged = fakeRun({ statuses: [ST('success', 'github-actions[bot]')] });
  assert.equal(check(ENV, { run: forged.run }), 0);
  assert.ok(forged.calls.some((c) => c[2] === 'create'), 'a success from the pull request\'s own workflow is flagged');
});

test('check: the pull request lookup is retried for GitHub\'s lag, then a direct push is judged by its files', () => {
  const waits = [];
  const late = fakeRun({ statuses: [ST('success')], lateBy: 2 });
  assert.equal(check(ENV, { run: late.run, wait: (ms) => waits.push(ms) }), 0);
  assert.equal(waits.length, 2);
  assert.ok(!late.calls.some((c) => c[1] === 'issue'), 'found on the third lookup, reviewed');

  const tick = fakeRun({ prs: [], files: ['docs/blueprint/rows/R-1.yaml', 'docs/blueprint/BLUEPRINT.md'] });
  assert.equal(check(ENV, { run: tick.run }), 0);
  assert.equal(tick.calls.filter((c) => c[2].endsWith('/pulls')).length, LOOKUPS);
  assert.ok(!tick.calls.some((c) => c[1] === 'issue'));

  const none = fakeRun({ prs: [] });
  assert.equal(check(ENV, { run: none.run }), 0);
  const made = none.calls.find((c) => c[2] === 'create');
  assert.match(made[made.indexOf('--title') + 1], /reached main without a reviewed pull request/);
});

test('check: an open issue with the same title is not opened twice; a failure to read or post is a red run', () => {
  const title = issueFor(decide({ ...OK, statuses: [] }), { repo: 'acme/app', sha: SHA }).title;
  const dup = fakeRun({ open: [{ title }] });
  assert.equal(check(ENV, { run: dup.run }), 0);
  assert.ok(!dup.calls.some((c) => c[2] === 'create'));
  assert.equal(check(ENV, { run: fakeRun({ fail: '/pulls' }).run }), 1);
  assert.equal(check(ENV, { run: fakeRun({ fail: 'create' }).run }), 1);
});

test('the workflow template: env values only, no kept credentials, the expected logins and the tick paths', () => {
  const yml = readFileSync(join(HERE, 'after-merge-check.yml'), 'utf8');
  assert.match(yml, /branches: \[main\]/);
  assert.match(yml, /run: node \.github\/workflows\/after-merge-check\.mjs/);
  assert.match(yml, /issues: write/);
  assert.match(yml, /persist-credentials: false/);
  assert.match(yml, /REVIEW_LOGINS: \$\{\{ vars\.BOB_REVIEW_LOGINS \}\}/);
  assert.ok(yml.includes(`TICK_PATHS: ${DEFAULT_TICK_PATHS}`));
  assert.ok(!/run:.*\$\{\{/.test(yml), 'no value is pasted into the shell line');
});
