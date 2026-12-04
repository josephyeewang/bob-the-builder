// The gh reads the native review and merge make beyond the AO fake (ao/gate/fake-world.test-helper.mjs): a pull
// request's description, a commit's statuses with who posted them (newest first), a commit's git tree, the
// repository's default branch, its workflow files (at a commit, or on a branch) and a commit's check suites. Statuses
// live in the fake's own `statuses` list, so the ones postStatus posts (as the fake's login) and the ones a test plants
// (`plant`, any login; a success says a reviewer's pass on main from MERGE_BASE unless told otherwise) share one
// timeline. Comparisons: a branch with a commit answers the merge base (`mergeBases`, by branch; MERGE_BASE by default);
// two commits answer 'ahead' when `ahead` lists "from...to", else 'diverged'. A commit's message is `messages[sha]`
// ('change' by default). `pr list --head <branch>` lists every pull request of the fake, in any state, from that branch
// (its `headOwner`, '' by default, is the head repository's owner), and, as the real gh does (checked on gh 2.103 with a
// 161-comment pull request: `pr list --json comments` gave 100, `pr view` and the paginated issue comments 161), at most
// the first 100 comments of each; `api --paginate repos/<repo>/issues/<n>/comments` gives them all, one JSON line each as
// its --jq writes them. A workflow file's text is `workflowText[name]` ('' by default), at any ref. Actions is on for the
// repository unless `actionsEnabled` is false; GitHub lists each workflow file as active unless `workflowStates[name]`
// says otherwise; `actionsUnread` makes both reads fail. On a branch, a workflow file's text is `baseWorkflowText[name]`
// if given. The repository is public unless `private`; a private one's fork pull request setting is `forkRuns` (unread
// when not given). The workflow runs GitHub lists on a commit are `runs` ([{ path, event, status, conclusion, head_branch,
// head_repo }], none by default; head_branch is 'feature' and head_repo the repository asked about unless given; one
// with a head_sha is listed on that commit only); `runsUnread` makes that read fail. A commit in `missingCommits` is one
// GitHub can't find: reading it, or its workflow files, answers 404.
import { passedDescription } from './pr.mjs';

export const MERGE_BASE = `${'c'.repeat(12)}${'0'.repeat(28)}`;

/**
 * → { gh, plant(repo, sha, state, { by, description }), set } ; `set` holds body, defaultBranch, workflows (file names
 * at any commit), baseWorkflows (on any branch), workflowText ({ name: text }), suites, trees ({ sha: tree }; by default each commit its own tree),
 * mergeBases ({ branch: sha }), ahead (["from...to"]) and messages ({ sha: commit message }).
 */
export function nativeGh(github, settings = {}) {
  const set = { body: '', defaultBranch: 'main', workflows: [], baseWorkflows: [], suites: 0, workflowText: {}, actionsEnabled: true, workflowStates: {}, actionsUnread: false, baseWorkflowText: {}, private: false, forkRuns: undefined, runs: [], runsUnread: false, missingCommits: [], trees: {}, mergeBases: {}, ahead: [], messages: {}, ...settings };
  const ok = (v) => ({ code: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
  const plant = (repo, sha, state, { by = github.login, description = state === 'success' ? passedDescription('reviewer', { base: 'main', mergeBase: MERGE_BASE }) : '' } = {}) => {
    github.statuses.push({ repo, sha, state, context: 'bob/review', description, by });
  };
  const gh = async (args, o) => {
    const [a, b] = args;
    if (a === 'pr' && b === 'view' && args.at(-1) === 'body') return ok({ body: set.body });
    if (a === 'pr' && b === 'list' && args.includes('--head')) {
      const [repo, branch] = [args[args.indexOf('--repo') + 1], args[args.indexOf('--head') + 1]];
      return ok([...github.prs.values()].filter((p) => p.repo === repo && p.branch === branch)
        .map((p) => ({ number: p.number, headRefName: p.branch, headRepositoryOwner: { login: p.headOwner ?? '' }, comments: p.comments.slice(0, 100) })));
    }
    if (a === 'api' && (/\/actions\/permissions$/.test(b) || /\/actions\/workflows\?per_page=100$/.test(args[2] ?? ''))) {
      if (set.actionsUnread) return { code: 1, stdout: '', stderr: 'gh: Resource not accessible (HTTP 403)' };
      if (/\/actions\/permissions$/.test(b)) return ok({ enabled: set.actionsEnabled });
      const names = [...new Set([...set.workflows, ...set.baseWorkflows])];
      // GitHub's name for a workflow: its top-level name:, else its path.
      const nameOf = (n) => /^name:\s*(.+)$/m.exec(set.workflowText[n] ?? '')?.[1].trim() ?? `.github/workflows/${n}`;
      return ok(names.map((n) => `${JSON.stringify({ path: `.github/workflows/${n}`, state: set.workflowStates[n] ?? 'active', name: nameOf(n) })}\n`).join(''));
    }
    if (a === 'api' && b === '--paginate' && /\/actions\/runs\?head_sha=/.test(args[2] ?? '')) {
      if (set.runsUnread) return { code: 1, stdout: '', stderr: 'gh: Server Error (HTTP 502)' };
      const [, repo, head] = /^repos\/([^/]+\/[^/]+)\/actions\/runs\?head_sha=([0-9a-f]{40})/.exec(args[2]);
      return ok(set.runs.filter((r) => !r.head_sha || r.head_sha === head).map((r) => `${JSON.stringify({ path: r.path, event: r.event, status: r.status ?? 'completed', conclusion: r.conclusion ?? 'success', head_branch: r.head_branch ?? 'feature', head_repo: r.head_repo ?? repo })}\n`).join(''));
    }
    if (a === 'api' && b === '--paginate') {
      const m = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments\?per_page=100$/.exec(args[2]);
      const p = m && github.pr(m[1], Number(m[2]));
      if (m) {
        set.commentReads = (set.commentReads ?? 0) + 1;
        return p ? ok(p.comments.map((c) => `${JSON.stringify({ author: c.author?.login ?? '', body: c.body })}\n`).join('')) : { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
      }
    }
    if (a === 'api' && args.length === 2) {
      let m = /^repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]{40})\/statuses\?per_page=100$/.exec(b);
      if (m) {
        const mine = github.statuses.filter((s) => s.repo === m[1] && s.sha === m[2]);
        return ok(mine.reverse().map((s) => ({ context: s.context, state: s.state, description: s.description ?? '', creator: { login: s.by ?? github.login } })));
      }
      if (/^repos\/[^/]+\/[^/]+$/.test(b)) return ok({ default_branch: set.defaultBranch, private: set.private });
      if (/\/actions\/permissions\/fork-pr-workflows-private-repos$/.test(b)) {
        return set.forkRuns === undefined ? { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' } : ok({ run_workflows_from_fork_pull_requests: set.forkRuns });
      }
      // A commit GitHub can't find: every read at it is a 404, as the real API answers.
      if (set.missingCommits.some((c) => b.includes(c))) return { code: 1, stdout: '', stderr: `gh: No commit found for the ref (HTTP 404)` };
      m = /\/contents\/\.github\/workflows\/([^/?]+)\?ref=(.+)$/.exec(b);
      if (m) {
        const name = decodeURIComponent(m[1]);
        const text = /^[0-9a-f]{40}$/.test(m[2]) ? set.workflowText[name] : (set.baseWorkflowText[name] ?? set.workflowText[name]);
        return ok({ name, encoding: 'base64', content: Buffer.from(text ?? '').toString('base64') });
      }
      m = /\/contents\/\.github\/workflows\?ref=(.+)$/.exec(b);
      if (m) {
        const names = /^[0-9a-f]{40}$/.test(m[1]) ? set.workflows : set.baseWorkflows;
        return names.length ? ok(names.map((name) => ({ name, type: 'file' }))) : { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
      }
      m = /^repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})$/.exec(b);
      if (m) return ok({ sha: m[1], commit: { tree: { sha: set.trees[m[1]] ?? [...m[1]].reverse().join('') }, message: set.messages[m[1]] ?? 'change' } });
      m = /^repos\/[^/]+\/[^/]+\/compare\/(.+)\.\.\.([^.]+)$/.exec(b);
      if (m) {
        const [from, to] = [decodeURIComponent(m[1]), decodeURIComponent(m[2])];
        if (/^[0-9a-f]{12,40}$/.test(from)) return ok({ status: set.ahead.includes(`${from}...${to}`) ? 'ahead' : 'diverged' });
        return ok({ status: 'ahead', merge_base_commit: { sha: set.mergeBases[from] ?? MERGE_BASE } });
      }
      m = /\/commits\/[0-9a-f]{40}\/check-suites$/.exec(b);
      if (m) return ok({ total_count: set.suites, check_suites: [] });
    }
    return github.gh(args, o);
  };
  return { gh, plant, set };
}
