#!/usr/bin/env node
// risk.mjs — a script, not an AI's label, sorts a pull request's changed files into the kinds the owner asks to approve
// first (roadmap R-RG-1).
//
// WHY. merge-pr.mjs waited for the owner's words on the kinds the reviewer AI named, and on the few the shared
// definition (ao/review/config.mjs DEFAULT_ASK_TYPES) catches from paths: a removed file, a migration, vercel.json. An AI
// can forget to name a kind; the changed files can't. This reads the files and their diff and names each ask-first kind
// it finds, with the file and a plain one-line reason. merge-pr unions these with the reviewer's kinds, so a change
// either one flags waits for --owner-approved.
//
// THE KINDS (each maps to the ask-first name merge-pr already uses, so the two lists union by name):
//   deletion   a removed file (a test file's removal is still a deletion, labelled as a test file)     → deletes
//   database   a migration, a .sql file, a schema file, a table change or row delete in code              → production settings or data
//   hosting    hosting and deploy settings (vercel, wrangler, netlify, Docker, fly, CI deploy workflows)  → production settings or data
//   rules      instructions every AI session or commit check reads (AGENTS.md, CLAUDE.md, rules.md, .claude/, .codex/, hooks)
//                                                                                                        → rules or instructions files
//   messages   code that sends email, texts or notifications to people (a sender's SDK, its API address, a send call)
//                                                                                                        → messages to people
//   launch     a feature flag switched on, or a new public page or route                                  → first customer-visible feature
//   unread     a file whose changes GitHub did not show, so it could not be read                          → unknown
//
// WHAT IT REUSES. M10's classify.mjs is the parked engine's sorter. It is bound to a product's rules file and denies by
// default (every code line counts as a possible database change), so calling it here would flag every pull request.
// Its pattern pieces are imported instead (SCHEMA_SCANS, DELETE_SCANS, scanHit, importsPackage) and so is its path
// matcher (paths.mjs compileList), so both read SQL, imports and paths the same way.
//
// FALSE ALARMS KEPT LOW, ON PURPOSE. Test files (tests/, *.test.*, fixtures) are never read as senders, launches, rules
// or database code; plain documents (.md, .txt) are read by path only, never as code; and in code, SQL statements are
// looked for outside comment lines (library calls like createTable count anywhere). A sorter that cries wolf on every
// change trains the owner to approve without reading.
//
//   classifyFiles(files) → { findings: [{ kind, ask, file, reason }], kinds: [kind] }   pure
//     files: [{ path, previous_path?, status: added|modified|removed|renamed|copied, changes?, patch? }] (GitHub's shape, renamed)
//   readPrFiles(io, repo, n) → files   (gh api, paginated; throws when gh fails)
//   riskOf(io, repo, n) → { findings, kinds }   a list that can't be read is one 'unread' finding, never routine
//   riskReasons(result) → ["<ask name> (<file>: <reason>)"]   one per ask name, the way merge-pr words its reasons
//   withRisk(io, repo, n, reasons) → reasons plus every risk reason whose ask name is not already among them
//
//   node orchestrate/native/review/risk.mjs <owner/repo> <pr-number> [--json]
//   Exit: 0 read (whatever it found) · 1 could not read · 2 bad words

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SCHEMA_SCANS, DELETE_SCANS, scanHit, importsPackage } from '../../modules/M10-rules/classify.mjs';
import { compileList } from '../../modules/M10-rules/paths.mjs';

export const KIND_ASK = Object.freeze({
  deletion: 'deletes',
  database: 'production settings or data',
  hosting: 'production settings or data',
  rules: 'rules or instructions files',
  messages: 'messages to people',
  launch: 'first customer-visible feature',
  unread: 'unknown',
});
export const KINDS = Object.freeze(Object.keys(KIND_ASK));
// GitHub's pull request file list stops at 3000 files, so a list that long may be cut off.
export const MAX_FILES = 3000;

const TEST = /(^|\/)(tests?|__tests__|__mocks__|spec|specs|fixtures|e2e|testdata)\/|\.(test|spec)\.[A-Za-z0-9]+$|\.test-helper\.[A-Za-z0-9]+$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$/i;
export const isTestPath = (p) => TEST.test(p);
// Prose and data that is never run: read by path only.
const PROSE = /\.(md|mdx|markdown|txt|rst|adoc|csv|png|jpe?g|gif|svg|pdf|ico|webp|lock)$/i;
const isProse = (p) => PROSE.test(p);

const RULES = compileList([
  '**/AGENTS.md', '**/CLAUDE.md', '**/CLAUDE.local.md', '**/GEMINI.md', '**/rules.md', '**/worker-rules.md', '**/SKILL.md',
  '**/.claude/**', '**/.codex/**', '**/.cursor/**', '**/.cursorrules', '**/.windsurfrules', '**/.mcp.json',
  '**/.github/copilot-instructions.md', '**/.husky/**', '**/.githooks/**', '**/git-hooks/**', 'scripts/hooks/**',
  '**/.pre-commit-config.yaml', '**/lefthook.{yml,yaml}', 'orchestrate/policy.yaml',
]);
const HOSTING = compileList([
  '**/vercel.{json,ts,js,mjs,cjs,mts}', '**/.vercel/**', '**/wrangler.{toml,json,jsonc}', '**/netlify.toml',
  '**/Dockerfile', '**/Dockerfile.*', '**/*.dockerfile', '**/docker-compose*.{yml,yaml}', '**/compose.{yml,yaml}',
  '**/fly.toml', '**/render.yaml', '**/railway.{json,toml}', '**/Procfile', '**/app.yaml', '**/firebase.json',
  '**/.firebaserc', '**/amplify.yml', '**/serverless.{yml,yaml}', '**/next.config.{js,mjs,cjs,ts}', '**/supabase/functions/**',
]);
const DATABASE = compileList([
  '**/migrations/**', '**/migration/**', '**/*.sql', '**/supabase/config.toml', '**/*.prisma', '**/drizzle/**',
  '**/drizzle.config.*', '**/alembic/**', '**/db/schema.rb', '**/db/seeds.rb', '**/seeds/**',
]);
const WORKFLOW = compileList(['.github/workflows/**']);
const DEPLOY_NAME = /deploy|release|publish|pages/i;
const DEPLOY_LINE = /\b(deploy\w*|vercel|wrangler|netlify|flyctl|gh-pages|docker\s+push|firebase\s+deploy|supabase\s+db\s+push)\b/i;
// A new public page or route: Next.js app and pages, Remix, SvelteKit, Astro, and static pages under public/.
const NEW_PAGE = compileList([
  '{,src/}app/**/page.{js,jsx,ts,tsx,mdx,md}', '{,src/}app/**/route.{js,ts}', '{,src/}pages/**/*.{js,jsx,ts,tsx,mdx,md,astro}',
  '{,src/}app/routes/**', 'src/routes/**/+page.svelte', 'src/routes/**/+server.{js,ts}', 'public/**/*.html',
]);
const flagFile = (p) => /(^|[/._-])(flags?|features?|feature-flags|launch(es)?|rollouts?)([/._-]|$)/i.test(p);

// Message senders: their package names (read as imports, through M10's importsPackage), their API addresses (as part of
// a web address) and the send calls they share. A call like the Claude SDK's messages.create is not on the list.
export const SENDER_PACKAGES = Object.freeze([
  'resend', '@sendgrid/mail', 'nodemailer', 'postmark', 'twilio', 'mailgun.js', 'mailgun-js', '@mailchimp/mailchimp_transactional',
  '@aws-sdk/client-ses', '@aws-sdk/client-sesv2', '@aws-sdk/client-sns', '@aws-sdk/client-pinpoint', 'web-push',
  'firebase-admin/messaging', 'expo-server-sdk', '@onesignal/node-onesignal', 'onesignal-node', '@novu/node',
  '@knocklabs/node', '@slack/web-api', '@slack/webhook', 'loops', 'messagebird', '@vonage/server-sdk', 'plivo', 'telnyx',
  '@getbrevo/brevo', 'sib-api-v3-sdk', '@trycourier/courier',
]);
const PY_SENDER = /^\s*(?:from|import)\s+(smtplib|twilio|sendgrid|resend|postmarker|mailgun|pywebpush|exponent_server_sdk|slack_sdk)\b/;
const SENDER_HOST = /https?:\/\/(?:api\.resend\.com|api\.sendgrid\.com|api\.twilio\.com|api\.postmarkapp\.com|api\.(?:eu\.)?mailgun\.net|fcm\.googleapis\.com|onesignal\.com\/api|hooks\.slack\.com|api\.pushover\.net|exp\.host\/--\/api\/v2\/push|api\.brevo\.com|api\.sendinblue\.com|app\.loops\.so\/api|api\.telegram\.org)/i;
const SEND_CALL = /\.sendMail\s*\(|\bsendNotification\s*\(|\bsmtplib\.SMTP|\.emails\.send\s*\(|\bsgMail\.send\s*\(|\bsend(?:Email|Mail|Sms|SMS|Text|Push|PushNotification)\w*\s*\(/;

// A flag switched on: a key that names a flag or a launch, set to on; in a flag file (flags.ts, features.json), any key
// set to on. Elsewhere a plain "enabled" key counts only when the same change switched it from off.
const ON = String.raw`(?:true|["'\x60]?(?:on|enabled|yes|live)["'\x60]?|100)(?![A-Za-z0-9_])`;
const STRONG_ON = new RegExp(String.raw`([A-Za-z0-9_.-]*(?:flag|feature|launch|rollout|beta|go_?live|is_?live|public)[A-Za-z0-9_.-]*)["'\x60]?\s*[:=]\s*${ON}`, 'i');
const KEY_ON = new RegExp(String.raw`([A-Za-z0-9_.-]+)["'\x60]?\s*[:=]\s*${ON}`, 'i');   // any key, in a flag file
const ANY_ON = new RegExp(String.raw`([A-Za-z0-9_.-]*(?:enabled?|active|visible)[A-Za-z0-9_.-]*)["'\x60]?\s*[:=]\s*${ON}`, 'i');
const offFor = (key) => new RegExp(String.raw`${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\x60]?\s*[:=]\s*(?:false|["'\x60]?(?:off|disabled|no)["'\x60]?|0)(?![A-Za-z0-9_])`, 'i');

const COMMENT = /^\s*(\/\/|#|\*|\/\*|--|<!--)/;

/** A unified diff's added and removed lines (no headers). An absent patch → null for both. */
export function parsePatch(patch) {
  if (typeof patch !== 'string') return { added: null, removed: null };
  const added = []; const removed = [];
  for (const l of patch.split('\n')) {
    if (l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+')) added.push(l.slice(1));
    else if (l.startsWith('-')) removed.push(l.slice(1));
  }
  return { added, removed };
}

const CODE = /\.(m?[jt]sx?|cjs|mts|cts|py|rb|go|php|java|kt|rs|cs|swift|ex|exs|sh|svelte|vue|astro)$/i;
const CONFIG = /\.(json|jsonc|ya?ml|toml|env|ini)$|(^|\/)\.env[^/]*$/i;

/** Pure: the ask-first findings in a list of changed files. */
export function classifyFiles(files) {
  const findings = [];
  const add = (kind, file, reason) => findings.push({ kind, ask: KIND_ASK[kind], file, reason });
  const list = Array.isArray(files) ? files : [];
  if (!Array.isArray(files)) add('unread', '(none)', 'the list of changed files was not a list');
  if (list.length >= MAX_FILES) add('unread', '(the list)', `${MAX_FILES} files or more, so GitHub may have cut the list short`);
  for (const f of list) {
    const path = f?.path;
    if (typeof path !== 'string' || !path) { add('unread', String(path), 'a changed file with no name'); continue; }
    const test = isTestPath(path);
    const names = [path, ...(typeof f.previous_path === 'string' && f.previous_path !== path ? [f.previous_path] : [])];
    const touched = (m) => names.find((p) => m(p));

    if (f.status === 'removed') add('deletion', path, test ? 'deletes a test file' : 'deletes this file');

    if (!test) {
      const r = touched(RULES);
      if (r) add('rules', r, `${f.status === 'removed' ? 'removes' : 'changes'} instructions every AI session or commit check reads`);
      const h = touched(HOSTING);
      if (h) add('hosting', h, 'changes how or where the product is hosted or deployed');
      const d = touched(DATABASE);
      if (d) add('database', d, /\.sql$/i.test(d) || /migrations?\//i.test(d) ? 'a database migration or SQL file' : 'changes the database setup');
      if (f.status === 'added' && NEW_PAGE(path)) add('launch', path, 'adds a new public page or route');
    }

    const { added, removed } = parsePatch(f.patch);
    const wf = touched(WORKFLOW);
    if (wf) {
      const lines = [...(added ?? []), ...(removed ?? [])];
      if (DEPLOY_NAME.test(wf.split('/').pop()) || lines.some((l) => DEPLOY_LINE.test(l))) add('hosting', wf, 'a CI workflow that deploys or publishes');
    }

    if (test || isProse(path) || f.status === 'removed') continue;
    const code = CODE.test(path);
    const config = CONFIG.test(path);
    if (!code && !config) continue;
    if (added === null) {
      // GitHub leaves the patch out of a very large diff: when it counts changed lines but shows none, that file could
      // not be read, so it is not routine. A pure rename counts none; a list with no counts at all claims nothing.
      if (Number.isInteger(f.changes) && f.changes > 0) add('unread', path, 'GitHub did not show its changes, so it could not be checked');
      continue;
    }
    if (!added.length) continue;

    if (code) {
      const text = added.join('\n');
      const pkg = SENDER_PACKAGES.find((name) => importsPackage(text, name));
      const py = added.map((l) => PY_SENDER.exec(l)?.[1]).find(Boolean);
      const host = added.map((l) => SENDER_HOST.exec(l)?.[0]).find(Boolean);
      const call = added.find((l) => !COMMENT.test(l) && SEND_CALL.test(l));
      if (pkg || py) add('messages', path, `imports ${pkg ?? py}, a service that sends email, texts or notifications`);
      else if (host) add('messages', path, `calls ${host}, a service that sends email, texts or notifications`);
      else if (call) add('messages', path, `sends a message to people: ${call.trim().slice(0, 80)}`);

      const live = added.filter((l) => !COMMENT.test(l));
      if (/\.sql$/i.test(path)) { /* already database by path */ } else if (live.length && (scanHit(SCHEMA_SCANS, live) || scanHit(DELETE_SCANS, live))) {
        add('database', path, 'adds a table change or a row delete in code');
      }
    }
    // A flag switched on, in code or a config file.
    const flip = added.find((l) => !COMMENT.test(l) && STRONG_ON.test(l))
      ?? added.find((l) => {
        if (COMMENT.test(l)) return false;
        if (flagFile(path)) return KEY_ON.test(l);
        const m = ANY_ON.exec(l);
        return m && (removed ?? []).some((r) => offFor(m[1]).test(r));
      });
    if (flip) add('launch', path, `switches a feature on: ${flip.trim().slice(0, 80)}`);
  }
  // One finding per kind and file.
  const seen = new Set();
  const out = findings.filter((x) => { const k = `${x.kind}\n${x.file}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { findings: out, kinds: KINDS.filter((k) => out.some((x) => x.kind === k)) };
}

/** The pull request's changed files, with their diffs. Throws when gh fails. */
export async function readPrFiles(io, repo, n) {
  const r = await io.gh(['api', '--paginate', `repos/${repo}/pulls/${n}/files?per_page=100`, '--jq', '.[] | {status, filename, previous_filename, changes, patch}']);
  if (r.code !== 0) throw new Error(`files of ${repo}#${n}: gh failed (${r.code})`);
  return String(r.stdout).split('\n').filter(Boolean).map((l) => {
    const x = JSON.parse(l);
    return { path: x.filename, status: x.status, ...(x.previous_filename ? { previous_path: x.previous_filename } : {}), ...(Number.isInteger(x.changes) ? { changes: x.changes } : {}), ...(typeof x.patch === 'string' ? { patch: x.patch } : {}) };
  });
}

/** The findings for a pull request. A list that can't be read is one 'unread' finding: never routine. */
export async function riskOf(io, repo, n) {
  let files;
  try { files = await readPrFiles(io, repo, n); } catch {
    return { findings: [{ kind: 'unread', ask: KIND_ASK.unread, file: '(the list)', reason: 'the list of changed files could not be read' }], kinds: ['unread'] };
  }
  return classifyFiles(files);
}

/** One reason per ask name, worded as merge-pr words its reasons: "<ask> (<file>: <reason>[, and N more])". */
export function riskReasons({ findings }) {
  const by = new Map();
  for (const f of findings) (by.get(f.ask) ?? by.set(f.ask, []).get(f.ask)).push(f);
  return [...by].map(([ask, fs]) => `${ask} (${fs[0].file}: ${fs[0].reason}${fs.length > 1 ? `, and ${fs.length - 1} more` : ''})`);
}

/** The reasons merge-pr already has, plus each risk reason whose ask name it does not name yet. */
export async function withRisk(io, repo, n, reasons) {
  const mine = riskReasons(await riskOf(io, repo, n));
  const has = (r) => reasons.some((x) => x.startsWith(`${r.slice(0, r.indexOf(' ('))} (`));
  return [...reasons, ...mine.filter((r) => !has(r))];
}

/** The plain read-out: one line per finding. */
export function report(repo, n, { findings }) {
  if (!findings.length) return `${repo}#${n}: no ask-first kind found in its changed files.`;
  return [`${repo}#${n}: ${findings.length} ask-first finding(s):`, ...findings.map((f) => `  ${f.kind.padEnd(8)} ${f.file}: ${f.reason}  [asks: ${f.ask}]`)].join('\n');
}

async function main(argv) {
  const json = argv.includes('--json');
  const rest = argv.filter((a) => a !== '--json');
  if (rest.length !== 2 || !/^[^/\s]+\/[^/\s]+$/.test(rest[0]) || !/^\d+$/.test(rest[1])) {
    console.error('usage: risk.mjs <owner/repo> <pr-number> [--json]');
    return 2;
  }
  const { realIo } = await import('../../ao/review/io.mjs');
  const { nativeConfig } = await import('./config.mjs');
  const [repo, n] = [rest[0], Number(rest[1])];
  let io;
  try { io = realIo(nativeConfig()); } catch (e) { console.error(`risk: ${e.message}`); return 1; }
  let files;
  try { files = await readPrFiles(io, repo, n); } catch (e) { console.error(`Could not read: ${e.message}`); return 1; }
  const r = classifyFiles(files);
  console.log(json ? JSON.stringify({ repo, pr: n, ...r }, null, 2) : report(repo, n, r));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
