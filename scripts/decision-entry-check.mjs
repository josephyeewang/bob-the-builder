#!/usr/bin/env node
// decision-entry-check.mjs — a change to Bob's rules carries a decision (D-045, Rule 33 on Bob itself).
//
// WHY. Bob's rules say why each one exists, and the why lives in decision-log.md. A rule changed with no new entry
// there leaves the next reader with the rule and no reason, and nothing checked it: a fresh pillar audit found rule
// edits that skipped the log.
//
// WHAT. It compares the change with a base commit. When the change touches rules.md, agents/bob-helper.md or the rule
// index in build-protocol-core.md (its "| <n> | ... |" rows; other edits to that file do not count), decision-log.md
// must gain a new decision heading ("## D-<n>" or "### D-<n>") whose ID the base's log does not already have. It reads
// committed history only (base...HEAD), as CI sees the pull request.
//
// Usage: node scripts/decision-entry-check.mjs [DIR] [--base REF]
//        Without --base: origin/$GITHUB_BASE_REF when CI sets it (a pull request), else where this branch left
//        origin/main or main (git merge-base). On main itself, with nothing to compare, it says so and exits 2.
// Exit: 0 = no rule changed, or a rule changed and a new decision was added · 1 = REFUSED (a rule changed, no new
//       decision) · 2 = cannot run (not a git repository, or no base to compare with: nothing compared is not a pass).

import { execFileSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
const bi = args.findIndex((a) => a === '--base' || a.startsWith('--base='));
let base = bi < 0 ? null : args[bi].includes('=') ? args[bi].split('=').slice(1).join('=') : args[bi + 1];
const rest = args.filter((_, i) => bi < 0 || (i !== bi && !(i === bi + 1 && !args[bi].includes('='))));
const DIR = path.resolve(rest[0] ?? '.');

const git = (...a) => execFileSync('git', ['-C', DIR, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const tryGit = (...a) => { try { return git(...a); } catch { return null; } };
const stop = (code, msg) => { process[code === 0 ? 'stdout' : 'stderr'].write(`decision-entry-check: ${msg}\n`); process.exit(code); };

if (tryGit('rev-parse', '--git-dir') === null) stop(2, `${DIR} is not a git repository`);
if (bi >= 0 && !base) stop(2, '--base needs a commit or branch');
if (!base) {
  const ci = process.env.GITHUB_BASE_REF;
  const candidates = ci ? [`origin/${ci}`] : ['origin/main', 'main'];
  for (const c of candidates) {
    if (tryGit('rev-parse', '--verify', '--quiet', `${c}^{commit}`) === null) continue;
    const mb = tryGit('merge-base', c, 'HEAD')?.trim();
    if (mb && mb !== git('rev-parse', 'HEAD').trim()) { base = mb; break; }
  }
  if (!base) stop(2, 'no base to compare with (on main itself, or no main to compare against); pass --base REF');
}
if (tryGit('rev-parse', '--verify', '--quiet', `${base}^{commit}`) === null) stop(2, `the base ${base} is not a commit here`);

const changed = git('diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean);
const ruleFiles = changed.filter((f) => f === 'rules.md' || f === 'agents/bob-helper.md');
// The rule index: the core's "| <n> | ... |" rows. A changed row shows as an added or removed line in the diff.
const indexRow = /^[+-]\| *\d+ *\|/;
if (changed.includes('build-protocol-core.md')) {
  const d = git('diff', '-U0', `${base}...HEAD`, '--', 'build-protocol-core.md').split('\n');
  if (d.some((l) => indexRow.test(l) && !/^(\+\+\+|---) /.test(l))) ruleFiles.push('build-protocol-core.md (its rule index)');
}
if (!ruleFiles.length) stop(0, `no rule changed since ${base.slice(0, 12)} — nothing to check`);

const heading = /^#{2,3} +(D-\d+)\b/;
const ids = (text) => new Set((text ?? '').split('\n').map((l) => heading.exec(l)?.[1]).filter(Boolean));
const before = ids(tryGit('show', `${base}:decision-log.md`));
const after = ids(tryGit('show', 'HEAD:decision-log.md'));
const added = [...after].filter((id) => !before.has(id));
if (added.length) stop(0, `rules changed (${ruleFiles.join(', ')}) and decision-log.md adds ${added.join(', ')} — OK`);
stop(1, `REFUSED: this change edits ${ruleFiles.join(', ')} but adds no new decision to decision-log.md. Add a "### D-<next>" entry saying what changed and why (the owner's words, if it was his call).`);
