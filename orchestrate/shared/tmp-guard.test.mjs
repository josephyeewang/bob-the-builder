// tmp-guard.test.mjs — orchestrate's tests leave no temp folder behind, pass or fail (lead, 29 Oct 2026: leftover
// test folders filled a Mac's disk). Run: node --test orchestrate/shared/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, OURS, LEDGER, sweepKilled } from './test-tmp.mjs';
import { readdirSync, readFileSync, writeFileSync, chmodSync, existsSync, mkdirSync, symlinkSync, lstatSync } from 'node:fs';
import { join, dirname, relative, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');   // orchestrate/
const SELF = fileURLToPath(import.meta.url);
const HELPER = join(here, 'test-tmp.mjs');
const rel = (f) => relative(ROOT, f).split('\\').join('/');
const ALL = readdirSync(ROOT, { recursive: true }).map((n) => join(ROOT, n)).filter((f) => f.endsWith('.mjs') && !f.includes('node_modules'));

// Files that still make their own temp folder, with the prefix they use. Each lane deletes its line when it switches
// to tempDir(); the first test fails if a listed file no longer needs the line, so the list can't go stale.
const NOT_SWITCHED_YET = {
};

// A nested run must not inherit this runner's NODE_TEST_CONTEXT, or it reports to us instead of running the files
// (seen 29 Oct 2026: the whole-run check passed while the files it named left 57 folders).
const cleanEnv = (extra = {}) => { const e = { ...process.env, ...extra }; delete e.NODE_TEST_CONTEXT; return e; };

// Test code: a test file, a test helper or fixture, or any file that loads node:test. Only test code is held to
// tempDir(). A production script may make its own run-time folder inside its private folder and remove it in a finally
// or exit handler (LEAD-CALLS L36); the whole-run check below still fails any of those it leaves behind.
const isTestCode = (f) => {
  const r = rel(f);
  const name = r.split('/').pop();
  if (name.endsWith('.test.mjs') || name.startsWith('test-') || name === 'fixtures.mjs') return true;
  if (r.split('/').slice(0, -1).some((d) => d === 'fixtures' || d === 'test' || d === 'tests')) return true;
  return /from\s+['"]node:test['"]/.test(readFileSync(f, 'utf8'));
};

// L170 item 4: say which inner tests failed (each "not ok" line that is not a todo, with its error), not the run's last
// 2000 characters, which are mostly the summary. A long error shows its first 3 and last 3 lines: an assertion whose
// message is a long log puts the log first and the line that says what went wrong last.
const EDGE = 3;
function failedTests(stdout, stderr) {
  const lines = stdout.split('\n');
  const out = [];
  lines.forEach((l, i) => {
    if (!/^\s*not ok \d+/.test(l) || /# TODO\b/.test(l)) return;
    const end = lines.findIndex((x, k) => k > i && /^\s*\.\.\.\s*$/.test(x));
    const block = lines.slice(i + 1, end < 0 ? i + 30 : end);
    const loc = block.find((x) => /^\s*location:/.test(x));
    const e = block.findIndex((x) => /^\s*error:/.test(x));
    const pad = e < 0 ? 0 : block[e].search(/\S/);
    const body = e < 0 ? [] : block.slice(e + 1).filter((x, k, a) => x.trim() && a.slice(0, k + 1).every((y) => !y.trim() || y.search(/\S/) > pad));
    const shown = body.length <= 2 * EDGE ? body : [...body.slice(0, EDGE), `… ${body.length - 2 * EDGE} line(s) left out …`, ...body.slice(-EDGE)];
    const err = e < 0 ? [] : [block[e], ...shown];
    out.push([l.trim(), ...[loc, ...err].filter(Boolean).map((x) => `    ${x.trim()}`)].join('\n'));
  });
  return `${out.length} inner test(s) failed:\n${out.join('\n') || '(no "not ok" line; stderr follows)'}\n${stderr.slice(-800)}`;
}

test('failedTests shows a long error\'s first and last lines, a short error whole, and skips todos and passes', () => {
  const tap = (name, errLines) => [`not ok 1 - ${name}`, '  ---', "  location: '/x.test.mjs:9:1'", '  error: |-',
    ...errLines.map((x) => `    ${x}`), "  code: 'ERR_ASSERTION'", '  ...'];
  const long = Array.from({ length: 10 }, (_, k) => `log line ${k + 1}`);
  const stdout = [...tap('long one', long), ...tap('short one', ['only line']), 'not ok 3 - a todo # TODO later', 'ok 4 - fine'].join('\n');
  const text = failedTests(stdout, 'stderr tail');
  assert.match(text, /^2 inner test\(s\) failed:/);
  const shown = text.split('\n').map((x) => x.trim()).filter((x) => x.startsWith('log line '));
  assert.deepEqual(shown, [1, 2, 3, 8, 9, 10].map((k) => `log line ${k}`));
  assert.match(text, /… 4 line\(s\) left out …/);
  assert.match(text, /not ok 1 - short one\n {4}location: '\/x\.test\.mjs:9:1'\n {4}error: \|-\n {4}only line/);
  assert.ok(!text.includes('ERR_ASSERTION'), 'the error stops at the next key');
  assert.ok(!text.includes('a todo') && !text.includes('fine'));
  assert.ok(text.endsWith('stderr tail'));
});

test('isTestCode: tests, helpers and fixtures are test code; production scripts are not', () => {
  const fake = (r) => join(ROOT, r);
  for (const r of ['modules/M1-front-door/round4.test.mjs', 'shared/test-tmp.mjs', 'modules/M1-front-door/fixtures.mjs',
    'modules/M12-sensors/shell-guard/fixtures/naive-hook.mjs', 'test/kit.mjs']) assert.equal(isTestCode(fake(r)), true, r);
  const d = tempDir('orch-kind-');
  writeFileSync(join(d, 'push.mjs'), "import { mkdtempSync } from 'node:fs';\n");
  assert.equal(isTestCode(join(d, 'push.mjs')), false, 'a production script is not test code');
  writeFileSync(join(d, 'kit.mjs'), "import { test } from 'node:test';\n");
  assert.equal(isTestCode(join(d, 'kit.mjs')), true, 'a helper that loads node:test is test code');
});

test('no orchestrate test code makes a temp folder except through test-tmp.mjs (bar the files not switched yet)', () => {
  for (const f of ALL) {
    if (f === HELPER || f === SELF || !isTestCode(f)) continue;
    const text = readFileSync(f, 'utf8');
    const own = /mkdtemp|tmpdir\s*\(/.test(text);
    if (rel(f) in NOT_SWITCHED_YET) assert.ok(own, `${rel(f)} no longer makes its own temp folder: delete its line in NOT_SWITCHED_YET`);
    else assert.ok(!own, `${rel(f)} makes its own temp folder; use tempDir() from shared/test-tmp.mjs`);
    if (/\btempDir\(/.test(text)) assert.match(text, /^import \{[^}]*\btempDir\b[^}]*\} from '[./]+(shared\/)?test-tmp\.mjs';$/m, `${rel(f)} must import tempDir at the top`);
  }
  for (const f of Object.keys(NOT_SWITCHED_YET)) assert.ok(existsSync(join(ROOT, f)), `${f} is gone: delete its line in NOT_SWITCHED_YET`);
});

test('a test that fails still removes its temp folder, even one it locked, and its ledger', () => {
  const tmp = tempDir('orch-guardfail-');
  const code = `import { test } from 'node:test';
import { tempDir } from ${JSON.stringify(pathToFileURL(HELPER).href)};
import { writeFileSync, chmodSync } from 'node:fs';
test('planned failure', () => {
  const d = tempDir('orch-guard-');
  writeFileSync(d + '/x.md', 'x'); chmodSync(d + '/x.md', 0o400); chmodSync(d, 0o500);
  console.log('DIR=' + d);
  throw new Error('planned');
});`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: cleanEnv({ TMPDIR: tmp }) });
  const dir = /DIR=(\S+)/.exec(run.stdout)?.[1];
  assert.ok(dir, run.stdout + run.stderr);
  assert.notEqual(run.status, 0, 'the planned failure fails the run');
  assert.equal(existsSync(dir), false, `${dir} was left behind`);
  assert.deepEqual(readdirSync(tmp), [], 'the folder and its ledger are both gone');
});

// A process id that can't belong to a running process: a child that has ended and been reaped.
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

test('a killed test run leaves its folders, and the next run that loads test-tmp.mjs removes them', () => {
  const tmp = tempDir('orch-guardkill-');
  const code = `import { tempDir } from ${JSON.stringify(pathToFileURL(HELPER).href)};
import { writeFileSync, chmodSync } from 'node:fs';
const a = tempDir('orch-killed-'); const b = tempDir('m2-killed-');
writeFileSync(b + '/x.md', 'x'); chmodSync(b + '/x.md', 0o400); chmodSync(b, 0o500);
console.log('DIRS=' + a + ',' + b);
process.kill(process.pid, 'SIGKILL');`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: cleanEnv({ TMPDIR: tmp }) });
  const dirs = /DIRS=(\S+)/.exec(run.stdout)?.[1]?.split(',');
  assert.equal(run.signal, 'SIGKILL', run.stdout + run.stderr);
  assert.ok(dirs?.every((d) => existsSync(d)), 'killed: neither the hook nor the exit handler ran');
  const ledger = readdirSync(tmp).filter((n) => LEDGER.test(n));
  assert.deepEqual(ledger, [`.bob-test-tmp-${run.pid}`], 'the killed process left its ledger, named by its (now ended) id');
  // Lines the sweep must skip: a folder whose name tempDir() could not have made, and a folder tempDir() made but in
  // another temp folder (the runner's own, not the one being swept).
  const theirs = join(tmp, 'theirs-x'); mkdirSync(theirs);
  const outside = tempDir('orch-outside-');
  writeFileSync(join(tmp, ledger[0]), `${readFileSync(join(tmp, ledger[0]), 'utf8')}${theirs}\n${outside}\n../x\n`);
  // While the ledger's process counts as running, nothing is touched.
  assert.deepEqual(sweepKilled({ dir: tmp, isAlive: () => true }), []);
  assert.ok(dirs.every((d) => existsSync(d)));
  // The killed process has really ended (its id comes from spawnSync, which waited for it), so the real check sweeps.
  assert.deepEqual(sweepKilled({ dir: tmp }).sort(), [...dirs].sort());
  assert.ok(dirs.every((d) => !existsSync(d)), 'the killed run\'s folders are gone');
  assert.deepEqual(readdirSync(tmp), ['theirs-x'], 'the ledger is gone; the folder it did not make is kept');
  assert.ok(existsSync(outside), 'a folder outside the swept temp folder is kept');
  // Loading test-tmp.mjs sweeps: a new process finishes a claim whose sweeper was killed mid-way (both ids ended).
  const late = join(tmp, 'orch-late-Ab12Cd');
  writeFileSync(join(tmp, `.bob-test-tmp-${deadPid()}.sweep-${deadPid()}-0a1b2c`), `${late}\n`); mkdirSync(late);
  const next = spawnSync(process.execPath, ['--input-type=module', '-e', `import ${JSON.stringify(pathToFileURL(HELPER).href)};`], { encoding: 'utf8', env: cleanEnv({ TMPDIR: tmp }) });
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(readdirSync(tmp), ['theirs-x'], 'a sweep that was itself killed is finished by the next one');
});

test('a ledger line can only remove a real folder tempDir() made directly in the temp folder', () => {
  const tmp = tempDir('orch-guardline-');
  // A folder outside the swept temp folder, with a name tempDir() could have made, holding a file.
  const target = tempDir('orch-target-'); writeFileSync(join(target, 'keep.md'), 'keep');
  const link = join(tmp, 'orch-link-Ab12Cd'); symlinkSync(target, link);
  const short = join(tmp, 'orch-short-abc'); mkdirSync(short);       // suffix too short
  const long = join(tmp, 'orch-long-abcdefg'); mkdirSync(long);      // suffix too long
  const real = join(tmp, 'orch-real-Zz9Yy8'); mkdirSync(real);
  const lines = [
    `${link}/`,                                         // trailing slash: rmSync would follow the link to its target
    link,                                               // the link itself: not a folder, left alone
    `${join(tmp, 'orch-a')}/../../${basename(target)}`, // embedded '..' resolving to the target
    short, long, `${real}/`, real,
  ];
  writeFileSync(join(tmp, `.bob-test-tmp-${deadPid()}`), `${lines.join('\n')}\n`);
  assert.deepEqual(sweepKilled({ dir: tmp }), [real]);
  assert.ok(existsSync(join(target, 'keep.md')), 'the link\'s target and its file are kept');
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link is kept');
  assert.ok(existsSync(short) && existsSync(long), 'wrong-length suffixes are kept');
  assert.deepEqual(readdirSync(tmp).sort(), ['orch-link-Ab12Cd', 'orch-long-abcdefg', 'orch-short-abc'], 'the ledger is gone');
});

test('a process id handed to a new process between the check and the claim gets its ledger back', () => {
  const tmp = tempDir('orch-guardreuse-');
  const mine = join(tmp, 'orch-live-Qw3Er4'); mkdirSync(mine);
  const name = `.bob-test-tmp-${deadPid()}`;
  writeFileSync(join(tmp, name), `${mine}\n`);
  let calls = 0;
  // Ended at the first check, running again (a new process with the same id) at the check after the claim.
  assert.deepEqual(sweepKilled({ dir: tmp, isAlive: () => calls++ > 0 }), []);
  assert.equal(calls, 2);
  assert.ok(existsSync(mine), 'the new process\'s folder is kept');
  assert.deepEqual(readdirSync(tmp).sort(), [name, 'orch-live-Qw3Er4'].sort(), 'the ledger is back under its own name');
  assert.equal(readFileSync(join(tmp, name), 'utf8'), `${mine}\n`);
});

test('a second copy of test-tmp.mjs in the same process never sweeps the first copy\'s live folders or ledger lines', () => {
  const tmp = tempDir('orch-guardcopy-');
  const url = pathToFileURL(HELPER).href;
  // Static imports run in order: the first copy loads and makes a folder (first.mjs), then the second copy loads.
  const first = join(tempDir('orch-copyfirst-'), 'first.mjs');
  writeFileSync(first, `import { tempDir } from ${JSON.stringify(url)};\nexport const a = tempDir('orch-copya-');\n`);
  const code = `import { a } from ${JSON.stringify(pathToFileURL(first).href)};
import * as b from ${JSON.stringify(`${url}?second-copy`)};   // a second copy: its own lists, the same process id
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const ledger = join(${JSON.stringify(tmp)}, '.bob-test-tmp-' + process.pid);
console.log('A_KEPT=' + existsSync(a));
const d = b.tempDir('orch-copyb-');
b.removeAll();
console.log('B_GONE=' + !existsSync(d));
console.log('LEDGER=' + JSON.stringify(readFileSync(ledger, 'utf8')));
console.log('A=' + a);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: cleanEnv({ TMPDIR: tmp }) });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const a = /A=(\S+)/.exec(run.stdout)?.[1];
  assert.match(run.stdout, /A_KEPT=true/, 'loading the second copy did not sweep the first copy\'s folder');
  assert.match(run.stdout, /B_GONE=true/);
  assert.equal(JSON.parse(/LEDGER=(.+)/.exec(run.stdout)[1]), `${a}\n`, 'the second copy\'s removeAll kept the first copy\'s line');
  assert.deepEqual(readdirSync(tmp), [], 'the first copy removed its folder and the ledger at exit');
});

test('a ledger handed back to a running process, when that cannot be done in place, is keyed on that process, not the sweeper', () => {
  const tmp = tempDir('orch-guardback-');
  const mine = join(tmp, 'orch-live-Ty5Ui6'); mkdirSync(mine);
  const pid = deadPid();
  const name = `.bob-test-tmp-${pid}`;
  writeFileSync(join(tmp, name), `${mine}\n`);
  let calls = 0;
  // Ended at the first check; at the check after the claim, a new process with the same id is running and its ledger
  // name is taken by something that can be neither linked over nor appended to (a folder).
  const isAlive = () => { if (calls++ === 0) return false; mkdirSync(join(tmp, name)); return true; };
  assert.deepEqual(sweepKilled({ dir: tmp, isAlive }), []);
  assert.ok(existsSync(mine), 'the running process\'s folder is kept');
  const claims = readdirSync(tmp).filter((n) => n.startsWith(`${name}.sweep-`));
  assert.equal(claims.length, 1, readdirSync(tmp).join(', '));
  assert.equal(LEDGER.exec(claims[0])[2], String(pid), 'keyed on the running process\'s id, not the sweeper\'s');
  assert.equal(readFileSync(join(tmp, claims[0]), 'utf8'), `${mine}\n`);
  // While that process runs, no sweep touches it; once it ends, the next sweep clears it.
  assert.deepEqual(sweepKilled({ dir: tmp, isAlive: (p) => p === pid }), []);
  assert.ok(existsSync(mine));
  assert.deepEqual(sweepKilled({ dir: tmp, isAlive: () => false }), [mine]);
  assert.deepEqual(readdirSync(tmp), [name], 'only the folder that took the ledger\'s name is left');
});

test('a ledger that is a link is never read, renamed or written through', { skip: process.platform !== 'darwin' && 'needs chflags (macOS)' }, () => {
  const tmp = tempDir('orch-guardlink-');
  const stuck = join(tmp, 'orch-stuck-Op7As8'); mkdirSync(stuck); writeFileSync(join(stuck, 'x'), 'x');
  spawnSync('chflags', ['uchg', join(stuck, 'x')]);   // will not go, so a sweep would rewrite the ledger
  const real = join(tmp, 'orch-real-Df9Gh0'); mkdirSync(real);
  const target = join(tempDir('orch-linktarget-'), 'notes.md');
  const text = `${stuck}\n${real}\nkeep this line\n`;
  writeFileSync(target, text);
  const name = `.bob-test-tmp-${deadPid()}`;
  symlinkSync(target, join(tmp, name));
  try {
    assert.deepEqual(sweepKilled({ dir: tmp }), []);
    assert.ok(lstatSync(join(tmp, name)).isSymbolicLink(), 'the link keeps its name');
    assert.equal(readFileSync(target, 'utf8'), text, 'the file it points to is not written');
    assert.ok(existsSync(real), 'a folder listed only through the link is kept');
  } finally {
    spawnSync('chflags', ['nouchg', join(stuck, 'x')]);
  }
});

test('a folder that will not go does not stop the rest, and stays in the ledger', { skip: process.platform !== 'darwin' && 'needs chflags (macOS)' }, () => {
  const tmp = tempDir('orch-guardstuck-');
  const code = `import { tempDir, removeAll } from ${JSON.stringify(pathToFileURL(HELPER).href)};
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const a = tempDir('orch-stuck-'); const b = tempDir('orch-fine-');
writeFileSync(a + '/x', 'x'); execFileSync('chflags', ['uchg', a + '/x']);
console.log('DIRS=' + a + ',' + b);
try { removeAll(); } catch (e) { console.log('THREW=' + e.message); }
process.exitCode = 0;`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: cleanEnv({ TMPDIR: tmp }) });
  const [a, b] = /DIRS=(\S+)/.exec(run.stdout)?.[1]?.split(',') ?? [];
  try {
    assert.ok(a, run.stdout + run.stderr);
    assert.match(run.stdout, /THREW=test temp folder left behind: \S*orch-stuck-/);
    assert.ok(existsSync(a), 'the stuck folder is still there');
    assert.equal(existsSync(b), false, 'the next folder was still removed');
    assert.equal(readFileSync(join(tmp, `.bob-test-tmp-${run.pid}`), 'utf8'), `${a}\n`, 'the ledger keeps only the folder left');
  } finally {
    if (a) spawnSync('chflags', ['nouchg', join(a, 'x')]);
  }
  // With the flag off, the next sweep clears it.
  assert.deepEqual(sweepKilled({ dir: tmp }), [a]);
  assert.deepEqual(readdirSync(tmp), []);
});

test('a whole run of every orchestrate suite leaves no lane\'s temp folder behind', () => {
  const tmp = tempDir('orch-guardrun-');
  const files = ALL.filter((f) => f.endsWith('.test.mjs') && f !== SELF);
  assert.ok(files.length >= 10, 'found the test files');
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { encoding: 'utf8', env: cleanEnv({ TMPDIR: tmp, TMP: tmp, TEMP: tmp }), maxBuffer: 64 * 1024 * 1024 });
  assert.equal(run.status, 0, run.status === 0 ? '' : failedTests(run.stdout, run.stderr));
  const tolerated = Object.values(NOT_SWITCHED_YET);
  const left = readdirSync(tmp).filter((n) => (OURS.test(n) || LEDGER.test(n)) && !tolerated.some((p) => n.startsWith(p)));
  assert.deepEqual(left, []);
});

test('tempDir only takes a known lane prefix, so every folder it makes is one this guard looks for', () => {
  for (const p of ['m10-x', 'x-m10-a-', '../m10-a-', 'm10-a/b-', 'M10-', 'foo-', '-', 'm123-', 7]) assert.throws(() => tempDir(p), String(p));
  for (const p of ['m1-', 'm4-a-', 'm11-', 'm12-x-', 'm13-', 'orch-', 'air-', 'sg-', 'hist-', 'roles-', 'scan-', 'm10-reader-', 'm9-b-c-']) {
    assert.match(tempDir(p).split('/').pop(), OURS, p);
  }
  writeFileSync(join(tempDir('m6-check-'), 'a'), 'a');
  chmodSync(tempDir('m2-check-'), 0o500);
});
