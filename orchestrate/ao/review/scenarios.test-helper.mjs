// The stamp reviewer's behaviour, as scenarios over a review module. review.test.mjs runs them on the real review.mjs;
// ../gate/plants.test.mjs runs them on copies with a planted bug.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listStamps } from './stamp.mjs';
import { FakeGitHub, REPO, ALERTS, tempRoot, makeCfg, fakeIo, fakeClaude, verdictAnswer, localRemote } from '../gate/fake-world.test-helper.mjs';

async function world(answer, { pr = {}, cfg: over = {} } = {}) {
  const t = tempRoot();
  const remote = await localRemote(t.root);
  const cfg = makeCfg(t.root, { gitUrl: remote.gitUrl, ...over });
  const github = new FakeGitHub();
  const p = github.addPr(REPO, { head: remote.head, ...pr });
  const reviewer = fakeClaude(typeof answer === 'function' ? answer : () => answer);
  const io = fakeIo({ github, claude: reviewer.claude });
  return { t, cfg, github, io, p, remote, reviewer };
}

const stampsOf = (w) => listStamps(w.cfg.stampDir, REPO).stamps;
const MATERIAL = { level: 'material', says: 'total subtracts instead of adding', file: 'app.js', line: 1, quote: 'a - b', on: 'correct' };

export const REVIEW_SCENARIOS = [
  ['0 Material: the stamp names this repository, pull request and exact head; GitHub gets a green bob/review status', async (mod) => {
    let saw;
    const w = await world((prompt, { cwd, args }) => {
      // The reviewer runs in a fresh copy at exactly the head, read-only, with the diff beside it.
      saw = { branchFile: readFileSync(join(cwd, 'only-on-branch.txt'), 'utf8'), args, prompt, cwd };
      return verdictAnswer({ head: w.remote.head });
    });
    try {
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(saw.branchFile, 'branch file\n');
      assert.ok(saw.args.includes('--restricted'));
      assert.equal(saw.args[saw.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
      assert.ok(!saw.args.join(' ').includes('Bash'));
      assert.match(saw.prompt, new RegExp(w.remote.head));
      const diff = /The whole diff is in (\S+) /.exec(saw.prompt)[1];
      assert.ok(saw.args.includes(join(diff, '..')), 'the diff folder is added for the reviewer to read');
      const s = stampsOf(w);
      assert.equal(s.length, 1);
      assert.deepEqual([s[0].repo, s[0].pr, s[0].sha, s[0].reviewerModel], [REPO, 1, w.remote.head, 'opus']);
      assert.ok(!Number.isNaN(Date.parse(s[0].time)));
      assert.deepEqual(s[0].ask, []);
      assert.deepEqual(w.github.statuses.map((x) => [x.sha, x.state, x.context]), [[w.remote.head, 'success', 'bob/review']]);
      assert.equal(w.p.comments.length, 0);
      assert.ok(!existsSync(saw.cwd), 'the temp copy is removed');
    } finally { w.t.done(); }
  }],
  ['Material: no stamp; the findings go on the pull request for the worker, the status is red, the owner is alerted', async (mod) => {
    const w = await world(() => verdictAnswer({ head: w.remote.head, pass: false, notes: [MATERIAL] }));
    try {
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(stampsOf(w).length, 0);
      assert.equal(w.p.comments.length, 1);
      assert.match(w.p.comments[0].body, /1 Material finding/);
      assert.match(w.p.comments[0].body, /total subtracts instead of adding/);
      assert.deepEqual(w.github.statuses.map((x) => x.state), ['failure']);
      assert.equal(w.github.issues.filter((i) => i.repo === ALERTS && i.title.includes('material')).length, 1);
      // The same head is not reviewed again on the next pass.
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(w.reviewer.seen.length, 1);
    } finally { w.t.done(); }
  }],
  ['a verdict that says pass but lists a Material finding writes no stamp', async (mod) => {
    const w = await world(() => verdictAnswer({ head: w.remote.head, pass: true, notes: [MATERIAL] }));
    try {
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(stampsOf(w).length, 0);
    } finally { w.t.done(); }
  }],
  ['a verdict for another commit, or no verdict at all, writes no stamp', async (mod) => {
    for (const answer of [verdictAnswer({ head: 'f'.repeat(40) }), 'Looks good to me!']) {
      const w = await world(answer);
      try {
        await mod.reviewPass({ cfg: w.cfg, io: w.io });
        assert.equal(stampsOf(w).length, 0);
        assert.equal(w.github.statuses.length, 0);
      } finally { w.t.done(); }
    }
  }],
  ['checks not green: no review', async (mod) => {
    const w = await world(() => verdictAnswer({ head: w.remote.head }), { pr: { checks: [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS' }] } });
    try {
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(w.reviewer.seen.length, 0);
      assert.equal(stampsOf(w).length, 0);
    } finally { w.t.done(); }
  }],
  ['an already stamped head is not reviewed again', async (mod) => {
    const w = await world(() => verdictAnswer({ head: w.remote.head }));
    try {
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(w.reviewer.seen.length, 1);
    } finally { w.t.done(); }
  }],
  ['a review that keeps failing is tried maxAttempts times, then the owner is told', async (mod) => {
    const w = await world({ code: 1, stdout: '', stderr: 'rate limited' });
    try {
      for (let i = 0; i < 5; i += 1) await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(w.reviewer.seen.length, 3);
      assert.equal(w.github.issues.filter((i) => i.title.includes('review-stuck')).length, 1);
      assert.equal(stampsOf(w).length, 0);
    } finally { w.t.done(); }
  }],
  ['no ask line: the stamp says ask null, so the gate treats it as ask-type', async (mod) => {
    const w = await world(() => verdictAnswer({ head: w.remote.head, ask: null }));
    try {
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      assert.equal(stampsOf(w)[0].ask, null);
    } finally { w.t.done(); }
  }],
  ['a Tier-1 label runs the auditor, whose Material count decides', async (mod) => {
    const audit = (material) => `${JSON.stringify({ entity: 'verdict', card: 'pr-1', expectRev: 0, fields: { head: null, pass: material === 0, material, notes: material ? [{ ...MATERIAL, on: undefined }] : [] } })}`;
    const w = await world((prompt) => {
      assert.match(prompt, /Tier 1/);
      return audit(0).replace('"head":null', `"head":"${w.remote.head}"`).replace(/,"on":null/, '');
    }, { pr: { labels: ['tier-1'] } });
    try {
      await mod.reviewPass({ cfg: w.cfg, io: w.io });
      const s = stampsOf(w);
      assert.equal(s.length, 1);
      assert.equal(s[0].role, 'auditor');
    } finally { w.t.done(); }
  }],
];

