// The gh reads the native review and merge make beyond the AO fake (ao/gate/fake-world.test-helper.mjs): a pull
// request's description, a commit's statuses with who posted them (newest first), a commit's git tree, the
// repository's default branch, its workflow files (at a commit, or on a branch) and a commit's check suites. Statuses
// live in the fake's own `statuses` list, so the ones postStatus posts (as the fake's login) and the ones a test plants
// (`plant`, any login; a success says a reviewer's pass unless told otherwise) share one timeline.
import { passedDescription } from './pr.mjs';

/**
 * → { gh, plant(repo, sha, state, { by, description }), set } ; `set` holds body, defaultBranch, workflows (file names
 * at any commit), baseWorkflows (on any branch), suites, and trees ({ sha: tree }; by default each commit its own tree).
 */
export function nativeGh(github, settings = {}) {
  const set = { body: '', defaultBranch: 'main', workflows: [], baseWorkflows: [], suites: 0, trees: {}, ...settings };
  const ok = (v) => ({ code: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
  const plant = (repo, sha, state, { by = github.login, description = state === 'success' ? passedDescription('reviewer') : '' } = {}) => {
    github.statuses.push({ repo, sha, state, context: 'bob/review', description, by });
  };
  const gh = async (args, o) => {
    const [a, b] = args;
    if (a === 'pr' && b === 'view' && args.at(-1) === 'body') return ok({ body: set.body });
    if (a === 'api' && args.length === 2) {
      let m = /^repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]{40})\/statuses\?per_page=100$/.exec(b);
      if (m) {
        const mine = github.statuses.filter((s) => s.repo === m[1] && s.sha === m[2]);
        return ok(mine.reverse().map((s) => ({ context: s.context, state: s.state, description: s.description ?? '', creator: { login: s.by ?? github.login } })));
      }
      if (/^repos\/[^/]+\/[^/]+$/.test(b)) return ok({ default_branch: set.defaultBranch });
      m = /\/contents\/\.github\/workflows\?ref=(.+)$/.exec(b);
      if (m) {
        const names = /^[0-9a-f]{40}$/.test(m[1]) ? set.workflows : set.baseWorkflows;
        return names.length ? ok(names.map((name) => ({ name, type: 'file' }))) : { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
      }
      m = /^repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})$/.exec(b);
      if (m) return ok({ sha: m[1], commit: { tree: { sha: set.trees[m[1]] ?? [...m[1]].reverse().join('') } } });
      m = /\/commits\/[0-9a-f]{40}\/check-suites$/.exec(b);
      if (m) return ok({ total_count: set.suites, check_suites: [] });
    }
    return github.gh(args, o);
  };
  return { gh, plant, set };
}
