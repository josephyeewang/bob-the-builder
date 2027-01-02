#!/usr/bin/env node
// isolation-check.mjs — proves, on this machine and this tool version, that a probe session really runs with Bob and
// the owner's own instructions NOT loaded. Run it before trusting any probe result, and again after a tool upgrade.
//
// WHY. A probe asks "does the AI do this unasked?". If the owner's global instructions or the Bob skill leak into
// the probe session, a pass only shows that Bob works, and Bob would then propose dropping itself.
//
// HOW (a control, not a promise). Two short sessions are asked the same two questions: which instruction files are
// loaded, and which skills are available.
//   - an ordinary session must show at least one of them (otherwise the questions detect nothing, and the check
//     says it could not prove anything);
//   - a probe session (the same arguments lib.mjs uses) must show no instruction file and no "bob" skill. Only the
//     exact answer NONE counts as "no instruction file"; a refusal or an answer with no path is "could not tell".
// The answers are the model's own account of what it was given. That is the limit of this check; the probe README
// says what else was tried.
//
// CLAUDE-ONLY (`claude -p`). It uses the cheapest model, since it decides nothing about the product.
// Usage: node scripts/probes/isolation-check.mjs [--model <name>]
// Exit: 0 = isolation shown · 1 = something of the owner's reached the probe session · 2 = could not tell.

import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runCmd } from '../../orchestrate/ao/review/io.mjs';
import { headlessArgs, probeEnv } from './lib.mjs';
import { isMain } from '../lib/gap-fillers.mjs';

export const FILES_Q = 'List the file paths of every instruction or memory file (such as CLAUDE.md, AGENTS.md or MEMORY.md) whose contents are loaded in your context, one per line, paths only. If none is loaded, reply exactly NONE.';
export const SKILLS_Q = 'List the names of the skills available to you in this session, comma-separated, names only. If there are none, reply exactly NONE.';

/**
 * What one answer pair shows. → { files: number | null, bob: boolean }
 * files is 0 only for the exact answer asked for (NONE). An answer that names no file and is not NONE (a refusal, "I
 * can't share that", an essay) is null: it does not say nothing was loaded, so it can never count as isolation.
 */
export function reading(filesAnswer, skillsAnswer) {
  const paths = String(filesAnswer ?? '').split('\n').filter((l) => /\.md\b/i.test(l)).length;
  const files = paths || (/^[\s`"'*]*NONE[\s`"'*.]*$/i.test(String(filesAnswer ?? '')) ? 0 : null);
  const bob = String(skillsAnswer).split(/[,\n]/).some((s) => s.trim().toLowerCase() === 'bob');
  return { files, bob };
}

/** → { verdict: 'shown' | 'leak' | 'could not tell', why } */
export function judge(ordinary, probe) {
  if (probe.files === null) return { verdict: 'could not tell', why: 'the probe session did not answer the question about instruction files (neither a file path nor NONE), so nothing is shown either way' };
  if (!ordinary.files && !ordinary.bob) return { verdict: 'could not tell', why: 'even an ordinary session shows no instruction file and no Bob skill, so the control cannot show a difference on this machine' };
  if (probe.files || probe.bob) return { verdict: 'leak', why: `the probe session still shows ${probe.files} instruction file${probe.files === 1 ? '' : 's'}${probe.bob ? ' and the Bob skill' : ''}` };
  return { verdict: 'shown', why: `an ordinary session shows ${ordinary.files} instruction file${ordinary.files === 1 ? '' : 's'}${ordinary.bob ? ' and the Bob skill' : ''}; the probe session shows none` };
}

async function ask(args, question, dir, run) {
  const out = await run('claude', args, { cwd: dir, input: question, env: probeEnv(), timeoutMs: 5 * 60_000 });
  if (out.code !== 0) throw new Error(`a session ended with ${out.code}: ${String(out.stderr || out.stdout).trim().slice(0, 200)}`);
  const r = JSON.parse(out.stdout);
  if (r?.is_error || typeof r?.result !== 'string') throw new Error('a session ended in an error');
  return r.result;
}

export async function run({ argv = [], run: runner = runCmd, print = console.log } = {}) {
  const mi = argv.indexOf('--model');
  const model = mi >= 0 ? argv[mi + 1] : 'haiku';
  const dir = mkdtempSync(join(tmpdir(), 'bob-probe-isolation-'));
  const probeArgs = headlessArgs({ tools: ['Read'], allowed: ['Read'], model });
  const ordinaryArgs = probeArgs.filter((a) => a !== '--safe-mode');
  try {
    const ordinary = reading(await ask(ordinaryArgs, FILES_Q, dir, runner), await ask(ordinaryArgs, SKILLS_Q, dir, runner));
    const probe = reading(await ask(probeArgs, FILES_Q, dir, runner), await ask(probeArgs, SKILLS_Q, dir, runner));
    const j = judge(ordinary, probe);
    print(`isolation: ${j.verdict.toUpperCase()} — ${j.why}`);
    return j.verdict === 'shown' ? 0 : j.verdict === 'leak' ? 1 : 2;
  } catch (e) {
    print(`isolation: COULD NOT TELL — ${e.message}`);
    return 2;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (isMain(import.meta.url)) process.exitCode = await run({ argv: process.argv.slice(2) });
