// How a fix commit names the class of defect it fixes and the rung that closed it (Bob Rule 31): the one parser of
// "Class:" and "Rung:" lines. scripts/recurrence-check.mjs runs on it, and lessons/gather.mjs reads fix commits with it,
// so both name a class the same way. It lives inside orchestrate/ because the updater installs only orchestrate/, and
// code here may not load a file outside it (M4 review-install-closure.test.mjs).

/** The git log arguments this check reads: one record per non-merge commit, fields split by \x1f, records by \x1e. */
export const logArgs = (dir, since = null) => ['-C', dir, 'log', '--no-merges', '--format=%H%x1f%cs%x1f%s%x1f%b%x1e', ...(since ? [`--since=${since}`] : [])];

/** A class name as written on a Class: line, made kebab-case ("Read error (loaders)" → "read-error"; "Slow read." → "slow-read"). */
export const className = (raw) => String(raw).trim().toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').replace(/[.;!?]+$/, '').replace(/\s+/g, '-');

/**
 * The commits of a `git log` read with logArgs that carry a Class: line. → [{ sha, date, subject, classes, rung }],
 * newest first; rung is null for a mention (a Class: line with no rung), which is not a fix.
 */
export function fixCommits(log) {
  const out = [];
  for (const rec of String(log).split('\x1e')) {
    const [sha, date, subject, rawBody] = rec.replace(/^\n/, '').split('\x1f');
    if (!sha || rawBody === undefined) continue;
    if (/\(cherry picked from commit [0-9a-f]+\)/.test(rawBody)) continue; // a backport of a fix already counted
    // Lines that start with "Class:" / "Rung:", anywhere in the message (above a Co-Authored-By line is fine) but not
    // inside a ``` code block and not indented, so a docs commit that quotes an example does not count.
    const body = rawBody.replace(/```[\s\S]*?```/g, '');
    const field = (key) => [...body.matchAll(new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'gim'))].map((m) => m[1]);
    const classes = field('Class').flatMap((v) => v.split(',')).map(className).filter(Boolean);
    if (!classes.length) continue;
    // The Rung: line wins; otherwise "closed at rung N" in the message.
    const trailer = field('Rung').map((r) => r.match(/(\d)/)?.[1]).filter(Boolean).map(Number); // "3", "R3 (fresh read)"
    const prose = [...body.matchAll(/closed at rung\s*(\d)\b/gi)].map((m) => Number(m[1]));
    const rungs = trailer.length ? trailer : prose;
    out.push({ sha, date, subject, classes: [...new Set(classes)], rung: rungs.length ? Math.max(...rungs) : null });
  }
  return out;
}
