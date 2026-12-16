// Fakes for the next/ tests: a gh and a git that answer from plain objects, and a throwaway checkout folder. ready.mjs's
// pull request judging is tested on merge-pr's own fakes (ao/gate/fake-world and review/fake-native), not on these.
//
//   fakeIo({ prs, login, ghDown, remote, worktrees, wtState, now })
//     prs: [{ number, head, branch, draft, title, checks, author }]   (the owner's open pull requests, for restart.mjs)
//     ghDown: every gh call fails, as with no network                  remote: origin's URL (null: none)
//     worktrees: `git worktree list --porcelain` text                  wtState: { path: { status, ahead, broken } }
//   → io with `calls` (every gh and git argument list, for checking nothing was written)

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../shared/test-tmp.mjs';

export const SHA = (c) => c.repeat(40);
export const RUNNING = [{ __typename: 'CheckRun', name: 'tests', status: 'IN_PROGRESS', conclusion: null }];
const GREEN = [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }];

export function fakeIo(o = {}) {
  const calls = [];
  const ok = (v) => ({ code: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
  const fail = (msg) => ({ code: 1, stdout: '', stderr: msg });
  const prs = o.prs ?? [];
  const gh = async (args) => {
    calls.push(['gh', ...args]);
    if (o.ghDown) return fail('error connecting to api.github.com');
    const [a, b] = args;
    if (a === 'api' && b === 'user') return ok({ login: o.login ?? 'sample-owner' });
    if (a === 'pr' && b === 'list') {
      const author = args.includes('--author') ? args[args.indexOf('--author') + 1] : null;
      return ok(prs.filter((p) => !author || (p.author ?? 'sample-owner') === author).map((p) => ({
        number: p.number, headRefOid: p.head ?? SHA('a'), headRefName: p.branch ?? `feat-${p.number}`, isDraft: p.draft === true,
        title: p.title ?? `change ${p.number}`, statusCheckRollup: p.checks ?? GREEN, url: `https://github.com/sample-org/sample-repo/pull/${p.number}`,
      })));
    }
    return fail(`fake gh: no answer for ${args.join(' ')}`);
  };
  const git = async (args) => {
    calls.push(['git', ...args]);
    const [, dir, ...rest] = args;
    const cmd = rest.join(' ');
    if (cmd === 'remote get-url origin') return o.remote === null ? fail('error: No such remote') : ok(`${o.remote ?? 'git@github.com:sample-org/sample-repo.git'}\n`);
    if (cmd === 'worktree list --porcelain') return o.worktrees === undefined ? ok(`worktree ${dir}\nHEAD ${SHA('1')}\nbranch refs/heads/main\n\n`) : o.worktrees === null ? fail('fatal: not a git repository') : ok(o.worktrees);
    const w = o.wtState?.[dir];
    if (cmd === 'status --porcelain') return w?.broken ? fail('fatal: bad') : ok(w?.status ?? '');
    if (cmd === 'rev-list --count HEAD --not --remotes') return w?.broken ? fail('fatal: bad') : ok(`${w?.ahead ?? 0}\n`);
    return fail(`fake git: no answer for ${args.join(' ')}`);
  };
  return { gh, git, now: () => o.now ?? new Date(2026, 11, 16, 12), calls };
}

/** A throwaway checkout folder with the given files ({ 'docs/blueprint/rows/R-X.yaml': text }). */
export function tempCheckout(files = {}) {
  const root = tempDir('orch-next-'); // shared/test-tmp.mjs removes it when the test file ends
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

/** A row file's text. */
export const row = (id, f = {}) => [
  `id: "${id}"`, `what: "${f.what ?? `work ${id}`}"`, 'module: "SM"', `date: ${f.date ? `"${f.date}"` : ''}`,
  ...(f.value ? [`value: "${f.value}"`] : []), ...(f.size ? [`size: "${f.size}"`] : []),
  `status: "${f.status ?? 'building'}"`, 'receipts: []', '',
].join('\n');
