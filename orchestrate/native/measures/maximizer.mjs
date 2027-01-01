// O9 "Keeps going" (design v4 pillar P6, the Maximizer): the five measures the monthly scorecard counts for it. Pure
// functions over what scorecard.mjs reads (merged, opened and open pull requests, the roadmap rows and the top-card
// record ready.mjs writes); nothing here reads GitHub or writes anything. More work running at once is never counted
// as a fault here (the owner, 1 Jan 2027): there is no fixed count of helpers, so there is no "over the cap" measure.
//
//   mergeWaitFromReady(prs, { from, to, rows, doneAt })  each merge in the window: from ready to merged; over 30
//                    minutes counts unless a named reason excuses it (the owner's yes, a held row, an after: row not
//                    done yet)
//   duplicateBuilds(prs, { from, to })                   rows named by two or more open or merged pull requests
//   goToLive(rows, merged, { repo, from, to })           rows done in the window: from the go date in the trigger to
//                    the merge that ticked the row
//   topCardTaken(records, prs, { repo, from, to })       per day: every top row the list said to start was started, nothing off the list
//   readTopRecords(text)                                 the record file's lines (ready.mjs topRecordLine writes them)
//   openSpans(prs, { to })                               when each pull request but a roadmap tick was open
//   idleReady(records, prs, { repo, from, to, doneAt })  ready work left idle: every row ready.mjs said to start now
//                    (its recorded `start` list) that nothing started by the day's end, with no ceiling

import { isStampStatus, checkState } from '../../ao/gate/github.mjs';
import { approvalComment, rowsNamed } from '../review/merge-pr.mjs';
import { TICK_BRANCH_PREFIX } from '../review/after-merge-check.mjs';
import { afterOf, isDay, isPlaceholder } from '../../../scripts/blueprint/rules.mjs';
import { pastTime } from '../../shared/still-waiting.mjs';
import { DAY_MS, addDays, dayStart, localDay, median } from './common.mjs';
import { isBuildingPr } from '../next/common.mjs';

/**
 * A merge that waited longer than this after it was ready counts against O9, unless a named reason excuses it. 30
 * minutes is the owner's number (1 Jan 2027, down from 4 hours), not a measurement.
 */
export const OVER_MS = 30 * 60_000;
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
 *     left: [{ number, why }], readyAfterMerge: [number], missingAfter: [{ number, row, after }] (over OVER_MS, not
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
      records.push({ at, repo: str(x.repo), top: x.top ? str(x.top) : null, ready: Array.isArray(x.ready) ? x.ready.map(str) : [], start: Array.isArray(x.start) ? x.start.map(str) : null, prsKnown: x.prsKnown === true });    } catch { bad += 1; }
  }
  return { records, bad };
}

/**
 * Top card taken (O9), judged over the whole day and in no order: the most valuable ready work the list offered was
 * started, and nothing the list was holding back was started instead. With no fixed count, every row that shares no
 * file starts at once, so which pull request opens first is noise; and ready.mjs is run many times a day, so every
 * record line ("look") of the day counts, not the first.
 *
 * A look counts when it read GitHub (prsKnown) and carries a start list. It OFFERS its top row when that row is on its
 * own start list and was not already finished when the look was made (doneAt, a list printed on a
 * checkout that had not pulled the tick). An offered top is STARTED when a pull request naming it opens from that look
 * to the day's end, before or after any other pull request. A pull request is OFF THE LIST when the row it starts (it
 * is the first to name the row, which was not done by then) was not on the start list of the last counted look before
 * it, that list named other rows, and no pull request merged between that look and its opening: a merge makes
 * merge-pr.mjs print a fresh list that writes no record line, so after one the start is not judged against a stale list.
 *
 * taken: every top offered that day was started, and nothing was started off the list.
 * not taken: an offered top was not started by the day's end, or something was started off the list.
 * not judged: no look that day offered its top (the list held it back, whatever the reason, or nothing was ready) and
 *   nothing was started off the list ('none-offered'); no look read GitHub ('no-github'); no look carries a start list
 *   ('no-start'); the day is not over ('not-over').
 * So doing exactly what the list says is never "not taken": starting the rows on the start list, in any order, with
 * a top row the list holds back left alone, is taken or not judged.
 * → { days: [{ day, looks, tops: [{ row, number | null }], offList: [{ row, number }], taken: bool | null,
 *     unjudged: false | why }], recorded, compared, taken, unjudged }
 */
export function topCardTaken(records, prs, { repo, from, to, doneAt = new Map() }) {
  const mine = records.filter((r) => r.repo.toLowerCase() === str(repo).toLowerCase() && inWindow(r.at, { from, to })).sort((a, b) => a.at - b.at);
  const byDay = new Map();
  for (const r of mine) { const d = localDay(new Date(r.at)); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(r); }
  const opened = prs.map((p) => ({ number: p.number, at: readTime(p.createdAt, to), rows: rowsNamed(p.body) }))
    .filter((p) => p.at !== null && p.rows.length).sort((a, b) => a.at - b.at || a.number - b.number);
  // The first pull request to name each row: a later one naming it (a replacement, a follow-up) did not start it.
  const firstPr = new Map();
  for (const p of opened) for (const id of p.rows) if (!firstPr.has(id)) firstPr.set(id, p.number);
  const merges = prs.map((p) => readTime(p.mergedAt, to)).filter((t) => t !== null).sort((a, b) => a - b);
  const mergedBetween = (a, b) => merges.some((t) => t > a && t <= b);
  const days = [];
  for (const [day, all] of byDay) {
    const dayEnd = addDays(dayStart(day), 1).getTime();
    const looks = all.filter((r) => r.prsKnown && Array.isArray(r.start));
    const skip = !all.some((r) => r.prsKnown) ? 'no-github' : !looks.length ? 'no-start' : dayEnd > to.getTime() ? 'not-over' : false;
    if (skip) { days.push({ day, looks: all.length, tops: [], offList: [], taken: null, unjudged: skip }); continue; }
    const today = opened.filter((p) => p.at >= looks[0].at && p.at < dayEnd);
    // Each row a look offered as its top, from the first look that offered it.
    const tops = [];
    for (const r of looks) {
      if (!r.top || !r.start.includes(r.top) || tops.some((t) => t.row === r.top)) continue;
      if (doneAt.has(r.top) && doneAt.get(r.top) <= r.at) continue;
      tops.push({ row: r.top, number: today.find((p) => p.at >= r.at && p.rows.includes(r.top))?.number ?? null });
    }
    const offList = [];
    for (const p of today) {
      const look = looks.filter((r) => r.at <= p.at).at(-1);
      if (!look.start.length || mergedBetween(look.at, p.at)) continue;
      for (const id of p.rows) {
        if (firstPr.get(id) !== p.number || (doneAt.has(id) && doneAt.get(id) <= p.at) || look.start.includes(id)) continue;
        offList.push({ row: id, number: p.number });
      }
    }
    if (!tops.length && !offList.length) { days.push({ day, looks: all.length, tops, offList, taken: null, unjudged: 'none-offered' }); continue; }
    days.push({ day, looks: all.length, tops, offList, taken: tops.every((t) => t.number !== null) && !offList.length, unjudged: false });
  }
  const compared = days.filter((d) => d.taken !== null);
  return { days, recorded: days.length, compared: compared.length, taken: compared.filter((d) => d.taken).length, unjudged: days.filter((d) => d.unjudged).length };
}

// An end time is read as given: a merge or close after the window still ends a span that began inside it.
const endTime = (v) => pastTime(v, Infinity);

/**
 * When each pull request but a roadmap tick (next/common.mjs isBuildingPr: what counts as editing work) was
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

/**
 * Ready work left idle (O9): the front door judged against what ready.mjs itself told it to start. For each local day
 * with a ready.mjs record for `repo`, the day's last record is the day's final look; its `start` list is what the "how
 * to run" line said to start now: every ready row shown to share no file with running work or with the others, with
 * no fixed count (a row it said to wait on is never on it). Every row on
 * that list counts as idle when no pull request opened from the look to the day's end names it and it was not already
 * done by then (doneAt: Map id → ms of its ticking merge, as topCardTaken reads it). There is no ceiling: six rows
 * listed and none started is six idle row-days. Not judged, never guessed: a day whose last record has no `start`
 * (written before ready.mjs recorded it), one made without reading GitHub, and a day not over yet.
 * → { days: [{ day, start: [id], idle: [id], unjudged: false | 'no-start' | 'no-github' | 'not-over' }], recorded,
 *     judged, idleRowDays, daysWithIdle, unplaced: [number] (no readable opening or closing time: not seen as a start) }
 */
export function idleReady(records, prs, { repo, from, to, doneAt = new Map() }) {
  const { spans, unplaced } = openSpans(prs, { to });
  const lastOfDay = new Map();
  for (const r of records.filter((x) => x.repo.toLowerCase() === str(repo).toLowerCase() && inWindow(x.at, { from, to })).sort((a, b) => a.at - b.at)) lastOfDay.set(localDay(new Date(r.at)), r);
  const days = [];
  for (const [day, r] of lastOfDay) {
    const dayEnd = addDays(dayStart(day), 1).getTime();
    const skip = !Array.isArray(r.start) ? 'no-start' : !r.prsKnown ? 'no-github' : dayEnd > to.getTime() ? 'not-over' : false;
    if (skip) { days.push({ day, start: r.start ?? [], idle: [], unjudged: skip }); continue; }
    const taken = new Set(spans.filter((s) => s.start >= r.at && s.start < dayEnd).flatMap((s) => s.rows));
    const idle = r.start.filter((id) => !taken.has(id) && !(doneAt.has(id) && doneAt.get(id) < dayEnd));
    days.push({ day, start: r.start, idle, unjudged: false });
  }
  const judged = days.filter((d) => !d.unjudged);
  return { days, recorded: days.length, judged: judged.length, idleRowDays: judged.reduce((n, d) => n + d.idle.length, 0), daysWithIdle: judged.filter((d) => d.idle.length).length, unplaced };
}

