#!/usr/bin/env node
// ao-setup.mjs — the AO layer's front for setup (L1372 PR 1).
//
//   node ao-setup.mjs write  --values <file> --out <folder>   write the two launchd jobs, the script that makes their log files, and AO's project settings
//   node ao-setup.mjs doctor --values <file>                  the daily safety check; exit 1 on any FAIL
//   node ao-setup.mjs seed-claude --values <file>             as the run user (sudo -H -u builder ...): finish Claude Code's
//                                                             first-time setup in its ~/.claude.json, so workers never sit
//                                                             on the text-style picker (claude-seed.mjs)
//
// `write` only writes files into --out; installing them (sudo install, launchctl) is the owner's step, in the install guide.
// `doctor` changes nothing. `seed-claude` changes only two keys in the run user's own ~/.claude.json.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseValues, projectConfig, DAEMON_JOB, DOCTOR_JOB, jobLabel } from './settings.mjs';
import { toPlist, daemonJob, doctorJob, installLogsScript } from './launchd.mjs';
import { runDoctor, report } from './doctor.mjs';
import { seedClaude } from './claude-seed.mjs';

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--values', '--out'].includes(rest[i]) || rest[i + 1] === undefined) return { error: `unknown or incomplete option ${rest[i]}` };
    opts[rest[i].slice(2)] = rest[i + 1];
  }
  if (!['write', 'doctor', 'seed-claude'].includes(cmd)) return { error: 'say write, doctor or seed-claude' };
  if (!opts.values) return { error: '--values <file> is needed' };
  if (cmd === 'write' && !opts.out) return { error: '--out <folder> is needed' };
  return { cmd, ...opts };
}

export function loadValues(readFile, file) {
  let raw;
  try { raw = JSON.parse(readFile(file)); } catch (e) { return { problems: [`${file} ${e instanceof SyntaxError ? 'is not valid JSON' : 'cannot be read'}`] }; }
  return parseValues(raw);
}

/** The files `write` makes, as { name: text }. */
export function buildFiles(v) {
  return {
    [`${jobLabel(v, DAEMON_JOB)}.plist`]: toPlist(daemonJob(v)),
    [`${jobLabel(v, DOCTOR_JOB)}.plist`]: toPlist(doctorJob(v)),
    'project-config.json': `${JSON.stringify(projectConfig(v), null, 2)}\n`,
    'install-logs.sh': installLogsScript(v),
    'permissions.json': `${JSON.stringify(v.permissions, null, 2)}\n`,
  };
}

/** The real io for seed-claude: the run user's own config file only. */
export function realSeedIo() {
  return {
    user: () => os.userInfo().username,
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    writeFile: (p, t, o) => fs.writeFileSync(p, t, o),
    chmod: (p, m) => fs.chmodSync(p, m),
    rename: (a, b) => fs.renameSync(a, b),
    remove: (p) => fs.rmSync(p, { force: true }),
    pid: () => process.pid,
  };
}

/** The real io for the doctor. */
export function realIo() {
  const wrap = (e) => Object.assign(new Error(e.code ?? 'error'), { code: e.code });
  return {
    user: () => os.userInfo().username,
    uid: () => os.userInfo().uid,
    readFile: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { throw wrap(e); } },
    lstat: (p) => { try { const s = fs.lstatSync(p); return { uid: s.uid, mode: s.mode, isFile: s.isFile() }; } catch (e) { throw wrap(e); } },
    readdir: (p) => { try { return fs.readdirSync(p); } catch (e) { throw wrap(e); } },
    sha256: (p) => { try { return createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch (e) { throw wrap(e); } },
    run: (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000 }); return { code: r.status ?? 1, stdout: r.stdout ?? '' }; },
    fetch: async (url, { headers } = {}) => {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000), redirect: 'error' });
      return { status: r.status, header: (n) => r.headers.get(n), json: () => r.json() };
    },
    env: (n) => process.env[n],
    now: () => Date.now(),
  };
}

export async function main(argv, { io = realIo(), seedIo = realSeedIo(), out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s), readFile = (p) => fs.readFileSync(p, 'utf8'), writeFile = fs.writeFileSync, mkdir = fs.mkdirSync } = {}) {
  const a = parseArgs(argv);
  if (a.error) { err(`ao-setup: ${a.error}\n`); return 2; }
  const { values, problems } = loadValues(readFile, a.values);
  if (problems) { err(`ao-setup: the values file needs fixing:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`); return 2; }
  if (a.cmd === 'write') {
    mkdir(a.out, { recursive: true });
    for (const [name, text] of Object.entries(buildFiles(values))) {
      writeFile(path.join(a.out, name), text, { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
      out(`wrote ${path.join(a.out, name)}\n`);
    }
    return 0;
  }
  if (a.cmd === 'seed-claude') {
    const r = seedClaude(seedIo, values);
    (r.ok ? out : err)(`${r.ok ? '' : 'ao-setup: '}${r.text}\n`);
    return r.ok ? 0 : 1;
  }
  const rows = await runDoctor(io, values);
  const { text, code } = report(rows, new Date(io.now()).toISOString());
  out(`${text}\n`);
  return code;
}

const isMain = (() => { try { return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { process.stderr.write(`ao-setup: ${e.message}\n`); process.exitCode = 2; });
}
