// The timer job is printed, never installed: it runs review-pr.mjs --open for the named repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../../shared/test-tmp.mjs';
import { repoFromUrl } from './config.mjs';
import { DEFAULT_EVERY, LABEL, claudeNote, discover, findClaude, gitConfigDir, originUrlIn, originUrlOf, parseArgs, plist, reposText, run } from './launchd.mjs';
import { checkoutHere } from './ready-next.mjs';
import { parseRepos } from './config.mjs';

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

test('the plist runs the timer mode for the named repositories, every minute by default', () => {
  assert.equal(DEFAULT_EVERY, 60, 'the default wake is the shortest the tool prints');
  const p = plist({ repos: ['acme/app', 'acme/site'], home: '/Users/someone', node: '/opt/homebrew/opt/node/bin/node', claude: '/c' });
  assert.match(p, new RegExp(`<string>${LABEL}</string>`));
  assert.match(p, /review-pr\.mjs<\/string>\n {4}<string>--open<\/string>\n {4}<string>acme\/app<\/string>\n {4}<string>acme\/site<\/string>/);
  assert.match(p, /<key>StartInterval<\/key><integer>60<\/integer>/);
  assert.match(p, /<key>AbandonProcessGroup<\/key><true\/>/, 'launchd leaves the reviews a run started running when the run ends');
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
  assert.deepEqual(parseArgs(['a/b', '--base', 'release']), { repos: ['a/b'], every: 60, allowNoChecks: false, base: 'release' });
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
  const empty = tempDir('orch-launchd-'); // tempDir's own hook removes it
  {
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
  }
});

// ── R-RT-1: the timer for every Bob project ───────────────────────────────────────────────────────────────────────────
test('R-RT-1: with no repository named, the job reads ~/.bob/review/repos.txt on every run; named ones still work', () => {
  const p = plist({ repos: [], reposList: '/Users/someone/.bob/review/repos.txt', home: '/Users/someone', node: 'n', claude: '/c' });
  assert.match(p, /review-pr\.mjs<\/string>\n {4}<string>--open<\/string>\n {4}<string>--repos-file<\/string>\n {4}<string>\/Users\/someone\/\.bob\/review\/repos\.txt<\/string>/);
  assert.throws(() => plist({ repos: ['a/b'], reposList: '/f', home: '/h', node: 'n', claude: '/c' }), /not both/);
  const home = tempDir('orch-launchd-home-');
  mkdirSync(join(home, '.bob', 'review'), { recursive: true });
  const found = { dir: '/c', onPath: true, versioned: false };
  assert.throws(() => run([], { home, claudeFound: found }), /repos\.txt does not exist: print one with "node orchestrate\/native\/review\/launchd\.mjs --discover"/);
  writeFileSync(join(home, '.bob', 'review', 'repos.txt'), '# list\nacme/app\nacme/site  # the site\n');
  const r = run(['--every', '900'], { home, claudeFound: found });
  assert.match(r.out, new RegExp(`<string>--repos-file</string>\\n {4}<string>${home}/\\.bob/review/repos\\.txt</string>`));
  assert.match(r.out, /<integer>900<\/integer>/);
  assert.match(r.note, /reads .*repos\.txt on every run \(2 repositories now: acme\/app, acme\/site\)/);
  // Named on the line: fixed in the job, as before; the file is not read.
  const named = run(['acme/other'], { home, claudeFound: found });
  assert.match(named.out, /<string>--open<\/string>\n {4}<string>acme\/other<\/string>/);
  assert.ok(!named.out.includes('--repos-file'));
});

test('R-RT-1: --discover lists the Bob projects in ~/Desktop with a GitHub remote, as a repos.txt to check and save', () => {
  assert.equal(repoFromUrl('git@github.com:acme/app.git'), 'acme/app');
  assert.equal(repoFromUrl('https://github.com/acme/site'), 'acme/site');
  assert.equal(repoFromUrl('ssh://git@github.com/acme/tool.git/'), 'acme/tool');
  assert.equal(repoFromUrl('https://gitlab.com/acme/app.git'), null);
  assert.equal(repoFromUrl(null), null);
  const dirs = new Set(['/h/Desktop/app', '/h/Desktop/app/docs/blueprint', '/h/Desktop/site', '/h/Desktop/site/.bob', '/h/Desktop/plain', '/h/Desktop/local', '/h/Desktop/local/.bob', '/h/Desktop/copy', '/h/Desktop/copy/.bob']);
  const remotes = { '/h/Desktop/app': 'git@github.com:acme/app.git', '/h/Desktop/site': 'https://github.com/acme/site.git', '/h/Desktop/plain': 'git@github.com:acme/plain.git', '/h/Desktop/copy': 'git@github.com:acme/app.git' };
  const d = discover({ desktop: '/h/Desktop', list: () => ['site', 'app', 'plain', 'local', 'copy', '.hidden', 'notes.txt'], dirExists: (p) => dirs.has(p), remote: (dir) => remotes[dir] ?? null });
  assert.deepEqual(d.found, [{ dir: '/h/Desktop/app', repo: 'acme/app' }, { dir: '/h/Desktop/site', repo: 'acme/site' }]);
  assert.deepEqual(d.skipped, [{ dir: '/h/Desktop/copy', why: 'acme/app is listed already' }, { dir: '/h/Desktop/local', why: 'it has no origin remote' }]);
  const text = reposText(d, { home: '/h', today: '2026-12-16' });
  assert.match(text, /^# The repositories the Bob review timer reviews/);
  assert.match(text, /\nacme\/app {2}# ~\/Desktop\/app\nacme\/site {2}# ~\/Desktop\/site\n/);
  assert.match(text, /# {3}~\/Desktop\/local: it has no origin remote/);
  assert.deepEqual(parseRepos(text), { repos: ['acme/app', 'acme/site'], bad: [] }, 'what it prints reads back as the list');
  const home = tempDir('orch-launchd-disc-');
  const r = run(['--discover'], { home, claudeFound: { dir: '/c', onPath: true, versioned: false }, discoverOpts: { list: () => ['app'], dirExists: (p) => p.endsWith('/app') || p.endsWith('/app/.bob'), remote: () => 'git@github.com:acme/app.git' } });
  assert.match(r.out, /\nacme\/app {2}# ~\/Desktop\/app\n/);
  assert.match(r.note, /^found 1 repository\. Check the list, then save it as .*\.bob\/review\/repos\.txt\.$/);
  assert.throws(() => run(['--discover', 'acme/app'], { home }), /--discover takes nothing else/);
});

test('a checkout\'s origin is read from its git config file, in a plain checkout and in a worktree, with no git started', () => {
  assert.equal(originUrlIn('[core]\n\tbare = false\n[remote "upstream"]\n\turl = git@github.com:other/x.git\n[remote "origin"]\n\turl = git@github.com:acme/app.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'), 'git@github.com:acme/app.git');
  assert.equal(originUrlIn('[remote "upstream"]\n\turl = x\n'), null);
  const root = tempDir('orch-origin-');
  const plain = join(root, 'app');
  mkdirSync(join(plain, '.git'), { recursive: true });
  writeFileSync(join(plain, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/app.git\n');
  assert.equal(gitConfigDir(plain), join(plain, '.git'));
  assert.equal(originUrlOf(plain), 'https://github.com/acme/app.git');
  // A worktree: .git is a file naming its own git folder, whose commondir names the shared one.
  const wt = join(root, 'wt');
  mkdirSync(join(plain, '.git', 'worktrees', 'wt'), { recursive: true });
  writeFileSync(join(plain, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
  mkdirSync(wt);
  writeFileSync(join(wt, '.git'), `gitdir: ${join(plain, '.git', 'worktrees', 'wt')}\n`);
  assert.equal(gitConfigDir(wt), join(plain, '.git'));
  assert.equal(originUrlOf(wt), 'https://github.com/acme/app.git');
  assert.equal(originUrlOf(join(root, 'none')), null);
  // The checkout this runs in: the nearest folder with .git, when its origin is the repository named.
  assert.equal(checkoutHere('acme/app', join(plain, 'src', 'deep')), plain);
  assert.equal(checkoutHere('ACME/App', wt), wt);
  assert.equal(checkoutHere('acme/other', plain), null);
  assert.equal(checkoutHere('acme/app', '/', { has: () => false }), null);
});
