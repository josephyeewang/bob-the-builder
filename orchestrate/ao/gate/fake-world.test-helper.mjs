// A fake GitHub, a fake reviewer and a config in a temp folder, for the reviewer's and the gate's tests.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';
import { parseConfig } from '../review/config.mjs';
import { runCmd, gitEnv } from '../review/io.mjs';

export const OWNER = 'owner-login';
export const REPO = 'acme/app';
export const ALERTS = 'acme/alerts';
export const ALERTS_TOKEN = 'github_pat_FAKEROBOTFAKEROBOT000000';
export const sha = (c) => c.repeat(40).slice(0, 40);

export function tempRoot() {
  const root = tempDir('orch-ao-layer-');
  return { root, done: () => rmSync(root, { recursive: true, force: true }) };
}

export function makeCfg(root, over = {}) {
  const stampDir = join(root, 'stamps');
  const stateDir = join(root, 'state');
  mkdirSync(stampDir, { mode: 0o700, recursive: true });
  mkdirSync(stateDir, { mode: 0o700, recursive: true });
  const tokenFile = join(root, 'robot-alerts-token');
  writeFileSync(tokenFile, `${ALERTS_TOKEN}\n`, { mode: 0o600 });
  return parseConfig({ ownerLogin: OWNER, repos: [{ repo: REPO }], stampDir, stateDir, alerts: { repo: ALERTS, tokenFile }, frontDoor: { stateDir: join(root, 'front-door') }, findingsFile: join(root, 'findings.jsonl'), ...over });
}

export const green = () => [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];

/** A fake GitHub behind a fake `gh`. Every call is kept in `calls`. */
export class FakeGitHub {
  constructor({ login = OWNER, now } = {}) {
    this.login = login;
    this.prs = new Map();
    this.calls = [];
    this.statuses = [];
    this.issues = [];
    this.merges = [];
    this.refuseMerge = false;
    this.failIssues = false;
    this.now = now ?? (() => new Date());
  }

  addPr(repo, pr) {
    const full = { number: 1, state: 'OPEN', head: sha('a'), branch: 'feature', base: 'main', draft: false, title: 'A change', labels: [], checks: green(), mergeable: 'MERGEABLE', comments: [], files: [{ status: 'modified', filename: 'src/app.js' }], ...pr };
    this.prs.set(`${repo}#${full.number}`, { repo, ...full });
    return full;
  }

  pr(repo, n) { return this.prs.get(`${repo}#${n}`); }

  gh = async (args, { input, env } = {}) => {
    this.calls.push({ args, input, env });
    const ok = (stdout) => ({ code: 0, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr: '' });
    const bad = (stderr) => ({ code: 1, stdout: '', stderr });
    const opt = (k) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : undefined);
    const [a, b] = args;
    if (a === 'api' && b === 'user') return args.includes('--jq') ? ok(`${this.login}\n`) : ok({ login: this.login, id: 4242, name: 'Owner Person' });
    if (a === 'pr' && b === 'list') {
      // Newest first, as gh lists them; --state open unless it says otherwise.
      return ok([...this.prs.values()].filter((p) => p.repo === opt('--repo') && p.state === String(opt('--state') ?? 'open').toUpperCase() && (opt('--base') === undefined || p.base === opt('--base'))).sort((x, y) => y.number - x.number).map((p) => ({ number: p.number, headRefOid: p.head, headRefName: p.branch, baseRefName: p.base, isDraft: p.draft, title: p.title, labels: p.labels.map((name) => ({ name })), statusCheckRollup: p.checks })));
    }
    if (a === 'pr' && b === 'view') {
      const p = this.pr(opt('--repo'), Number(args[2]));
      if (!p) return bad('no such pull request');
      return ok({ number: p.number, state: p.state, mergeCommit: p.mergeCommit ? { oid: p.mergeCommit } : null, headRefOid: p.head, headRefName: p.branch, headRepositoryOwner: { login: p.headOwner ?? '' }, headRepository: { name: p.headRepoName ?? p.repo.split('/')[1] }, baseRefName: p.base, isDraft: p.draft, title: p.title, labels: p.labels.map((name) => ({ name })), statusCheckRollup: p.checks, mergeable: p.mergeable, comments: p.comments });
    }
    if (a === 'api' && args.includes('--paginate')) {
      const m = /^repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/files/.exec(args[2]);
      const p = m && this.pr(m[1], Number(m[2]));
      if (!p) return bad('not found');
      return ok(p.files.map((f) => JSON.stringify({ status: f.status, filename: f.filename })).join('\n'));
    }
    if (a === 'api' && b === '-X') {
      const m = /^repos\/([^/]+\/[^/]+)\/statuses\/([0-9a-f]{40})$/.exec(args[3]);
      if (!m) return bad('unknown api');
      const f = Object.fromEntries(args.filter((_, i) => args[i - 1] === '-f').map((x) => x.split(/=(.*)/s).slice(0, 2)));
      this.statuses.push({ repo: m[1], sha: m[2], ...f });
      return ok('{}');
    }
    if (a === 'pr' && b === 'comment') {
      const p = this.pr(opt('--repo'), Number(args[2]));
      p.comments.push({ author: { login: this.login }, body: input, createdAt: this.now().toISOString() });
      return ok('');
    }
    if (a === 'pr' && b === 'merge') {
      const p = this.pr(opt('--repo'), Number(args[2]));
      const want = opt('--match-head-commit');
      if (this.refuseMerge) return bad('GraphQL: Pull request is not mergeable');
      if (want !== undefined && want !== p.head) return bad('GraphQL: Head branch was modified. Review and try the merge again.');
      p.state = 'MERGED';
      p.mergeCommit = this.mergeCommitFor?.(p) ?? null;
      this.merges.push({ repo: p.repo, number: p.number, sha: p.head, args });
      return ok('');
    }
    if (a === 'issue' && b === 'list') return ok(this.issues.filter((i) => i.repo === opt('--repo') && i.open).map((i) => ({ number: i.number, title: i.title })));
    if (a === 'issue' && b === 'create') {
      if (this.failIssues) return bad('HTTP 502');
      const i = { repo: opt('--repo'), number: this.issues.length + 1, title: opt('--title'), body: input, assignee: opt('--assignee') ?? null, open: true, comments: [], env };
      this.issues.push(i);
      return ok('');
    }
    if (a === 'issue' && b === 'comment') {
      if (this.failIssues) return bad('HTTP 502');
      const i = this.issues.find((x) => x.repo === opt('--repo') && x.number === Number(args[2]));
      i.comments.push({ body: input, env });
      return ok('');
    }
    return bad(`fake gh does not know: ${args.join(' ')}`);
  };

  mergeCalls() { return this.calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'merge'); }
}

/** A fake reviewer: `answer(prompt, { cwd, args })` → the text of its answer (or a whole { code, stdout }). */
export function fakeClaude(answer) {
  const seen = [];
  const claude = async (args, { cwd, input }) => {
    seen.push({ args, cwd, input });
    const a = await answer(input, { cwd, args });
    if (a && typeof a === 'object') return a;
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: a, modelUsage: { 'fake-model': {} } }), stderr: '' };
  };
  return { claude, seen };
}

export function fakeIo({ github, claude, fetch, clock }) {
  const lines = [];
  const kicks = [];
  const time = clock ?? { t: Date.parse('2026-11-30T12:00:00Z') };
  return {
    gh: github.gh,
    git: (args, { env, input } = {}) => runCmd('git', args, { input, env: gitEnv(env) }),
    claude: claude ?? (async () => ({ code: 1, stdout: '', stderr: 'no reviewer in this test' })),
    fetch: fetch ?? (async () => { throw new Error('no fetch in this test'); }),
    now: () => new Date(time.t),
    tmpdir: () => tempDir('orch-ao-review-'),
    launchctl: async (args) => { kicks.push(args); return { code: 0, stdout: '', stderr: '' }; },
    log: (l) => lines.push(l),
    lines,
    kicks,
    clock: time,
  };
}

/** A verdict answer as the reviewer would give it. */
export function verdictAnswer({ pr = 1, head, pass = true, notes = [], ask = [] }) {
  const checklist = { correct: 'clean', well_built: 'clean', works_for_user: 'clean', holds_up: 'clean' };
  if (notes.some((n) => n.level === 'material')) checklist.correct = 'material';
  const v = { entity: 'verdict', card: `pr-${pr}`, expectRev: 0, fields: { head, pass, checklist, notes } };
  return `I read the diff and the files around it.\n${JSON.stringify(v)}\n${ask === null ? '' : JSON.stringify({ entity: 'ask', classes: ask })}`;
}

/** A real local repository standing in for GitHub's copy: main, and a branch whose head is refs/pull/<n>/head. */
export async function localRemote(root, repo = REPO, n = 1) {
  const dir = join(root, 'remotes', ...repo.split('/'));
  mkdirSync(dir, { recursive: true });
  const env = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const git = async (...a) => {
    const r = await runCmd('git', ['-C', dir, ...a], { env: gitEnv(env) });
    if (r.code !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  await git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'app.js'), 'export const total = (a, b) => a + b;\n');
  await git('add', '.');
  await git('commit', '-q', '-m', 'base');
  await git('checkout', '-q', '-b', 'feature');
  writeFileSync(join(dir, 'app.js'), 'export const total = (a, b) => a - b;\n');
  writeFileSync(join(dir, 'only-on-branch.txt'), 'branch file\n');
  await git('add', '.');
  await git('commit', '-q', '-m', 'change');
  const head = await git('rev-parse', 'HEAD');
  await git('update-ref', `refs/pull/${n}/head`, head);
  await git('checkout', '-q', 'main');
  /** Another pull request #m on its own branch from main, with its own head commit. → that head. */
  const addPr = async (m) => {
    await git('checkout', '-q', '-b', `feature-${m}`, 'main');
    writeFileSync(join(dir, `pr-${m}.txt`), `pull request ${m}\n`);
    await git('add', '.');
    await git('commit', '-q', '-m', `change ${m}`);
    const h = await git('rev-parse', 'HEAD');
    await git('update-ref', `refs/pull/${m}/head`, h);
    await git('checkout', '-q', 'main');
    return h;
  };
  return { dir, head, gitUrl: join(root, 'remotes', '{repo}'), addPr };
}
