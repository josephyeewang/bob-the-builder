// The timer job is printed, never installed: it runs review-pr.mjs --open for the named repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LABEL, claudeDir, parseArgs, plist } from './launchd.mjs';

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
