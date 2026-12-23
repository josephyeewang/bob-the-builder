// O9 "Keeps going" (design v4 pillar P6, the Maximizer): the six measures the monthly scorecard counts for it. Pure
// functions over what scorecard.mjs reads (merged, opened and open pull requests, the roadmap rows and the top-card
// record ready.mjs writes); nothing here reads GitHub or writes anything.
//
//   mergeWaitFromReady(prs, { from, to, rows, doneAt })  each merge in the window: from ready to merged; over 4 hours
//                    counts unless a named reason excuses it (the owner's yes, a held row, an after: row not done yet)
//   duplicateBuilds(prs, { from, to })                   rows named by two or more open or merged pull requests
//   goToLive(rows, merged, { repo, from, to })           rows done in the window: from the go date in the trigger to
//                    the merge that ticked the row
//   topCardTaken(records, prs, { repo, from, to })       each day's first top card against the next card started
//   readTopRecords(text)                                 the record file's lines (ready.mjs topRecordLine writes them)
//   openSpans(prs, { to })                               when each pull request but a roadmap tick was open
//   idleSlots(records, prs, { repo, from, to, doneAt })  free helper slots left idle: rows ready.mjs said to start
//                    now (its recorded `start` list) that nothing started by the day's end
//   overCap(prs, { from, to })                           days when more editing work was open at once than the cap

import { isStampStatus, checkState } from '../../ao/gate/github.mjs';
import { approvalComment, rowsNamed } from '../review/merge-pr.mjs';
import { TICK_BRANCH_PREFIX } from '../review/after-merge-check.mjs';
import { afterOf, isDay, isPlaceholder } from '../../../scripts/blueprint/rules.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { DAY_MS, addDays, dayStart, localDay, median } from './common.mjs';
import { CAPS, isBuildingPr } from '../next/common.mjs';

/** A merge that waited longer than this after it was ready counts against O9, unless a named reason excuses it. */
export const OVER_MS = 4 * 3_600_000;
/** The first words of the comment merge-pr.mjs posts when the owner's yes let an ask-first change merge (one source). */
export const APPROVAL_MARK = approvalComment({ words: '', head: '', date: '', reason: '' }).split(' on `')[0];

const str = (v) => (v === null || v === undefined ? '' : String(v));
const filled = (v) => { const t = str(v).trim(); return t && !isPlaceholder(t) ? t : ''; };
// A stored time read through the one reader (pastTime); a time after the window's end plus a day is left out.
const readTime = (value, to) => pastTime(value, to.getTime() + DAY_MS);
const inWindow = (ms, { from, to }) => ms !== null && ms >= from.getTime() && ms < to.getTime();
export const isTick = (pr) => str(pr.headRefName).startsWith(TICK_BRANCH_PREFIX);

/**
 * When a merged pull request's final head was ready to merge: every check on it ended well, and (for anything but a
 * roadmap tick, which merges on checks alone) a bob/review pass is on it. Ready is the moment the last of these
 * finished: a check run's completedAt, a status's startedAt (the time GitHub gives the newest status of that name).
 * → { at (ms), tick } | { why }
 */
export function readyAt(pr, to = new Date()) {
  const checks = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : null;
  if (!checks || !checks.length) return { why: 'no checks are recorded on its final head' };
  const real = checks.filter((c) => !isStampStatus(c));
  const review = checks.find((c) => isStampStatus(c));
  const tick = isTick(pr);
  if (!real.length) return { why: 'no checks ran on its final head' };
  const bad = real.find((c) => checkState(c) !== 'ok');
  if (bad) return { why: `${str(bad.name || bad.context) || 'a check'} did not end green on its final head` };
  if (!tick && (!review || review.state !== 'SUCCESS')) return { why: 'no bob/review pass on its final head' };
  let at = -Infinity;
  for (const c of [...real, ...(tick || !review ? [] : [review])]) {
    const t = readTime(c.__typename === 'StatusContext' ? c.startedAt : c.completedAt, to);
    if (t === null) return { why: `${str(c.name || c.context) || 'a check'} has no readable finish time` };
    if (t > at) at = t;
  }
  return { at, tick };
}

/**
 * The named reason a merge that waited was allowed to wait, or null. rows: Map id → row; doneAt: Map id → the ms its
 * ticking merge happened (when known). Reasons: the owner's yes recorded on the pull request (merge-pr.mjs's approval
 * comment); a row it names is held (waiting_on_owner, or parked); or a row it names waits on an `after:` row that was
 * not done when this one was ready. An `after:` id that names no row is no reason (missingAfter lists those).
 */
export function excuseOf(pr, readyMs, { rows, doneAt }) {
  if ((pr.comments ?? []).some((c) => str(c?.body).startsWith(APPROVAL_MARK))) return "waited on the owner's yes (an ask-first change)";
  for (const id of rowsNamed(pr.body)) {
    const row = rows.get(id);
    if (!row) continue;
    if (filled(row.waiting_on_owner)) return `held: ${id} waits on the owner (${filled(row.waiting_on_owner).slice(0, 60)})`;
    if (str(row.status) === 'parked') return `held: ${id} is parked`;
    for (const a of afterOf(row)) {
      if (!rows.has(a)) continue;
      const t = doneAt.get(a);
      if (str(rows.get(a)?.status) !== 'done' || (t !== undefined && t > readyMs)) return `${id} waits on ${a}, not done when this was ready`;
    }
  }
  return null;
}

/** The `after:` ids of the rows a pull request names that name no row: [{ row, after }]. */
export function missingAfter(pr, rows) {
  const out = [];
  for (const id of rowsNamed(pr.body)) for (const a of afterOf(rows.get(id))) if (!rows.has(a)) out.push({ row: id, after: a });
  return out;
}

/**
 * prs: merged pull requests ({ number, body, mergedAt, headRefName, statusCheckRollup, comments }).
 * → { measured, median (ms) | null, longest: { number, ms } | null, over: [{ number, ms }], excused: [{ number, ms, why }],
 *     left: [{ number, why }], readyAfterMerge: [number], missingAfter: [{ number, row, after }] (over 4 hours, not
 *     excused by an after: id that names no row) }
 */
export function mergeWaitFromReady(prs, { from, to, rows = new Map(), doneAt = new Map() }) {
  const out = { measured: 0, median: null, longest: null, over: [], excused: [], left: [], readyAfterMerge: [], missingAfter: [] };
  const waits = [];
  for (const p of prs) {
    const m = readTime(p.mergedAt, to);
    if (!inWindow(m, { from, to })) continue;
    const r = readyAt(p, to);
    if (r.why) { out.left.push({ number: p.number, why: r.why }); continue; }
    if (r.at > m) out.readyAfterMerge.push(p.number);
    const ms = Math.max(0, m - r.at);
    waits.push({ number: p.number, ms });
    if (ms <= OVER_MS) continue;
    const why = excuseOf(p, r.at, { rows, doneAt });
    if (why) out.excused.push({ number: p.number, ms, why }); else out.over.push({ number: p.number, ms });
    if (!why) for (const x of missingAfter(p, rows)) out.missingAfter.push({ number: p.number, ...x });
  }
  out.measured = waits.length;
  if (waits.length) {
    out.median = median(waits.map((w) => w.ms));
    out.longest = waits.reduce((a, b) => (b.ms > a.ms ? b : a));
  }
  const byNumber = (a, b) => a.number - b.number;
  out.over.sort(byNumber); out.excused.sort(byNumber); out.left.sort(byNumber);
  return out;
}

/**
 * Pull requests in the window: opened in it, whatever state they ended in (merged, open or closed unmerged); merged in
 * it; or still open and opened before its end. A row named on a `Row:` line by two or more of them was built twice: a
 * copy closed unmerged (two tabs started the same card, one gave up) is building twice too, so it counts, and the
 * closed copies are named, so a deliberate replacement can be read as one.
 * → { considered, duplicates: [{ row, prs: [number], closed: [number] }] }
 */
export function duplicateBuilds(prs, { from, to }) {
  const seen = new Map();
  const by = new Map();
  for (const p of prs) {
    if (seen.has(p.number)) continue;
    const merged = readTime(p.mergedAt, to);
    const opened = readTime(p.createdAt, to);
    const state = str(p.state).toUpperCase();
    const open = state === 'OPEN' && (opened ?? 0) < to.getTime();
    if (!inWindow(merged, { from, to }) && !inWindow(opened, { from, to }) && !open) continue;
    seen.set(p.number, { closed: state === 'CLOSED' && merged === null });
    for (const id of rowsNamed(p.body)) by.set(id, [...(by.get(id) ?? []), p.number]);
  }
  const duplicates = [...by].filter(([, ns]) => ns.length > 1)
    .map(([row, ns]) => ({ row, prs: ns.sort((a, b) => a - b), closed: ns.filter((n) => seen.get(n).closed) }))
    .sort((a, b) => (a.row < b.row ? -1 : 1));
  return { considered: seen.size, duplicates };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');

/** The first date a row's trigger names (2026-12-16, 16 Dec 2026 or Dec 16, 2026) as YYYY-MM-DD, or null. */
export function goDay(trigger) {
  const t = str(trigger);
  const found = [];
  for (const m of t.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) found.push({ i: m.index, day: `${m[1]}-${m[2]}-${m[3]}` });
  for (const m of t.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})\b/g)) {
    const mo = MONTHS.indexOf(m[2].toLowerCase());
    if (mo >= 0) found.push({ i: m.index, day: `${m[3]}-${pad(mo + 1)}-${pad(m[1])}` });
  }
  for (const m of t.matchAll(/\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    if (mo >= 0) found.push({ i: m.index, day: `${m[3]}-${pad(mo + 1)}-${pad(m[2])}` });
  }
  const ok = found.filter((f) => isDay(f.day) && localDay(dayStart(f.day)) === f.day).sort((a, b) => a.i - b.i);
  return ok.length ? ok[0].day : null;
}

/** The merge a row's receipts name last, in `repo` (the receipt merge-pr.mjs writes: "merged owner/repo#N at <sha>"). */
export function tickingMerge(row, repo) {
  const receipts = Array.isArray(row.receipts) ? row.receipts : [];
  let n = null;
  for (const r of receipts) {
    const m = /\bmerged\s+([\w.-]+\/[\w.-]+)#(\d+)\b/.exec(str(r));
    if (m && m[1].toLowerCase() === str(repo).toLowerCase()) n = Number(m[2]);
  }
  return n;
}

/**
 * rows: the roadmap rows; merged: Map number → merged pull request. A row is done in the window when its status is
 * done and the merge its receipts name last merged in the window. Go to live: whole days from the go date its trigger
 * names to the local day of that merge (0 = the same day).
 * → { done: [{ id, number, goDay, mergedAt (ms), days }], left: [{ id, why }], noReceipt: [id], median (days) | null,
 *     longest: { id, days } | null }
 */
export function goToLive(rows, merged, { repo, from, to }) {
  const out = { done: [], left: [], noReceipt: [], median: null, longest: null };
  for (const r of rows) {
    if (str(r.status) !== 'done') continue;
    const n = tickingMerge(r, repo);
    if (n === null) { out.noReceipt.push(str(r.id)); continue; }
    const p = merged.get(n);
    const m = p ? readTime(p.mergedAt, to) : null;
    if (!inWindow(m, { from, to })) continue;
    const go = goDay(r.trigger);
    if (!go) { out.left.push({ id: str(r.id), why: 'its trigger names no go date' }); continue; }
    const days = Math.round((dayStart(localDay(new Date(m))) - dayStart(go)) / DAY_MS);
    out.done.push({ id: str(r.id), number: n, goDay: go, mergedAt: m, days });
  }
  out.done.sort((a, b) => a.mergedAt - b.mergedAt || (a.id < b.id ? -1 : 1));
  if (out.done.length) {
    out.median = median(out.done.map((d) => d.days));
    out.longest = out.done.reduce((a, b) => (b.days > a.days ? b : a));
  }
  return out;
}

/**
 * The top-card record's lines → [{ at (ms), repo, top, ready, prsKnown }]; a line that can't be read is counted in
 * `bad`. prsKnown: the open pull requests were read when the line was made; a line without the field counts as not read.
 */
export function readTopRecords(text, now = new Date()) {
  const records = [];
  let bad = 0;
  for (const line of str(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      const x = JSON.parse(line);
      const at = pastTime(x.at, now.getTime());
      if (at === null || !str(x.repo)) throw new Error('no time or repository');
      records.push({ at, repo: str(x.repo), top: x.top ? str(x.top) : null, ready: Array.isArray(x.ready) ? x.ready.map(str) : [], start: Array.isArray(x.start) ? x.start.map(str) : null, prsKnown: x.prsKnown === true });
    } catch { bad += 1; }
  }
  return { records, bad };
}

/**
 * For each local day of the window: the first record of the day for `repo` (what topped READY TO START), and the next
 * card started after it: the earliest pull request opened after the record that starts a card the record offered, a
 * row on its `ready` list, not done by then, that no earlier pull request named (a follow-up for a done row, or a
 * replacement for a row already being built, is not a start). Taken: that row was the top. A day with no record is "not recorded"; a day whose top was nothing, or after which nothing has started yet, is
 * not compared; nor is a day whose first record was made without reading GitHub (a row already in a pull request could
 * then sit on top), or whose top row, not named by the next card started, was already finished when the record was
 * made: its ticking merge (doneAt: Map id → ms) came at or before the record (a list printed on a checkout that had
 * not pulled the tick). A top merged any time after the record was still a card to take, so a later start counts as
 * not taken. Both skips are marked unjudged, with why ('no-github' | 'top-done').
 * → { days: [{ day, top, started: { row, number } | null, taken: bool | null, unjudged: false | why }], recorded,
 *     compared, taken, unjudged }
 */
export function topCardTaken(records, prs, { repo, from, to, doneAt = new Map() }) {
  const mine = records.filter((r) => r.repo.toLowerCase() === str(repo).toLowerCase() && inWindow(r.at, { from, to })).sort((a, b) => a.at - b.at);
  const firstOfDay = new Map();
  for (const r of mine) { const d = localDay(new Date(r.at)); if (!firstOfDay.has(d)) firstOfDay.set(d, r); }
  const started = prs.map((p) => ({ number: p.number, at: readTime(p.createdAt, to), rows: rowsNamed(p.body) }))
    .filter((p) => p.at !== null && p.rows.length).sort((a, b) => a.at - b.at || a.number - b.number);
  // The first pull request to name each row: a later one naming it (a replacement, a follow-up) did not start it.
  const firstPr = new Map();
  for (const p of started) for (const id of p.rows) if (!firstPr.has(id)) firstPr.set(id, p.number);
  // The rows a pull request started that this record offered: on its ready list, not done when the pull request
  // opened, and named by no earlier pull request.
  const startable = (p, rec) => p.rows.filter((id) => rec.ready.includes(id) && firstPr.get(id) === p.number
    && !(doneAt.has(id) && doneAt.get(id) <= p.at));
  const days = [];
  for (const [day, r] of firstOfDay) {
    if (!r.prsKnown) { days.push({ day, top: r.top, started: null, taken: null, unjudged: 'no-github' }); continue; }
    let next = null;
    if (r.top) for (const p of started) { if (p.at < r.at) continue; const ids = startable(p, r); if (ids.length) { next = { ...p, rows: ids }; break; } }
    const s = next ? { row: next.rows[0], number: next.number, rows: next.rows } : null;
    const done = r.top ? doneAt.get(r.top) : undefined;
    // Stale only when the top was merged by the time of the record; a top the next card named is taken either way.
    if (!(s && s.rows.includes(r.top)) && done !== undefined && done <= r.at) {
      days.push({ day, top: r.top, started: s, taken: null, unjudged: 'top-done' });
      continue;
    }
    days.push({ day, top: r.top, started: s, taken: r.top && s ? s.rows.includes(r.top) : null, unjudged: false });
  }
  const compared = days.filter((d) => d.taken !== null);
  return { days, recorded: days.length, compared: compared.length, taken: compared.filter((d) => d.taken).length, unjudged: days.filter((d) => d.unjudged).length };
}

// An end time is read as given: a merge or close after the window still ends a span that began inside it.
const endTime = (v) => pastTime(v, Infinity);

/**
 * When each pull request but a roadmap tick (next/common.mjs isBuildingPr: what counts against Rule 35's caps) was
 * open: from createdAt to mergedAt, or to closedAt for one closed unmerged; end null while it is still open. One with
 * no readable opening, or closed with no readable close time, can't be placed and is named in `unplaced`.
 * → { spans: [{ number, start, end, rows }], unplaced: [number] }
 */
export function openSpans(prs, { to }) {
  const seen = new Set();
  const spans = [];
  const unplaced = [];
  for (const p of prs) {
    if (seen.has(p.number) || !isBuildingPr(p)) continue;
    seen.add(p.number);
    const start = readTime(p.createdAt, to);
    if (start === null && endTime(p.createdAt) !== null) continue; // opened after the window: outside it, not a gap
    const merged = endTime(p.mergedAt);
    const open = str(p.state).toUpperCase() === 'OPEN';
    const end = merged ?? (open ? null : endTime(p.closedAt));
    if (start === null || (end === null && !open)) { unplaced.push(p.number); continue; }
    spans.push({ number: p.number, start, end, rows: rowsNamed(p.body) });
  }
  return { spans, unplaced: unplaced.sort((a, b) => a - b) };
}

const openAt = (spans, t) => spans.filter((s) => s.start <= t && (s.end === null || t < s.end));

/**
 * Free slots left idle (O9, Rule 35's caps): the front door judged against what ready.mjs itself told it to start. For
 * each local day with a ready.mjs record for `repo`, the day's last record is the day's final look; its `start` list is
 * what the "how to run" line said to start now, already sized by the cap and by Rule 35's file rules (a row it said to
 * wait on is never on it). A row on that list is unstarted when no pull request opened from the look to the day's end
 * names it and it was not already done by then (doneAt: Map id → ms of its ticking merge, as topCardTaken reads it).
 * Every pull request opened after the look takes a slot, for a listed row, another row or none, so idle row-days =
 * min(unstarted rows, cap − pull requests open at the look − pull requests opened after it that day), never below 0
 * (a close later that day is not counted as freeing a slot). Not judged, never guessed: a day whose last record has no `start` (written before ready.mjs
 * recorded it), one made without reading GitHub, and a day not over yet.
 * → { days: [{ day, start: [id], idle: [id], unjudged: false | 'no-start' | 'no-github' | 'not-over' }], recorded,
 *     judged, idleRowDays, daysWithIdle }
 */
export function idleSlots(records, prs, { repo, from, to, doneAt = new Map(), cap = CAPS.editingPerProject }) {
  const { spans } = openSpans(prs, { to });
  const lastOfDay = new Map();
  for (const r of records.filter((x) => x.repo.toLowerCase() === str(repo).toLowerCase() && inWindow(x.at, { from, to })).sort((a, b) => a.at - b.at)) lastOfDay.set(localDay(new Date(r.at)), r);
  const days = [];
  for (const [day, r] of lastOfDay) {
    const dayEnd = addDays(dayStart(day), 1).getTime();
    const skip = !Array.isArray(r.start) ? 'no-start' : !r.prsKnown ? 'no-github' : dayEnd > to.getTime() ? 'not-over' : false;
    if (skip) { days.push({ day, start: r.start ?? [], idle: [], unjudged: skip }); continue; }
    // Every pull request opened after the look takes a slot, for a listed row, another row or none; the open ones at
    // the look already hold theirs. Idle is the unstarted listed rows, up to the slots still free.
    const later = spans.filter((s) => s.start >= r.at && s.start < dayEnd);
    const taken = new Set(later.flatMap((s) => s.rows));
    const running = openAt(spans, r.at).length;
    const free = Math.max(0, cap - running - later.length);
    const unstarted = r.start.filter((id) => !taken.has(id) && !(doneAt.has(id) && doneAt.get(id) < dayEnd));
    days.push({ day, start: r.start, running, started: later.length, free, idle: unstarted.slice(0, free), unjudged: false });
  }
  const judged = days.filter((d) => !d.unjudged);
  return { days, recorded: days.length, judged: judged.length, idleRowDays: judged.reduce((n, d) => n + d.idle.length, 0), daysWithIdle: judged.filter((d) => d.idle.length).length };
}

/**
 * Over the cap (O9, Rule 35's caps): each local day of the window on which more pull requests that count as editing
 * work (openSpans) were open at the same moment than the cap of 3 per project. The peak is read at the day's start and
 * at each opening during the day, the only moments the count can rise.
 * → { days: [{ day, peak, prs: [number] }], peak: the window's highest count, considered, unplaced }
 */
export function overCap(prs, { from, to, cap = CAPS.editingPerProject }) {
  const { spans, unplaced } = openSpans(prs, { to });
  const days = [];
  let top = 0;
  for (let d = dayStart(localDay(from)); d.getTime() < to.getTime(); d = addDays(d, 1)) {
    const s = d.getTime();
    const e = Math.min(addDays(d, 1).getTime(), to.getTime());
    const live = spans.filter((x) => x.start < e && (x.end === null || x.end > s));
    let peak = [];
    for (const t of [s, ...live.map((x) => x.start).filter((t) => t >= s && t < e)]) {
      const now = openAt(live, t);
      if (now.length > peak.length) peak = now;
    }
    top = Math.max(top, peak.length);
    if (peak.length > cap) days.push({ day: localDay(d), peak: peak.length, prs: peak.map((x) => x.number).sort((a, b) => a - b) });
  }
  return { days, peak: top, considered: spans.length, unplaced };
}
