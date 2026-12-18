// Small pieces both measures scripts share (prune-rules.mjs and scorecard.mjs): reading options, the GitHub repository
// a folder pushes to, dates and plain number wording. Nothing here reads GitHub or writes anything.

import { localDay } from '../lessons/config.mjs';
import { repoFromUrl as repoFromRemote } from '../review/config.mjs';

export const DAY_MS = 86_400_000;
const no = (why) => { throw new Error(why); };

/**
 * Options of the form --name value (repeatable ones collect a list). `spec` maps a name to 'one' or 'list'.
 * → { [name]: value | [values] }; throws a plain reason on an unknown option or a missing value.
 */
export function parseOptions(argv, spec, usage) {
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i]);
    const name = a.startsWith('--') ? a.slice(2) : null;
    if (!name || !spec[name]) no(`unknown argument ${JSON.stringify(a.slice(0, 40))}\n${usage}`);
    const v = argv[i + 1];
    if (v === undefined || String(v).startsWith('--')) no(`--${name} needs a value\n${usage}`);
    if (spec[name] === 'list') (o[name] ??= []).push(String(v)); else o[name] = String(v);
    i += 1;
  }
  return o;
}

/** "owner/repo" from a GitHub remote address (https or ssh), or null for any other remote: review/config.mjs's one reader. */
export { repoFromRemote };

/** The GitHub repository a folder's `origin` remote points to, or null (no origin, or not on GitHub). */
export async function repoOf(io, dir) {
  const r = await io.git(['-C', dir, 'remote', 'get-url', 'origin']);
  return r.code === 0 ? repoFromRemote(r.stdout) : null;
}

/** The start of the owner's local day `ymd` (YYYY-MM-DD). */
export const dayStart = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d); };
/** How far back a repeat looks: the same kind of problem again within this many days (every repeat measure, and how much of the findings file a window needs). */
export const REPEAT_DAYS = 30;
export const addDays = (date, n) => { const d = new Date(date); d.setDate(d.getDate() + n); return d; };
export { localDay };

/** "41%" (whole percent; under 1% but above 0 says "under 1%"). */
export function percent(part, whole) {
  if (!whole) return 'n/a';
  const p = (100 * part) / whole;
  if (p > 0 && p < 1) return 'under 1%';
  return `${Math.round(p)}%`;
}

/** A length of time in plain words: minutes under 2 hours, hours under 2 days, else days. */
export function duration(ms) {
  const min = ms / 60_000;
  if (min < 120) return `${Math.round(min)} minutes`;
  const h = min / 60;
  if (h < 48) return `${h.toFixed(1)} hours`;
  return `${(h / 24).toFixed(1)} days`;
}

/** The median of a list of numbers (the mean of the middle two for an even count); null for an empty list. */
export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// GitHub search returns at most 1,000 results, so a search that returns that many may be cut off.
export const SEARCH_CAP = 1000;

/**
 * Every pull request whose day (merged or updated, as the search says) falls in fromDay..toDay (YYYY-MM-DD, both
 * included). A range whose search comes back with 1,000 results is split in half and read again, so a busy repository
 * is read whole; a single day that alone holds 1,000 or more is kept as read and marked cut off.
 *   search(range) → Promise<list>, where range is 'YYYY-MM-DD..YYYY-MM-DD'.  → { list, partial }
 */
export async function searchAll(search, fromDay, toDay) {
  const list = await search(`${fromDay}..${toDay}`);
  if (!Array.isArray(list)) throw new Error('the answer was not a list of pull requests');
  if (list.length < SEARCH_CAP) return { list, partial: false };
  const a = dayStart(fromDay);
  const days = Math.round((dayStart(toDay) - a) / DAY_MS);
  if (days < 1) return { list, partial: true };
  const mid = addDays(a, Math.floor(days / 2));
  const left = await searchAll(search, fromDay, localDay(mid));
  const right = await searchAll(search, localDay(addDays(mid, 1)), toDay);
  return { list: [...left.list, ...right.list], partial: left.partial || right.partial };
}
