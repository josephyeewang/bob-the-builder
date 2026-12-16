#!/usr/bin/env node
// risk.mjs — a script, not an AI's label, sorts a pull request's changed files into the kinds the owner asks to approve
// first (roadmap R-RG-1). merge-pr.mjs unions them with the reviewer's kinds (withRisk), so a change either one flags
// waits for --owner-approved. Each kind maps to the ask-first name merge-pr already uses, so the two union by name:
//   deletion  a removed file (a test file's removal too, labelled as one)                  → deletes
//   database  a migration, SQL or schema file, or a table change / row delete in code       → production settings or data
//   hosting   hosting and deploy settings (vercel, wrangler, netlify, Docker, CI deploys)  → production settings or data
//   rules     AGENTS.md, CLAUDE.md, rules.md, .claude/, .codex/, commit hooks              → rules or instructions files
//   messages  code that imports or calls an email, text or notification sender             → messages to people
//   launch    a feature flag switched on, or a new public page or route                    → first customer-visible feature
//   unread    the file list, or a code file's changes, GitHub would not show                → unknown
// It reuses M10's SQL and import scans and its path matcher; M10's own classifyChange is bound to a rules file and denies
// every code line by default, so it is not called. Test files are never read as code, documents are read by path only,
// and SQL is looked for outside comment lines, so ordinary changes are not flagged.
//
//   classifyFiles(files) → { findings: [{ kind, ask, file, reason }], kinds }   files: [{ path, previous_path?, status, changes?, patch? }]
//   withRisk(io, repo, n, reasons) → reasons plus one reason per ask name they do not name yet
//   node orchestrate/native/review/risk.mjs <owner/repo> <pr-number> [--json]   Exit: 0 read · 1 could not read · 2 bad words

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SCHEMA_SCANS, DELETE_SCANS, scanHit, importsPackage } from '../../modules/M10-rules/classify.mjs';
import { compileList } from '../../modules/M10-rules/paths.mjs';

export const KIND_ASK = Object.freeze({
  deletion: 'deletes', database: 'production settings or data', hosting: 'production settings or data',
  rules: 'rules or instructions files', messages: 'messages to people', launch: 'first customer-visible feature', unread: 'unknown',
});
const KINDS = Object.keys(KIND_ASK);

export const isTestPath = (p) => /(^|\/)(tests?|__tests__|__mocks__|spec|fixtures|e2e|testdata)\/|\.(test|spec)\.\w+$|\.test-helper\.\w+$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$/i.test(p);
const PROSE = /\.(md|mdx|txt|rst|csv|png|jpe?g|gif|svg|pdf|ico|webp|lock)$/i;
const CODE = /\.(m?[jt]sx?|cjs|mts|cts|py|rb|go|php|java|kt|rs|cs|swift|ex|exs|sh|svelte|vue|astro)$/i;
const CONFIG = /\.(json|jsonc|ya?ml|toml|ini)$|(^|\/)\.env[^/]*$/i;
const COMMENT = /^\s*(\/\/|#|\*|\/\*|--|<!--)/;

const RULES = compileList(['**/AGENTS.md', '**/CLAUDE.md', '**/CLAUDE.local.md', '**/rules.md', '**/worker-rules.md', '**/SKILL.md',
  '**/.claude/**', '**/.codex/**', '**/.cursor/**', '**/.cursorrules', '**/.mcp.json', '**/.github/copilot-instructions.md',
  '**/.husky/**', '**/.githooks/**', 'scripts/hooks/**', '**/.pre-commit-config.yaml', '**/lefthook.{yml,yaml}', 'orchestrate/policy.yaml']);
const HOSTING = compileList(['**/vercel.{json,ts,js,mjs,cjs,mts}', '**/.vercel/**', '**/wrangler.{toml,json,jsonc}', '**/netlify.toml',
  '**/Dockerfile', '**/Dockerfile.*', '**/docker-compose*.{yml,yaml}', '**/fly.toml', '**/render.yaml', '**/railway.{json,toml}',
  '**/Procfile', '**/firebase.json', '**/next.config.{js,mjs,cjs,ts}', '**/supabase/functions/**']);
const DATABASE = compileList(['**/migrations/**', '**/*.sql', '**/supabase/config.toml', '**/*.prisma', '**/drizzle/**', '**/alembic/**', '**/db/schema.rb']);
const DEPLOY = /\b(deploy\w*|vercel|wrangler|netlify|flyctl|gh-pages|docker\s+push)\b/i;
const NEW_PAGE = compileList(['{,src/}app/**/page.{js,jsx,ts,tsx,mdx,md}', '{,src/}app/**/route.{js,ts}', '{,src/}pages/**/*.{js,jsx,ts,tsx,mdx,md,astro}',
  '{,src/}app/routes/**', 'src/routes/**/+page.svelte', 'src/routes/**/+server.{js,ts}', 'public/**/*.html']);

// Message senders, as imports (M10's importsPackage), as their API addresses, or as a send call. The Claude SDK's
// messages.create is not one.
const SENDERS = ['resend', '@sendgrid/mail', 'nodemailer', 'postmark', 'twilio', 'mailgun.js', '@aws-sdk/client-ses', '@aws-sdk/client-sesv2',
  '@aws-sdk/client-sns', 'web-push', 'firebase-admin/messaging', 'expo-server-sdk', '@onesignal/node-onesignal', '@novu/node',
  '@knocklabs/node', '@slack/web-api', '@slack/webhook', '@vonage/server-sdk', '@getbrevo/brevo'];
const PY_SENDER = /^\s*(?:from|import)\s+(smtplib|twilio|sendgrid|resend|pywebpush|slack_sdk)\b/;
const SENDER_HOST = /https?:\/\/(?:api\.resend\.com|api\.sendgrid\.com|api\.twilio\.com|api\.postmarkapp\.com|api\.mailgun\.net|fcm\.googleapis\.com|onesignal\.com\/api|hooks\.slack\.com|api\.telegram\.org)/i;
const SEND_CALL = /\.sendMail\s*\(|\bsendNotification\s*\(|\.emails\.send\s*\(|\bsend(?:Email|Mail|Sms|SMS|Text|Push)\w*\s*\(/;

// A flag switched on: a key naming a flag or launch set to on, or, in a flag file (flags.ts, features.json), any key.
const ON = String.raw`["'\x60]?\s*[:=]\s*(?:true|["'\x60]?(?:on|enabled|yes|live)["'\x60]?|100)(?![\w])`;
const FLAG_ON = new RegExp(String.raw`\w*(?:flag|feature|launch|rollout|beta|go_?live|is_?live|public)[\w.-]*${ON}`, 'i');
const KEY_ON = new RegExp(String.raw`[\w.-]+${ON}`, 'i');
const flagFile = (p) => /(^|[/._-])(flags?|features?|feature-flags|launch(es)?|rollouts?)([/._-]|$)/i.test(p);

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

    if (f.status === 'removed') add('deletion', path, test ? 'deletes a test file' : 'deletes this file');
    if (!test) {
      if (hit(RULES)) add('rules', hit(RULES), 'changes instructions every AI session or commit check reads');
      if (hit(HOSTING)) add('hosting', hit(HOSTING), 'changes how or where the product is hosted or deployed');
      if (hit(DATABASE)) add('database', hit(DATABASE), 'a database migration, SQL or schema file');
      if (f.status === 'added' && NEW_PAGE(path)) add('launch', path, 'adds a new public page or route');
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
      if (!hit(DATABASE) && live.length && (scanHit(SCHEMA_SCANS, live) || scanHit(DELETE_SCANS, live))) add('database', path, 'adds a table change or a row delete in code');
    }
    const flip = live.find((l) => FLAG_ON.test(l) || (flagFile(path) && KEY_ON.test(l)));
    if (flip) add('launch', path, `switches a feature on: ${flip.trim().slice(0, 80)}`);
  }
  return { findings, kinds: KINDS.filter((k) => findings.some((x) => x.kind === k)) };
}

/** The pull request's changed files, with their diffs. Throws when gh fails. */
export async function readPrFiles(io, repo, n) {
  const r = await io.gh(['api', '--paginate', `repos/${repo}/pulls/${n}/files?per_page=100`, '--jq', '.[] | {status, filename, previous_filename, changes, patch}']);
  if (r.code !== 0) throw new Error(`files of ${repo}#${n}: gh failed (${r.code})`);
  return String(r.stdout).split('\n').filter(Boolean).map((l) => {
    const x = JSON.parse(l);
    return { path: x.filename, status: x.status, previous_path: x.previous_filename ?? undefined, changes: x.changes ?? undefined, patch: x.patch ?? undefined };
  });
}

/** One reason per ask name, as merge-pr words its reasons: "<ask> (<file>: <reason>[, and N more])". */
export function riskReasons({ findings }) {
  const by = new Map();
  for (const f of findings) by.set(f.ask, [...(by.get(f.ask) ?? []), f]);
  return [...by].map(([ask, fs]) => `${ask} (${fs[0].file}: ${fs[0].reason}${fs.length > 1 ? `, and ${fs.length - 1} more` : ''})`);
}

/** merge-pr's reasons plus each risk reason whose ask name they do not name yet. A list that can't be read is "unknown". */
export async function withRisk(io, repo, n, reasons) {
  let mine;
  try { mine = riskReasons(classifyFiles(await readPrFiles(io, repo, n))); } catch { mine = ['unknown (the list of changed files could not be read)']; }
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
  try { r = classifyFiles(await readPrFiles(realIo(nativeConfig()), repo, n)); } catch (e) { console.error(`Could not read: ${e.message}`); return 1; }
  if (json) console.log(JSON.stringify({ repo, pr: Number(n), ...r }, null, 2));
  else if (!r.findings.length) console.log(`${repo}#${n}: no ask-first kind found in its changed files.`);
  else console.log([`${repo}#${n}: ${r.findings.length} ask-first finding(s):`, ...r.findings.map((f) => `  ${f.kind.padEnd(8)} ${f.file}: ${f.reason}  [asks: ${f.ask}]`)].join('\n'));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
