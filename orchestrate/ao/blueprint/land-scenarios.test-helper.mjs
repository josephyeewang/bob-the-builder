// land-roadmap.mjs's behaviour, as scenarios over a module. land-roadmap.test.mjs runs them on the real file;
// gate/plants.test.mjs runs them on copies with a planted bug (the lease dropped), each of which must fail one.
// git is real: a bare repository in a temp folder stands in for GitHub's copy. A wrapper around git plays the other
// writer that lands a commit on main between our fetch and our push (the race). gh is the gate's fake.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCmd, gitEnv } from '../review/io.mjs';
import { FakeGitHub, OWNER, fakeIo, tempRoot } from '../gate/fake-world.test-helper.mjs';

export const LAND_REPO = 'acme/app';
const ENV = { GIT_AUTHOR_NAME: 'someone', GIT_AUTHOR_EMAIL: 's@example.invalid', GIT_COMMITTER_NAME: 'someone', GIT_COMMITTER_EMAIL: 's@example.invalid' };
const sh = async (args) => {
  const r = await runCmd('git', args, { env: gitEnv(ENV) });
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A bare remote whose main holds a Blueprint with one row; and a way for "someone else" to land a commit on it. */
export async function bareRemote(root, repo = LAND_REPO) {
  const dir = join(root, 'remotes', ...repo.split('/'));
  mkdirSync(dir, { recursive: true });
  await sh(['init', '-q', '--bare', '-b', 'main', dir]);
  const work = join(root, 'seed');
  await sh(['init', '-q', '-b', 'main', work]);
  mkdirSync(join(work, 'docs', 'blueprint', 'rows'), { recursive: true });
  writeFileSync(join(work, 'docs', 'blueprint', 'blueprint.yaml'), 'product: "Shop"\nmodules:\n  - id: M1\n    name: "Store"\n');
  writeFileSync(join(work, 'app.js'), 'export const x = 1;\n');
  await sh(['-C', work, 'add', '.']);
  await sh(['-C', work, 'commit', '-q', '-m', 'base']);
  await sh(['-C', work, 'push', '-q', dir, 'main:main']);
  let n = 0;
  const other = async () => {
    n += 1;
    await sh(['-C', work, 'pull', '-q', '--ff-only', dir, 'main']);
    writeFileSync(join(work, `other-${n}.txt`), `someone else's change ${n}\n`);
    await sh(['-C', work, 'add', '.']);
    await sh(['-C', work, 'commit', '-q', '-m', `other ${n}`]);
    await sh(['-C', work, 'push', '-q', dir, 'HEAD:main']);
  };
  /** Someone lands one file on main (the seed copy is kept up to date first). */
  const put = async (path, text, message = `put ${path}`) => {
    await sh(['-C', work, 'pull', '-q', '--ff-only', dir, 'main']);
    mkdirSync(join(work, path, '..'), { recursive: true });
    writeFileSync(join(work, path), text);
    await sh(['-C', work, 'add', '.']);
    await sh(['-C', work, 'commit', '-q', '-m', message]);
    await sh(['-C', work, 'push', '-q', dir, 'HEAD:main']);
  };
  const head = () => sh(['-C', dir, 'rev-parse', 'main']);
  const show = (path) => sh(['-C', dir, 'show', `main:${path}`]);
  const log = (fmt = '%H') => sh(['-C', dir, 'log', `--format=${fmt}`, 'main']).then((s) => s.split('\n'));
  return { dir, gitUrl: join(root, 'remotes', '{repo}'), other, put, head, show, log };
}

/** The world: a bare remote, the fake gh, and an io whose git can play "someone else pushed first" `race` times. */
export async function landWorld({ login = OWNER, race = 0, github = false } = {}) {
  const t = tempRoot();
  const remote = await bareRemote(t.root);
  const gh = new FakeGitHub({ login });
  const io = fakeIo({ github: gh });
  const real = io.git;
  const seen = [];
  let races = race;
  const ghUrl = `https://github.com/${LAND_REPO}.git`;
  io.git = async (args, opts = {}) => {
    seen.push({ args, env: opts.env });
    // With `github`, the address is GitHub's: the call is recorded as made, then sent to the local remote with the
    // sign-in settings left out (there is no gh helper to call here).
    let a = args;
    if (github) {
      a = [];
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '-c' && String(args[i + 1]).startsWith('credential.helper')) { i += 1; continue; }
        a.push(args[i] === ghUrl ? remote.dir : args[i]);
      }
    }
    if (a.includes('push') && races > 0) { races -= 1; await remote.other(); }
    return real(a, opts);
  };
  const pushes = () => seen.filter((s) => s.args.includes('push'));
  return { t, remote, gh, io, seen, pushes, gitUrl: github ? 'https://github.com/{repo}.git' : remote.gitUrl };
}

const ROW = 'docs/blueprint/rows/R-M1-x.yaml';
const files = [{ path: ROW, text: 'id: "R-M1-x"\nstatus: "planned"\n' }, { path: 'docs/blueprint/BLUEPRINT.md', text: '# page\n' }];

export const LAND_SCENARIOS = [
  ['lands exactly the files, as the owner, in one commit on main, leased on the head it was built on', async (mod) => {
    const w = await landWorld();
    try {
      const before = await w.remote.head();
      const r = await mod.landRoadmap({ repo: LAND_REPO, base: 'main', files, message: 'Roadmap: add rows for x', io: w.io, gitUrl: w.gitUrl, ownerLogin: OWNER });
      assert.equal(r.ok, true, r.reason);
      assert.equal(r.attempts, 1);
      assert.equal(await w.remote.head(), r.commit);
      assert.equal(r.head, before);
      assert.equal(await w.remote.show(ROW), files[0].text.trim());
      const [subject, author, parent] = (await w.remote.log('%s|%an <%ae>|%P'))[0].split('|');
      assert.equal(subject, 'Roadmap: add rows for x');
      assert.equal(author, `Owner Person <4242+${OWNER}@users.noreply.github.com>`);
      assert.equal(parent, before);
      const changed = await sh(['-C', w.remote.dir, 'diff', '--name-only', before, r.commit]);
      assert.deepEqual(changed.split('\n').sort(), ['docs/blueprint/BLUEPRINT.md', ROW]);
      const push = w.pushes()[0].args;
      assert.ok(push.includes(`--force-with-lease=refs/heads/main:${before}`), `the push names the lease: ${push.join(' ')}`);
      assert.ok(!push.includes('--force') && !push.includes('-f'));
    } finally { w.t.done(); }
  }],
  ['someone lands on main between fetch and push: the lease refuses, it starts again from the new head, and both commits stay', async (mod) => {
    const w = await landWorld({ race: 1 });
    try {
      const r = await mod.landRoadmap({ repo: LAND_REPO, base: 'main', files, message: 'Roadmap: add rows for x', io: w.io, gitUrl: w.gitUrl });
      assert.equal(r.ok, true, r.reason);
      assert.equal(r.attempts, 2);
      assert.equal(await w.remote.show('other-1.txt'), "someone else's change 1", 'the other commit is kept');
      assert.equal(await w.remote.show(ROW), files[0].text.trim());
      const subjects = await w.remote.log('%s');
      assert.deepEqual(subjects.slice(0, 3), ['Roadmap: add rows for x', 'other 1', 'base']);
    } finally { w.t.done(); }
  }],
  ['main keeps moving: after 3 retries it gives up (raced), and nothing of someone else\'s is lost', async (mod) => {
    const w = await landWorld({ race: 10 });
    try {
      const r = await mod.landRoadmap({ repo: LAND_REPO, base: 'main', files, message: 'Roadmap: add rows for x', io: w.io, gitUrl: w.gitUrl });
      assert.equal(r.ok, false);
      assert.equal(r.raced, true);
      assert.match(r.reason, /main kept moving: the push was refused 4 times/);
      assert.equal(w.pushes().length, 4);
      const subjects = await w.remote.log('%s');
      assert.deepEqual(subjects, ['other 4', 'other 3', 'other 2', 'other 1', 'base']);
    } finally { w.t.done(); }
  }],
];

export { sh };
