// Settings for "lessons become checks" (roadmap step 6). Nothing needs a config file. The optional ~/.bob/lessons.json
// holds what to read and which model groups it:
//   { "repos": ["owner/repo"], "repoDirs": ["~/code/app"], "extra": ["~/notes/*.md"], "model": "opus", "effort": "high",
//     "proposeTo": "~/code/bob", "privateWords": ["a name never to publish"] }
// Every command-line option overrides the file: a --repo, --dir or --extra replaces that whole list.
// proposeTo is the checkout a ticked lesson's proposed check is opened against (propose.mjs; default: the Bob checkout
// ~/.claude/skills/bob points into). privateWords: words a proposal opened on a PUBLIC repository must not contain.
//
//   settings({ argv, home, readFile, now }) → { since, repos, repoDirs, extra, skip, model, effort, home, proposeTo,
//   privateWords, dryRun, propose }; throws a plain reason when an option or the file is off.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS, EFFORTS, REPO } from '../review/config.mjs';

// The model and effort default to the native reviewer's (the main model at deliberate effort, per the owner's model
// table): grouping lessons into proposed checks is judgement work whose output steers the rules (see settings below).
export const SOURCES = Object.freeze(['memory', 'github', 'commits', 'extra']);
export const DEFAULT_DAYS = 7;
export const configFile = (home) => join(home, '.bob', 'lessons.json');
/** Where the weekly list, its bundle and the job's log go: the owner's own folder, never a repository. */
export const outDir = (home) => join(home, '.bob', 'lessons');
const MODEL = /^[A-Za-z0-9._\-[\]]{1,80}$/;
const KEYS = ['repos', 'repoDirs', 'extra', 'model', 'effort', 'proposeTo', 'privateWords'];

export const USAGE = 'usage: lessons.mjs [--since YYYY-MM-DD | --since 30d] [--repo owner/repo]... [--dir <repo folder>]... [--extra <file or glob>]... [--skip memory|github|commits|extra]... [--model <name>] [--effort <level>] [--dry-run] [--no-propose]';

const no = (why) => { throw new Error(why); };
/** The owner's own calendar day (this Mac's time zone), as YYYY-MM-DD: the window and the list's file name use it. */
export const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** "~/x" → "<home>/x". */
export const expandHome = (p, home) => (p === '~' ? home : String(p).startsWith('~/') ? join(home, String(p).slice(2)) : String(p));

/** --since: a date (YYYY-MM-DD) or a number of days back ("30d"). → 'YYYY-MM-DD' */
export function parseSince(v, now = new Date()) {
  const s = String(v ?? '');
  const days = /^(\d{1,4})d$/.exec(s);
  if (days) { const d = new Date(now); d.setDate(d.getDate() - Number(days[1])); return localDay(d); }
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ymd) {
    // A real calendar day: built from its numbers, it must give the same numbers back (2026-02-30 does not).
    const [y, m, d] = ymd.slice(1).map(Number);
    const back = new Date(y, m - 1, d);
    if (back.getFullYear() === y && back.getMonth() === m - 1 && back.getDate() === d) return s;
  }
  return no(`--since needs a date like 2026-11-01 or a number of days like 30d, not ${JSON.stringify(s.slice(0, 40))}`);
}

/** The optional ~/.bob/lessons.json, read and checked. A missing file is {}; one that can't be read is an error. */
export function readConfig(file, readFile = (f) => readFileSync(f, 'utf8')) {
  let text;
  try { text = readFile(file); } catch (e) { if (e?.code === 'ENOENT') return {}; no(`${file}: can't be read (${e?.code ?? e?.message})`); }
  let o;
  try { o = JSON.parse(text); } catch { no(`${file}: is not JSON`); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) no(`${file}: must hold one JSON object`);
  const extra = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (extra.length) no(`${file}: may set only ${KEYS.join(', ')}, not ${extra.map((k) => JSON.stringify(k)).join(', ')}`);
  if (o.proposeTo !== undefined && !(typeof o.proposeTo === 'string' && o.proposeTo.trim())) no(`${file}: "proposeTo" must be a folder`);
  for (const k of ['repos', 'repoDirs', 'extra', 'privateWords']) {
    if (o[k] !== undefined && !(Array.isArray(o[k]) && o[k].every((x) => typeof x === 'string' && x.trim()))) no(`${file}: "${k}" must be a list of text`);
  }
  return o;
}

export function parseArgs(argv) {
  const o = {};
  const take = (i, name) => { if (i + 1 >= argv.length || String(argv[i + 1]).startsWith('--')) no(`${name} needs a value\n${USAGE}`); return argv[i + 1]; };
  const list = (k, v) => { (o[k] ??= []).push(v); };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--since') { o.since = take(i, a); i += 1; } else if (a === '--repo') { list('repos', take(i, a)); i += 1; } else if (a === '--dir') { list('repoDirs', take(i, a)); i += 1; } else if (a === '--extra') { list('extra', take(i, a)); i += 1; } else if (a === '--skip') { list('skip', take(i, a)); i += 1; } else if (a === '--model') { o.model = take(i, a); i += 1; } else if (a === '--effort') { o.effort = take(i, a); i += 1; } else if (a === '--dry-run') o.dryRun = true; else if (a === '--no-propose') o.propose = false; else no(`unknown argument ${JSON.stringify(String(a).slice(0, 40))}\n${USAGE}`);
  }
  return o;
}

export function settings({ argv = [], home = homedir(), readFile, now = new Date() } = {}) {
  const args = parseArgs(argv);
  const file = readConfig(configFile(home), readFile);
  const s = {
    home,
    since: args.since !== undefined ? parseSince(args.since, now) : parseSince(`${DEFAULT_DAYS}d`, now),
    repos: args.repos ?? file.repos ?? [],
    repoDirs: (args.repoDirs ?? file.repoDirs ?? []).map((d) => expandHome(d, home)),
    extra: (args.extra ?? file.extra ?? []).map((p) => expandHome(p, home)),
    skip: args.skip ?? [],
    model: args.model ?? file.model ?? DEFAULTS.model,
    effort: args.effort ?? file.effort ?? DEFAULTS.effort,
    proposeTo: file.proposeTo ? expandHome(file.proposeTo, home) : null,
    privateWords: file.privateWords ?? [],
    dryRun: args.dryRun === true,
    propose: args.propose !== false,
  };
  const badRepo = s.repos.find((r) => !REPO.test(r));
  if (badRepo !== undefined) no(`"${String(badRepo).slice(0, 80)}" is not a repository written owner/repo`);
  const badSkip = s.skip.find((k) => !SOURCES.includes(k));
  if (badSkip !== undefined) no(`--skip takes ${SOURCES.join(', ')}, not ${JSON.stringify(badSkip)}`);
  if (!MODEL.test(s.model)) no('the model must be a model name, like opus');
  if (!EFFORTS.includes(s.effort)) no(`the effort must be one of ${EFFORTS.join(', ')}`);
  return s;
}
