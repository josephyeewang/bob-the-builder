// The merge gate's behaviour, as scenarios over a gate module. gate.test.mjs runs them on the real gate.mjs;
// plants.test.mjs runs them on copies with a planted bug, each of which must fail at least one.
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeStamp } from '../review/stamp.mjs';
import { FakeGitHub, OWNER, REPO, ALERTS, sha, tempRoot, makeCfg, fakeIo, green } from './fake-world.test-helper.mjs';

const T0 = Date.parse('2026-11-30T12:00:00Z');

function world({ pr = {}, stamp = {}, noStamp = false, cfg: over = {}, login, fetch } = {}) {
  const t = tempRoot();
  const cfg = makeCfg(t.root, over);
  const clock = { t: T0 };
  const github = new FakeGitHub({ login, now: () => new Date(clock.t) });
  const p = github.addPr(REPO, pr);
  if (!noStamp) writeStamp(cfg.stampDir, { repo: REPO, pr: p.number, sha: p.head, time: new Date(T0 - 60_000).toISOString(), reviewerModel: 'opus', role: 'reviewer', ask: [], ...stamp });
  const io = fakeIo({ github, fetch, clock });
  return { t, cfg, github, io, p };
}

const alertsWith = (github, word) => github.issues.filter((i) => i.repo === ALERTS && i.title.includes(word));

export const GATE_SCENARIOS = [
  ['a routine pull request, green, stamped at its head, merges naming that head', async (mod) => {
    const w = world();
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.merges.length, 1);
      const call = w.github.mergeCalls()[0].args;
      assert.equal(call[call.indexOf('--match-head-commit') + 1], w.p.head);
      assert.match(readFileSync(join(w.cfg.stateDir, 'merged.jsonl'), 'utf8'), new RegExp(w.p.head));
      assert.equal(w.github.issues.length, 0);
    } finally { w.t.done(); }
  }],
  ['a stale stamp (the head moved after review) is refused: no merge is tried, and the owner is told', async (mod) => {
    const w = world({ pr: { head: sha('b') }, stamp: { sha: sha('a') } });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
      assert.equal(alertsWith(w.github, 'stamp-mismatch').length, 1);
    } finally { w.t.done(); }
  }],
  ['a failed check means no merge, even with a stamp', async (mod) => {
    const w = world({ pr: { checks: [...green(), { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }] } });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
    } finally { w.t.done(); }
  }],
  ['a check still running means no merge', async (mod) => {
    const w = world({ pr: { checks: [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' }] } });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
    } finally { w.t.done(); }
  }],
  ['a failing status (not ours) means no merge; our own bob/review status is not counted as a check', async (mod) => {
    const w = world({ pr: { checks: [{ __typename: 'StatusContext', context: 'bob/review', state: 'SUCCESS' }, { __typename: 'StatusContext', context: 'ci', state: 'FAILURE' }] } });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
    } finally { w.t.done(); }
  }],
  ['no checks at all is not green, unless the repository allows it', async (mod) => {
    const w = world({ pr: { checks: [{ __typename: 'StatusContext', context: 'bob/review', state: 'SUCCESS' }] } });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
      const cfg2 = { ...w.cfg, repos: [{ ...w.cfg.repos[0], allowNoChecks: true }] };
      await mod.gatePass({ cfg: cfg2, io: w.io });
      assert.equal(w.github.merges.length, 1);
    } finally { w.t.done(); }
  }],
  ['no stamp: it waits, quietly', async (mod) => {
    const w = world({ noStamp: true });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
      assert.equal(w.github.issues.length, 0);
    } finally { w.t.done(); }
  }],
  ['a stamp for another pull request at the same commit does not count', async (mod) => {
    const w = world({ stamp: { pr: 9 } });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
    } finally { w.t.done(); }
  }],
  ['a stamp file others can write does not count', async (mod) => {
    const w = world();
    try {
      chmodSync(join(w.cfg.stampDir, 'acme', 'app', `${w.p.head}.json`), 0o666);
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
    } finally { w.t.done(); }
  }],
  ['an ask-type change (label) waits for /merge and tells the owner; the owner\'s /merge after the stamp merges it', async (mod) => {
    const w = world({ pr: { labels: ['ask:public-page'] } });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
      const wait = alertsWith(w.github, 'merge-wait');
      assert.equal(wait.length, 1);
      assert.equal(wait[0].assignee, OWNER);
      assert.match(wait[0].body, new RegExp(`@${OWNER}`));
      assert.match(wait[0].body, /public pages/);
      // Someone else's /merge does not count; nor does the owner's from before the review.
      w.p.comments.push({ author: { login: 'someone-else' }, body: '/merge', createdAt: new Date(T0).toISOString() });
      w.p.comments.push({ author: { login: OWNER }, body: '/merge', createdAt: new Date(T0 - 120_000).toISOString() });
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
      w.p.comments.push({ author: { login: OWNER }, body: '/merge\n', createdAt: new Date(T0).toISOString() });
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.merges.length, 1);
    } finally { w.t.done(); }
  }],
  ['ask-type by path, by a removed file, by the reviewer, and when the reviewer did not say', async (mod) => {
    for (const [what, opts] of [
      ['path', { pr: { files: [{ status: 'added', filename: 'db/migrations/002_add.sql' }] } }],
      ['removed', { pr: { files: [{ status: 'removed', filename: 'src/old.js' }] } }],
      ['reviewer', { stamp: { ask: ['messages to people'] } }],
      ['unsaid', { stamp: { ask: null } }],
    ]) {
      const w = world(opts);
      try {
        await mod.gatePass({ cfg: w.cfg, io: w.io });
        assert.equal(w.github.mergeCalls().length, 0, what);
        assert.equal(alertsWith(w.github, 'merge-wait').length, 1, what);
      } finally { w.t.done(); }
    }
  }],
  ['a merge GitHub refuses tells the owner', async (mod) => {
    const w = world();
    try {
      w.github.refuseMerge = true;
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(alertsWith(w.github, 'merge-refused').length, 1);
    } finally { w.t.done(); }
  }],
  ['gh signed in as someone else: nothing merges, the owner is told', async (mod) => {
    const w = world({ login: 'robot-login' });
    try {
      await mod.gatePass({ cfg: w.cfg, io: w.io });
      assert.equal(w.github.mergeCalls().length, 0);
      assert.equal(alertsWith(w.github, 'gate-login').length, 1);
    } finally { w.t.done(); }
  }],
  ['the deploy hook is called after a merge, and its address is never printed, even when it fails', async (mod) => {
    const SECRET = 'https://deploy.example.invalid/hook/s3cr3t-hook-value-123';
    for (const status of [201, 500]) {
      const posted = [];
      const w = world({ fetch: async (url, init) => { posted.push({ url, method: init.method }); return { ok: status < 300, status }; } });
      try {
        const file = join(w.t.root, 'hook');
        writeFileSync(file, `${SECRET}\n`, { mode: 0o600 });
        const cfg = { ...w.cfg, repos: [{ ...w.cfg.repos[0], deployHookFile: file }] };
        const said = await mod.gatePass({ cfg, io: w.io });
        assert.deepEqual(posted, [{ url: SECRET, method: 'POST' }]);
        const everything = JSON.stringify([said, w.io.lines, w.github.issues, w.github.calls]);
        assert.ok(!everything.includes('s3cr3t'), 'the hook address leaked');
        assert.equal(alertsWith(w.github, 'deploy-failed').length, status < 300 ? 0 : 1);
      } finally { w.t.done(); }
    }
  }],
];
