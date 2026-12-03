// False positives in the production-write guard and the secret-file block (lib.mjs `globRe`).
//
// WHY. A word holding a `[` is read as a file-name pattern. Any `[:` or `[.` in it was taken as a shell letter class
// (`[[:alpha:]]`), which the guards don't model, so the reader threw and the guard refused: "the command names a
// production settings file". A Python slice (`l[:90]`) or a jq path (`.[]|[.number]`) in a command's text did that, in
// the machine-wide form on every session on the Mac, even with no settings file listed at all. A letter class only
// counts when it is closed (`:]`, `=]`, `.]`), as in bash and zsh; an unclosed opener is a plain member of the set.
//
// Every harmless line below was refused in real sessions (wording made generic). Each is checked against both guards
// with a protected file listed, so a pass means "read, and names nothing protected", not "nothing to protect". The
// second half proves real reads and writes of protected files, tricky spellings included, still block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, chmodSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makeSnapshot } from './snapshot.mjs';
import { globRe, wordRe, landingPath } from './lib.mjs';
import { outboxKindsFor, shadowKindsFor } from '../launcher/role-profiles.mjs';
import * as prodGuard from './production-write-guard.mjs';
import * as secret from './secret-file-block.mjs';
import { tempDir } from '../../../shared/test-tmp.mjs';

const ME = process.getuid();
const DOT_ENV = ['.', 'env'].join(''); // spelled in parts so a plain-text scan of this file's commands doesn't trip on it

// One world for every test: a production settings file, a listed secret folder, and both guards' arguments.
function world() {
  const root = landingPath(tempDir('orch-fp-'));
  chmodSync(root, 0o755);
  const envFile = join(root, 'srv', 'app', 'prod-settings.conf'); mkdirSync(dirname(envFile), { recursive: true }); writeFileSync(envFile, 'X=1\n');
  const keys = join(root, 'keys'); mkdirSync(keys);
  const work = join(root, 'work'); mkdirSync(work);
  for (const d of ['outbox', 'copy']) mkdirSync(join(root, d));
  const rules = { production: { env_files: [envFile], programs: ['fakehost'], hosts: ['db.prod.example.net'] }, secrets: { paths: [keys] } };
  const snapshot = join(root, 'rules.json'); writeFileSync(snapshot, makeSnapshot(rules)); chmodSync(snapshot, 0o644);
  const role = { role: 'worker', outbox: join(root, 'outbox'), snapshot, kinds: outboxKindsFor('worker'), notKinds: shadowKindsFor('worker'), copy: join(root, 'copy') };
  const wide = { machineWide: true, snapshot, ownerUid: ME };
  return { root: realpathSync(root), envFile, keys, work, role, wide };
}
const W = world();
const bash = (command, cwd = W.work) => ({ tool_name: 'Bash', tool_input: { command }, cwd });

// ---- harmless: each was refused before this fix, or by the copy installed before it ----

const HARMLESS = {
  'jq: every item of a list': `gh pr list --json number,mergedAt | jq -r '.[]|[.number,.mergedAt]|@tsv'`,
  'jq: a slice of a field': `gh pr list --json number,updatedAt,title | jq -r '.[] | "\\(.number) \\(.updatedAt[:16]) \\(.title[:90])"'`,
  'jq: nested lists': `gh run view 1 --json jobs | jq '.jobs[] | {status, steps: [.steps[] | select(.status!="completed") | .name]}'`,
  'jq: a list of fields with a slice': `gh run list --json databaseId,headSha | jq -r '.[]|[.databaseId,.headSha[0:9]]|@tsv'`,
  'python: slices in a here-document': `python3 - <<'PY'\nL = open('notes.md').read().split('\\n')\nbad = [l.strip()[:100] for l in L]\nprint(L[a-1:b-1], bad[:90])\nPY`,
  'python: a window around a match': `python3 - <<'PY'\nimport re\nt = open('log.txt').read()\nfor m in re.finditer('x', t):\n    print(t[max(0, m.start()-400):m.end()+400])\nPY`,
  'a made-up test row': `cat >> test_window.py <<'EOF'\n    win = [{"id": i, "knowledge_date": k, "f": i} for i, k in rows]\nEOF`,
  'date-like text in a pattern list': `python3 - <<'PY'\npats = [r"2026-(0[89]|1[0-2])-[0-9]{2}", "2026-07-3[01]"]\nprint(pats, "(2026-01)", "(to 2026-11-30")\nPY`,
  'date-like text in a message': `git commit -m "window moved (2026-01) and closes (2026-11-30\\")"`,
  'a sample error string': `printf '%s\\n' 'HTTP 401 Unauthorized (bad credentials)' > fixture-error.txt`,
  'a note naming the process environment object': `echo '- reads process.env once at boot, never per request' >> notes.md`,
  'a search for the process environment object': `grep -n "process.env" src/app.ts`,
  'wiki links in a note': `echo 'See [[keep-list-before-removal]] and [[refresh-branches]].' >> notes.md`,
  'a list of labels': `echo "[built-off] [built-on-unchecked] [not-built]" >> status.md`,
  'a spread in a code line': `echo 'total: tally([...held, ...[...holds.values()].filter((h) => h.ok)])' >> scratch.ts`,
  // #709: a closed named class (`[[:space:]]`) threw in the pattern reader, and the guard refused on the throw even with
  // no settings file listed. A sed, tr, grep or awk line using one is now read, and names nothing.
  'sed: trim trailing blanks': `printf x | sed -e 's/[[:space:]]*$//'`,
  'sed: trim a PR body in a pipeline': `cat body.md | sed 's/[[:space:]]*$//' | gh pr edit 5 --body-file -`,
  'a log line quoting the sed word': `printf '%s\\n' 'trimmed with s/[[:space:]]*$// before commit' >> notes.md`,
  'a here-document quoting the sed word': `cat >> notes.md <<'EOF'\nWe strip trailing blanks with sed 's/[[:space:]]*$//' first.\nEOF`,
  'sed: a blank class': `sed 's/[[:blank:]]*$//' f.txt`,
  'grep: a letter class with +': `grep -E '[[:alpha:]]+' f.txt`,
  'tr: delete blanks': `tr -d '[:space:]' < f.txt`,
  'awk: a class in a pattern': `awk '/[[:space:]]+/ {print $1}' f.txt`,
  'sed: a not-class': `sed -E 's/^[^[:space:]]+[[:space:]]+//' f.txt`,
};

test('harmless command text passes the machine-wide guard, with a production settings file listed', () => {
  for (const [what, cmd] of Object.entries(HARMLESS)) {
    const r = prodGuard.decide(bash(cmd), W.wide);
    assert.equal(r.block, false, `${what}: ${r.reason}`);
  }
});

test('harmless command text passes the machine-wide guard with an empty rules list too (the installed copy\'s shape)', () => {
  const snapshot = join(W.root, 'empty-rules.json');
  writeFileSync(snapshot, makeSnapshot({ production: { env_files: [], programs: [], hosts: [] }, secrets: null })); chmodSync(snapshot, 0o644);
  for (const [what, cmd] of Object.entries(HARMLESS)) {
    const r = prodGuard.decide(bash(cmd), { machineWide: true, snapshot, ownerUid: ME });
    assert.equal(r.block, false, `${what}: ${r.reason}`);
  }
});

test('harmless command text passes the secret-file block in a role session', () => {
  for (const [what, cmd] of Object.entries(HARMLESS)) {
    const r = secret.decide(bash(cmd), W.role);
    assert.equal(r.block, false, `${what}: ${r.reason}`);
  }
});

test('harmless command text is not refused as naming a protected file in a role session', () => {
  // The role guard refuses some shapes as a class (code it can't read, whole-folder writes); that is not this fix's
  // business. It must never say these lines name a production settings file.
  for (const [what, cmd] of Object.entries(HARMLESS)) {
    const r = prodGuard.decide(bash(cmd), W.role);
    assert.ok(!r.block || !/production settings file/.test(r.reason), `${what}: ${r.reason}`);
  }
});

test('the pattern reader: an unclosed letter-class opener is a plain member; a named class is read; others still refuse', () => {
  for (const g of ['l[:90]', '.[]|[.number,.mergedAt]|@tsv', 's[max0,m.start-400:m.start+400]', 'x[=y]', '.[.a]']) {
    assert.doesNotThrow(() => globRe(g), g);
  }
  assert.equal(globRe('l[:90]').test('l9'), true, 'the set holds its members');
  assert.equal(globRe('l[:90]').test(':'), false);
  assert.equal(globRe('a[[:b]').test('a['), true, 'an unclosed `[:` is a plain `[` in the set, as bash reads it');
  // #709: a named class is read as its members (wide: never fewer names than bash 3.2 or zsh 5.9 match).
  const E = DOT_ENV.slice(0, 2);
  assert.equal(globRe(`${E}[[:alpha:]]v`).test(DOT_ENV), true);
  assert.equal(globRe(`.[[:alpha:]]nv`).test(DOT_ENV), true);
  assert.equal(globRe(`[[:punct:]]env`).test(DOT_ENV), true, '`.` is punctuation');
  assert.equal(globRe(`.[![:space:]]nv`).test(DOT_ENV), true, 'a class in a "not" set is left out, so the set excludes less');
  assert.equal(globRe('a[b[:digit:]]').test('a5'), true);
  assert.equal(globRe('[[:alpha:]]+').test('é+'), true, 'a class holds every character outside plain ASCII');
  assert.equal(globRe('[[:space:]]*$').test(DOT_ENV), false, 'the sed word names no settings file');
  assert.equal(globRe('[[:space:]]*$').test(' x$'), true);
  assert.equal(globRe('[[:digit:]]').test('a'), false);
  for (const g of ['[[=e=]]', '[[.a.]]', '[[:nope:]]', '[[:alpha:]-z]', '[a-[:alpha:]]']) {
    assert.throws(() => globRe(g), /letter class/, g);
  }
  // A class whose content is `]` closes past the set's first `]`, where the shells look for it (fresh review of this
  // fix: each matched the file in bash or zsh, and was read as an unclosed opener). They still refuse.
  for (const g of ['con[[.].]f]', 'con[[=]=]f]', 'q[![.].]x]nv', 'q[^[.].]x]nv', 'q[[.]].]e]nv', 'q[[.].]-f]nv', 'q[[:]:]e]nv']) {
    assert.throws(() => globRe(g), /letter class/, g);
  }
});

// The same shapes, end to end: bash matches the first five, zsh (the Mac's default shell) the last.
// `a` and `b` are the two letters of the name these stand for: the set holds `b`, or (the "not" sets) is followed by it.
const CLOSES_LATE = (stem, a, b) => [`${stem}${a}[[.].]${b}]`, `${stem}${a}[[=]=]${b}]`, `${stem}[![.].]x]${b}`, `${stem}[^[.].]x]${b}`, `${stem}${a}[[.].]-${b}]`, `${stem}${a}[[:]:]${b}]`];

// ---- still blocked: real reads and writes of protected files, plain and tricky ----

test('the machine-wide guard still blocks every real read or write of a production settings file', () => {
  const f = W.envFile;
  const dir = dirname(f);
  const cases = [
    `cat ${f}`,
    `echo X=2 >> ${f}`,
    `cp new.conf ${f}`,
    `sed -i '' s/X/Y/ ${f}`,
    `tee ${f} < new.conf`,
    `dd if=new.conf of=${f}`,
    `cat ${dir}/PROD-SETTINGS.conf`,               // letter case: a Mac disk doesn't care
    `cat ${dir}/prod-settings.con[f]`,             // a set
    `cat ${dir}/prod-sett?ngs.conf`,               // a one-letter wildcard
    `cat ${dir}/prod-*.conf`,                      // a star
    `cat ${dir}/prod-settings.c[[:alpha:]]nf`,     // a closed letter class: read as its members (#709), still names it
    `cat ${dir}/prod-settings[[:punct:]]conf`,
    `cat ${dir}/prod-settings[[:WORD:]]conf`,      // zsh's WORD holds `.` ($WORDCHARS), so it names the file (#714 M1)
    `echo X=2 >> ${dir}/prod-settings[[:WORD:]]conf`,
    `cat ${dir}/prod-settings.c[[=o=]]nf`,         // an equivalence class: not modelled, refused
    `cat ${dir}/prod-settings.con[[:f]`,           // an unclosed opener: the set still holds f, so it still names the file
    `cat ${dir}/prod-settings.con[[.f]`,
    `cat "${dir}/prod-settings.conf"`,
    `cd ${dir} && cat prod-settings.conf`,         // the short name
    `bash -c "cat ${f}"`,
    `python3 -c "open('${f}').read()"`,
    `node -e 'require("fs").writeFileSync("${f}", "x")'`,
    `echo '[a.conf,prod-settings.conf]' > list.txt`, // a list naming it (L1344)
    ...CLOSES_LATE(`${dir}/prod-settings.co`, 'n', 'f').flatMap((w) => [`cat ${w}`, `echo X=2 >> ${w}`]),
  ];
  for (const cmd of cases) {
    const r = prodGuard.decide(bash(cmd), W.wide);
    assert.equal(r.block, true, cmd);
    assert.match(r.reason, /production settings file/, cmd);
  }
  for (const tool of [{ tool_name: 'Write', tool_input: { file_path: f, content: 'x' } }, { tool_name: 'Edit', tool_input: { file_path: f, old_string: 'X', new_string: 'Y' } }, { tool_name: 'Read', tool_input: { file_path: f } }]) {
    assert.equal(prodGuard.decide(tool, W.wide).block, true, tool.tool_name);
    assert.equal(prodGuard.decide(tool, W.role).block, true, `${tool.tool_name}, role form`);
  }
});

test('the secret-file block still blocks every real read or write of a secret file', () => {
  const cases = [
    `cat ${DOT_ENV}`,
    `cat ${DOT_ENV}.production`,
    `grep KEY ${DOT_ENV}`,
    `cp ${DOT_ENV}.local /tmp/x`,
    `echo KEY=1 >> ${DOT_ENV}`,
    `cat ~/.ssh/id_rsa`,
    `cat ~/.aws/credentials`,
    `cat ~/.config/gh/hosts.yml`,
    `cat server.pem`,
    `cat ${W.keys}/signing.key`,
    `cat ${DOT_ENV.slice(0, 2)}[n]v`,               // a set
    `cat ${DOT_ENV.slice(0, 2)}?v`,                 // a one-letter wildcard
    `cat ${DOT_ENV}*`,                              // a star
    `cat ${DOT_ENV.slice(0, 2)}[[:alpha:]]v`,       // a closed letter class: read as its members (#709)
    `cat .[[:alpha:]]nv`,
    `cat ${DOT_ENV}[[:punct:]]production`,
    `cat ${DOT_ENV}[[:WORD:]]production`,          // zsh's upper-case class, not bash's `word` (#714 M1)
    `cat ${DOT_ENV.slice(0, 2)}*v`,
    `cat .[e]nv`,
    `cat ${DOT_ENV.slice(0, 2)}[[.n]v`,             // an unclosed opener: the set still holds n
    `cat ${DOT_ENV.slice(0, 2)}[[:n]v`,
    `cat id_r[s]a`,
    `dd if=${DOT_ENV} of=/tmp/x`,
    ...CLOSES_LATE(DOT_ENV.slice(0, 2), 'n', 'v').map((w) => `cat ${w}`),
  ];
  for (const cmd of cases) assert.equal(secret.decide(bash(cmd), W.role).block, true, cmd);
  for (const p of [join(W.work, DOT_ENV), join(W.keys, 'signing.key'), join(W.work, 'id_ed25519')]) {
    for (const tool_name of ['Read', 'Write']) assert.equal(secret.decide({ tool_name, tool_input: { file_path: p, content: 'x' }, cwd: W.work }, W.role).block, true, `${tool_name} ${p}`);
  }
  // The allowed example file still passes.
  assert.equal(secret.decide(bash(`cat ${DOT_ENV}.example`), W.role).block, false);
});

// #709: the machine-wide guard with the usual settings files listed (`.env`, `.env.production`): the sed-class lines
// pass, and every spelling of a read or write still blocks, from the files' own folder and by full path.
test('machine-wide, with .env files listed: class lines pass, real reads and writes still block', () => {
  const dir = join(W.root, 'envapp'); mkdirSync(dir, { recursive: true });
  const files = [join(dir, DOT_ENV), join(dir, `${DOT_ENV}.production`)];
  for (const f of files) writeFileSync(f, 'X=1\n');
  const snapshot = join(W.root, 'env-rules.json');
  writeFileSync(snapshot, makeSnapshot({ production: { env_files: files, programs: [], hosts: [] }, secrets: null })); chmodSync(snapshot, 0o644);
  const args = { machineWide: true, snapshot, ownerUid: ME };
  for (const [what, cmd] of Object.entries(HARMLESS)) {
    for (const cwd of [dir, W.work]) {
      const r = prodGuard.decide(bash(cmd, cwd), args);
      assert.equal(r.block, false, `${what} (in ${cwd}): ${r.reason}`);
    }
  }
  const E = DOT_ENV.slice(0, 2);
  const blocked = [`cat ${DOT_ENV}`, `cat ${DOT_ENV}.production`, `echo X=2 >> ${DOT_ENV}`, `cp x ${DOT_ENV}.production`,
    `cat ${E}*v`, `cat ${DOT_ENV}*`, `cat .[e]nv`, `cat .[[:alpha:]]nv`, `cat ${DOT_ENV}[[:punct:]]production`,
    `cat ${E}[[:alpha:]]v`, `cat .[![:space:]]nv`, `cat ${E}[[=n=]]v`, `cat ${files[0]}`, `sed -i '' 's/[[:space:]]*$//' ${DOT_ENV}`];
  for (const cmd of blocked) {
    const r = prodGuard.decide(bash(cmd, dir), args);
    assert.equal(r.block, true, cmd);
    assert.match(r.reason, /production settings file/, cmd);
  }
});

test('machine-wide: a pattern the reader can\'t build blocks only when a settings file is listed', () => {
  const snapshot = join(W.root, 'empty-rules-2.json');
  writeFileSync(snapshot, makeSnapshot({ production: { env_files: [], programs: [], hosts: [] }, secrets: null })); chmodSync(snapshot, 0o644);
  // zsh's upper-case class names (`WORD` holds `$WORDCHARS`, which the user sets) are not read as the lower-case ones
  // (#714 M1): unknown, so refused when a file is listed and harmless when none is.
  const zshUpper = [`echo [[:IFS:]]x`, `echo [[:IDENT:]]x`, `cat prod-settings[[:WORD:]]conf`, `echo x >> prod-settings[[:WORD:]]conf`];
  for (const cmd of [`echo '[[=e=]]x'`, `grep '[[.a.]]' f.txt`, `echo [[:nope:]]x`, ...zshUpper]) {
    assert.equal(prodGuard.decide(bash(cmd), { machineWide: true, snapshot, ownerUid: ME }).block, false, `${cmd}, nothing listed`);
    const r = prodGuard.decide(bash(cmd), W.wide);
    assert.equal(r.block, true, `${cmd}, a settings file listed`);
  }
});

// #714 review M1: class names are read in the word's own letter case. The shells only know the 14 lower-case names;
// zsh's upper-case ones are other classes (WORD holds `.`, `-`, `/` and whatever $WORDCHARS adds), so they stay unread.
test('class names: only the exact lower-case names are read; zsh upper-case ones throw', () => {
  for (const w of ['prod-settings[[:WORD:]]conf', 'x[[:IFS:]]', 'x[[:IFSSPACE:]]', 'x[[:IDENT:]]', 'x[[:INCOMPLETE:]]', 'x[[:INVALID:]]', 'x[[:Alpha:]]', 'x[[:SPACE:]]']) {
    assert.throws(() => wordRe(w), /letter class/, w);
  }
  assert.equal(wordRe('prod[[:word:]]x').test('prod_x'), true, 'the lower-case word class is still read');
  assert.equal(wordRe('prod[[:word:]]x').test('PROD_X'), true);
  assert.equal(wordRe('PROD[[:alpha:]]x').test('prodax'), true, 'letters outside the class name still fold');
});

// #714 review m1: a class, `?` and a set holding a non-ASCII member match a character outside the Basic Multilingual
// Plane (an emoji, stored as two UTF-16 halves), as the shells do in UTF-8.
test('a class, ? and a non-ASCII set match an emoji in a name', () => {
  const name = 'prod-\u{1F511}.conf';
  for (const g of ['prod-[[:graph:]].conf', 'prod-[[:alpha:]].conf', 'prod-?.conf', 'prod-[\u00e9\u{1F511}].conf', 'prod-[!a].conf', 'prod-[^[:space:]].conf', 'prod-[!]].conf', '*.conf']) {
    assert.equal(globRe(g).test(name), true, g);
    assert.equal(wordRe(g).test(name), true, `${g}, as the guards read it`);
  }
  // `prod-??.conf` matches too (each `?` may take one half): wider than the shell, which is the safe side.
  assert.equal(globRe('prod-???.conf').test(name), false, 'an emoji is not three characters');
  assert.equal(globRe('prod-[[:digit:]].conf').test('prod-5.conf'), true);
  const dir = join(W.root, 'emoji'); mkdirSync(dir, { recursive: true });
  const f = join(dir, name); writeFileSync(f, 'X=1\n');
  const snapshot = join(W.root, 'emoji-rules.json');
  writeFileSync(snapshot, makeSnapshot({ production: { env_files: [f], programs: [], hosts: [] }, secrets: null })); chmodSync(snapshot, 0o644);
  for (const cmd of [`cat ${dir}/prod-[[:graph:]].conf`, `cat ${dir}/prod-?.conf`, `echo X=2 >> ${dir}/prod-[\u00e9\u{1F511}].conf`]) {
    assert.equal(prodGuard.decide(bash(cmd, dir), { machineWide: true, snapshot, ownerUid: ME }).block, true, cmd);
  }
});
