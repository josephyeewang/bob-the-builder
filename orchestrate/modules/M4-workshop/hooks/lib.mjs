// Shared parts of the rules hooks (design v4 §14.1.5; lead's call L1: M4 writes and installs them).
//
// A hook is a plain Node script Claude Code runs before a tool call. It reads the call as JSON on
// standard input and answers with its exit code: 0 lets the call run, 2 blocks it (the reason goes
// to standard error, which Claude shows the session). Every hook FAILS CLOSED: a bad argument,
// unreadable input, a stale rules snapshot or any internal error blocks (v3 §2.1 item 7).
//
// This folder is copied whole into the Do-plane's hook folder; launch check 7 compares every file
// byte for byte, so a hook may import only from this folder.

import { realpathSync, lstatSync } from 'node:fs';
import { dirname, basename, join, isAbsolute, resolve, sep, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BLOCK = 2;
export const block = (reason) => ({ block: true, reason });
export const pass = () => ({ block: false });

// An exact outbox file name a role may write besides its kinds (`--files`, role-profiles `files`): a plain lower-case
// name with no dash, so it can never be read as a kind's file (`<kind>-<id>.<ext>`) and stays one shell word.
export const OUTBOX_FILE = /^[a-z]+\.(md|json|txt)$/;

// The machine-wide settings file claude reads for every Mac user (L909; launcher env-check.mjs CLAUDE_FILE is this one).
export const MANAGED_FILE = '/Library/Application Support/ClaudeCode/managed-settings.json';
// The way out when the machine-wide guard itself can't run (L1031 guard b): every session on the Mac is blocked, Claude
// included, so the owner removes the file by hand, as root, from a Terminal window (not from a Claude session).
export const MACHINE_WIDE_WAY_OUT = `this is the machine-wide guard (${MANAGED_FILE}), so every Claude session on this Mac is blocked until it is put right. `
  + `To switch it off, open the Terminal app (not Claude) and run: sudo rm "${MANAGED_FILE}" (then start Claude again); setup.mjs managed-settings puts it back`;

/**
 * The machine-wide form (L1031): exactly `--machine-wide --snapshot S`, S absolute. → { machineWide: true, snapshot }.
 * Only a hook that opts in (`machineWide: true`; the production-write guard) takes it; for any other it is a bad argument.
 */
export function parseMachineWideArgs(argv) {
  if (!(argv.length === 3 && argv[0] === '--machine-wide' && argv[1] === '--snapshot')) throw new Error('the machine-wide form is exactly --machine-wide --snapshot <file>');
  if (typeof argv[2] !== 'string' || !isAbsolute(argv[2]) || argv[2].includes('\0')) throw new Error('paths must be absolute');
  return { machineWide: true, snapshot: argv[2] };
}

/** --role R --outbox O --snapshot S [--snapshot-owner U] [--copy C] [--kinds a,b] [--files f.txt] [--kind K] [--event E];
 * or, for a hook that takes it, the machine-wide form above. */
export function parseArgs(argv, { machineWide = false } = {}) {
  if (argv[0] === '--machine-wide') {
    if (!machineWide) throw new Error('bad argument --machine-wide (this hook has no machine-wide form)');
    return parseMachineWideArgs(argv);
  }
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!k?.startsWith('--') || v === undefined || v.startsWith('--')) throw new Error(`bad argument ${k}`);
    // #610 r1 m4: a name is lower case with dashes, so none can land on a name parseArgs sets itself (snapshotOwner,
    // notKinds) or on an object's own (__proto__). m1: and each is given once, so a later one can't quietly replace an
    // earlier one (--snapshot-owner 0 then 501 would read as 501).
    const name = k.slice(2);
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`bad argument ${k}`);
    if (Object.hasOwn(out, name)) throw new Error(`--${name} given twice`);
    out[name] = v;
  }
  for (const need of ['role', 'outbox', 'snapshot']) if (!out[need]) throw new Error(`missing --${need}`);
  if (!isAbsolute(out.outbox) || (out.copy && !isAbsolute(out.copy)) || (out.notes && !isAbsolute(out.notes))) throw new Error('paths must be absolute');
  out.kinds = out.kinds ? out.kinds.split(',').filter(Boolean) : [];
  out.notKinds = out['not-kinds'] ? out['not-kinds'].split(',').filter(Boolean) : [];
  // Exact outbox file names the role may write besides its kinds (the plan reviewer's answer.txt, L710): a plain
  // lower-case name with no dash, so it can never be a kind's file, and never a path.
  out.files = out.files ? out.files.split(',').filter(Boolean) : [];
  for (const f of out.files) if (!OUTBOX_FILE.test(f)) throw new Error(`bad outbox file name ${f}`);
  // The snapshot's owner (L1226): a worker session's hooks read a snapshot root writes (setup/worker-rules.mjs), and take
  // it only when it is that uid's alone (snapshot.mjs readHookSnapshot). The worker runner gives 0; a test, its own uid.
  if (out['snapshot-owner'] !== undefined) {
    if (!/^(0|[1-9]\d{0,9})$/.test(out['snapshot-owner'])) throw new Error(`bad --snapshot-owner ${out['snapshot-owner']} (a uid)`);
    out.snapshotOwner = Number(out['snapshot-owner']);
  }
  return out;
}

async function readStdin(stream) {
  const parts = [];
  for await (const c of stream) parts.push(c);
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Is this module the script node was started with? Real paths on both sides (L31): the hooks are
 * reached through a linked folder, which spells the path differently, and a mismatch would exit 0
 * having checked nothing, which lets every call through.
 */
export function isMain(moduleUrl, argv1 = process.argv[1]) {
  const real = (p) => { try { return realpathSync.native(p); } catch { return null; } };
  const self = real(fileURLToPath(moduleUrl));
  return !!(self && argv1 && self === real(argv1));
}

/**
 * Runs one hook body: `decide(input, args)` returns pass() or block(reason). Exits 0 or 2.
 * `io` is for tests: { argv, stdin, exit, stderr, stdout }. `machineWide: true` lets the hook take the machine-wide form.
 */
export async function runHook(decide, io = {}, { machineWide = false } = {}) {
  const argv = io.argv ?? process.argv.slice(2);
  // Decided before anything can throw, so even a hook error in the machine-wide form names the way out (L1031 guard b).
  const wide = machineWide && argv[0] === '--machine-wide';
  const stdin = io.stdin ?? process.stdin;
  const exit = io.exit ?? ((c) => process.exit(c));
  const stderr = io.stderr ?? ((t) => process.stderr.write(t));
  let r;
  try {
    const args = parseArgs(argv, { machineWide });
    const text = await readStdin(stdin);
    const input = JSON.parse(text);
    if (!input || typeof input !== 'object') throw new Error('hook input is not an object');
    r = await decide(input, args, io);
    if (!r || typeof r.block !== 'boolean') throw new Error('hook gave no decision');
  } catch (e) {
    r = block(`hook error, refusing: ${e?.message ?? e}${wide ? `; ${MACHINE_WIDE_WAY_OUT}` : ''}`);
  }
  if (r.block) { stderr(`[orchestrate] blocked: ${r.reason}\n`); return exit(BLOCK); }
  return exit(0);
}

// ---- paths ----

/**
 * The real path a write would land on: links in the existing part are resolved, the missing tail
 * is kept as written. A path with `..` left after that, or a relative path, is refused (null).
 */
export function landingPath(p) {
  if (typeof p !== 'string' || !isAbsolute(p) || p.includes('\0')) return null;
  const norm = resolve(p);
  let head = norm;
  const tail = [];
  for (;;) {
    let exists = false;
    try { lstatSync(head); exists = true; } catch { /* missing: walk up */ }
    if (exists) {
      // A link whose target is missing would land the write at its target: refuse (audit R-0b-44 M-2).
      try { const real = realpathSync.native(head); return tail.length ? join(real, ...tail.reverse()) : real; } catch { return null; }
    }
    const parent = dirname(head);
    if (parent === head) return null;
    tail.push(basename(head));
    head = parent;
  }
}

/**
 * Why the last part of `p` must not be written through, or null: a link of any kind, or a file
 * with a second name (a hard link), would send the write somewhere else (audit R-0b-44 M-2).
 */
export function linkedFile(p) {
  let st;
  try { st = lstatSync(p); } catch { return null; }
  if (st.isSymbolicLink()) return 'is a link';
  if (st.isFile() && st.nlink > 1) return 'has a second name (a hard link)';
  if (!st.isFile() && !st.isDirectory()) return 'is not a plain file';
  return null;
}

export const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Real path of a folder given on the command line (the outbox, the copy); null if missing. */
export function realFolder(p) { try { return realpathSync.native(p); } catch { return null; } }

// Every path a tool call names. Grep's and Glob's search folder counts; a missing one is the cwd.
export function toolPaths(input) {
  const t = input.tool_input ?? {};
  const out = [];
  for (const k of ['file_path', 'notebook_path', 'path']) if (typeof t[k] === 'string') out.push(t[k]);
  if (input.tool_name === 'Glob' && typeof t.pattern === 'string') out.push(t.pattern);
  return out;
}

// ---- shell lines ----

/** A backslash before a line break joins the two lines, as the shell does (audit R-0b-44 round 2 MAT-1). A backslash
 * before a carriage return is not one: the shell keeps the escaped return, then ends the command at the line break. */
export const joinLines = (cmd) => String(cmd ?? '').replace(/\\\n/g, '');

/**
 * The line with each here-document's body taken out, and the bodies (LEAD-CALLS L46; round 3 MAT-12). A body is text
 * fed to a program, not commands, so the shape checks and the command list skip it; the word checks still read it.
 * Where the guard and the shell could disagree on where a body ends, the line is refused (`why`): an end word that
 * is not a plain name (`1 << 2` is a shift, not a here-document), `<<` next to `((`, or a body line ending in a
 * backslash. A comment holding a quote, a backtick, a backslash or `<<` is refused with or without a here-document,
 * and so is a line holding a space the shells read as a letter (a no-break or other Unicode space). Read
 * from the raw line: a backslash and line break inside a quoted body stay as written.
 */
export function heredocs(cmd, { openBodies = false } = {}) {
  const s = String(cmd ?? '');
  let out = '';
  const bodies = [];
  const pending = [];
  let quotedComment = false;
  let heredocComment = false;
  let q = null;
  let wordStart = true;
  const refuse = (why) => ({ text: s, bodies, why });
  // The shell keeps a carriage return, form feed or other control character inside a word, where the guard's
  // reading could end it: refused whole (round 4 MAT-1). A carriage return right before a line break (a line typed
  // with Windows line ends) is let through and read as the shell reads it: a letter at the end of the word, the end
  // word of a here-document included (L46 round 4 confirm, Minor).
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\r(?!\n)/.test(s)) return refuse('a control character (a carriage return, form feed, …) in the line');
  // The shells end a word only at a space, a tab or a line break. Any other space (a no-break space, U+2028, U+3000,
  // U+FEFF, …) is a letter to them and a gap to JavaScript's \s, so the line is refused whole (lane 2 follow-up:
  // unicode-space; `echo x<U+2028>#<<EOF` read as a comment). This is the first check `unreadable` makes.
  if (/[^\S \t\n\r]/.test(s)) return refuse('a space other than a plain space or tab (a no-break or other Unicode space)');
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (q) {
      out += ch;
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) { out += s[i + 1]; i += 1; }
      i += 1;
      continue;
    }
    // A backslash line-break joins two lines and leaves the word state as it was (round 4 MAT-2: `a \\` then `# <<X`
    // is a comment).
    if (ch === '\\' && s[i + 1] === '\n') { out += '\\\n'; i += 2; continue; }
    if (ch === '\\' && i + 1 < s.length) { out += ch + s[i + 1]; i += 2; wordStart = false; continue; }
    if (ch === "'" || ch === '"') { q = ch; out += ch; i += 1; wordStart = false; continue; }
    // A comment ends at the line break. The word splitter does not know comments, so a quote or backtick in one
    // would open a word running into the next lines, and a backslash at its end would join them: the line is refused
    // whether or not a here-document is present (lane 2 follow-up: comment-quote; `ls # it's` then `rm -rf x`).
    // A comment holding `<<` is refused too, so a gap the guard reads wrong can't turn a here-document into a comment.
    if (ch === '#' && wordStart) {
      const end = s.indexOf('\n', i);
      const stop = end < 0 ? s.length : end;
      if (/['"`\\]/.test(s.slice(i, stop))) quotedComment = true;
      if (s.slice(i, stop).includes('<<')) heredocComment = true;
      out += s.slice(i, stop);
      i = stop;
      continue;
    }
    // `<<<word` is a here-string: one word, no body (round 4 MAT-3).
    if (ch === '<' && s[i + 1] === '<' && s[i + 2] === '<') { out += '<<<'; i += 3; wordStart = true; continue; }
    if (ch === '<' && s[i + 1] === '<') {
      let k = i + 2;
      const dash = s[k] === '-';
      if (dash) k += 1;
      while (s[k] === ' ' || s[k] === '\t') k += 1;
      let delim = '';
      let quoted = false;
      let dq = null;
      for (; k < s.length; k += 1) {
        const d = s[k];
        if (dq) { if (d === dq) dq = null; else delim += d; continue; }
        if (d === "'" || d === '"') { dq = d; quoted = true; continue; }
        if (d === '\\' && k + 1 < s.length) { quoted = true; delim += s[k + 1]; k += 1; continue; }
        if (/[ \t\n;&|()<>]/.test(d)) break;
        delim += d;
      }
      if (dq || !/^[A-Za-z_][A-Za-z0-9_.-]*\r?$/.test(delim)) return refuse('a << whose end word is not a plain name');
      pending.push({ delim, dash, quoted });
      out += s.slice(i, k);
      i = k;
      wordStart = false;
      continue;
    }
    if (ch === '\n' && pending.length) {
      out += '\n';
      i += 1;
      for (const h of pending) {
        const lines = [];
        const from = i;
        let ended = false;
        while (i < s.length) {
          const end = s.indexOf('\n', i);
          const line = s.slice(i, end < 0 ? s.length : end);
          i = end < 0 ? s.length : end + 1;
          if ((h.dash ? line.replace(/^\t+/, '') : line) === h.delim) { ended = true; break; }
          lines.push(line);
        }
        // `openBodies` (shellCommands): a body no end line closes is read as commands, so a line whose bodies were
        // already taken out (`cat <<'A'` then the next command) is read on past it (#487 r4 M1, L1075).
        if (!ended && openBodies) { i = from; break; }
        // With a quoted end word the shell joins no body lines, so the end is where the guard reads it (round 4 Minor).
        if (!h.quoted && lines.some((l) => l.endsWith('\\'))) return refuse('a here-document line ending in a backslash (quote the end word: <<\'EOF\')');
        bodies.push({ text: lines.join('\n'), quoted: h.quoted });
      }
      pending.length = 0;
      wordStart = true;
      continue;
    }
    out += ch;
    i += 1;
    wordStart = /[ \t\n;&|()<>]/.test(ch);
  }
  if (quotedComment) return refuse('a comment holding a quote, a backtick or a backslash (take the comment out)');
  if (heredocComment) return refuse('a comment holding << (take the comment out)');
  if (bodies.length || pending.length) {
    if (/\(\(/.test(bareText(out))) return refuse('a << next to (( ))');
  }
  return { text: out, bodies, why: null };
}

/** Splits a shell line into words, roughly: quotes are removed, joiners split. For matching, not running. */
const BLANK = /[ \t\n]/;
// A `|` inside an unquoted zsh group is kept as this mark, so a quoted `|` (`jq '.a | b'`) is never taken for one
// (confirm audit of L41, round 2, MAT-1).
export const GROUP_CHOICE = '\u0001';

export function shellWords(cmd, { groups = false } = {}) {
  if (typeof cmd !== 'string') return [];
  cmd = joinLines(cmd);
  const words = [];
  let cur = '';
  let q = null;
  // With `groups`, a `(` inside a word is read as a zsh pattern group (`a(b)c` is `abc`; audit of L41, MAT-9): its
  // brackets are dropped so the word reads whole, and a `|` inside it stays in the word as GROUP_CHOICE (`unreadable` refuses that).
  // Without it the line splits at every bracket, as before; the guards check both readings (`bothWords`).
  let group = 0;
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (q) { if (ch === q) q = null; else if (ch === '\\' && q === '"' && i + 1 < cmd.length) cur += cmd[++i]; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if (ch === '\\' && i + 1 < cmd.length) { cur += cmd[++i]; continue; }
    if (groups && ch === '(' && (cur || group)) { group += 1; continue; }
    if (ch === ')' && group) { group -= 1; continue; }
    if (ch === '|' && group) { cur += GROUP_CHOICE; continue; }
    // Only the blanks bash splits on: an odd space (U+00A0) stays inside the word, as in bash.
    // `$NAME`, `${NAME}`, `$?` stay inside their word, as the shell reads them (round 4 MAT-4); only `$(` breaks it.
    if (ch === '$' && cmd[i + 1] !== '(') { cur += ch; continue; }
    if (BLANK.test(ch) || ';&|()<>`$'.includes(ch)) { if (cur) words.push(cur); cur = ''; if (!BLANK.test(ch)) words.push(ch); continue; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words;
}

/** Every word in both readings of the line: split at each bracket, and with zsh groups read whole. */
export const bothWords = (cmd) => [...new Set([...shellWords(cmd), ...shellWords(cmd, { groups: true })])];

// Wrappers `shellCommands` reads past to the program they run; `unreadable` refuses every wrapper but the plain forms
// it lets through (WRAPPERS below).
const STRIPPED_WRAPPERS = ['env', 'command', 'exec', 'nohup', 'time', 'sudo', 'xargs', 'nice', 'builtin'];

/** The command line split into its commands (at ; && || | and newlines), each a word list. `bodiesTaken`: `cmd` is text
 *  whose here-document bodies were already taken out (heredocs().text, as `unreadable` reads it), so they are not looked
 *  for again: a second look would read a stray line equal to an end word as the end of a body that is no longer there,
 *  and hide the commands after it (#487 r5 m2). */
export function shellCommands(cmd, { raw = false, bodiesTaken = false } = {}) {
  const cmds = [];
  let cur = [];
  // The word after `<` or `>` is a file, not a command: it stays out of the command list (the
  // guards still see it among the words).
  let redirect = false;
  // A here-document's body is text fed to a program, not commands (L46).
  for (const w of shellWords(joinLines(bodiesTaken ? cmd : heredocs(cmd, { openBodies: true }).text).replace(/\n/g, ' ; '))) {
    if (w === '<' || w === '>') { redirect = true; continue; }
    if (redirect && w === '&') continue;
    if ([';', '&', '|', '(', ')', '`', '$'].includes(w)) { redirect = false; if (cur.length) cmds.push(cur); cur = []; continue; }
    if (redirect) { redirect = false; continue; }
    cur.push(w);
  }
  if (cur.length) cmds.push(cur);
  if (raw) return cmds;
  // Drop leading VAR=value words, the shell's own keywords (`then fakehost`) and wrappers that run
  // the next word.
  return cmds.map((c) => {
    let i = 0;
    for (;;) {
      if (i < c.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(c[i])) { i += 1; continue; }
      if (i < c.length && ['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'].includes(c[i])) { i += 1; continue; }
      if (i < c.length && STRIPPED_WRAPPERS.includes(programOf([c[i]]))) { i += 1; while (i < c.length && c[i].startsWith('-')) i += 1; continue; }
      break;
    }
    return c.slice(i);
  }).filter((c) => c.length);
}

// Homebrew installs the GNU tools under a `g` name (`grm`, `gcp`); each is read as the tool it is (audit of L41, round 2,
// MAT-14).
const GNU_NAMES = new Set(['rm', 'cp', 'mv', 'ln', 'rmdir', 'install', 'chmod', 'chown', 'chgrp', 'find', 'xargs', 'tar', 'timeout', 'stdbuf', 'nice', 'env', 'nohup', 'cat', 'sed', 'awk', 'touch', 'mkdir', 'dd', 'tee', 'split', 'csplit', 'shred', 'truncate', 'mktemp', 'readlink', 'realpath', 'link', 'unlink', 'chroot', 'patch']);
export const programOf = (words) => { const b = basename(words[0] ?? ''); return b.length > 1 && b[0] === 'g' && GNU_NAMES.has(b.slice(1)) ? b.slice(1) : b; };

// ---- shell shapes no hook can check (audit R-0b-44 M-4, M-5) ----
//
// The hooks read a command line as text. A wrapper that runs a string, a substitution or a
// variable can spell anything, so rather than try to understand them the guards refuse them where
// it matters. The refusal names the shape, so the session can write the command out plainly.

const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh'];
const INLINE = { node: /^(-e|-p|--eval|--print)$/, deno: /^eval$/, bun: /^(-e|--eval)$/, perl: /^-\w*e/, ruby: /^-\w*e/, php: /^-r$/, osascript: /^-e$/ };

/** A wrapper that runs a string as a command: sh -c, eval, source, `.`; with `inline`, node -e and kin too. */
export function wrapperOf(cmd, { inline = false, bodiesTaken = false } = {}) {
  for (const c of shellCommands(cmd, { bodiesTaken })) {
    const prog = programOf(c);
    if (SHELLS.includes(prog) && c.slice(1).some((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w))) return `${prog} -c`;
    if (['eval', 'source', '.'].includes(prog)) return prog;
    if (inline) {
      if (/^python[0-9.]*$/.test(prog) && c.slice(1).some((w) => /^-\w*c$/.test(w))) return `${prog} -c`;
      if (INLINE[prog] && c.slice(1).some((w) => INLINE[prog].test(w))) return `${prog} with inline code`;
    }
  }
  return null;
}

/** A command name that is a variable or a substitution: `$f deploy`, `$(echo x) deploy`. */
export const builtCommandName = (cmd) => /(^|[;&|(\n{]|\b(then|do|else)\b)[ \t\n]*([A-Za-z_][A-Za-z0-9_]*=[^ \t\n]*[ \t\n]+)*["']?[$`]/.test(String(cmd));

/** Any substitution or variable anywhere in the line (even inside quotes). */
export const hasExpansion = (cmd) => /[$`]/.test(String(cmd));

// ---- the class rule: refuse what the guards can't read (audit R-0b-44 round 2 MAT-1, R-0b-70) ----
//
// Round 1 added one blocker per trick found, and the next audit found more tricks. So every shell
// guard now first refuses, whatever it spells, any command the shell would rewrite before it runs
// (a variable, a substitution, an escape-built word, a pattern in a command name) or that runs
// commands its text does not show (a shell reading a file or its input, eval, xargs, find -exec,
// env -S, inline code, an interpreter fed on its input, a program run by its path). What is left
// is plain words, which the guards match. Even so these guards are a speed bump, not the wall: a
// script in any language the worker writes and then runs (`node x.mjs`, `npm run x`) can do what
// it likes. The walls are the sandbox (its no-write folders and network list), the push script
// and GitHub's branch rules (README, open items).

// Variables the launcher sets and the session cannot (each Bash call starts a fresh shell); `$?`
// is a number. Any other `$name` could be empty or anything (`g${x}it`).
const SAFE_VARS = new Set(['HOME', 'PWD', 'TMPDIR', 'USER', '?']);
// Folders a program may be run from by its full path; anything else may be a file the session wrote.
const SYSTEM_BIN = ['/bin', '/usr/bin', '/usr/sbin', '/sbin', '/usr/local/bin', '/opt/homebrew/bin'];

/** The first shape in `cmd` a guard can't read, as a short phrase, or null. */
export function expansionIn(cmd) {
  const c = joinLines(cmd);
  let q = null;
  for (let i = 0; i < c.length; i += 1) {
    const ch = c[i];
    if (q === "'") { if (ch === "'") q = null; continue; }
    if (ch === '\\') { i += 1; continue; }
    if (q === '"' && ch === '"') { q = null; continue; }
    if (!q && (ch === "'" || ch === '"')) { q = ch; continue; }
    if (ch === '`') return 'a backtick substitution';
    if (ch !== '$') continue;
    const next = c[i + 1] ?? '';
    if (next === '(') return 'a $( ) substitution (for a commit message, use git commit -F - <<\'EOF\')';
    if (next === "'" || next === '"') return 'an escape-built word ($\'…\')';
    let name;
    if (next === '{') { const end = c.indexOf('}', i); name = end < 0 ? '' : c.slice(i + 2, end); i = end < 0 ? c.length : end; }
    else { name = /^([A-Za-z_][A-Za-z0-9_]*|.)/.exec(c.slice(i + 1))?.[0] ?? ''; i += name.length; }
    if (!SAFE_VARS.has(name)) return `a variable ($${name || ' '}) the guard can't read`;
  }
  return null;
}

/** Comma lists in braces, expanded as the shell would (`a{b,c}` gives ab and ac); capped. */
export function expandBraces(word, cap = 64) {
  const out = [];
  const walk = (w) => {
    if (out.length >= cap) return;
    const m = /\{([^{}]*,[^{}]*)\}/.exec(w);
    if (!m) { out.push(w); return; }
    for (const alt of m[1].split(',')) walk(w.slice(0, m.index) + alt + w.slice(m.index + m[0].length));
  };
  walk(String(word));
  return out;
}

// One `[…]` set's body as a regular-expression set (L1344). Callers lower the letter case of a word before reading it
// (fold), so a set here may be narrower than the one the shell read: `[Z-a]` (a forward range zsh matches with `a`)
// arrives as the backwards `[z-a]`, `[B-z]` as `[b-z]` (no `a`), and `[!N]` (any letter but a capital N, so `n` too) as
// `[!n]`. A guard must never read a word as naming fewer files than the shell does, so each set is read wider:
//  - in a set, a range between two letters, whatever their case or order (`[E-e]`, `[B-a]`, `[y-d]`), is every letter
//    of both cases and the signs between them (`A-z`), with or without the caller's letter-case flag (the secret
//    guard reads without it; L1344 r3); a range between two digits is read as written, backwards matching nothing;
//    any other range, or an end outside plain ASCII, makes the set any one character. Each range also holds `-` and
//    both its ends: the guards see a word with its quotes and `\` taken out, so the shell's plain `[9\-0]` (9, - and 0)
//    arrives as the range `[9-0]` (L1344 r4) (bash 3.2 orders signs by the language setting, so `[_-n]`
//    there matches `.`; seen by a fuzz against the real shells, L1344 r2). Before L1344 a backwards range made the regular-expression engine throw, and every caller refuses on
//    a throw, so code text such as a list `[daily-digest.yml,nightly.yml]` (holding `y-d`) was refused.
//  - in a "not" set, letters, every range but one between two digits, and characters outside plain ASCII are left out, so the set excludes less; a "not" set left with nothing is any one character.
// Both reads were checked by two fresh reviews against zsh 5.9 and bash 3.2 on this Mac (L1344 r1, r2). The shell
// itself matches nothing with a range written backwards (`[z-a]x` matches no name); reading it wider only refuses more.
const setEsc = (c) => c.replace(/[\\\]^[-]/g, '\\$&');
const isLetter = (n) => (n >= 65 && n <= 90) || (n >= 97 && n <= 122);
const isDigit = (n) => n >= 48 && n <= 57;
// The named classes the shells know (`[[:space:]]`), each as its plain-ASCII members read wide: a case pair as every
// letter (callers lower the case first), `xdigit` as every letter and digit. Each also holds every character outside
// plain ASCII, since the language setting can add some (a letter with an accent is `alpha` in UTF-8).
const CLASSES = { alpha: 'A-Za-z', upper: 'A-Za-z', lower: 'A-Za-z', digit: '0-9', alnum: '0-9A-Za-z', xdigit: '0-9A-Za-z',
  word: '0-9A-Za-z_', space: '\\t-\\r ', blank: '\\t ', punct: '!-\\/:-@\\[-`{-~', print: ' -~', graph: '!-~',
  cntrl: '\\x00-\\x1f\\x7f', ascii: '\\x00-\\x7f' };
// A character outside the Basic Multilingual Plane as JavaScript stores it (two UTF-16 halves), and any one character
// including such a pair. `?` and every set that can hold a non-ASCII character use them, so `prod-?.conf` and
// `prod-[[:graph:]].conf` match `prod-🔑.conf` as the shell does (a plain `.` or `[\s\S]` takes only one half).
const PAIR = '[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]';
const ONE = `(?:${PAIR}|[\\s\\S])`;
// `items`: the set's members in order, each one character or `{ cls }` for a named class (globRe reads them).
function setRe(items, not) {
  const parts = [];
  const chars = items;
  let any = false;
  // Whether the set can hold a character outside plain ASCII: then it also matches one written as two UTF-16 halves
  // (an emoji such as `🔑`), which a set built without the `u` flag would miss.
  let wide = not;
  // A `\` in a set: the shell reads the next character plainly; here it is read as itself, as before (wider either way).
  for (let k = 0; k < chars.length; k += 1) {
    // A named class: in a set, its members; in a "not" set, left out, so the set excludes less.
    if (typeof chars[k] !== 'string') {
      // A range with a class at one end is not modelled: callers refuse on the throw.
      if (chars[k + 1] === '-' && k + 2 < chars.length) throw new Error('a letter class in a pattern');
      if (!not) { parts.push(CLASSES[chars[k].cls], '\\u0080-\\uffff'); wide = true; }
      continue;
    }
    let lo = chars[k].codePointAt(0);
    let hi = lo;
    const ranged = chars[k + 1] === '-' && k + 2 < chars.length;
    if (ranged && typeof chars[k + 2] !== 'string') throw new Error('a letter class in a pattern');
    if (ranged) { hi = chars[k + 2].codePointAt(0); k += 2; }
    if (lo > 127 || hi > 127) { if (!not) any = true; continue; }
    if (not) {
      // Left out: a letter, or any range but a forward one between two digits.
      if (ranged ? !(isDigit(lo) && isDigit(hi) && lo < hi) : isLetter(lo)) continue;
    } else if (ranged) {
      if (!((isLetter(lo) && isLetter(hi)) || (isDigit(lo) && isDigit(hi)))) { any = true; continue; }
      parts.push('\\-', setEsc(String.fromCodePoint(lo)), setEsc(String.fromCodePoint(hi)));
      if (isLetter(lo)) { lo = 65; hi = 122; } else if (lo > hi) continue;
    }
    const a = setEsc(String.fromCodePoint(lo));
    parts.push(lo === hi ? a : `${a}-${setEsc(String.fromCodePoint(hi))}`);
  }
  if (any || (not && !parts.length)) return ONE;
  if (!parts.length) return '[^\\s\\S]';
  const set = `[${not ? '^' : ''}${parts.join('')}]`;
  return wide ? `(?:${PAIR}|${set})` : set;
}

/**
 * A shell word as the guards read it, as a pattern with a `test`: a name matches when either of two readings matches,
 * the word folded (look-alike letters made plain, as the guards fold the names they compare) and the word only lowered
 * in letter case, each with the case flag (L1344 r3). The lowered reading is what the shell sees: a full-width `］` stays
 * a letter, so `[n］x]` is one set, and a set end outside plain ASCII (`[0-９]`) makes the set any one character. The
 * folded reading is the one the guards used before L1344. Neither reading refuses a word only because a look-alike is in
 * it: a commit message holding `…`, `‼` or `！` and a `?` is one word (L1344 r5, r6). A reading that can't be built
 * throws, which callers read as "blocked".
 */
export function wordRe(w) {
  classNamesAsWritten(w);
  const both = [globRe(fold(w), 'i'), globRe(String(w).toLowerCase(), 'i')];
  return { test: (s) => both.some((re) => re.test(s)) };
}

/**
 * Throws when a word holds a class name the shell would not read as one of the 14 in CLASSES, checked in the word's own
 * letter case, before any caller lowers it. The shells are case-sensitive about class names: zsh's upper-case classes
 * (`[[:WORD:]]`, `[[:IFS:]]`, `[[:IDENT:]]`, ...) are other classes, and `WORD` holds every character in `$WORDCHARS`
 * (`.`, `-`, `/` by default, and anything the user sets). Lowered, `[[:WORD:]]` read as bash's `word`, which has no `.`,
 * so `prod-settings[[:WORD:]]conf` was read as naming fewer files than zsh lists (#714 review, M1). Callers refuse on
 * the throw when a file is listed.
 */
export function classNamesAsWritten(w) {
  globRe(String(w));
}

/**
 * A shell wildcard word as a pattern for one name: `*`, `?`, and `[…]` sets, where a leading `!` or `^` means
 * "not" and a `]` first in the set is a plain `]`, as in the shell. The one definition for both guards (L41 G1:
 * escaping `^` everywhere made `[^x]` a set of `^` and `x`, so `.e[^Q]v` never matched `.env`).
 */
export function globRe(g, flags = '') {
  let s = '';
  for (let i = 0; i < g.length; i += 1) {
    const ch = g[i];
    if (ch === '*') { s += '[\\s\\S]*'; continue; }
    if (ch === '?') { s += ONE; continue; }
    if (ch === '[') {
      const not = g[i + 1] === '!' || g[i + 1] === '^';
      const from = i + 1 + (not ? 1 : 0);
      // `[!]…]` / `[^]…]`: a "not" set whose first member is `]`, in every shell (read below). An unclosed `[!]` / `[^]`
      // is read both ways: zsh's empty "not" set (any one character), or bash's plain text (L1344 r2, r7: refusing every
      // `[!]` blocked regex text such as `[^]]` and commit messages on the whole Mac).
      if (not && g[from] === ']' && g.indexOf(']', from + 1) < 0) { s += `(?:${ONE}|\\[\\${g[i + 1]}\\])`; i = from; continue; }
      // The set's members up to its closing `]` (a `]` first in the set is a member). A named class (`[[:space:]]`) is read
      // as its members (CLASSES above). Before, every class threw, and callers refuse on a throw, so a sed line such as
      // `s/[[:space:]]*$//` was read as naming a production settings file on every session on the Mac, even with none
      // listed. An equivalence class (`[[=e=]]`), a collating one (`[[.a.]]`) and a class name the shells don't know are
      // not modelled: callers refuse on the throw. Only a class that closes counts: an opening `[:` / `[=` / `[.` with no
      // matching `:]` / `=]` / `.]` anywhere later in the word is a plain member of the set, as bash and zsh read it. The
      // closer is looked for past this set's first `]` too, since the shells look there (`[[.].]f]` is the class of `]`,
      // then `f`). Before #689, any `[:` or `[.` refused, so a slice (`l[:90]`) or a jq path (`.[]|[.number]`) in a
      // command's text was read as naming a protected file.
      const items = [];
      let end = -1;
      for (let k = from; k < g.length; k += 1) {
        if (g[k] === ']' && k > from) { end = k; break; }
        if (g[k] === '[' && /[:=.]/.test(g[k + 1] ?? '')) {
          const close = g.indexOf(`${g[k + 1]}]`, k + 2);
          if (close >= 0) {
            const name = g.slice(k + 2, close);
            if (g[k + 1] !== ':' || !Object.hasOwn(CLASSES, name)) throw new Error('a letter class in a pattern');
            items.push({ cls: name });
            k = close + 1;
            continue;
          }
        }
        const c = String.fromCodePoint(g.codePointAt(k));
        items.push(c);
        k += c.length - 1;
      }
      if (end > from) {
        s += setRe(items, not);
        i = end;
        continue;
      }
    }
    s += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${s}$`, flags);
}

// ---- deny by default for whole classes (LEAD-CALLS L45; audit of L41, round 2) ----
//
// Each round of that audit found new spellings of the same tricks, so these shapes are refused as classes rather
// than read: a zsh group or glob qualifier, a brace range, a wrapper that runs the real program, and git settings
// given on the command line. The hooks only stop slips and casual workarounds; folder ownership and the separate
// Mac users are the wall (L34, L42, L45).

// Programs that run another program. Only the plain forms are read through: `env NAME=value cmd`, and `nohup`,
// `time`, `command`, `exec`, `builtin` with no options. Any other use, and every other wrapper, is refused (MAT-14).
const WRAPPERS = ['env', 'command', 'exec', 'nohup', 'time', 'builtin', 'sudo', 'doas', 'su', 'runuser', 'nice', 'renice', 'ionice',
  'caffeinate', 'timeout', 'stdbuf', 'chroot', 'arch', 'script', 'unbuffer', 'rlwrap', 'setsid', 'flock', 'taskset', 'chrt',
  'watch', 'eatmydata', 'sandbox-exec', 'xcrun', 'nsenter', 'unshare', 'firejail', 'proxychains', 'proxychains4', 'torsocks', 'faketime', 'with-env', 'dotenv',
  // zsh's own ones (round 3 Minor).
  'noglob', 'nocorrect', '-', 'repeat', 'coproc'];
const PLAIN_WRAPPERS = ['nohup', 'time', 'command', 'exec', 'builtin'];
const KEYWORDS = ['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'];

/** The line with each quoted or escaped character replaced by `q`, so only the shell's own characters remain. */
function bareText(c) {
  let out = '';
  let q = null;
  for (let i = 0; i < c.length; i += 1) {
    const ch = c[i];
    if (q) { if (ch === q) q = null; else { if (ch === '\\' && q === '"') i += 1; out += 'q'; } continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if (ch === '\\') { i += 1; out += 'q'; continue; }
    out += ch;
  }
  return out;
}

/**
 * A bracket the guards can't read: a `(` that does not start a subshell or a process substitution (`<(…)`), so a
 * zsh pattern group (`w(o)rk`, `(.e)nv`, `ls (a|b)`), a glob qualifier (`*(e:…:)`, `*(+cmd)`), an array (`a=(…)`)
 * or zsh's `=(…)`; and a `)` with a word stuck to its end (MAT-2 to MAT-5).
 */
function oddBracket(bare) {
  for (let i = 0; i < bare.length; i += 1) {
    const ch = bare[i];
    if (ch === ')') {
      const next = bare[i + 1];
      if (next !== undefined && !/[ \t\n;&|)<>]/.test(next)) return 'a bracket with a word stuck to it (a zsh pattern group)';
      continue;
    }
    if (ch !== '(') continue;
    const before = bare.slice(0, i);
    // Only blanks are trimmed: a bracket first on a new line starts a subshell (round 3 MAT-12).
    const prev = before.replace(/[ \t]+$/, '');
    const attached = before.length > 0 && !/[ \t\n]$/.test(before);
    if (prev === '' || /[;&|(\n]$/.test(prev)) continue;
    if (attached && /[<>]$/.test(prev)) continue;
    const word = /([^ \t\n]+)$/.exec(prev)?.[1];
    if (!attached && KEYWORDS.includes(word) && (prev.length === word.length || /[ \t\n;&|(]/.test(prev[prev.length - word.length - 1]))) continue;
    return 'a bracket that is not a subshell (a zsh pattern group, glob qualifier or array)';
  }
  return null;
}

// Changing a shell option anywhere in the line can change how the rest is read (`setopt extendedglob`, `braceccl`),
// and loading a module or builtin adds commands the guards don't know: refused as a class (L46; round 3 MAT-8).
const SHELL_OPTIONS = ['setopt', 'unsetopt', 'shopt', 'emulate', 'zmodload', 'enable', 'disable'];
const SET_OK = ['pipefail', 'errexit', 'nounset', 'xtrace', 'verbose'];
function plainSet(words) {
  for (let i = 1; i < words.length; i += 1) {
    const w = words[i];
    if (w === '--' || w === '-') return true;
    if (!/^[-+]/.test(w)) continue;
    if (!/^[-+][euxv]*o?$/.test(w)) return false;
    if (w.endsWith('o')) { i += 1; if (!SET_OK.includes(words[i])) return false; }
  }
  return true;
}
// The guards read `~`, `$HOME`, `$PWD` and `$TMPDIR` as the launcher set them; a line that sets one first could point
// them anywhere (L46; round 3 MAT-3). Any assignment, and any builtin that sets a variable by name, is refused.
const SAFE_NAMES = 'HOME|PWD|TMPDIR|USER';
const SETS_SAFE_VAR = [
  new RegExp(`(^|[ \\t\\n;&|(])(${SAFE_NAMES})(\\[[^\\]]*\\])?\\+?=`),
  new RegExp(`(^|[ \\t\\n;&|(])(export|typeset|declare|local|readonly|integer|float|private|unset|read|vared|getopts|for|select|foreach|print|printf|zparseopts|let|strftime|zformat)([ \\t\\n][^;&|\\n]*?)?[ \\t\\n=,:(+-](${SAFE_NAMES})\\b`),
];

/**
 * The lock-down guard that goes with a hooks folder (L1352; #666 r2 M1): orchestrate's own jobs/guard.sh of the same
 * version as `hooksDir`, so a guard.sh a session plants in its copy (at any path ending the same way) is not it. The ONE
 * place both sides find it: these hooks, from where they run (GUARD_PATH below), and the runner, from the hooks folder a
 * job's settings name (wiring/runner-locked.mjs jobGuard). So a session that carried over an update (runner-main.mjs
 * updateRestart: its settings still name the old version's hooks) gets the old version's guard, the one its hooks
 * accept, and keeps it if the guard's form ever changes. `hooksDir` is read to its real path first (the install's link
 * names the newest version; a session's settings name a version's real folder, realRenderPaths). Run from the
 * repository, hooks/ sits beside jobs/; installed, the hooks are copied to <version>/hooks (setup/layout.mjs COPY_HOOKS)
 * while the jobs stay at <version>/modules/M4-workshop/jobs. The first of the two that is a plain file, its path in
 * letters, digits and . _ - / @ only, is the guard. → its path, or null (no guard: no command gets the exception below).
 */
export function guardBesideHooks(hooksDir) {
  let real; try { real = realpathSync.native(String(hooksDir)); } catch { return null; }
  for (const p of [join(real, '..', 'jobs', 'guard.sh'), join(real, '..', 'modules', 'M4-workshop', 'jobs', 'guard.sh')]) {
    try { if (/^\/[A-Za-z0-9._\-/@]+$/.test(p) && lstatSync(p).isFile()) return p; } catch { /* not this layout */ }
  }
  return null;
}
const HOOKS_HERE = dirname(fileURLToPath(import.meta.url));
export const GUARD_PATH = guardBesideHooks(HOOKS_HERE);
/**
 * The lock-down job's one command (L1352; wiring/runner-locked.mjs lockedCommand builds it): orchestrate's own guard
 * script (GUARD_PATH, that exact path), run by /bin/sh with four plain words, the record, its go-ahead, a wait count, and
 * the job as base64 letters. The shape is read whole, so it is not refused as "sh runs commands the guard can't see": the
 * job inside was written by the runner, never by the session, and claude runs it only under a settings file allowing
 * exactly that one command (a session's own settings allow no such command). The other checks still read its words.
 * The record's path is held to letters, digits and . _ - / @ (narrower than PLAIN_PATH: no bracket, parenthesis, plus,
 * quote or space), and to the runner's spelling (runner-locked.mjs groupFile, ackFile).
 * Capability note (Principle 9, L1352): letting this shape through rests on dontAsk holding claude to the settings'
 * allow list with the sandbox on, so a session can't run it unless its settings allow exactly it; seen with the opt-in
 * live tests (wiring/runner-locked.test.mjs, runner-checks.test.mjs) on 23 Nov 2026 (checked: claude-code 2.1.316 and
 * 2.1.329). Void when the pin moves: run those live tests on the new pin.
 */
export const LOCKED_JOB_COMMAND = GUARD_PATH
  ? new RegExp(`^/bin/sh '${GUARD_PATH.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}' '(/[A-Za-z0-9._\\-/@]+/\\.orch-job-[a-z-]+-[A-Za-z0-9._-]+\\.group\\.[0-9a-z]{1,32})' '\\1\\.ok' [0-9]{1,4} '[A-Za-z0-9+/]+={0,2}'$`)
  : /(?!)/;

/** Why a guard can't read this command (refuse it), or null when it is plain words. */
export function unreadable(cmd) {
  if (LOCKED_JOB_COMMAND.test(String(cmd ?? ''))) return null;
  const h = heredocs(cmd);
  if (h.why) return h.why;
  const c = joinLines(h.text);
  const exp = expansionIn(c);
  if (exp) return exp;
  // A body whose end word is unquoted still expands `$…` and backticks; its quotes are plain letters.
  for (const b of h.bodies) {
    const e = b.quoted ? null : expansionIn(b.text.replace(/['"]/g, ' '));
    if (e) return `${e}, in a here-document`;
  }
  const bare = bareText(c);
  const bracket = oddBracket(bare);
  if (bracket) return bracket;
  if (/\{[^{} \t\n]*\.\.[^{} \t\n]*\}/.test(bare)) return 'a brace range ({a..b})';
  // Whole classes (LEAD-CALLS L46; round 3 MAT-3, MAT-6 to MAT-9, and *** once ** is let through).
  if (/\([ \t\n]*\)/.test(bare)) return 'a function definition';
  if (/(^|[ \t\n;&|(])=[^ \t\n=]/.test(bare)) return 'a word starting with = (zsh runs the program it names)';
  if (/<\d*-\d*>/.test(bare)) return 'a zsh number range (<1-9>)';
  if (/\*\*\*/.test(bare)) return 'a *** pattern (it follows links into any folder)';
  if (SETS_SAFE_VAR.some((re) => re.test(bare))) return 'a line that sets HOME, PWD, TMPDIR or USER, which the guards read as fixed';
  for (const raw of shellCommands(c, { raw: true, bodiesTaken: true })) {
    let i = 0;
    while (i < raw.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(raw[i]) || KEYWORDS.includes(raw[i]))) i += 1;
    while (i < raw.length) {
      const prog = programOf([raw[i]]);
      if (!WRAPPERS.includes(prog)) break;
      const next = raw[i + 1];
      if (prog === 'env') { i += 1; while (i < raw.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(raw[i])) i += 1; if (raw[i]?.startsWith('-')) return /^(-[A-Za-z]*S|--split-string)/.test(raw[i]) ? 'env -S runs a string the guard can\'t check' : '"env" with options runs a command the guard can\'t read; run it directly'; continue; }
      if (PLAIN_WRAPPERS.includes(prog) && next !== undefined && !next.startsWith('-')) { i += 1; continue; }
      return `"${prog}" runs another program the guard can't read; run it directly`;
    }
  }
  const wrap = wrapperOf(c, { inline: true, bodiesTaken: true });
  if (wrap) return `"${wrap}" runs code the guard can't check`;
  if (/\|[ \t\n]*([^ \t\n]*\/)?(python[0-9.]*|node|perl|ruby|php|deno|bun|osascript|lua|tclsh)([ \t\n]+-[^ \t\n]+)*[ \t\n]*($|[;&|)])/.test(c)
    || /(^|[;&|(][ \t\n]*)([^ \t\n]*\/)?(python[0-9.]*|node|perl|ruby|php|deno|bun|osascript|lua|tclsh)([ \t\n]+-[^ \t\n]+)*[ \t\n]*<(?!\()/.test(c)) return 'an interpreter fed code on its input';
  for (const words of shellCommands(c, { bodiesTaken: true })) {
    const prog = programOf(words);
    const word0 = words[0];
    if (SHELLS.includes(prog)) return `"${prog}" runs commands the guard can't see`;
    if (word0 === 'function') return 'a function definition';
    if (SHELL_OPTIONS.includes(prog)) return `"${prog}" changes how the shell reads the line`;
    if (prog === 'set' && !plainSet(words)) return '"set" changing a shell option other than -e, -u, -x, -v or -o pipefail';
    if (word0.includes('$')) return 'a command name taken from a variable';
    if (!['[', '[['].includes(word0) && /[*?[\]{}]/.test(word0)) return 'a command name with a pattern in it';
    if (word0.includes('/') && !SYSTEM_BIN.includes(word0.slice(0, word0.lastIndexOf('/')))) return `"${word0}" runs a file by its path`;
    if (prog === 'find' && words.some((w) => /^-(exec|execdir|ok|okdir)$/.test(w))) return 'find -exec runs commands the guard can\'t see';
    if (/^g?awk$/.test(prog) && words.slice(1).some((w) => /system[ \t\n]*\(|\|[ \t\n]*getline|\|[ \t\n]*"/.test(w))) return 'awk running a command';
    // git settings on the command line can rename any command (`-c alias.x='clean -fdx'`), and an alias set now
    // runs later under a name the guards don't know (MAT-12).
    if (prog === 'git') {
      const sub = words.findIndex((w, k) => k > 0 && !w.startsWith('-') && !['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(words[k - 1]));
      const front = sub < 0 ? words.slice(1) : words.slice(1, sub);
      if (front.some((w) => w === '-c' || w.startsWith('--config-env') || /^-c./.test(w))) return 'git settings given on the command line';
      if (words[sub] === 'config' && words.slice(sub + 1).some((w) => /^alias\./i.test(w))) return 'a git alias being set';
    }
  }
  // `env -S "…"` splits one word into a command (shellCommands drops `env` and its flags).
  const all = shellWords(c);
  // xargs is dropped as a wrapper by shellCommands, so it is looked for among the words.
  if (shellWords(c, { groups: true }).some((w) => w.includes(GROUP_CHOICE))) return 'a zsh pattern group with a choice in it';
  const feeder = all.find((w) => ['xargs', 'parallel'].includes(basename(w)));
  if (feeder) return `"${basename(feeder)}" builds commands the guard can't see`;
  for (let i = 0; i < all.length; i += 1) {
    if (basename(all[i]) !== 'env') continue;
    for (let k = i + 1; k < all.length && all[k].startsWith('-'); k += 1) if (/^(-[A-Za-z]*S|--split-string)/.test(all[k])) return 'env -S runs a string the guard can\'t check';
  }
  return null;
}

/**
 * Names folded as a Mac disk compares them (audit R-0b-44 round 2 MAT-2, round 3 MAT-1): compatibility forms
 * (the ligature ﬁ is f+i), case through upper then lower (long s ſ is s, ß is ss), invisible characters dropped.
 * The one definition: git/push-refusals.mjs re-exports it.
 */
// Upper then lower twice: capital sharp s lowers to sharp s, which only the second round turns into ss (L37).
export const fold = (s) => String(s).normalize('NFKC').toUpperCase().toLowerCase().toUpperCase().toLowerCase().normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '');

/**
 * Plain names only (LEAD-CALLS L37): a list of tricky letters is never finished, so the secret and
 * protected-file guards refuse any path with a character outside ASCII letters, digits and `. _ - /`,
 * plus `@ [ ] ( ) +` (scoped packages and route folders hold them; all plain ASCII, none folds).
 * A path the fold changes beyond lower-casing always holds such a character, so this one test covers both.
 * Returns the refusal reason, or null.
 */
export const PLAIN_PATH = /^[A-Za-z0-9._\-/@[\]()+]*$/;
export const oddPath = (p) => (PLAIN_PATH.test(String(p)) ? null : `"${p}" is not a plain name (only ASCII letters, digits and . _ - / @ [ ] ( ) + are allowed)`);
/**
 * A shell word cannot be held to the path rule (messages, flags), so it is refused when the fold changes
 * it beyond lower-casing or it holds a letter outside ASCII (L37; a look-alike on no list is caught too).
 */
export const oddWord = (w) => (fold(w) !== String(w).toLowerCase() || /[^\p{ASCII}]/u.test(String(w).replace(/[^\p{L}\p{M}\p{N}]/gu, ''))
  ? `the word "${w}" holds a letter that is not plain ASCII` : null);

/** The command names git's own settings or hooks files (`.git/config`, `.git/hooks/…`, `.git/info/…`). */
// Each word's path is tidied first, so `.git/./config` and `.git//hooks` count (audit R-0b-44 round 3 MIN-1).
export const namesGitInternals = (cmd) => [joinLines(cmd), ...shellWords(String(cmd ?? '')).flatMap((w) => [w, posix.normalize(w)])]
  .some((t) => /(^|[\/ \t\n"'=:])\.git\/(config|hooks|info)(\b|\/|$)/i.test(t));
