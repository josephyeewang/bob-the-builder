// The timer job is printed, never installed: it runs review-pr.mjs --open for the named repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LABEL, claudeNote, findClaude, parseArgs, plist } from './launchd.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const claudeDir = (o) => findClaude(o).dir;

test('the timer runs the same claude as your shell: its folder comes first on the PATH', () => {
  const exe = (p) => p === '/opt/homebrew/bin/claude' || p === '/Users/someone/.local/bin/claude';
  // your shell finds ~/.local/bin's claude first, so that folder leads, ahead of an older Homebrew copy
  assert.equal(claudeDir({ searchPath: '/Users/someone/.local/bin:/opt/homebrew/bin:/usr/bin', home: '/Users/someone', exe }), '/Users/someone/.local/bin');
  assert.equal(claudeDir({ searchPath: '/opt/homebrew/bin:/Users/someone/.local/bin', home: '/Users/someone', exe }), '/opt/homebrew/bin');
  assert.equal(claudeDir({ searchPath: 'relative/bin:/usr/bin', home: '/h', exe: () => true }), '/usr/bin');
  assert.equal(claudeDir({ searchPath: '/usr/bin', home: '/h', exe: () => false }), '/h/.local/bin');
  const p = plist({ repos: ['a/b'], home: '/Users/someone', node: 'n', claude: '/Users/someone/.local/bin' });
  const dirs = /<key>PATH<\/key><string>([^<]+)<\/string>/.exec(p)[1].split(':');
  assert.equal(dirs[0], '/Users/someone/.local/bin');
  assert.ok(dirs.indexOf('/opt/homebrew/bin') > 0);
  assert.equal(dirs.filter((d) => d === '/Users/someone/.local/bin').length, 1);
});

test('the plist runs the timer mode for the named repositories, every 10 minutes by default', () => {
  const p = plist({ repos: ['acme/app', 'acme/site'], home: '/Users/someone', node: '/opt/homebrew/opt/node/bin/node', claude: '/c' });
  assert.match(p, new RegExp(`<string>${LABEL}</string>`));
  assert.match(p, /review-pr\.mjs<\/string>\n {4}<string>--open<\/string>\n {4}<string>acme\/app<\/string>\n {4}<string>acme\/site<\/string>/);
  assert.match(p, /<key>StartInterval<\/key><integer>600<\/integer>/);
  assert.match(p, /\/Users\/someone\/\.local\/bin/);
  assert.match(p, /\/Users\/someone\/\.bob\/review\/review\.log/);
  assert.ok(!p.includes('--allow-no-checks'));
  assert.match(plist({ repos: ['a/b'], allowNoChecks: true, every: 900, home: '/h', node: 'n', claude: '/c' }), /--allow-no-checks[\s\S]*<integer>900<\/integer>/);
});

test('refused: no repository, a bad name, too short an interval', () => {
  assert.throws(() => plist({ repos: [], home: '/h', node: 'n', claude: '/c' }), /at least one repository/);
  assert.throws(() => plist({ repos: ['nope'], home: '/h', node: 'n', claude: '/c' }), /owner\/repo/);
  assert.throws(() => plist({ repos: ['a/b'], every: 5, home: '/h', node: 'n', claude: '/c' }), /at least 60/);
  assert.deepEqual(parseArgs(['a/b', '--every', '120', '--allow-no-checks']), { repos: ['a/b'], every: 120, allowNoChecks: true });
});

test('#712 Cosmetic c: --base is passed on to the timer mode', () => {
  assert.deepEqual(parseArgs(['a/b', '--base', 'release']), { repos: ['a/b'], every: 600, allowNoChecks: false, base: 'release' });
  assert.match(plist({ repos: ['a/b'], base: 'release', home: '/h', node: 'n', claude: '/c' }), /<string>a\/b<\/string>\n {4}<string>--base<\/string>\n {4}<string>release<\/string>/);
  assert.ok(!plist({ repos: ['a/b'], home: '/h', node: 'n', claude: '/c' }).includes('--base'));
  for (const base of ['', '-x', 'a b']) assert.throws(() => plist({ repos: ['a/b'], base, home: '/h', node: 'n', claude: '/c' }), /--base needs a branch name/);
});

test('#720 review: one lookup says whether claude was found on the PATH, and the note says what the job will run', () => {
  const exe = (p) => p === '/Users/someone/.nvm/versions/node/v22.1.0/bin/claude' || p === '/Users/someone/.local/bin/claude';
  assert.deepEqual(findClaude({ searchPath: '/Users/someone/.local/bin', home: '/Users/someone', exe }), { dir: '/Users/someone/.local/bin', onPath: true, versioned: false });
  assert.deepEqual(findClaude({ searchPath: '/usr/bin', home: '/h', exe: () => false }), { dir: '/h/.local/bin', onPath: false, versioned: false });
  // a folder tied to one version of a tool (here a Node version manager's) is used, but the note warns it will go away
  const nvm = findClaude({ searchPath: '/Users/someone/.nvm/versions/node/v22.1.0/bin:/Users/someone/.local/bin', home: '/Users/someone', exe });
  assert.deepEqual(nvm, { dir: '/Users/someone/.nvm/versions/node/v22.1.0/bin', onPath: true, versioned: true });
  assert.equal(findClaude({ searchPath: '/opt/homebrew/Cellar/claude-code/2.1.336/bin', home: '/h', exe: () => true }).versioned, true);
  assert.match(claudeNote(nvm), /first claude on your PATH\. That folder belongs to one version of a tool[\s\S]*after an upgrade/);
  assert.equal(claudeNote({ dir: '/Users/someone/.local/bin', onPath: true, versioned: false }), 'the job will run /Users/someone/.local/bin/claude, the first claude on your PATH');
  assert.match(claudeNote({ dir: '/h/.local/bin', onPath: false, versioned: false }), /^no claude found on your PATH, so the job will look for \/h\/\.local\/bin\/claude[\s\S]*every run fails/);
});

test('#720 review: run directly, it prints the job and says no claude was found when none is on the PATH', () => {
  const empty = mkdtempSync(join(tmpdir(), 'bob-launchd-'));
  try {
    const run = (args) => spawnSync(process.execPath, [join(HERE, 'launchd.mjs'), ...args], { encoding: 'utf8', env: { PATH: empty, HOME: '/Users/someone' } });
    const ok = run(['acme/app']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /<string>local\.bob\.native-review<\/string>[\s\S]*<string>acme\/app<\/string>/);
    assert.match(ok.stdout, /<key>PATH<\/key><string>\/Users\/someone\/\.local\/bin:\/usr\/bin:/);
    assert.match(ok.stderr, /^launchd: no claude found on your PATH, so the job will look for \/Users\/someone\/\.local\/bin\/claude/);
    const bad = run(['nope']);
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /owner\/repo/);
  } finally { rmSync(empty, { recursive: true, force: true }); }
});
