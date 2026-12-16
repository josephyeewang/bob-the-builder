import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFiles, parsePatch, riskOf, riskReasons, withRisk, readPrFiles, KIND_ASK, isTestPath } from './risk.mjs';

const patch = (added = [], removed = []) => ['@@ -1,1 +1,1 @@', ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join('\n');
const f = (path, status = 'modified', added, removed) => ({ path, status, ...(added || removed ? { patch: patch(added, removed) } : {}) });
const kindsOf = (files) => classifyFiles(files).kinds;
const one = (file) => classifyFiles([file]).findings;

test('parsePatch splits added and removed lines and skips the headers', () => {
  assert.deepEqual(parsePatch('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n context'), { added: ['new'], removed: ['old'] });
  assert.deepEqual(parsePatch(undefined), { added: null, removed: null });
});

test('a routine change is not flagged', () => {
  assert.deepEqual(kindsOf([f('src/app.js', 'modified', ['const x = 1;']), f('docs/guide.md', 'modified', ['Send an email to support.'])]), []);
});

test('deletions: any removed file, a test file plainly labelled', () => {
  const [d] = one(f('src/old.js', 'removed'));
  assert.deepEqual([d.kind, d.ask, d.file, d.reason], ['deletion', 'deletes', 'src/old.js', 'deletes this file']);
  const [t] = one(f('tests/old.test.mjs', 'removed'));
  assert.equal(t.kind, 'deletion');
  assert.equal(t.reason, 'deletes a test file');
});

test('database: migrations, SQL, schema files, and table changes in code', () => {
  for (const p of ['db/migrations/0042_add_total.sql', 'supabase/migrations/2026_x.sql', 'scripts/fix.sql', 'prisma/schema.prisma', 'supabase/config.toml']) {
    assert.ok(kindsOf([f(p, 'added', ['x'])]).includes('database'), p);
  }
  const code = one(f('src/jobs/clean.ts', 'modified', ['await sql`DELETE FROM orders WHERE stale`;']));
  assert.ok(code.some((x) => x.kind === 'database' && /row delete/.test(x.reason)), JSON.stringify(code));
  assert.ok(kindsOf([f('src/db.js', 'modified', ['await knex.schema.createTable("users", t => {})'])]).includes('database'));
  // Prose in a comment is not a table change.
  assert.deepEqual(kindsOf([f('src/a.js', 'modified', ['// create the table of contents for the page'])]), []);
  assert.equal(KIND_ASK.database, 'production settings or data');
});

test('hosting: hosting settings and CI deploy workflows', () => {
  for (const p of ['vercel.json', 'apps/web/vercel.ts', 'wrangler.toml', 'netlify.toml', 'Dockerfile', 'docker-compose.prod.yml', 'fly.toml', 'next.config.mjs']) {
    assert.ok(kindsOf([f(p, 'modified', ['x'])]).includes('hosting'), p);
  }
  assert.ok(kindsOf([f('.github/workflows/deploy.yml', 'modified', ['x'])]).includes('hosting'));
  assert.ok(kindsOf([f('.github/workflows/ci.yml', 'modified', ['      - run: npx vercel --prod'])]).includes('hosting'));
  // A CI workflow that only runs tests is not a deploy.
  assert.ok(!kindsOf([f('.github/workflows/ci.yml', 'modified', ['      - run: npm test'])]).includes('hosting'));
});

test('rules: instructions files every AI session or commit check reads', () => {
  for (const p of ['AGENTS.md', 'CLAUDE.md', 'packages/x/CLAUDE.md', 'rules.md', '.claude/settings.json', '.claude/agents/helper.md', '.codex/config.toml', 'scripts/hooks/pre-commit.sh', '.husky/pre-push', 'skill/SKILL.md', '.mcp.json']) {
    const r = one(f(p, 'modified', ['x']));
    assert.ok(r.some((x) => x.kind === 'rules' && x.ask === 'rules or instructions files'), p);
  }
  // React's hooks folder is code, not commit hooks; a test of a hook script is not a rule.
  assert.deepEqual(kindsOf([f('src/hooks/useCart.ts', 'modified', ['export const a = 1;'])]), []);
  assert.deepEqual(kindsOf([f('scripts/hooks/pre-commit.test.mjs', 'modified', ['x'])]), []);
});

test('messages: a sender\'s SDK, its API address, or a send call', () => {
  const cases = [
    ['src/mail.ts', "import { Resend } from 'resend';"],
    ['src/sms.js', "const twilio = require('twilio');"],
    ['src/push.mjs', "import webpush from 'web-push';"],
    ['src/notify.py', 'from twilio.rest import Client'],
    ['src/alert.ts', "await fetch('https://hooks.slack.com/services/T0/B0/X', { method: 'POST' });"],
    ['src/welcome.ts', 'await transporter.sendMail({ to: user.email });'],
    ['src/remind.ts', '  await sendEmail(user, "Your trial ends");'],
  ];
  for (const [p, line] of cases) {
    const r = one(f(p, 'modified', [line]));
    assert.ok(r.some((x) => x.kind === 'messages' && x.ask === 'messages to people' && x.file === p), `${p}: ${JSON.stringify(r)}`);
  }
});

test('messages false positives: a test mentioning email, prose, a comment, and the Claude SDK are not senders', () => {
  assert.deepEqual(kindsOf([f('tests/signup.test.mjs', 'modified', ["import { Resend } from 'resend';", "assert.equal(user.email, 'a@b.c'); await sendEmail(x);"])]), []);
  assert.deepEqual(kindsOf([f('src/__tests__/mail.js', 'modified', ['await transporter.sendMail({})'])]), []);
  assert.deepEqual(kindsOf([f('docs/email.md', 'modified', ["import { Resend } from 'resend';"])]), []);
  assert.deepEqual(kindsOf([f('src/user.ts', 'modified', ['  // later we sendEmail( to remind them'])]), []);
  assert.deepEqual(kindsOf([f('src/ai.ts', 'modified', ['const r = await client.messages.create({ model, messages });'])]), []);
});

test('launch: a flag switched on, or a new public page or route', () => {
  assert.ok(kindsOf([f('src/flags.ts', 'modified', ['  newCheckout: true,'], ['  newCheckout: false,'])]).includes('launch'));
  assert.ok(kindsOf([f('config/app.json', 'modified', ['  "featureNewCheckout": true'])]).includes('launch'));
  assert.ok(kindsOf([f('src/config.ts', 'modified', ['  checkoutEnabled: true,'], ['  checkoutEnabled: false,'])]).includes('launch'));
  assert.ok(kindsOf([f('.env.production', 'modified', ['NEXT_PUBLIC_FEATURE_PRICING=on'])]).includes('launch'));
  for (const p of ['app/pricing/page.tsx', 'src/app/api/signup/route.ts', 'pages/about.tsx', 'src/routes/blog/+page.svelte', 'public/landing.html']) {
    assert.ok(kindsOf([f(p, 'added', ['x'])]).includes('launch'), p);
  }
  // An edited page is not a first launch; nor is an "enabled" that was not switched from off, outside a flag file.
  assert.ok(!kindsOf([f('app/pricing/page.tsx', 'modified', ['<h1>Plans</h1>'])]).includes('launch'));
  assert.ok(!kindsOf([f('src/opts.ts', 'modified', ['  cacheEnabled: true,'])]).includes('launch'));
  assert.ok(!kindsOf([f('tests/flags.test.ts', 'modified', ['  featureX: true,'])]).includes('launch'));
});

test('a code file whose changes GitHub did not show is unread, never routine; a list too long is unread', () => {
  const [u] = one({ path: 'src/huge.js', status: 'modified', changes: 40000 });
  assert.deepEqual([u.kind, u.ask], ['unread', 'unknown']);
  assert.deepEqual(kindsOf([{ path: 'src/moved.js', previous_path: 'src/old.js', status: 'renamed', changes: 0 }]), [], 'a pure rename has nothing to read');
  assert.deepEqual(kindsOf([{ path: 'assets/logo.png', status: 'modified', changes: 0 }]), [], 'a picture has no text diff to read');
  const many = Array.from({ length: 3000 }, (_, i) => f(`docs/n${i}.md`, 'modified', ['x']));
  assert.ok(kindsOf(many).includes('unread'));
});

test('a rename names both paths', () => {
  const r = classifyFiles([{ path: 'docs/old-rules.md', previous_path: 'rules.md', status: 'renamed', patch: '' }]).findings;
  assert.ok(r.some((x) => x.kind === 'rules' && x.file === 'rules.md'));
});

test('isTestPath', () => {
  for (const p of ['tests/a.js', 'src/a.test.ts', 'x/__tests__/b.js', 'orchestrate/x.test-helper.mjs', 'pkg/a_test.go', 'test_x.py', 'm/fixtures/a.json']) assert.ok(isTestPath(p), p);
  for (const p of ['src/testimonials.tsx', 'src/latest.js']) assert.ok(!isTestPath(p), p);
});

// The gh side: the files read, the reasons worded, and the union merge-pr makes.
const ghWith = (rows, code = 0) => ({ calls: [], async gh(args) { this.calls.push(args); return code ? { code, stdout: '', stderr: 'HTTP 502' } : { code: 0, stdout: rows.map((r) => JSON.stringify(r)).join('\n') }; } });

test('readPrFiles reads every page with the diff, and riskOf turns a failed read into one unread finding', async () => {
  const io = ghWith([{ status: 'renamed', filename: 'b.md', previous_filename: 'AGENTS.md', changes: 1, patch: '@@\n+x' }, { status: 'removed', filename: 'c.js', patch: null }]);
  assert.deepEqual(await readPrFiles(io, 'o/r', 7), [{ path: 'b.md', status: 'renamed', previous_path: 'AGENTS.md', changes: 1, patch: '@@\n+x' }, { path: 'c.js', status: 'removed' }]);
  assert.deepEqual(io.calls[0], ['api', '--paginate', 'repos/o/r/pulls/7/files?per_page=100', '--jq', '.[] | {status, filename, previous_filename, changes, patch}']);
  const bad = await riskOf(ghWith([], 1), 'o/r', 7);
  assert.deepEqual(bad.kinds, ['unread']);
  assert.deepEqual(riskReasons(bad), ['unknown ((the list): the list of changed files could not be read)']);
});

test('withRisk adds only ask names merge-pr does not have yet, one reason each', async () => {
  const io = ghWith([
    { status: 'removed', filename: 'docs/old.md' },
    { status: 'modified', filename: 'CLAUDE.md', patch: '@@\n+x' },
    { status: 'modified', filename: 'AGENTS.md', patch: '@@\n+x' },
  ]);
  const out = await withRisk(io, 'o/r', 1, ['deletes (removes docs/old.md)']);
  assert.deepEqual(out, ['deletes (removes docs/old.md)', 'rules or instructions files (CLAUDE.md: changes instructions every AI session or commit check reads, and 1 more)']);
  assert.deepEqual(await withRisk(ghWith([{ status: 'modified', filename: 'src/a.js', patch: '@@\n+x' }]), 'o/r', 1, []), []);
});

test('the risk module carries no live sender address or import in its own text', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('./risk.mjs', import.meta.url), 'utf8').split('\n');
  assert.deepEqual(classifyFiles([{ path: 'orchestrate/native/review/risk.mjs', status: 'added', patch: text.map((l) => `+${l}`).join('\n') }]).kinds, []);
});

// End to end through merge-pr: the script's kinds are unioned with the reviewer's, so a pass that names none still waits.
import { FakeGitHub, REPO, sha, green } from '../../ao/gate/fake-world.test-helper.mjs';
import { mergeOne } from './merge-pr.mjs';
import { nativeGh, MERGE_BASE } from './fake-native.test-helper.mjs';
import { passedDescription } from './pr.mjs';

const HEAD = sha('a');
function mergeWorld(files, { patchFor = {} } = {}) {
  const github = new FakeGitHub();
  github.addPr(REPO, { head: HEAD, checks: [...green(), { __typename: 'StatusContext', context: 'bob/review', state: 'SUCCESS' }], files });
  const n = nativeGh(github);
  n.plant(REPO, HEAD, 'success', { description: passedDescription('reviewer', { base: 'main', mergeBase: MERGE_BASE, ask: [] }) });
  // The fake's file list has no diffs; a planted one is added to the rows it answers.
  const gh = async (args, o) => {
    const r = await n.gh(args, o);
    if (!/\/pulls\/\d+\/files/.test(args[2] ?? '') || r.code !== 0) return r;
    return { ...r, stdout: String(r.stdout).split('\n').filter(Boolean).map((l) => { const x = JSON.parse(l); return JSON.stringify(patchFor[x.filename] ? { ...x, changes: 1, patch: patchFor[x.filename] } : x); }).join('\n') };
  };
  const out = [];
  return { github, io: { gh }, out, print: (l) => out.push(l) };
}

test('merge-pr: a rules file, a message sender or a new public page passed with ask=none waits for the owner\'s words', async () => {
  for (const [files, patchFor, why] of [
    [[{ status: 'modified', filename: 'CLAUDE.md' }], {}, 'rules or instructions files (CLAUDE.md: changes instructions every AI session or commit check reads)'],
    [[{ status: 'modified', filename: 'src/mail.ts' }], { 'src/mail.ts': "@@ -0,0 +1 @@\n+import { Resend } from 'resend';" }, 'messages to people (src/mail.ts: imports resend, a service that sends email, texts or notifications)'],
    [[{ status: 'added', filename: 'app/pricing/page.tsx' }], {}, 'first customer-visible feature (app/pricing/page.tsx: adds a new public page or route)'],
  ]) {
    const w = mergeWorld(files, { patchFor });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, w.out.join('\n'));
    assert.equal(w.out[0], `Not merged: ${REPO}#1: This change needs Joe's yes first (${why}). Ask him; then re-run with --owner-approved "his words".`);
    assert.equal(w.github.mergeCalls().length, 0);
    const ok = mergeWorld(files, { patchFor });
    assert.equal(await mergeOne({ io: ok.io, repo: REPO, n: 1, ownerApproved: 'Yes, ship it.', print: ok.print }), 0, ok.out.join('\n'));
    assert.ok(ok.github.pr(REPO, 1).comments[0].body.includes(`Why it needed his yes: ${why}.`));
  }
});

test('merge-pr: a routine change still merges without the owner\'s words', async () => {
  const w = mergeWorld([{ status: 'modified', filename: 'src/app.js' }], { patchFor: { 'src/app.js': '@@\n+const x = 1;' } });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
});
