import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alert, alertsToken } from './alert.mjs';
import { withLock } from './lock.mjs';
import { FakeGitHub, OWNER, ALERTS, ALERTS_TOKEN, tempRoot, makeCfg, fakeIo } from './fake-world.test-helper.mjs';

function setup(over) {
  const t = tempRoot();
  const cfg = makeCfg(t.root, over);
  const github = new FakeGitHub();
  const io = fakeIo({ github });
  return { t, cfg, github, io };
}

test('the first alert for a key opens an issue assigned to the owner, naming them', async () => {
  const w = setup();
  try {
    assert.deepEqual(await alert('something needs you', 'k1', w), { sent: true });
    assert.equal(w.github.issues.length, 1);
    const i = w.github.issues[0];
    assert.equal(i.repo, ALERTS);
    assert.equal(i.assignee, OWNER);
    assert.match(i.body, new RegExp(`^@${OWNER} something needs you`));
  } finally { w.t.done(); }
});

test('L1374: without the second login\'s token nothing is sent, and the jobs refuse to start', async () => {
  const w = setup();
  try {
    const cfg = { ...w.cfg, alerts: { repo: ALERTS, tokenFile: null } };
    const r = await alert('x', 'k1', { cfg, io: w.io });
    assert.equal(r.sent, false);
    assert.match(r.error, /second GitHub login/);
    assert.equal(w.github.calls.length, 0);
    assert.throws(() => alertsToken(cfg), /second GitHub login/);
    assert.throws(() => alertsToken({ ...cfg, alerts: { repo: ALERTS, tokenFile: join(w.t.root, 'missing') } }), /ENOENT/);
    assert.equal(alertsToken(w.cfg), ALERTS_TOKEN);
  } finally { w.t.done(); }
});

test('once a day per key: the same key the same day is not sent; another key is; the next day comments on the open issue', async () => {
  const w = setup();
  try {
    await alert('one', 'k1', w);
    const before = w.github.calls.length;
    assert.deepEqual(await alert('one again', 'k1', w), { sent: false, deduped: true });
    assert.equal(w.github.calls.length, before, 'a deduped alert makes no GitHub call');
    assert.equal((await alert('two', 'k2', w)).sent, true);
    assert.equal(w.github.issues.length, 2);
    w.io.clock.t += 24 * 3600_000;
    assert.equal((await alert('one, next day', 'k1', w)).sent, true);
    assert.equal(w.github.issues.length, 2, 'no new issue for the same key');
    assert.equal(w.github.issues[0].comments.length, 1);
    assert.match(w.github.issues[0].comments[0].body, /one, next day/);
  } finally { w.t.done(); }
});

test('an alert GitHub refused is not marked sent, so the next pass tries again', async () => {
  const w = setup();
  try {
    w.github.failIssues = true;
    assert.equal((await alert('x', 'k1', w)).sent, false);
    w.github.failIssues = false;
    assert.equal((await alert('x', 'k1', w)).sent, true);
  } finally { w.t.done(); }
});

test('with a token file, the token reaches gh in its environment and never on its command line', async () => {
  const t = tempRoot();
  try {
    const file = join(t.root, 'alerts-token');
    const TOKEN = 'github_pat_FAKEFAKEFAKE0123456789';
    writeFileSync(file, `${TOKEN}\n`, { mode: 0o600 });
    const cfg = makeCfg(t.root, { alerts: { repo: ALERTS, tokenFile: file } });
    const github = new FakeGitHub();
    const io = fakeIo({ github });
    assert.equal((await alert('x', 'k1', { cfg, io })).sent, true);
    assert.ok(github.calls.every((c) => c.env?.GH_TOKEN === TOKEN));
    assert.ok(github.calls.every((c) => !c.args.join(' ').includes(TOKEN)));
  } finally { t.done(); }
});

test('a token file others can read is refused, and nothing is sent', async () => {
  const t = tempRoot();
  try {
    const file = join(t.root, 'alerts-token');
    writeFileSync(file, 'github_pat_FAKEFAKEFAKE0123456789\n', { mode: 0o644 });
    const cfg = makeCfg(t.root, { alerts: { repo: ALERTS, tokenFile: file } });
    const github = new FakeGitHub();
    const r = await alert('x', 'k1', { cfg, io: fakeIo({ github }) });
    assert.equal(r.sent, false);
    assert.match(r.error, /chmod 600/);
    assert.equal(github.calls.length, 0);
  } finally { t.done(); }
});

test('withLock: a second pass while one runs is skipped; a stale lock is taken over', async () => {
  const t = tempRoot();
  try {
    const inner = await withLock(t.root, 'gate', 60_000, async () => withLock(t.root, 'gate', 60_000, async () => 'inner ran'));
    assert.equal(inner.ran, true);
    assert.equal(inner.result.ran, false);
    const later = Date.now() + 120_000;
    await withLock(t.root, 'gate', 60_000, async () => {
      const r = await withLock(t.root, 'gate', 60_000, async () => 'took over', later);
      assert.equal(r.ran, true);
    });
  } finally { t.done(); }
});
