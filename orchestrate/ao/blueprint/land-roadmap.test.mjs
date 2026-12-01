// land-roadmap: roadmap files go straight to main as the owner, leased on the head they were built on (L1375).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as land from './land-roadmap.mjs';
import { LAND_REPO, LAND_SCENARIOS, landWorld, sh } from './land-scenarios.test-helper.mjs';
import { decide } from '../main-guard/main-guard.mjs';
import { OWNER } from '../gate/fake-world.test-helper.mjs';

const ROW = 'docs/blueprint/rows/R-M1-x.yaml';
const files = [{ path: ROW, text: 'id: "R-M1-x"\n' }];

for (const [name, run] of LAND_SCENARIOS) test(name, () => run(land));

test('landing the same files again changes nothing: no commit, no push', async () => {
  const w = await landWorld();
  try {
    const a = await land.landRoadmap({ repo: LAND_REPO, files, message: 'Roadmap: add rows for x', io: w.io, gitUrl: w.gitUrl });
    assert.equal(a.ok, true, a.reason);
    const b = await land.landRoadmap({ repo: LAND_REPO, files, message: 'Roadmap: add rows for x', io: w.io, gitUrl: w.gitUrl });
    assert.equal(b.ok, true, b.reason);
    assert.equal(b.already, true);
    assert.equal(await w.remote.head(), a.commit);
    assert.equal(w.pushes().length, 1);
  } finally { w.t.done(); }
});

test('the change is worked out afresh against each head it is pushed onto', async () => {
  const w = await landWorld({ race: 1 });
  try {
    const heads = [];
    const r = await land.landRoadmap({
      repo: LAND_REPO, message: 'Roadmap: count', io: w.io, gitUrl: w.gitUrl,
      files: async (dir, { head }) => { heads.push(head); return { ok: true, paths: [] }; },
    });
    assert.equal(r.already, true, 'nothing to land means no commit and no push');
    assert.equal(heads.length, 1);
    const seen = [];
    const r2 = await land.landRoadmap({
      repo: LAND_REPO, message: 'Roadmap: count', io: w.io, gitUrl: w.gitUrl,
      files: async (dir, { head }) => {
        seen.push({ head, other: existsSync(join(dir, 'other-1.txt')) });
        const { writeFileSync, mkdirSync } = await import('node:fs');
        mkdirSync(join(dir, 'docs', 'blueprint', 'rows'), { recursive: true });
        writeFileSync(join(dir, ROW), `seen ${seen.length}\n`);
        return { ok: true, paths: [ROW] };
      },
    });
    assert.equal(r2.ok, true, r2.reason);
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0].head, seen[1].head);
    assert.deepEqual(seen.map((s) => s.other), [false, true], 'the second try is built on the commit that won the race');
  } finally { w.t.done(); }
});

test('only roadmap files: anything outside docs/blueprint/ is refused and nothing is pushed', async () => {
  const w = await landWorld();
  try {
    for (const path of ['app.js', '../x', 'docs/blueprint/../../app.js', '/etc/x', 'docs/blueprint/']) {
      const r = await land.landRoadmap({ repo: LAND_REPO, files: [{ path, text: 'x' }], message: 'm', io: w.io, gitUrl: w.gitUrl });
      assert.equal(r.ok, false, path);
      assert.match(r.reason, /is not a roadmap file/);
    }
    const f = await land.landRoadmap({ repo: LAND_REPO, files: async () => ({ ok: true, paths: ['app.js'] }), message: 'm', io: w.io, gitUrl: w.gitUrl });
    assert.match(f.reason, /is not a roadmap file/);
    assert.equal(w.pushes().length, 0);
    assert.equal((await land.landRoadmap({ repo: 'nope', files, message: 'm', io: w.io })).ok, false);
    assert.equal((await land.landRoadmap({ repo: LAND_REPO, base: '../main', files, message: 'm', io: w.io })).ok, false);
    assert.equal((await land.landRoadmap({ repo: LAND_REPO, files, message: ' ', io: w.io })).ok, false);
  } finally { w.t.done(); }
});

test('main-guard lets the push stand: it signs in through the owner\'s gh, with any token in the environment blanked', async () => {
  const w = await landWorld({ github: true });
  try {
    const before = await w.remote.head();
    const r = await land.landRoadmap({ repo: LAND_REPO, files, message: 'Roadmap: add rows for x', io: w.io, gitUrl: w.gitUrl, ghPath: '/opt/homebrew/bin/gh', ownerLogin: OWNER });
    assert.equal(r.ok, true, r.reason);
    for (const s of w.seen.filter((x) => x.args.includes('push') || x.args.includes('fetch'))) {
      const i = s.args.indexOf("credential.helper=!'/opt/homebrew/bin/gh' auth git-credential");
      assert.ok(i > 0 && s.args[i - 1] === '-c', `signs in through the owner's gh: ${s.args.join(' ')}`);
      assert.equal(s.args[s.args.indexOf('credential.helper=') - 1], '-c', 'any other helper is cleared first');
      assert.ok(s.args.includes(`https://github.com/${LAND_REPO}.git`));
      for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'AO_GITHUB_TOKEN']) assert.equal(s.env?.[k], '', `${k} is blanked so a robot token can't push`);
    }
    // The pusher GitHub records is the login gh is signed in as: the owner, an allowed merger.
    const who = await land.ownerIdentity(w.io);
    assert.equal(who.login, OWNER);
    const d = decide({ ref: 'refs/heads/main', actor: who.login, before, after: r.commit, allowed: OWNER });
    assert.equal(d.action, 'allow', d.reason);
    assert.equal(decide({ ref: 'refs/heads/main', actor: 'robot-login', before, after: r.commit, allowed: OWNER }).action, 'restore');
  } finally { w.t.done(); }
});

test('gh signed in as anyone but the owner: nothing is pushed, because main-guard would put it back', async () => {
  const w = await landWorld({ login: 'robot-login' });
  try {
    const before = await w.remote.head();
    const r = await land.landRoadmap({ repo: LAND_REPO, files, message: 'm', io: w.io, gitUrl: w.gitUrl, ownerLogin: OWNER });
    assert.equal(r.ok, false);
    assert.match(r.reason, /gh is signed in as robot-login, not owner-login; main-guard would put a push by robot-login back/);
    assert.equal(w.seen.length, 0, 'not even a fetch');
    assert.equal(await w.remote.head(), before);
  } finally { w.t.done(); }
});

test('a push refused for another reason is not retried', async () => {
  const w = await landWorld();
  try {
    const real = w.io.git;
    w.io.git = async (args, o) => (args.includes('push') ? { code: 128, stdout: '', stderr: 'remote: Permission to acme/app.git denied to someone.\nfatal: unable to access' } : real(args, o));
    const r = await land.landRoadmap({ repo: LAND_REPO, files, message: 'm', io: w.io, gitUrl: w.gitUrl });
    assert.equal(r.ok, false);
    assert.equal(r.raced, undefined);
    assert.match(r.reason, /the push to main was refused: .*Permission to acme\/app.git denied/);
    assert.equal(await sh(['-C', w.remote.dir, 'rev-list', '--count', 'main']), '1');
  } finally { w.t.done(); }
});
