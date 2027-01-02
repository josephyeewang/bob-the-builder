#!/usr/bin/env node
// risk.mjs — a script, not an AI's label, sorts a pull request's changed files into the kinds the owner asks to approve
// first (roadmap R-RG-1). merge-pr.mjs's askFirstOf reads the file list once (ao/gate/github.mjs removedAndPaths, which
// the shared ask-first definition also reads for removed files, vercel.json and migrations) and unions these kinds with
// the reviewer's by name, so a change either one flags waits for --owner-approved. The kinds and their ask-first names:
//   database  a migration, SQL or schema file, a table change in a SQL-like line, a query-builder delete → production settings or data
//   hosting   hosting and deploy settings (vercel, wrangler, netlify, Docker, CI deploys)                → production settings or data
//   rules     the instruction files every AI session or commit check reads (RULES below)                  → rules or instructions files
//   messages  code that imports or calls an email, text or notification sender (Supabase auth emails too) → messages to people
//   page      a new public page or route (added, renamed or copied)                                        → public pages
//   launch    a feature flag switched on                                                                   → first customer-visible feature
//   unread    a code file whose changes GitHub would not show                                              → unknown
// Removed files are left to the shared definition ("deletes"). It reuses M10's SQL and import scans and its path matcher;
// M10's own classifyChange is bound to a rules file and denies every code line, so it is not called. Every false flag
// costs the owner an approval, so: test files are never read as code, documents are read by path only, and SQL is looked
// for only on lines that name a query.
//
//   classifyFiles(files) → { findings: [{ kind, ask, file, reason }], kinds }   files: removedAndPaths(...).files
//   withRisk(files, reasons, error?) → reasons plus one reason per ask name they do not name yet; files null = unread
//   node orchestrate/native/review/risk.mjs <owner/repo> <pr-number> [--json]   Exit: 0 read · 1 could not read · 2 bad words

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SCHEMA_SCANS, DELETE_SCANS, scanHit, importsPackage } from '../../modules/M10-rules/classify.mjs';
import { compileList } from '../../modules/M10-rules/paths.mjs';
import { removedAndPaths } from '../../ao/gate/github.mjs';

export const KIND_ASK = Object.freeze({
  database: 'production settings or data', hosting: 'production settings or data', rules: 'rules or instructions files',
  messages: 'messages to people', page: 'public pages', launch: 'first customer-visible feature', unread: 'unknown',
});
const KINDS = Object.keys(KIND_ASK);

export const isTestPath = (p) => /(^|\/)(tests?|__tests__|__mocks__|spec|fixtures|e2e|testdata)\/|\.(test|spec)\.\w+$|\.test-helper\.\w+$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$/i.test(p);
const PROSE = /\.(md|mdx|txt|rst|csv|png|jpe?g|gif|svg|pdf|ico|webp|lock)$/i;
const CODE = /\.(m?[jt]sx?|cjs|mts|cts|py|rb|go|php|java|kt|rs|cs|swift|ex|exs|sh|svelte|vue|astro)$/i;
const CONFIG = /\.(json|jsonc|ya?ml|toml|ini)$|(^|\/)\.env[^/]*$/i;
const COMMENT = /^\s*(\/\/|#|\*|\/\*|--|<!--)/;

// The instruction files: a short explicit list, plus any *-rules.md (worker-rules.md, planner-rules.md). One definition:
// the merge gate asks the owner first for these, and the scorecard's Learning section (measures/learning.mjs) counts
// merged changes to them as the AI editing its own instructions. Besides the files sessions load, it holds the build
// protocol and mode steps Bob's skill loads, the helpers' agent files, and the code the worker and lead rules are
// generated from (generate.mjs writes worker-rules.md from worker-prompt.mjs; lead-wording.mjs is the lead's wording).
// It holds orchestrate/front-door.md (D-069): Rules 34 and 35 say that file is part of them.
// It holds orchestrate/policy.yaml: Bob has no such file, but this list is applied to every product's repository, and a
// product set up for the parked engine may hold that rules file.
// It holds this file too (D-056): the list is defined here, so a change that shrank it would otherwise need no yes.
export const RULE_PATTERNS = Object.freeze(['**/AGENTS.md', '**/CLAUDE.md', '**/CLAUDE.local.md', '**/GEMINI.md', '**/rules.md', '**/*-rules.md',
  '**/build-protocol-core.md', '**/build-protocol.md', 'modes/*.md', 'agents/*.md', '**/SKILL.md', '**/.claude/**', '**/.codex/**',
  '**/.cursor/**', '**/.cursorrules', '**/.mcp.json', '**/.github/copilot-instructions.md', '**/.husky/**', '**/.githooks/**',
  'scripts/hooks/**', '**/.pre-commit-config.yaml', '**/lefthook.{yml,yaml}', 'orchestrate/policy.yaml', 'orchestrate/front-door.md',
  'orchestrate/ao/rules/generate.mjs', 'orchestrate/modules/M5-review-audit/worker-prompt.mjs', 'orchestrate/modules/M3-lead/lead-wording.mjs',
  'orchestrate/native/review/risk.mjs']);
export const RULES = compileList(RULE_PATTERNS);
const HOSTING = compileList(['**/vercel.{json,ts,js,mjs,cjs,mts}', '**/.vercel/**', '**/wrangler.{toml,json,jsonc}', '**/netlify.toml',
  '**/Dockerfile', '**/Dockerfile.*', '**/docker-compose*.{yml,yaml}', '**/fly.toml', '**/render.yaml', '**/railway.{json,toml}',
  '**/Procfile', '**/firebase.json', '**/next.config.{js,mjs,cjs,ts}', '**/supabase/functions/**']);
const DATABASE = compileList(['**/migrations/**', '**/*.sql', '**/supabase/config.toml', '**/*.prisma', '**/drizzle/**', '**/alembic/**', '**/db/schema.rb']);
const DEPLOY = /\b(deploy\w*|vercel|wrangler|netlify|flyctl|gh-pages|docker\s+push)\b/i;
const NEW_PAGE = compileList(['{,src/}app/**/page.{js,jsx,ts,tsx,mdx,md}', '{,src/}app/**/route.{js,ts}', '{,src/}pages/**/*.{js,jsx,ts,tsx,mdx,md,astro}',
  '{,src/}app/routes/**', 'src/routes/**/+page.svelte', 'src/routes/**/+server.{js,ts}', 'public/**/*.html']);

// SQL is read only on a line that names a query (a Tailwind "truncate text-sm" is not a statement); a query builder's
// delete() with no argument or with a where clause counts anywhere (Map.delete(key) does not).
const SQLISH = /\b(sql|query|execute|exec|raw|knex|prisma|db|supabase|rpc)\b/i;
const QB_DELETE = /\.delete\(\s*\)|\.delete\(\s*\{\s*where\b|\.deleteMany\s*\(/;

// Message senders, as imports (M10's importsPackage), as their API addresses, or as a send call. The Claude SDK's
// messages.create is not one.
const SENDERS = ['resend', '@sendgrid/mail', 'nodemailer', 'postmark', 'twilio', 'mailgun.js', '@aws-sdk/client-ses', '@aws-sdk/client-sesv2',
  '@aws-sdk/client-sns', 'web-push', 'firebase-admin/messaging', 'expo-server-sdk', '@onesignal/node-onesignal', '@novu/node',
  '@knocklabs/node', '@slack/web-api', '@slack/webhook', '@vonage/server-sdk', '@getbrevo/brevo'];
const PY_SENDER = /^\s*(?:from|import)\s+(smtplib|twilio|sendgrid|resend|pywebpush|slack_sdk)\b/;
const SENDER_HOST = /https?:\/\/(?:api\.resend\.com|api\.sendgrid\.com|api\.twilio\.com|api\.postmarkapp\.com|api\.mailgun\.net|fcm\.googleapis\.com|onesignal\.com\/api|hooks\.slack\.com|api\.telegram\.org)/i;
const SEND_CALL = /\.sendMail\s*\(|\bsendNotification\s*\(|\.emails\.send\s*\(|\bsend(?:Email|Mail|Sms|SMS|Text|Push)\w*\s*\(|\b(resetPasswordForEmail|inviteUserByEmail|signInWithOtp|generateLink)\s*\(/;

// A flag switched on: a key naming a flag or launch set to on (a rollout set to 100); in a real flag file (flags.*,
// feature-flags.*, *.flags.json, LaunchDarkly, Statsig or GrowthBook config) any key set to on.
const ON = String.raw`["'\x60]?\s*[:=]\s*(?:true|["'\x60]?(?:on|enabled|yes|live)["'\x60]?)(?![\w])`;
const FLAG_ON = new RegExp(String.raw`\w*(?:flag|feature(?!d)|launch|beta|go_?live|is_?live)[\w.-]*${ON}|\w*rollout[\w.-]*["'\x60]?\s*[:=]\s*100(?![\w])`, 'i');
const KEY_ON = new RegExp(String.raw`[\w.-]+${ON}`, 'i');
export const isFlagFile = (p) => /^(flags|feature[-_]flags)\.\w+$|\.flags\.json$|launchdarkly|statsig|growthbook/i.test(p.split('/').pop());

/** A unified diff's added lines; null when GitHub gave no patch. */
export function addedLines(patch) {
  if (typeof patch !== 'string') return null;
  return patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1));
}

/** Pure: the ask-first findings in a list of changed files. */
export function classifyFiles(files) {
  const findings = [];
  const add = (kind, file, reason) => findings.push({ kind, ask: KIND_ASK[kind], file, reason });
  for (const f of files) {
    const { path } = f;
    const test = isTestPath(path);
    const names = f.previous_path && f.previous_path !== path ? [path, f.previous_path] : [path];
    const hit = (m) => names.find((p) => m(p));
    const added = addedLines(f.patch);

    if (!test) {
      if (hit(RULES)) add('rules', hit(RULES), 'changes instructions every AI session or commit check reads');
      if (hit(HOSTING)) add('hosting', hit(HOSTING), 'changes how or where the product is hosted or deployed');
      if (hit(DATABASE)) add('database', hit(DATABASE), 'a database migration, SQL or schema file');
      if (['added', 'renamed', 'copied'].includes(f.status) && NEW_PAGE(path)) add('page', path, 'adds a new public page or route');
    }
    if (path.startsWith('.github/workflows/') && (/deploy|release|publish/i.test(path) || (added ?? []).some((l) => DEPLOY.test(l)))) add('hosting', path, 'a CI workflow that deploys or publishes');

    if (test || PROSE.test(path) || f.status === 'removed' || !(CODE.test(path) || CONFIG.test(path))) continue;
    if (added === null) {
      // GitHub leaves the patch out of a very large diff: lines changed but none shown means it could not be read.
      if (f.changes > 0) add('unread', path, 'GitHub did not show its changes, so it could not be checked');
      continue;
    }
    const live = added.filter((l) => !COMMENT.test(l));
    if (CODE.test(path)) {
      const pkg = SENDERS.find((name) => importsPackage(added.join('\n'), name)) ?? added.map((l) => PY_SENDER.exec(l)?.[1]).find(Boolean);
      const host = added.map((l) => SENDER_HOST.exec(l)?.[0]).find(Boolean);
      const call = live.find((l) => SEND_CALL.test(l));
      if (pkg) add('messages', path, `imports ${pkg}, a service that sends email, texts or notifications`);
      else if (host) add('messages', path, `calls ${host}, a service that sends email, texts or notifications`);
      else if (call) add('messages', path, `sends a message to people: ${call.trim().slice(0, 80)}`);
      const sqlish = live.filter((l) => SQLISH.test(l));
      // A schema library call (M10's third and fourth scans, the camelCase and snake_case forms) counts on any line.
      const tableCall = scanHit(SCHEMA_SCANS.slice(2), live);
      if (!hit(DATABASE) && (tableCall || (sqlish.length && scanHit([...SCHEMA_SCANS.slice(0, 2), ...DELETE_SCANS], sqlish)) || live.some((l) => QB_DELETE.test(l)))) {
        add('database', path, 'adds a table change or a row delete in code');
      }
    }
    const flip = live.find((l) => FLAG_ON.test(l) || (isFlagFile(path) && KEY_ON.test(l)));
    if (flip) add('launch', path, `switches a feature on: ${flip.trim().slice(0, 80)}`);
  }
  return { findings, kinds: KINDS.filter((k) => findings.some((x) => x.kind === k)) };
}

/** One reason per ask name, as merge-pr words its reasons: "<ask> (<file>: <reason>[, and N more])". */
export function riskReasons({ findings }) {
  const by = new Map();
  for (const f of findings) by.set(f.ask, [...(by.get(f.ask) ?? []), f]);
  return [...by].map(([ask, fs]) => `${ask} (${fs[0].file}: ${fs[0].reason}${fs.length > 1 ? `, and ${fs.length - 1} more` : ''})`);
}

/**
 * merge-pr's reasons plus each risk reason whose ask name they do not name yet. files: removedAndPaths(...).files, or
 * null when the list could not be read (then `error` says why, and it is "unknown", never routine).
 */
export function withRisk(files, reasons, error = null) {
  if (!Array.isArray(files)) {
    // The shared definition already says "unknown" without the cause; this names it, and stays ask-first.
    const why = `unknown (the list of changed files could not be read${error ? `: ${error}` : ''})`;
    return reasons.some((r) => r.startsWith('unknown (')) ? reasons.map((r) => (r === 'unknown (the list of changed files could not be read)' ? why : r)) : [...reasons, why];
  }
  let mine;
  try { mine = riskReasons(classifyFiles(files)); } catch (e) { mine = [`unknown (the risk script could not read the changed files: ${e?.message ?? e})`]; }
  const named = (r) => reasons.some((x) => x.startsWith(r.slice(0, r.indexOf(' (') + 2)));
  return [...reasons, ...mine.filter((r) => !named(r))];
}

async function main(argv) {
  const json = argv.includes('--json');
  const [repo, n, ...extra] = argv.filter((a) => a !== '--json');
  if (extra.length || !/^[^/\s]+\/[^/\s]+$/.test(repo ?? '') || !/^\d+$/.test(n ?? '')) { console.error('usage: risk.mjs <owner/repo> <pr-number> [--json]'); return 2; }
  const { realIo } = await import('../../ao/review/io.mjs');
  const { nativeConfig } = await import('./config.mjs');
  let r;
  try { r = classifyFiles((await removedAndPaths(realIo(nativeConfig()), repo, Number(n))).files); } catch (e) { console.error(`Could not read: ${e.message}`); return 1; }
  if (json) console.log(JSON.stringify({ repo, pr: Number(n), ...r }, null, 2));
  else if (!r.findings.length) console.log(`${repo}#${n}: no ask-first kind found in its changed files.`);
  else console.log([`${repo}#${n}: ${r.findings.length} ask-first finding(s):`, ...r.findings.map((f) => `  ${f.kind.padEnd(8)} ${f.file}: ${f.reason}  [asks: ${f.ask}]`)].join('\n'));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
