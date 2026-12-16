// Why a pull request must wait for the owner's yes: the one reading of the ask-first kinds (config.mjs
// DEFAULT_ASK_TYPES: labels, changed paths, removed files) and the kinds the reviewer named. The AO merge gate
// (ao/gate/gate.mjs, which re-exports these) and the native merge (native/review/merge-pr.mjs) both call it, so the
// two can't disagree on what is ask-first.
//
//   globMatch(pattern, path)   a path pattern: `*` within one folder, `**` across folders, `?` one character
//   askReasons({ cfg, io, repo, view, stamp, files? }) → [reason]   [] when routine. cfg.askTypes; view.labels and
//                              view.number; stamp.ask the reviewer's kind names, or null when it did not say.

import { removedAndPaths } from '../gate/github.mjs';

/** A path pattern: `*` within one folder, `**` across folders, `?` one character. */
export function globMatch(pattern, path) {
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(path);
}

/** Why this pull request must wait for the owner's yes: [] when it is routine. */
// files: removedAndPaths's answer when the caller already read it (null: it could not be read); not given, it is read here.
export async function askReasons({ cfg, io, repo, view, stamp, files: given }) {
  const why = new Map();
  const add = (name, how) => { if (!why.has(name)) why.set(name, `${name} (${how})`); };
  for (const t of cfg.askTypes) for (const l of t.labels) if (view.labels.includes(l)) add(t.name, `label ${l}`);
  if (cfg.askTypes.some((t) => t.paths.length || t.removedFiles)) {
    let files = given;
    if (files === undefined) try { files = await removedAndPaths(io, repo, view.number); } catch { files = null; }
    if (!files) add('unknown', 'the list of changed files could not be read');
    else for (const t of cfg.askTypes) {
      const hit = files.paths.find((p) => t.paths.some((g) => globMatch(g, p)));
      if (hit) add(t.name, `touches ${hit}`);
      if (t.removedFiles && files.removed.length) add(t.name, `removes ${files.removed[0]}${files.removed.length > 1 ? ` and ${files.removed.length - 1} more` : ''}`);
    }
  }
  if (stamp.ask === null) add('unclassified', 'the reviewer did not say whether it is ask-type');
  else for (const c of stamp.ask) add(c, 'the reviewer says so');
  return [...why.values()];
}
