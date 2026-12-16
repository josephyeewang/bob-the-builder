#!/usr/bin/env node
// test-summary.mjs — run a project's tests and leave a short summary file a helper can read (D-048).
//
// WHY. Helper sessions used to search raw test logs to find what failed, and the guard hooks that watch commands often
// block those searches. This wrapper runs the test command, passes its output through to the terminal unchanged, keeps
// its exit code, and writes a short summary file. A helper reads that one file with its file reader instead.
//
// Usage (from anywhere inside the project, or one of its worktrees):
//   node scripts/test-summary.mjs [--keep N] [--cwd <dir>] -- <test command...>
//   node scripts/test-summary.mjs -- npm test
//   node <worktree>/scripts/test-summary.mjs --cwd <worktree> -- npm test    (a helper that may not cd)
//   node scripts/test-summary.mjs -- node --test test/
//   node scripts/test-summary.mjs -- "npm run build && npm test"     (ONE argument: run by /bin/sh -c)
// Several arguments are run directly, exactly as given (no shell). A single argument is run by the shell, so a
// command line with && or a pipe works when quoted as one argument.
//   --keep N   after writing, keep only the newest N summaries of THIS worktree (default: keep every summary).
//   --cwd DIR  run the command in DIR, and name DIR's tree (its path, head and changes) in the summary, which goes
//              under DIR's main checkout. DIR must be an existing folder; otherwise nothing runs (exit 2).
// Wrong-folder guard: without --cwd, when this script file sits in a DIFFERENT checkout of the SAME repository than
// the current folder (a worktree's copy run from the main checkout, say), the wrapper refuses and runs nothing (exit 2):
// the tests would run in one tree while the helper meant the other. Two different repositories (a project running
// Bob's own copy), or either side outside git, are never refused; any folder inside the same tree runs as usual.
//
// Where the summary goes:
//   <project>/.claude/local-data/test-summary/<worktree-name>/<UTC stamp>.txt
// <project> is the main checkout: the parent of git's shared folder, so every worktree writes under the main project.
// <worktree-name> is the current worktree's folder name, or "main" in the main checkout, made safe for a file name.
// Outside a git repository, <project> is the current folder and the name is "main". The folder gets a .gitignore
// holding "*", so summaries never show up as changes. The path is printed on the last line of the error output.
//
// What the summary holds: the worktree path, the git head (full commit, plus "dirty" when there are uncommitted
// changes), the exact command, start and end time (UTC) and the exit code; then the pass / fail / skip / todo counts and
// each failing test's name with its first error lines (capped per test and in total, and it says when it capped).
// It reads node:test (spec and TAP output) and vitest (default reporter). It adds no reporter flag: the command runs as
// given. When no counts are found it says "counts not found"; it never reports a pass it did not see, and a non-zero
// exit is always FAILED on the first line, whatever the counts say. It never writes environment variables, and it
// replaces token-like text (keys, long random strings, NAME_TOKEN=value pairs) with [redacted] in what it writes.
//
// Exit code: the test command's own (128 + signal number when a signal ended it; 127 when it could not start);
// 2 when the wrapper was called wrongly. A summary that could not be written never changes the exit code.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { constants as osConstants } from 'node:os';
import { pathToFileURL } from 'node:url';

export const SUMMARY_DIR = join('.claude', 'local-data', 'test-summary');
export const CAPS = Object.freeze({ linesPerTest: 8, failuresListed: 30, errorLinesTotal: 160, lineChars: 300, tailLines: 20, outputBytes: 32 * 1024 * 1024 });

// ── Redaction ────────────────────────────────────────────────────────────────────────────────────
const SECRET_NAME = String.raw`[A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL)[A-Za-z0-9_.-]*`;
const REDACTIONS = [
  // NAME_TOKEN=value, "apiKey": "value", password: value
  [new RegExp(String.raw`(["']?\b${SECRET_NAME}["']?\s*[=:]\s*)(["']?)[^\s"',;]+\2`, 'gi'), (_, k) => `${k}[redacted]`],
  // Authorization: Bearer xyz / Basic xyz
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, (_, k) => `${k} [redacted]`],
  // URLs with a password: scheme://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]+:)[^\s@\/]+@/gi, (_, k) => `${k}[redacted]@`],
  // Private key blocks (one line of one)
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, () => '[redacted private key]'],
  // Well-known key shapes: GitHub, Slack, AWS, Google, OpenAI-style, Stripe-style, JWT
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|sk-[A-Za-z0-9_-]{16,}|[rsp]k_(?:live|test)_[A-Za-z0-9]{10,})\b/g, () => '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => '[redacted]'],
];
// Any other long run that looks random: 24+ letters and digits in one unbroken piece, holding both.
const LONG_RUN = /[A-Za-z0-9+\/=_-]*[A-Za-z0-9+=]{24,}[A-Za-z0-9+\/=_-]*/g;
const looksRandom = (s) => (s.match(/[A-Za-z0-9+=]{24,}/g) || []).some((p) => /[0-9]/.test(p) && /[A-Za-z]/.test(p));

/** → the line with anything token-like replaced by [redacted]. */
export function redact(line) {
  let t = String(line);
  for (const [re, fn] of REDACTIONS) t = t.replace(re, fn);
  return t.replace(LONG_RUN, (m) => (looksRandom(m) ? '[redacted]' : m));
}

// ── Names and places ─────────────────────────────────────────────────────────────────────────────
/** → a folder name made only of letters, digits, ".", "_" and "-", never "." or "..", at most 64 characters. A name
 *  that had to change gets a short hash of the original, so two different odd names never share a folder. */
export function safeName(raw) {
  const s = String(raw ?? '');
  let t = s.normalize('NFKC').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+/, '').replace(/[-.]+$/, '').slice(0, 48);
  if (!t) t = 'worktree';
  if (t === s) return t;
  return `${t}-${createHash('sha256').update(s).digest('hex').slice(0, 8)}`;
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? r.stdout.replace(/\n$/, '') : null;
}

/** → { project, worktree, name, inGit } for the folder cwd. */
export function locate(cwd) {
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  if (!top) return { project: resolve(cwd), worktree: resolve(cwd), name: 'main', isMain: true, inGit: false };
  let common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir') || git(cwd, 'rev-parse', '--git-common-dir');
  if (common && !isAbsolute(common)) common = resolve(cwd, common);
  // The shared folder's parent is the main checkout. A bare main repository (or a shared folder not named .git) has
  // no checkout to write into, so the summary stays in this worktree's own top folder.
  const project = common && basename(common) === '.git' ? dirname(common) : top;
  const same = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return resolve(a) === resolve(b); } };
  const isMain = same(project, top);
  return { project, worktree: top, name: isMain ? 'main' : basename(top), isMain, inGit: true };
}

/** → this worktree's folder name: "main" for the main checkout only; a worktree that is itself named "main" gets a
 *  short hash added, so it never shares the main checkout's folder. */
export function folderName(loc) {
  if (loc.isMain) return 'main';
  const n = safeName(loc.name);
  return n === 'main' ? `main-${createHash('sha256').update(String(loc.worktree)).digest('hex').slice(0, 8)}` : n;
}

/** → the folder this worktree's summaries go in, made and checked to be inside <project>/.claude/local-data/test-summary. */
export function summaryFolder(loc) {
  const base = join(loc.project, SUMMARY_DIR);
  const dir = join(base, folderName(loc));
  mkdirSync(dir, { recursive: true });
  const ignore = join(base, '.gitignore');
  if (!existsSync(ignore)) { try { const fd = openSync(ignore, 'wx'); writeSync(fd, '# test summaries are local notes, never committed (scripts/test-summary.mjs)\n*\n'); closeSync(fd); } catch { /* written by a run at the same moment */ } }
  const realBase = realpathSync(base), realDir = realpathSync(dir);
  if (dirname(realDir) !== realBase || lstatSync(dir).isSymbolicLink()) throw new Error(`refusing to write outside ${base}: ${dir} resolves to ${realDir}`);
  return realDir;
}

// ── Reading the test output ──────────────────────────────────────────────────────────────────────
const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
export const clean = (s) => s.replace(ANSI, '').replace(/\r(?!\n)/g, '\n');

const DURATION = /\s*\((?:\d[\d.]*\s*m?s|[\d.]+s)\)\s*$/;
const tapUnescape = (s) => s.replace(/\\(#|\\)/g, '$1');
const yamlScalar = (v) => {
  const t = v.trim();
  if (/^'.*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  if (/^".*"$/.test(t)) { try { return JSON.parse(t); } catch { return t.slice(1, -1); } }
  return t;
};

/** node:test TAP: "# pass N" lines, and "not ok" entries with their YAML block. */
function parseTap(lines) {
  const counts = {}; let found = false;
  const failures = []; const names = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)\s*$/.exec(l);
    if (m) { counts[m[1]] = (counts[m[1]] || 0) + Number(m[2]); if (m[1] === 'pass' || m[1] === 'fail') found = true; continue; }
    m = /^(\s*)# Subtest: (.*)$/.exec(l);
    if (m) { const depth = Math.floor(m[1].length / 4); names.length = depth; names[depth] = tapUnescape(m[2]); continue; }
    m = /^(\s*)not ok \d+(?: - (.*?))?(?:\s+#\s+(?:SKIP|TODO)\b.*)?$/i.exec(l);
    if (!m) continue;
    if (/\s#\s+(SKIP|TODO)\b/i.test(l)) continue;
    const indent = m[1].length; const depth = Math.floor(indent / 4);
    const name = [...names.slice(0, depth).filter(Boolean), tapUnescape(m[2] || '(unnamed test)')].join(' > ');
    // Its YAML block: from "---" to "..." one step deeper.
    const yaml = {}; let j = i + 1;
    if (lines[j] && lines[j].trim() === '---') {
      const blockIndent = lines[j].indexOf('---');
      for (j++; j < lines.length && lines[j].trim() !== '...'; j++) {
        const y = lines[j];
        const km = new RegExp(`^ {${blockIndent}}([A-Za-z_]+):\\s?(.*)$`).exec(y);
        if (!km) continue;
        const [, key, rest] = km;
        if (/^[|>][-+]?$/.test(rest.trim())) {
          const body = [];
          for (let k = j + 1; k < lines.length; k++) {
            const b = lines[k];
            if (b.trim() !== '' && !b.startsWith(' '.repeat(blockIndent + 2))) break;
            body.push(b.slice(blockIndent + 2)); j = k;
          }
          while (body.length && !body[body.length - 1].trim()) body.pop();
          yaml[key] = body;
        } else yaml[key] = [yamlScalar(rest)];
      }
    }
    if ((yaml.failureType || [])[0] === 'subtestsFailed') continue; // a parent: its failing children are listed
    const err = (yaml.error || []).filter((l) => l.trim());
    for (const k of ['expected', 'actual']) if (yaml[k]) err.push(`${k}: ${yaml[k].join(' ')}`);
    if (yaml.location) err.push(`location: ${yaml.location[0]}`);
    failures.push({ name, lines: err.length ? err : ['(no error text in the output)'] });
  }
  return { format: 'node:test (TAP)', counts: found ? counts : null, failures };
}

/** node:test spec reporter: "ℹ pass N" lines, and the "✖ failing tests:" section at the end. */
function parseSpec(lines) {
  const counts = {}; let found = false;
  for (const l of lines) {
    const m = /^ℹ (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)\s*$/.exec(l);
    if (m) { counts[m[1]] = (counts[m[1]] || 0) + Number(m[2]); if (m[1] === 'pass' || m[1] === 'fail') found = true; }
  }
  const failures = [];
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (/^✖ failing tests:\s*$/.test(lines[i])) start = i;
  const take = (from, entryIndent) => {
    const out = [];
    for (let k = from; k < lines.length; k++) {
      const l = lines[k];
      if (/^test at /.test(l) || /^ℹ /.test(l)) break;
      if (l.trim() && (l.length - l.trimStart().length) <= entryIndent) break;
      if (/^\s+at /.test(l)) { out.push(l.trim()); break; } // the first stack frame, then stop
      if (l.trim()) out.push(l.trim());
    }
    return out;
  };
  if (start >= 0) {
    for (let i = start + 1; i < lines.length; i++) {
      const m = /^✖ (.*)$/.exec(lines[i]);
      if (!m) continue;
      failures.push({ name: m[1].replace(DURATION, ''), lines: take(i + 1, 0) });
    }
  } else {
    // No closing section (an older Node, or the run was cut short): a ✖ line followed by deeper, non-test lines.
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)✖ (.*)$/.exec(lines[i]);
      if (!m || /^failing tests:/.test(m[2])) continue;
      const indent = m[1].length; const next = lines[i + 1] || '';
      if (!next.trim() || next.length - next.trimStart().length <= indent || /^\s*[✔✖﹣▶ℹ]/.test(next)) continue;
      failures.push({ name: m[2].replace(DURATION, ''), lines: take(i + 1, indent) });
    }
  }
  return { format: 'node:test (spec)', counts: found ? counts : null, failures };
}

/** vitest default reporter: the "Tests  2 failed | 3 passed (5)" line, and each " FAIL  name" block. */
function parseVitest(lines) {
  const counts = {}; let found = false;
  const WORD = { passed: 'pass', failed: 'fail', skipped: 'skipped', todo: 'todo' };
  for (const l of lines) {
    const m = /^\s*Tests\s{2,}(.+?)\s*\((\d+)\)\s*$/.exec(l);
    if (!m) continue;
    const parts = m[1].split('|').map((p) => p.trim());
    if (!parts.every((p) => /^\d+ (passed|failed|skipped|todo)$/.test(p))) continue;
    for (const p of parts) { const [n, w] = p.split(' '); counts[WORD[w]] = (counts[WORD[w]] || 0) + Number(n); }
    counts.tests = (counts.tests || 0) + Number(m[2]);
    found = true;
  }
  const failures = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s?FAIL {2}(.+?)\s*$/.exec(lines[i]);
    if (!m) continue;
    const out = [];
    for (let k = i + 1; k < lines.length; k++) {
      const l = lines[k];
      if (/^\s*⎯/.test(l) || /^\s?FAIL {2}/.test(l) || /^\s*(Test Files|Tests)\s{2,}/.test(l)) break;
      if (/^\s*\d*\s*\|/.test(l) || !l.trim()) continue; // the code frame and blank lines
      out.push(l.trim());
    }
    failures.push({ name: m[1], lines: out.length ? out : ['(no error text in the output)'] });
  }
  if (!failures.length) {
    // No closing FAIL blocks (the run was cut short): the "× name" lines with their "→ message" lines.
    for (let i = 0; i < lines.length; i++) {
      const m = /^\s*× (.+)$/.exec(lines[i]);
      if (!m) continue;
      const out = [];
      for (let k = i + 1; k < lines.length && /^\s*→ /.test(lines[k]); k++) out.push(lines[k].trim().replace(/^→ /, ''));
      failures.push({ name: m[1].replace(/\s+\d[\d.]*m?s$/, ''), lines: out.length ? out : ['(no error text in the output)'] });
    }
  }
  return { format: 'vitest', counts: found ? counts : null, failures };
}

/** → { counts: {pass, fail, skipped, todo, cancelled, tests} | null, formats: [...], failures: [{name, lines}] } */
export function parseOutput(text) {
  const lines = clean(text).split('\n');
  const results = [parseTap(lines), parseSpec(lines), parseVitest(lines)];
  let counts = null; const formats = []; const failures = []; const seen = new Set();
  for (const r of results) {
    if (r.counts) {
      counts ||= { pass: 0, fail: 0, skipped: 0, todo: 0, cancelled: 0 };
      for (const k of ['pass', 'fail', 'skipped', 'todo', 'cancelled', 'tests']) if (r.counts[k] !== undefined) counts[k] = (counts[k] || 0) + r.counts[k];
    }
    if (r.counts || r.failures.length) formats.push(r.format);
    for (const f of r.failures) { if (seen.has(f.name)) continue; seen.add(f.name); failures.push(f); }
  }
  return { counts, formats, failures };
}

// ── Writing the summary ──────────────────────────────────────────────────────────────────────────
const quoteArg = (a) => (/^[A-Za-z0-9_\/.,:=@%+-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);
export const commandText = (argv) => (argv.length === 1 ? argv[0] : argv.map(quoteArg).join(' '));
const cut = (s) => (s.length > CAPS.lineChars ? `${s.slice(0, CAPS.lineChars)} … (line cut at ${CAPS.lineChars} characters)` : s);
const tidy = (s) => cut(redact(s));

/** → the summary's text. run: { worktree, head, dirty, inGit, argv, start, end, code, signal, spawnError, output, outputCut } */
export function summaryText(run) {
  const parsed = parseOutput(run.output || '');
  const { counts, failures } = parsed;
  const failCount = counts ? (counts.fail || 0) + (counts.cancelled || 0) : 0;
  let result;
  if (run.spawnError) result = `FAILED — the command could not start (${run.spawnError}); exit code ${run.code}`;
  else if (run.signal) result = `FAILED — the command was ended by ${run.signal}; exit code ${run.code}`;
  else if (run.code !== 0) result = `FAILED — exit code ${run.code}`;
  else if (!counts) result = 'NO PASS SEEN — exit code 0, but counts not found in the output';
  else if (failCount > 0 || failures.length) result = `FAILED — exit code 0, but the output reports ${Math.max(failCount, failures.length)} failing test(s)`;
  else if ((counts.pass || 0) === 0) result = 'NO PASS SEEN — exit code 0, but the output counts 0 passing tests';
  else result = 'PASSED — exit code 0';

  const out = [
    `Result: ${result}`,
    `Worktree: ${run.worktree}`,
    `Git head: ${run.inGit ? `${run.head || '(no commit yet)'}${run.dirty ? ' dirty' : ''}` : '(not a git repository)'}`,
    `Command: ${tidy(commandText(run.argv))}`,
    `Started: ${run.start.toISOString()}`,
    `Ended: ${run.end.toISOString()}`,
    `Exit code: ${run.code}${run.signal ? ` (${run.signal})` : ''}`,
    '',
  ];
  if (counts) {
    out.push(`Counts: pass ${counts.pass || 0} · fail ${counts.fail || 0} · skip ${counts.skipped || 0} · todo ${counts.todo || 0}${counts.cancelled ? ` · cancelled ${counts.cancelled}` : ''}${counts.tests !== undefined ? ` (tests ${counts.tests})` : ''}`);
    out.push(`Read from: ${parsed.formats.join(', ')}`);
  } else {
    out.push('Counts: counts not found (no node:test or vitest totals in the output), so no pass was seen');
    if (parsed.formats.length) out.push(`Failures read from: ${parsed.formats.join(', ')}`);
  }
  if (run.outputCut) out.push(`Note: the output was over ${CAPS.outputBytes / 1024 / 1024} MB; only its last ${CAPS.outputBytes / 1024 / 1024} MB were read.`);
  out.push('');

  if (failures.length) {
    out.push(`Failing tests (${failures.length}):`);
    let used = 0; let listed = 0;
    for (const f of failures) {
      if (listed >= CAPS.failuresListed || used >= CAPS.errorLinesTotal) break;
      listed++;
      out.push(`${listed}. ${tidy(f.name)}`);
      const room = Math.min(CAPS.linesPerTest, CAPS.errorLinesTotal - used);
      for (const l of f.lines.slice(0, room)) out.push(`   ${tidy(l)}`);
      used += Math.min(f.lines.length, room);
      if (f.lines.length > room) out.push(`   (${f.lines.length - room} more error line(s) not shown: capped at ${room === CAPS.linesPerTest ? `${CAPS.linesPerTest} per test` : `${CAPS.errorLinesTotal} in total`})`);
    }
    if (listed < failures.length) out.push(`(${failures.length - listed} more failing test(s) not shown: the list is capped at ${CAPS.failuresListed} tests and ${CAPS.errorLinesTotal} error lines)`);
  } else if (run.code !== 0 || failCount > 0) {
    out.push('Failing tests: none could be read from the output. Its last lines were:');
    const tail = clean(run.output || '').split('\n').filter((l) => l.trim()).slice(-CAPS.tailLines);
    if (!tail.length) out.push('   (no output)');
    for (const l of tail) out.push(`   ${tidy(l)}`);
  } else out.push('Failing tests: none');
  return out.join('\n') + '\n';
}

const stamp = (d) => d.toISOString().replace(/:/g, '-').replace('.', '-');
const STAMP_FILE = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z(?:-\d+)?\.txt$/;

/** Writes the summary as a new file (never over an old one) and → its path. */
export function writeSummary(dir, start, text) {
  for (let n = 1; n < 1000; n++) {
    const file = join(dir, `${stamp(start)}${n === 1 ? '' : `-${n}`}.txt`);
    let fd;
    try { fd = openSync(file, 'wx', 0o600); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    try { writeSync(fd, text); } finally { closeSync(fd); }
    return file;
  }
  throw new Error(`could not find a free file name in ${dir}`);
}

/** Keeps the newest `keep` summaries in dir; removes only files the wrapper names. → the removed names. */
export function prune(dir, keep) {
  const files = readdirSync(dir).filter((f) => STAMP_FILE.test(f)).sort((a, b) => {
    const k = (f) => f.replace(/\.txt$/, '').replace(/Z(?:-(\d+))?$/, (_, n) => `Z-${String(n || 1).padStart(4, '0')}`);
    return k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0;
  });
  const gone = files.slice(0, Math.max(0, files.length - keep));
  for (const f of gone) rmSync(join(dir, f), { force: true });
  return gone;
}

// ── Running ──────────────────────────────────────────────────────────────────────────────────────
function usage(msg) {
  if (msg) process.stderr.write(`test-summary: ${msg}\n`);
  process.stderr.write('Usage: node scripts/test-summary.mjs [--keep N] [--cwd <dir>] -- <test command...>\n');
  process.stderr.write('  A helper that may not cd: node <worktree>/scripts/test-summary.mjs --cwd <worktree> -- <test command>\n');
  process.exitCode = 2;
}

export function parseArgs(args) {
  const opt = { keep: null, argv: [] };
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { i++; break; }
    if (a === '--keep' || a.startsWith('--keep=')) {
      const v = a.includes('=') ? a.slice(7) : args[++i];
      if (!/^[1-9]\d*$/.test(v || '')) return { error: '--keep needs a whole number of 1 or more' };
      opt.keep = Number(v); continue;
    }
    if (a === '--cwd' || a.startsWith('--cwd=')) {
      const v = a.includes('=') ? a.slice(6) : args[++i];
      if (!v) return { error: '--cwd needs a folder' };
      opt.cwd = v; continue;
    }
    if (a === '-h' || a === '--help') return { help: true };
    if (a.startsWith('--')) return { error: `unknown option ${a} (put the test command after --)` };
    break;
  }
  opt.argv = args.slice(i);
  if (!opt.argv.length) return { error: 'no test command given' };
  return opt;
}

/** → the real path of dir (resolved from `from`) when it is an existing folder, else null. */
export function realFolder(dir, from = process.cwd()) {
  try { const p = realpathSync(resolve(from, dir)); return lstatSync(p).isDirectory() ? p : null; } catch { return null; }
}

/** → null when it is safe to run in cwd; or the one-line refusal when scriptFile sits in a different checkout of the
 *  same repository (same shared git folder, different top folder). Either side outside git, or two repositories: null. */
export function wrongFolder(scriptFile, cwd) {
  let scriptDir;
  try { scriptDir = dirname(realpathSync(scriptFile)); } catch { return null; }
  const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const scriptTop = git(scriptDir, 'rev-parse', '--show-toplevel');
  const cwdTop = git(cwd, 'rev-parse', '--show-toplevel');
  if (!scriptTop || !cwdTop || real(scriptTop) === real(cwdTop)) return null;
  const shared = (d) => {
    const c = git(d, 'rev-parse', '--path-format=absolute', '--git-common-dir') || git(d, 'rev-parse', '--git-common-dir');
    return c ? real(isAbsolute(c) ? c : resolve(d, c)) : null;
  };
  const a = shared(scriptDir); const b = shared(cwd);
  if (!a || !b || a !== b) return null;
  return `test-summary: this script belongs to ${scriptTop} but you are in ${cwdTop}; pass --cwd ${scriptTop} (or cd there).`;
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  if (opt.help) { usage(); process.exitCode = 0; return; }
  if (opt.error) { usage(opt.error); return; }

  const here = process.cwd();
  let cwd = here;
  if (opt.cwd !== undefined) {
    cwd = realFolder(opt.cwd, here);
    if (!cwd) { process.stderr.write(`test-summary: --cwd ${opt.cwd} is not an existing folder; nothing was run.\n`); process.exitCode = 2; return; }
  } else {
    const refusal = wrongFolder(process.argv[1], here);
    if (refusal) { process.stderr.write(`${refusal}\n`); process.exitCode = 2; return; }
  }
  const loc = locate(cwd);
  const head = loc.inGit ? git(cwd, 'rev-parse', 'HEAD') : null;
  const dirty = loc.inGit ? (git(cwd, 'status', '--porcelain') || '').trim() !== '' : false;

  const start = new Date();
  const chunks = []; let size = 0; let outputCut = false;
  const keep = (buf) => {
    chunks.push(buf); size += buf.length;
    while (size > CAPS.outputBytes && chunks.length > 1) { size -= chunks.shift().length; outputCut = true; }
  };
  // Each stream is split into whole lines before they are joined, so a line is never cut by the other stream.
  const lineSplitter = () => { let rest = ''; return { push: (s) => { rest += s; const i = rest.lastIndexOf('\n'); if (i >= 0) { keep(rest.slice(0, i + 1)); rest = rest.slice(i + 1); } }, end: () => { if (rest) keep(`${rest}\n`); rest = ''; } }; };

  const [cmd, ...args] = opt.argv.length === 1 ? ['/bin/sh', '-c', opt.argv[0]] : opt.argv;
  const result = await new Promise((done) => {
    let child;
    try { child = spawn(cmd, args, { cwd, stdio: ['inherit', 'pipe', 'pipe'] }); } catch (e) { done({ code: 127, spawnError: e.code || e.message }); return; }
    const outs = { stdout: lineSplitter(), stderr: lineSplitter() };
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', (b) => { process[name].write(b); outs[name].push(b.toString('utf8')); });
    }
    const forward = (sig) => () => { try { child.kill(sig); } catch { /* already gone */ } };
    const handlers = { SIGTERM: forward('SIGTERM'), SIGHUP: forward('SIGHUP'), SIGINT: () => { /* the terminal sends it to the command too */ } };
    for (const [s, h] of Object.entries(handlers)) process.on(s, h);
    let spawnError = null;
    child.on('error', (e) => { spawnError = e.code || e.message; });
    child.on('close', (code, signal) => {
      for (const [s, h] of Object.entries(handlers)) process.off(s, h);
      outs.stdout.end(); outs.stderr.end();
      if (spawnError) done({ code: 127, spawnError });
      else if (signal) done({ code: 128 + (osConstants.signals[signal] || 0), signal });
      else done({ code });
    });
  });
  const end = new Date();

  process.exitCode = result.code;
  try {
    const dir = summaryFolder(loc);
    const text = summaryText({ worktree: loc.worktree, head, dirty, inGit: loc.inGit, argv: opt.argv, start, end, ...result, output: chunks.join(''), outputCut });
    const file = writeSummary(dir, start, text);
    if (opt.keep) prune(dir, opt.keep);
    const shown = relative(here, file);
    process.stderr.write(`\ntest-summary: ${text.split('\n')[0].replace(/^Result: /, '')}. Summary: ${shown.startsWith('..') || isAbsolute(shown) ? file : `.${sep}${shown}`}\n`);
    process.stderr.write(`test-summary-file: ${file}\n`);
  } catch (e) {
    process.stderr.write(`\ntest-summary: could not write the summary (${e.message}); the test command's exit code is kept.\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
