import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFiles, addedLines, withRisk, KIND_ASK, isTestPath, isFlagFile, RULES } from './risk.mjs';
import { removedAndPaths } from '../../ao/gate/github.mjs';

const patch = (added = []) => ['@@ -1,1 +1,1 @@', ...added.map((l) => `+${l}`)].join('\n');
const f = (path, status = 'modified', added) => ({ path, status, ...(added ? { patch: patch(added) } : {}) });
const kindsOf = (files) => classifyFiles(files).kinds;
const one = (file) => classifyFiles([file]).findings;

test('addedLines reads the added lines and skips the headers', () => {
  assert.deepEqual(addedLines('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n context'), ['new']);
  assert.equal(addedLines(undefined), null);
});

test('a routine change is not flagged, and a removed file is left to the shared definition ("deletes")', () => {
  assert.deepEqual(kindsOf([f('src/app.js', 'modified', ['const x = 1;']), f('docs/guide.md', 'modified', ['Send an email to support.'])]), []);
  assert.deepEqual(kindsOf([f('src/old.js', 'removed')]), []);
});

test('database: migrations, SQL, schema files, table changes on query lines, and query-builder deletes', () => {
  for (const p of ['db/migrations/0042_add_total.sql', 'supabase/migrations/2026_x.sql', 'scripts/fix.sql', 'prisma/schema.prisma', 'supabase/config.toml']) {
    assert.ok(kindsOf([f(p, 'added', ['x'])]).includes('database'), p);
  }
  for (const line of ['await sql`DELETE FROM orders WHERE stale`;', 'await db.query("TRUNCATE TABLE sessions")', 'await knex.schema.createTable("users", t => {})',
    "await supabase.from('orders').delete().eq('id', id)", 'await prisma.user.deleteMany({})', 'await prisma.user.delete({ where: { id } })']) {
    assert.ok(kindsOf([f('src/jobs/clean.ts', 'modified', [line])]).includes('database'), line);
  }
  // Not table changes: prose in a comment, a Tailwind class, Map.delete(key), a SQL word in plain text.
  for (const line of ['// create the table of contents for the page', '<p className="truncate text-sm">{name}</p>', 'seen.delete(key);', 'const msg = "drop table tennis from the list";']) {
    assert.deepEqual(kindsOf([f('src/a.tsx', 'modified', [line])]), [], line);
  }
  assert.equal(KIND_ASK.database, 'production settings or data');
});

test('hosting: hosting settings and CI deploy workflows', () => {
  for (const p of ['vercel.json', 'apps/web/vercel.ts', 'wrangler.toml', 'netlify.toml', 'Dockerfile', 'docker-compose.prod.yml', 'fly.toml', 'next.config.mjs']) {
    assert.ok(kindsOf([f(p, 'modified', ['x'])]).includes('hosting'), p);
  }
  assert.ok(kindsOf([f('.github/workflows/deploy.yml', 'modified', ['x'])]).includes('hosting'));
  assert.ok(kindsOf([f('.github/workflows/ci.yml', 'modified', ['      - run: npx vercel --prod'])]).includes('hosting'));
  assert.ok(!kindsOf([f('.github/workflows/ci.yml', 'modified', ['      - run: npm test'])]).includes('hosting'), 'a test-only workflow is not a deploy');
});

test('rules: the explicit instruction files plus any *-rules.md', () => {
  for (const p of ['AGENTS.md', 'CLAUDE.md', 'packages/x/CLAUDE.md', 'rules.md', 'build-protocol-core.md', 'orchestrate/ao/rules/worker-rules.md',
    'orchestrate/ao/rules/planner-rules.md', '.claude/settings.json', '.claude/agents/helper.md', '.codex/config.toml', 'scripts/hooks/pre-commit.sh',
    '.husky/pre-push', 'skill/SKILL.md', '.mcp.json', 'build-protocol.md', 'modes/audit.md', 'agents/bob-helper.md', 'skills/verdict/SKILL.md',
    'orchestrate/modules/M5-review-audit/worker-prompt.mjs', 'orchestrate/modules/M3-lead/lead-wording.mjs', 'orchestrate/ao/rules/generate.mjs',
    'orchestrate/native/review/risk.mjs', 'orchestrate/front-door.md']) {
    assert.ok(RULES(p), p);
    assert.ok(one(f(p, 'modified', ['x'])).some((x) => x.kind === 'rules' && x.ask === 'rules or instructions files'), p);
  }
  // React's hooks folder is code, not commit hooks; a test of a hook script is not a rule; a mode's folder below modes/
  // and a test of the worker wording are not either.
  for (const p of ['src/hooks/useCart.ts', 'scripts/hooks/pre-commit.test.mjs', 'docs/rules-of-thumb.md', 'modes/old/x.md', 'orchestrate/modules/M5-review-audit/worker-prompt.test.mjs']) {
    assert.deepEqual(kindsOf([f(p, 'modified', ['export const a = 1;'])]), [], p);
  }
});

test('messages: a sender\'s SDK, its API address, a send call, or a Supabase auth email', () => {
  const cases = [
    ['src/mail.ts', "import { Resend } from 'resend';"],
    ['src/sms.js', "const twilio = require('twilio');"],
    ['src/push.mjs', "import webpush from 'web-push';"],
    ['src/notify.py', 'from twilio.rest import Client'],
    ['src/alert.ts', "await fetch('https://hooks.slack.com/services/T0/B0/X', { method: 'POST' });"],
    ['src/welcome.ts', 'await transporter.sendMail({ to: user.email });'],
    ['src/remind.ts', '  await sendEmail(user, "Your trial ends");'],
    ['src/auth/reset.ts', 'await supabase.auth.resetPasswordForEmail(email);'],
    ['src/admin/invite.ts', 'await supabase.auth.admin.inviteUserByEmail(email);'],
    ['src/auth/login.ts', 'await supabase.auth.signInWithOtp({ email });'],
    ['src/admin/link.ts', "await supabase.auth.admin.generateLink({ type: 'magiclink', email });"],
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

test('public pages: a new page or route, added, renamed or copied, under "public pages"', () => {
  for (const p of ['app/pricing/page.tsx', 'src/app/api/signup/route.ts', 'pages/about.tsx', 'src/routes/blog/+page.svelte', 'public/landing.html']) {
    const [x] = one(f(p, 'added', ['x']));
    assert.deepEqual([x.kind, x.ask], ['page', 'public pages'], p);
  }
  assert.ok(kindsOf([{ path: 'app/pricing/page.tsx', previous_path: 'app/draft/page.tsx', status: 'renamed', changes: 0 }]).includes('page'));
  assert.ok(kindsOf([{ path: 'app/plans/page.tsx', previous_path: 'app/pricing/page.tsx', status: 'copied', changes: 0 }]).includes('page'));
  assert.ok(!kindsOf([f('app/pricing/page.tsx', 'modified', ['<h1>Plans</h1>'])]).includes('page'), 'an edited page is not new');
});

test('launch: a flag switched on, in code or a real flag file', () => {
  assert.ok(kindsOf([f('src/flags.ts', 'modified', ['  newCheckout: true,'])]).includes('launch'));
  assert.ok(kindsOf([f('config/app.json', 'modified', ['  "featureNewCheckout": true'])]).includes('launch'));
  assert.ok(kindsOf([f('.env.production', 'modified', ['NEXT_PUBLIC_FEATURE_PRICING=on'])]).includes('launch'));
  assert.ok(kindsOf([f('src/config.ts', 'modified', ['  checkoutRollout: 100,'])]).includes('launch'));
  assert.equal(KIND_ASK.launch, 'first customer-visible feature');
  // Not launches: isPublic, featuredImageWidth, an "enabled" outside a flag file, a features/ folder, a test file.
  for (const [p, line] of [['src/post.ts', '  isPublic: true,'], ['src/post.ts', '  featuredImageWidth: 100,'], ['src/post.ts', '  featuredImage: true,'],
    ['src/opts.ts', '  cacheEnabled: true,'], ['src/features/cart/state.ts', '  open: true,'], ['tests/flags.test.ts', '  featureX: true,']]) {
    assert.deepEqual(kindsOf([f(p, 'modified', [line])]), [], `${p}: ${line}`);
  }
});

test('isFlagFile matches real flag files only', () => {
  for (const p of ['src/flags.ts', 'config/feature-flags.json', 'feature_flags.yaml', 'config/app.flags.json', 'launchdarkly.config.ts', 'statsig.json', 'lib/growthbook.ts']) assert.ok(isFlagFile(p), p);
  for (const p of ['src/features/cart/state.ts', 'src/featureList.ts', 'src/flagged-items.ts']) assert.ok(!isFlagFile(p), p);
});

test('a code file whose changes GitHub did not show is unread, never routine', () => {
  const [u] = one({ path: 'src/huge.js', status: 'modified', changes: 40000 });
  assert.deepEqual([u.kind, u.ask], ['unread', 'unknown']);
  assert.deepEqual(kindsOf([{ path: 'src/moved.js', previous_path: 'src/old.js', status: 'renamed', changes: 0 }]), [], 'a pure rename has nothing to read');
  assert.deepEqual(kindsOf([{ path: 'assets/logo.png', status: 'modified', changes: 0 }]), [], 'a picture has no text diff to read');
});

test('a rename names both paths', () => {
  const r = classifyFiles([{ path: 'docs/old-notes.md', previous_path: 'rules.md', status: 'renamed', patch: '' }]).findings;
  assert.ok(r.some((x) => x.kind === 'rules' && x.file === 'rules.md'));
});

test('isTestPath', () => {
  for (const p of ['tests/a.js', 'src/a.test.ts', 'x/__tests__/b.js', 'orchestrate/x.test-helper.mjs', 'pkg/a_test.go', 'test_x.py', 'm/fixtures/a.json']) assert.ok(isTestPath(p), p);
  for (const p of ['src/testimonials.tsx', 'src/latest.js']) assert.ok(!isTestPath(p), p);
});

test('removedAndPaths reads the one list with its diffs; withRisk unions by name and names an unread list\'s cause', async () => {
  const calls = [];
  const io = { gh: async (args) => { calls.push(args); return { code: 0, stdout: [{ status: 'renamed', filename: 'b.md', previous_filename: 'AGENTS.md', changes: 1, patch: '@@\n+x' }, { status: 'removed', filename: 'c.js', patch: null }].map((r) => JSON.stringify(r)).join('\n') }; } };
  const read = await removedAndPaths(io, 'o/r', 7);
  assert.deepEqual(read.removed, ['c.js']);
  assert.deepEqual(read.files, [{ path: 'b.md', status: 'renamed', previous_path: 'AGENTS.md', changes: 1, patch: '@@\n+x' }, { path: 'c.js', status: 'removed', previous_path: undefined, changes: undefined, patch: undefined }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(-1), ['.[] | {status, filename, previous_filename, changes, patch}']);

  assert.deepEqual(withRisk(read.files, ['deletes (removes c.js)']), ['deletes (removes c.js)', 'rules or instructions files (AGENTS.md: changes instructions every AI session or commit check reads)']);
  assert.deepEqual(withRisk([f('CLAUDE.md', 'modified', ['x']), f('AGENTS.md', 'modified', ['x'])], []), ['rules or instructions files (CLAUDE.md: changes instructions every AI session or commit check reads, and 1 more)']);
  assert.deepEqual(withRisk([f('src/a.js', 'modified', ['x'])], []), []);
  // An unread list stays ask-first and names its cause; a list the script can't read says why.
  assert.deepEqual(withRisk(null, ['unknown (the list of changed files could not be read)'], 'gh failed (1)'), ['unknown (the list of changed files could not be read: gh failed (1))']);
  assert.deepEqual(withRisk(null, [], 'gh failed (1)'), ['unknown (the list of changed files could not be read: gh failed (1))']);
  assert.match(withRisk([{ path: null }], [])[0], /^unknown \(the risk script could not read the changed files: /);
});

test('the risk module carries no live sender address or import in its own text', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('./risk.mjs', import.meta.url), 'utf8').split('\n');
  // risk.mjs is itself an instruction file (D-056), so 'rules' is its one kind: no sender, deploy or database kind.
  assert.deepEqual(classifyFiles([{ path: 'orchestrate/native/review/risk.mjs', status: 'added', patch: text.map((l) => `+${l}`).join('\n') }]).kinds, ['rules']);
});

test('a change to risk.mjs, where the instruction-file list lives, is an instruction-file change (D-056)', () => {
  // Removing a pattern from RULE_PATTERNS would shrink what needs the owner's yes; the change itself must need it.
  const shrink = f('orchestrate/native/review/risk.mjs', 'modified', ["  'orchestrate/front-door.md',"]);
  assert.ok(RULES('orchestrate/native/review/risk.mjs'));
  assert.ok(one(shrink).some((x) => x.kind === 'rules' && x.ask === 'rules or instructions files'));
  assert.deepEqual(kindsOf([f('orchestrate/native/review/risk.test.mjs', 'modified', ['x'])]), [], 'its test is not one');
});

// End to end through merge-pr: the script's kinds are unioned with the reviewer's, so a pass that names none still waits,
// and the file list is read once per decision.
import { FakeGitHub, REPO, sha, green } from '../../ao/gate/fake-world.test-helper.mjs';
import { mergeOne } from './merge-pr.mjs';
import { nativeGh, MERGE_BASE } from './fake-native.test-helper.mjs';
import { passedDescription } from './pr.mjs';

const HEAD = sha('a');
function mergeWorld(files, { patchFor = {} } = {}) {
  const github = new FakeGitHub();
  github.addPr(REPO, { head: HEAD, checks: [...green(), { __typename: 'StatusContext', context: 'bob/review', state: 'SUCCESS' }], files });
  const n = nativeGh(github, { body: 'No row: a test change on no roadmap row' }); // every merge names its row, or says it has none
  n.plant(REPO, HEAD, 'success', { description: passedDescription('reviewer', { base: 'main', mergeBase: MERGE_BASE, ask: [] }) });
  let fileReads = 0;
  // The fake's file list has no diffs; a planted one is added to the rows it answers.
  const gh = async (args, o) => {
    const r = await n.gh(args, o);
    if (!/\/pulls\/\d+\/files/.test(args[2] ?? '') || r.code !== 0) return r;
    fileReads += 1;
    return { ...r, stdout: String(r.stdout).split('\n').filter(Boolean).map((l) => { const x = JSON.parse(l); return JSON.stringify(patchFor[x.filename] ? { ...x, changes: 1, patch: patchFor[x.filename] } : x); }).join('\n') };
  };
  const out = [];
  return { github, io: { gh }, out, print: (l) => out.push(l), fileReads: () => fileReads };
}

test('merge-pr: a rules file, a message sender or a new public page passed with ask=none waits for the owner\'s words', async () => {
  for (const [files, patchFor, why] of [
    [[{ status: 'modified', filename: 'CLAUDE.md' }], {}, 'rules or instructions files (CLAUDE.md: changes instructions every AI session or commit check reads)'],
    [[{ status: 'modified', filename: 'src/mail.ts' }], { 'src/mail.ts': "@@ -0,0 +1 @@\n+import { Resend } from 'resend';" }, 'messages to people (src/mail.ts: imports resend, a service that sends email, texts or notifications)'],
    [[{ status: 'added', filename: 'app/pricing/page.tsx' }], {}, 'public pages (app/pricing/page.tsx: adds a new public page or route)'],
  ]) {
    const w = mergeWorld(files, { patchFor });
    assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 1, w.out.join('\n'));
    assert.equal(w.out[0], `Not merged: ${REPO}#1: This change needs the owner's yes first (${why}). Ask the owner; then re-run with --owner-approved "the owner's words".`);
    assert.equal(w.github.mergeCalls().length, 0);
    assert.equal(w.fileReads(), 1, 'one decision reads the file list once');
    const ok = mergeWorld(files, { patchFor });
    assert.equal(await mergeOne({ io: ok.io, repo: REPO, n: 1, ownerApproved: 'Yes, ship it.', print: ok.print }), 0, ok.out.join('\n'));
    assert.ok(ok.github.pr(REPO, 1).comments[0].body.includes(`Why it needed his yes: ${why}.`));
    assert.equal(ok.fileReads(), 2, 'two decisions (the second reading before the merge), one read each');
  }
});

test('merge-pr: a routine change still merges without the owner\'s words', async () => {
  const w = mergeWorld([{ status: 'modified', filename: 'src/app.js' }], { patchFor: { 'src/app.js': '@@\n+const x = 1;' } });
  assert.equal(await mergeOne({ io: w.io, repo: REPO, n: 1, print: w.print }), 0, w.out.join('\n'));
});
