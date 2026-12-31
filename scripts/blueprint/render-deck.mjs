#!/usr/bin/env node
// render-deck.mjs — the Blueprint as a numbered slide deck in the owner's design, built from the same fact files as
// render-blueprint.mjs (docs/blueprint/: blueprint.yaml, decided.yaml, exit-tests.yaml, rows/, and the optional
// scoping.yaml).
//
// WHY. The owner reads a Blueprint best as white numbered sheets on graph paper, each with a header row, corner
// registration marks and a title block, and real diagrams instead of bullet stand-ins. This draws that deck from the
// data, never by hand, so it can't drift from the phone view: it imports render-blueprint.mjs's reader and model and
// copies neither. Like that page, every string from a fact file is escaped (data never becomes page code), and the
// output is byte-identical for the same input: it reads no clock and names no commit, so it can be saved in the repo.
//
// DESIGN (the owner's rules): paper #F8F8F4 with a 24px grid, white sheets, ink #1A1A1A, meta #6B6B66, hairline
// #D4D4CE, highlighter #D5F860 used sparingly; 1px lines, no rounded corners, no shadows. Inter for all text;
// JetBrains Mono ONLY in the sheet header row and the title block (selftest-deck.sh checks the CSS for it). Fonts load
// from Google Fonts as in the owner's design; offline, the page falls back to the system sans and mono. No scripts.
//
// SHEETS, in order, each drawn only when its data exists: cover · where we are · what's next · waiting on you ·
// [scoping: journey · build from · fixes and additions · mistakes · structure · questions for you] · the loop ·
// modules map · roadmap by module · objectives and rules · not doing · competitors · gap matrix · research · exit
// tests. Every sheet is numbered and carries a title block (product, sheet name, as-of, sheet n / N).
//
// Usage:  node scripts/blueprint/render-deck.mjs <product-root> [--out <file>]
//   --out   where the deck goes (default: <product-root>/docs/blueprint/BLUEPRINT-deck.html)
// Exit:   0 = deck written · 2 = setup error or invalid data (schema-check.mjs runs first, as for the page builder)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml, YamlLiteError } from './yaml-lite.mjs';
import { OLDER_THAN_DAYS, isFilledItem, isPlaceholder } from './rules.mjs';
import { MARK, stampDeck } from './deck-check.mjs';
import { scopingItemProblems } from './schema-check.mjs';
import { NUMBERS_LABEL } from './numbers-check.mjs';
import {
  loadData, buildModel, esc, str, list, isDay, fmtDay, LIGHTS, healthCounts, researchFields, rowWhen,
  statusText, partCounts, heldText, filled, sizeOrNot, ownerAskText, servesText, SIDE_QUESTS, LADDER_LEAD, LADDER_NOTE,
  CONFLICTS_LEAD,
} from './render-blueprint.mjs';

function setupError(msg) {
  console.error(`render-deck: ${msg}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { root: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') {
      if (i + 1 >= argv.length) setupError('--out needs a value');
      opts.out = argv[++i];
    } else if (a.startsWith('--')) setupError(`unknown option ${a}`);
    else if (opts.root === null) opts.root = a;
    else setupError(`unexpected argument ${a}`);
  }
  if (!opts.root) setupError('usage: render-deck.mjs <product-root> [--out <file>]');
  opts.root = path.resolve(opts.root);
  opts.out = path.resolve(opts.out || deckPath(opts.root));
  return opts;
}

// The optional scoping file. Absent, or its ask still the template's placeholder → no scoping sheets.
function loadScoping(root) {
  const file = path.join(root, 'docs', 'blueprint', 'scoping.yaml');
  if (!fs.existsSync(file)) return null;
  let s;
  try { s = parseYaml(fs.readFileSync(file, 'utf8'), 'docs/blueprint/scoping.yaml'); } catch (e) {
    if (e instanceof YamlLiteError) setupError(e.message);
    throw e;
  }
  if (!s || typeof s !== 'object' || !str(s.ask).trim() || isPlaceholder(s.ask)) return null;
  // A list item still holding the template's placeholders is not drawn.
  // Drawn: an item someone wrote, with no problem (schema-check warns about the rest; the deck leaves them out).
  const keep = (k) => list(s[k]).filter((item) => isFilledItem(item) && !scopingItemProblems(k, item).length);
  return {
    ask: str(s.ask), journey: keep('journey'), buildFrom: keep('build_from'), fixes: keep('fixes'),
    mistakes: keep('mistakes'), structure: keep('structure'), questions: keep('questions'),
  };
}

// ── small builders ───────────────────────────────────────────────────────────────────────────────────────────
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const count = (n) => (n < WORDS.length ? WORDS[n] : String(n));
const pad = (n) => String(n).padStart(2, '0');
const lab = (t) => `<p class="lab">${esc(t)}</p>`;
const ul = (items) => (items.length ? `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '');
const tbl = (head, rows, cls = '') => `<table${cls ? ` class="${cls}"` : ''}><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.join('')}</table>`;
const tr = (cells) => `<tr>${cells.map((c) => (typeof c === 'object' ? `<td class="${c.cls}">${c.html}</td>` : `<td>${c}</td>`)).join('')}</tr>`;
const num = (html) => ({ cls: 'n', html });
const chip = (l) => (l.cls === 'red' ? `<mark>${l.sym} ${l.word}</mark>` : `${l.sym} ${l.word}`);
const STATUS_ORDER = ['building', 'planned', 'parked', 'not done', 'dropped', 'done'];
const statusRank = (r) => { const i = STATUS_ORDER.indexOf(str(r.status)); return i < 0 ? STATUS_ORDER.length : i; };
const byId = (a, b) => (str(a.id) < str(b.id) ? -1 : str(a.id) > str(b.id) ? 1 : 0);

// wrap(): text → at most `max` lines of about `width` characters, breaking at spaces; an overflow ends in "…".
function wrap(text, width, max) {
  const words = str(text).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if (`${cur} ${w}`.length <= width) cur = `${cur} ${w}`;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > max) {
    const kept = lines.slice(0, max);
    kept[max - 1] = `${kept[max - 1].slice(0, Math.max(1, width - 1))}…`;
    return kept;
  }
  return lines;
}
const f1 = (n) => (Math.round(n * 10) / 10).toString();
// Each diagram defines its own arrowhead under its own id: a shared id would point every diagram at the first one.
const arrow = (id) => `<defs><marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0L8 4L0 8" fill="none" stroke="#1A1A1A"/></marker></defs>`;

// flow(): steps drawn left to right as boxes joined by arrows, up to six a row; a new row starts under the last.
// Each step: { n, name, sub }.
function flow(steps, label, mid) {
  const W = 1060, GAP = 36, ROWGAP = 44;
  const per = Math.min(6, steps.length);
  const w = (W - (per - 1) * GAP) / per;
  const chars = Math.max(10, Math.floor((w - 24) / 7.4));
  const boxes = steps.map((st) => ({ st, name: wrap(st.name, chars, 3), sub: wrap(st.sub, chars + 3, 2) }));
  const h = 30 + 17 * Math.max(...boxes.map((b) => b.name.length)) + 15 * Math.max(0, ...boxes.map((b) => b.sub.length)) + 12;
  const rows = Math.ceil(steps.length / per);
  const H = rows * h + (rows - 1) * ROWGAP + 2;
  const out = [`<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">${arrow(mid)}`];
  boxes.forEach((b, i) => {
    const r = Math.floor(i / per), c = i % per;
    const x = c * (w + GAP), y = 1 + r * (h + ROWGAP);
    out.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${h}" fill="#fff" stroke="#1A1A1A"/>`);
    out.push(`<text x="${f1(x + 12)}" y="${f1(y + 20)}" font-size="11" fill="#6B6B66">${esc(b.st.n)}</text>`);
    b.name.forEach((ln, k) => out.push(`<text x="${f1(x + 12)}" y="${f1(y + 40 + k * 17)}" font-size="13" font-weight="600">${esc(ln)}</text>`));
    const sy = y + 40 + b.name.length * 17 + 2;
    b.sub.forEach((ln, k) => out.push(`<text x="${f1(x + 12)}" y="${f1(sy + k * 15)}" font-size="11.5" fill="#6B6B66">${esc(ln)}</text>`));
    if (i + 1 < boxes.length) {
      if (c + 1 < per) {
        out.push(`<line x1="${f1(x + w)}" y1="${f1(y + h / 2)}" x2="${f1(x + w + GAP - 3)}" y2="${f1(y + h / 2)}" stroke="#1A1A1A" marker-end="url(#${mid})"/>`);
      } else {
        const cx = x + w / 2, nx = w / 2, by = y + h;
        out.push(`<path d="M${f1(cx)} ${f1(by)} V${f1(by + ROWGAP / 2)} H${f1(nx)} V${f1(by + ROWGAP - 3)}" fill="none" stroke="#1A1A1A" marker-end="url(#${mid})"/>`);
      }
    }
  });
  out.push('</svg>');
  return out.join('');
}

// The edges that close a loop: a depth-first walk from the parts nothing feeds (or from the first part, when every
// part is fed), then from any part not yet reached, in file order; an edge back to a part still on the walk's path
// closes a loop. → a Set of "from→to" keys.
function loopEdges(ids, feedsOf) {
  const fed = new Set(ids.flatMap((id) => feedsOf.get(id)));
  const starts = ids.filter((id) => !fed.has(id));
  const order = [...(starts.length ? starts : ids.slice(0, 1)), ...ids];
  const state = new Map(); // 1 = on the path, 2 = done
  const back = new Set();
  const walk = (id) => {
    state.set(id, 1);
    for (const f of feedsOf.get(id)) {
      if (state.get(f) === 1) back.add(`${id}→${f}`);
      else if (!state.has(f)) walk(f);
    }
    state.set(id, 2);
  };
  for (const id of order) if (!state.has(id)) walk(id);
  return back;
}

// layered(): parts placed in columns by the longest chain that leads to them (a part sits right of every part that
// feeds it), arrows from each part to the parts it feeds. The edges that close a loop are left out of the placing and
// drawn dashed, so a loop spreads across columns instead of piling up at the end.
function layered(parts, label, mid) {
  const ids = parts.map((p) => str(p.id));
  const known = new Set(ids);
  const feedsOf = new Map(parts.map((p) => [str(p.id), list(p.feeds).map(str).filter((f) => known.has(f) && f !== str(p.id))]));
  const back = loopEdges(ids, feedsOf);
  // Longest path over what is left, which has no loops: settle a part once everything feeding it is settled.
  const level = new Map(ids.map((id) => [id, 0]));
  const waiting = new Map(ids.map((id) => [id, 0]));
  for (const id of ids) for (const f of feedsOf.get(id)) if (!back.has(`${id}→${f}`)) waiting.set(f, waiting.get(f) + 1);
  const ready = ids.filter((id) => waiting.get(id) === 0);
  while (ready.length) {
    const id = ready.shift();
    for (const f of feedsOf.get(id)) {
      if (back.has(`${id}→${f}`)) continue;
      level.set(f, Math.max(level.get(f), level.get(id) + 1));
      waiting.set(f, waiting.get(f) - 1);
      if (waiting.get(f) === 0) ready.push(f);
    }
  }
  // At most MAXC columns; a longer chain wraps onto a new band of columns below, so boxes never get too narrow.
  const MAXC = 5;
  const cols = Math.min(MAXC, Math.max(...level.values()) + 1);
  const W = 1060, GAP = 60, VGAP = 20, BANDGAP = 40;
  const w = Math.min(240, (W - (cols - 1) * GAP) / cols);
  const chars = Math.max(10, Math.floor((w - 24) / 7.2));
  const boxes = parts.map((p) => ({ p, id: str(p.id), name: wrap(p.name, chars, 2), line: wrap(p.line, chars + 4, 2) }));
  const h = 22 + 17 * Math.max(...boxes.map((b) => b.name.length)) + 15 * Math.max(0, ...boxes.map((b) => b.line.length)) + 10;
  const slot = new Map();
  const span = cols > 1 ? (W - w) / (cols - 1) : 0;
  const bandOf = (b) => Math.floor(level.get(b.id) / MAXC);
  const bands = Math.max(...boxes.map(bandOf)) + 1;
  const deep = Array.from({ length: bands }, () => Array(cols).fill(0)); // how many boxes each band's column holds
  for (const b of boxes) deep[bandOf(b)][level.get(b.id) % MAXC]++;
  // A loop's closing edges run in lanes under the band they leave from, inside the drawing: each band gets room below
  // its boxes for one lane per closing edge.
  const LANE0 = 16, LSTEP = 10;
  const loopsFrom = Array.from({ length: bands }, () => []);
  for (const b of boxes) for (const f of feedsOf.get(b.id)) if (back.has(`${b.id}→${f}`)) loopsFrom[bandOf(b)].push(`${b.id}→${f}`);
  const laneRoom = (k) => (loopsFrom[k].length ? LANE0 + LSTEP * (loopsFrom[k].length - 1) + 8 : 0);
  const bandBoxes = (k) => Math.max(...deep[k]) * (h + VGAP) - VGAP; // the height of a band's boxes
  const bandTop = [0];
  for (let k = 1; k < bands; k++) bandTop.push(bandTop[k - 1] + bandBoxes(k - 1) + laneRoom(k - 1) + BANDGAP);
  const placed = Array.from({ length: bands }, () => Array(cols).fill(0));
  for (const b of boxes) {
    const band = bandOf(b), col = level.get(b.id) % MAXC;
    slot.set(b.id, { x: col * span, y: 1 + bandTop[band] + placed[band][col] * (h + VGAP), c: level.get(b.id), band });
    placed[band][col]++;
  }
  const H = bandTop[bands - 1] + bandBoxes(bands - 1) + laneRoom(bands - 1) + 2;
  const out = [`<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">${arrow(mid)}`];
  for (const b of boxes) {
    const s = slot.get(b.id);
    for (const f of list(b.p.feeds).map(str)) {
      const t = slot.get(f);
      if (!t || f === b.id) continue;
      // A loop's closing edge is dashed and runs down into its lane, along it, and up into the part it returns to;
      // every other edge runs to a later column (longest-path placing).
      const lane = loopsFrom[s.band].indexOf(`${b.id}→${f}`);
      if (lane >= 0) {
        const laneY = 1 + bandTop[s.band] + bandBoxes(s.band) + LANE0 + LSTEP * lane;
        out.push(`<path d="M${f1(s.x + w / 2 + 8)} ${f1(s.y + h)} V${f1(laneY)} H${f1(t.x + w / 2 - 8)} V${f1(t.y + h + 3)}" fill="none" stroke="#1A1A1A" stroke-dasharray="4 3" marker-end="url(#${mid})"/>`);
      } else if (t.band !== s.band) out.push(`<line x1="${f1(s.x + w / 2)}" y1="${f1(s.y + h)}" x2="${f1(t.x + w / 2)}" y2="${f1(t.y - 3)}" stroke="#1A1A1A" marker-end="url(#${mid})"/>`);
      else out.push(`<line x1="${f1(s.x + w)}" y1="${f1(s.y + h / 2)}" x2="${f1(t.x - 3)}" y2="${f1(t.y + h / 2)}" stroke="#1A1A1A" marker-end="url(#${mid})"/>`);
    }
  }
  for (const b of boxes) {
    const { x, y } = slot.get(b.id);
    out.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${h}" fill="#fff" stroke="#1A1A1A"/>`);
    b.name.forEach((ln, k) => out.push(`<text x="${f1(x + 12)}" y="${f1(y + 22 + k * 17)}" font-size="13" font-weight="600">${esc(ln)}</text>`));
    const ly = y + 22 + b.name.length * 17;
    b.line.forEach((ln, k) => out.push(`<text x="${f1(x + 12)}" y="${f1(ly + k * 15)}" font-size="11.5" fill="#6B6B66">${esc(ln)}</text>`));
  }
  out.push('</svg>');
  return out.join('');
}

// ── the sheets ───────────────────────────────────────────────────────────────────────────────────────────────
// Each sheet: { section, name, title, sub, body } — body is HTML, or a function of the final sheet list (the cover's
// contents need the numbers).
function sheets(m, data, scoping) {
  const S = [];
  // Ready, needs your go, held, waiting on you and late come from the page builder's model, so both pages agree.
  const late = list(m.late);
  const lateIds = new Set(late.map((r) => str(r.id)));
  const goCount = [...list(m.go?.ranked), ...list(m.go?.unsized)].filter((r) => filled(r.what)).length;
  const modName = new Map(m.modules.map((mod) => [str(mod.id), str(mod.name)]));
  const who = (id) => (modName.has(id) ? `${id} · ${modName.get(id)}` : id);
  // Template text still in angle brackets is not data yet: a fresh project's deck draws none of it.
  const real = (xs, key) => list(xs).filter((x) => x && typeof x === 'object' && filled(x[key]));
  const rows = real(data.rows, 'what');
  const steps = real(m.loop, 'name');
  const modules = real(m.modules, 'name');
  const lateTag = (r) => (lateIds.has(str(r.id)) ? '<mark>Late</mark> ' : '');

  // 1 · cover
  S.push({
    section: 'Cover', name: 'Cover', cover: true, title: m.title,
    sub: filled(m.read),
    body: (all) => {
      const B = [];
      if (scoping) B.push(`<p class="ask">${esc(scoping.ask)}</p>`);
      B.push('<div class="cols c2">');
      const said = (label, v) => (filled(v) ? `${lab(label)}<p>${esc(filled(v))}</p>` : '');
      B.push(`<div>${said('Goal', m.goal)}${said('For whom', m.forWhom)}</div>`);
      B.push(`<div>${said('Biggest risk', m.risk)}${['none', 'unreadable', 'ran'].includes(m.numbers.state) ? said(NUMBERS_LABEL, m.numbers.text) : ''}${lab('Sheets')}${ul(all.slice(1).map((s) => `<a href="#p-${pad(s.n)}">${pad(s.n)}</a> ${esc(s.name)}`))}</div>`);
      B.push('</div>');
      return B.join('');
    },
  });

  // 2 · where we are
  if (rows.length) {
    const h = healthCounts(m);
    const building = m.open.filter((r) => str(r.status) === 'building').sort(byId);
    const cell = (n, what, hl) => `<div${hl && n ? ' class="hl"' : ''}><span class="big">${n}</span><span class="small">${esc(what)}</span></div>`;
    const B = ['<div class="strip">',
      cell(m.done.length, 'done: rows finished', false),
      cell(building.length, 'building now', false),
      cell(goCount, 'needs your go', true),
      cell(late.length, 'late: past their date, not done', false),
      '</div><div class="cols c3">'];
    B.push(`<div>${lab('Building now')}${ul(building.map((r) => `${lateTag(r)}${esc(r.what)} <span class="id">${esc(r.id)}</span>`)) || '<p class="small">Nothing building.</p>'}</div>`);
    B.push(`<div>${lab(late.length ? 'Late' : 'Recently shipped')}${late.length
      ? ul(late.map((r) => `${esc(r.what)} <span class="id">${esc(r.id)} · due ${esc(fmtDay(r.date))}</span>`))
      : ul(m.recentlyShipped.map((r) => `${esc(r.what)} <span class="id">${esc(r.id)}</span>`)) || '<p class="small">No row marked done with a date yet.</p>'}</div>`);
    const lit = (l, n) => (l.cls === 'red' && n ? `<mark>${l.sym} ${l.word}: ${n}</mark>` : `${l.sym} ${l.word}: ${n}`);
    B.push(`<div>${lab('Module lights')}${ul([lit(LIGHTS.green, h.green), lit(LIGHTS.amber, h.amber), lit(LIGHTS.red, h.red), lit(LIGHTS.none, h.none)])}</div></div>`);
    S.push({ section: 'Status', name: 'Where we are', title: 'Where we are', sub: 'Counted from the row files.', body: B.join('') });
  }

  // 3 · what's next: ready to build, ranked (late first), then the rows held back and the side quests (open rows that
  // serve no objective, D-052), all from the page builder's model
  const ready = { ranked: real(m.ready?.ranked, 'what'), unsized: real(m.ready?.unsized, 'what') };
  const held = real(m.held, 'what');
  const sideQuests = real(m.sideQuests, 'what');
  if (ready.ranked.length || ready.unsized.length || held.length || sideQuests.length) {
    const B = [];
    if (ready.ranked.length) {
      B.push(tbl(['#', 'Ready to build', 'ID', 'Module', 'Serves', 'Value · size', 'When'], ready.ranked.map((r, i) => tr([
        num(String(i + 1)), `${lateTag(r)}<b>${esc(r.what)}</b>`, num(esc(r.id)), esc(who(str(r.module))), esc(servesText(r) || 'nothing: a side quest'), num(esc(sizeOrNot(r))), esc(rowWhen(r)),
      ]))));
    } else if (!ready.unsized.length) B.push('<p class="small">Nothing is ready to build.</p>');
    const side = [];
    if (ready.unsized.length) side.push(`<div>${lab('Ready, not yet sized')}${ul(ready.unsized.map((r) => `${esc(r.what)} <span class="id">${esc(r.id)}</span>`))}</div>`);
    if (held.length) {
      side.push(`<div>${lab('Held, not ready yet')}${ul(held.map((r) => `${esc(r.what)} <span class="id">${esc(r.id)}</span>${heldText(r) ? ` <span class="small">${esc(heldText(r))}</span>` : ''}`))}</div>`);
    }
    if (sideQuests.length) side.push(`<div>${lab(SIDE_QUESTS)}${ul(sideQuests.map((r) => `${esc(r.what)} <span class="id">${esc(r.id)} · ${esc(str(r.status))}</span>`))}</div>`);
    if (side.length) B.push(`<div class="cols c${side.length}">${side.join('')}</div>`);
    S.push({ section: 'Next', name: "What's next", title: "What's next", sub: 'Ready rows by value for size: S counts 1, M 2, L 4. Late first.', body: B.join('') });
  }

  // 4 · waiting on you: every row not yet approved, and every row that names what you must give
  const waitingRows = real(m.waitingRows, 'what');
  const live = filled(m.waiting);
  if (waitingRows.length || live) {
    const B = [];
    if (waitingRows.length) {
      B.push(tbl(['ID', 'Waiting on you', 'Module', 'What you give'], waitingRows.map((r) => tr([
        num(esc(r.id)), `${lateTag(r)}<b>${esc(r.what)}</b>`, esc(who(str(r.module))), esc(ownerAskText(r)),
      ]))));
    }
    if (live) B.push(`<p class="note">Live list: ${esc(live)}</p>`);
    S.push({ section: 'Waiting on you', name: 'Waiting on you', title: 'Waiting on you', sub: waitingRows.length ? `${waitingRows.length} row${waitingRows.length === 1 ? '' : 's'}: your go, or something only you can give.` : '', body: B.join('') });
  }

  // 5 · scoping
  if (scoping) {
    const j = scoping.journey;
    if (j.length) {
      S.push({
        section: 'Scoping: journey', name: 'Journey', title: `${count(j.length)} step${j.length === 1 ? '' : 's'}, start to finish`, sub: '',
        body: flow(j.map((st) => ({ n: str(st.n), name: str(st.name), sub: str(st.leaves) })), 'The journey, start to finish', 'arrow-journey')
          + tbl(['Step', 'Name', 'You do', 'Leaves behind', 'Stops if'], j.map((st) => tr([num(esc(st.n)), `<b>${esc(st.name)}</b>`, esc(st.you_do), esc(st.leaves), esc(st.stops_if)])), 'gapt'),
      });
    }
    if (scoping.buildFrom.length) {
      S.push({
        section: 'Scoping: build from', name: 'Build from', title: 'Where each piece comes from', sub: 'What we start from, and what we take.',
        body: tbl(['Source', 'What we take', 'License', 'What it lacks'], scoping.buildFrom.map((b) => tr([`<b>${esc(b.name)}</b>`, esc(b.takes), num(esc(b.license)), esc(b.lacks)]))),
      });
    }
    if (scoping.fixes.length) {
      const col = (kind, title) => {
        const items = scoping.fixes.filter((f) => str(f.kind).trim() === kind);
        return `<div>${lab(title)}${ul(items.map((f) => `${esc(f.what)}${f.why ? ` <span class="small">${esc(f.why)}</span>` : ''}`)) || '<p class="small">None.</p>'}</div>`;
      };
      S.push({
        section: 'Scoping: fixes', name: 'Fixes and additions', title: 'What we fix and add', sub: 'Each item gets a test.',
        body: `<div class="cols c2">${col('fix', 'Fixes to what we take')}${col('add', 'Logic we add')}</div>`,
      });
    }
    if (scoping.mistakes.length) {
      const k = scoping.mistakes.length;
      S.push({
        section: 'Scoping: known errors', name: 'Mistakes to avoid', title: `${count(k)} mistake${k === 1 ? '' : 's'} we will not repeat`, sub: 'Each becomes a test or a hard stop.',
        body: tbl(['ID', 'Mistake', 'Seen in', 'Harm', 'Our guard'], scoping.mistakes.map((x, i) => tr([num(`K${pad(i + 1)}`), `<b>${esc(x.what)}</b>`, esc(x.source), esc(x.harm), esc(x.guard)]))),
      });
    }
    if (scoping.structure.length) {
      S.push({
        section: 'Scoping: structure', name: 'Structure', title: 'How the parts connect', sub: 'Each arrow: what a part hands on.',
        body: layered(scoping.structure, 'The main parts and what each feeds', 'arrow-structure')
          + tbl(['ID', 'Part', 'What it does', 'Feeds'], scoping.structure.map((p) => tr([num(esc(p.id)), `<b>${esc(p.name)}</b>`, esc(p.line), esc(list(p.feeds).join(', ') || '—')])), 'gapt'),
      });
    }
    if (scoping.questions.length) {
      S.push({
        section: 'Scoping: decisions', name: 'Questions for you', title: 'What I need from you', sub: 'Everything else gets decided and noted.',
        body: tbl(['#', 'Decision', 'Our pick', 'Why'], scoping.questions.map((q) => tr([num(esc(q.id)), `<b>${esc(q.question)}</b>`, esc(q.pick), esc(q.why)]))),
      });
    }
  }

  // 6 · the loop
  if (steps.length) {
    S.push({
      section: 'The loop', name: 'The loop', title: `${count(steps.length)} step${steps.length === 1 ? '' : 's'}, every time`, sub: 'Each step is owned by one module.',
      body: flow(steps.map((st) => ({ n: st.n, name: st.name, sub: who(st.owner) })), 'The loop, step by step', 'arrow-loop')
        + tbl(['Step', 'Name', 'Owned by', 'Supported by'], steps.map((st) => tr([num(esc(st.n)), `<b>${esc(st.name)}</b>`, esc(who(st.owner)), esc(st.supports.map(who).join(', ') || '—')])), 'gapt'),
    });
  }

  // 7 · modules map
  if (modules.length) {
    const B = [];
    for (const plane of m.planes) {
      const mine = modules.filter((x) => str(x.plane) === plane);
      if (!mine.length) continue;
      B.push(lab(filled(plane) || 'Modules'), '<div class="mods">');
      for (const mod of mine) {
        const parts = mod.parts.length ? `${mod.parts.length} part${mod.parts.length === 1 ? '' : 's'}: ${partCounts(mod)}` : 'No parts listed yet';
        B.push(`<div class="mod"><div class="mh"><span>${esc(mod.id)}</span><span>${chip(mod.light)}</span></div><b>${esc(mod.name)}</b><p class="small">${esc(mod.role)}</p><p class="small">${esc(parts)}</p></div>`);
      }
      B.push('</div>');
    }
    B.push(`<p class="key">● Green · ◐ Amber · ○ Red · ◌ Not scored. A module takes its worst part's light.</p>`);
    S.push({ section: 'Modules', name: 'Modules map', title: 'The modules', sub: 'One card per module, with its light.', body: B.join('') });
  }

  // 8 · roadmap by module: the rows the page shows; rows closed long ago fold into one line per module, as there
  const shown = real(m.shown, 'what');
  const older = real(m.older, 'what');
  if (rows.length) {
    const groups = [...modules.map((mod) => ({ id: str(mod.id), label: `${str(mod.id)} · ${str(mod.name)}` }))];
    const known = new Set(groups.map((g) => g.id));
    const others = [...new Set(rows.map((r) => str(r.module)).filter((id) => !known.has(id)))].sort();
    for (const id of others) groups.push({ id, label: id });
    const R = [];
    for (const g of groups) {
      const rs = shown.filter((r) => str(r.module) === g.id).sort((a, b) => statusRank(a) - statusRank(b) || byId(a, b));
      const folded = older.filter((r) => str(r.module) === g.id).length;
      if (!rs.length && !folded) continue;
      R.push(`<tr class="g"><td colspan="5">${esc(g.label)}</td></tr>`);
      for (const r of rs) {
        const lateMark = lateIds.has(str(r.id)) ? ' <mark>late</mark>' : '';
        R.push(tr([num(esc(r.id)), `<b>${esc(r.what)}</b>`, `${esc(statusText(r))}${lateMark}`, esc(rowWhen(r)), num(esc(sizeOrNot(r)))]));
      }
      if (folded) R.push(`<tr><td></td><td colspan="4" class="small">${folded} older row${folded === 1 ? '' : 's'}, closed more than ${OLDER_THAN_DAYS} days before the as-of day</td></tr>`);
    }
    S.push({ section: 'Roadmap', name: 'Roadmap by module', title: 'Roadmap by module', sub: `${m.open.length} open, ${m.done.length} done${older.length ? `, ${older.length} older folded` : ''}.`, body: tbl(['ID', 'Row', 'Status', 'Date or trigger', 'Value · size'], R, 'map') });
  }

  // 9 · objectives and rules
  const rules = real(data.decided.rules, 'name');
  const objectives = real(m.objectives, 'name');
  if (objectives.length || real(m.how, 'name').length || rules.length) {
    const B = [];
    if (objectives.length) B.push(tbl(['ID', 'Objective', 'Promise', 'Target', 'Measured by'], objectives.map((o) => tr([num(esc(o.id)), `<b>${esc(o.name)}</b>`, esc(o.promise), esc(o.target), esc(o.measured_by)]))));
    // Engineering objectives (D-058): below the outcomes, under their own label, never as the goal.
    const how = real(m.how, 'name');
    if (how.length) B.push(`<div class="cols c1">${lab('How we get there')}</div>`, tbl(['ID', 'Objective', 'Promise', 'Target', 'Measured by'], how.map((o) => tr([num(esc(o.id)), `<b>${esc(o.name)}</b>`, esc(o.promise), esc(o.target), esc(o.measured_by)]))));
    if (rules.length) B.push(`<div class="cols c1">${lab('Rules')}${ul(rules.map((r) => `<b>${esc(r.name)}</b> ${esc(r.text)} <span class="id">${esc(r.id)}</span>`))}</div>`);
    S.push({ section: 'Decided', name: 'Objectives and rules', title: 'Objectives and rules', sub: filled(m.goal), body: B.join('') });
  }

  // 9b · the ladder: which objective wins a conflict (decided.yaml, optional; D-057)
  if (m.ladder.length || m.conflicts.length) {
    const B = [];
    if (m.ladder.length) B.push(tbl(['#', 'Objective', 'Why it sits here'], m.ladder.map((r, i) => tr([num(String(i + 1)), `<b>${esc(r.label)}</b>`, esc(r.why)]))));
    if (m.conflicts.length) B.push(`<div class="cols c1">${lab(CONFLICTS_LEAD)}</div>`, tbl(['Conflict', 'Who wins', 'How'], m.conflicts.map((c) => tr([`<b>${esc(c.between)}</b>`, esc(c.wins), esc(c.how)]))));
    S.push({
      section: 'Decided', name: 'The ladder', title: 'When objectives conflict',
      sub: m.ladder.length ? `${LADDER_LEAD} ${m.ladder.map((r) => r.label).join(' > ')}. ${LADDER_NOTE}` : LADDER_NOTE,
      body: B.join(''),
    });
  }

  // 10 · not doing
  const notDoing = real(m.notDoing, 'what');
  if (notDoing.length) {
    S.push({
      section: 'Decided', name: 'Not doing', title: 'Not doing', sub: 'Ruled out on purpose, and what would reopen each.',
      body: tbl(['What', 'Why', 'Revisit if'], notDoing.map((n) => tr([`<b>${esc(n.what)}</b>`, esc(n.why), esc(n.revisit_if)]))),
    });
  }

  // 11 · competitors, then the gap matrix
  const comps = real(data.blueprint.competitors, 'name');
  if (comps.length) {
    S.push({
      section: 'Landscape', name: 'Competitors', title: 'Who else is out there', sub: '',
      body: tbl(['Name', 'Group', 'What they do', 'Last checked', 'Recheck by'], comps.map((c) => tr([`<b>${esc(c.name)}</b>`, esc(c.group), esc(c.one_liner), num(esc(fmtDay(c.last_checked))), num(esc(fmtDay(c.recheck_by)))]))),
    });
    const caps = real(m.capabilities, 'name');
    const stated = comps.filter((c) => list(c.does).length || list(c.partly).length);
    if (caps.length && stated.length) {
      const groups = [...new Set(comps.map((c) => str(c.group)))];
      const cell = (g, capId) => {
        const inG = comps.filter((c) => str(c.group) === g);
        if (!inG.some((c) => list(c.does).length || list(c.partly).length)) return '—';
        if (inG.some((c) => list(c.does).map(str).includes(capId))) return '●';
        if (inG.some((c) => list(c.partly).map(str).includes(capId))) return '◐';
        return '○';
      };
      const ours = (c) => ({ done: '● Built', building: '◐ Building', planned: '○ Planned' }[str(c.status)] || (c.status === 'no row' ? 'Not planned' : `○ ${str(c.status)}`));
      const R = caps.map((c) => {
        const cells = groups.map((g) => cell(g, str(c.id)));
        const gap = cells.includes('●') ? 'Out there' : cells.includes('◐') ? 'Partly out there' : 'Missing';
        return tr([`<b>${esc(c.name)}</b> <span class="id">${esc(c.id)}</span>`, ...cells.map((x) => ({ cls: 'dot', html: x })), gap === 'Missing' ? `<mark>${gap}</mark>` : gap, { cls: 'us', html: esc(ours(c)) }]);
      });
      S.push({
        section: 'Landscape', name: 'Gap matrix', title: 'Out there vs missing vs planned', sub: '● does it · ◐ partly · ○ doesn\'t · — not checked. Last column: ours.',
        body: tbl(['Capability', ...groups, 'Gap', m.title], R, 'gap'),
      });
    }
  }

  // 12 · research
  const research = list(m.research).filter((r) => filled(researchFields(r).finding));
  if (research.length) {
    S.push({
      section: 'Research', name: 'Research and sources', title: 'Research and sources', sub: 'Never deleted; a newer finding names the one it replaces.',
      body: tbl(['Date', 'Finding', 'Informs', 'Where', 'Superseded by'], research.map((r) => {
        const f = researchFields(r);
        return tr([num(esc(f.date ? fmtDay(f.date) : '—')), `<b>${esc(f.finding)}</b>`, esc(f.informs || '—'), esc(f.link || '—'), esc(f.superseded || '—')]);
      })),
    });
  }

  // 13 · exit tests
  const tests = real(data.exitTests.exit_tests, 'passes_when');
  if (tests.length) {
    const msName = new Map(m.milestones.map((ms) => [str(ms.id), str(ms.name)]));
    S.push({
      section: 'Exit tests', name: 'Exit tests', title: 'How we know a milestone is done', sub: 'A milestone ends when its test passes, never because a date arrived.',
      body: tbl(['Milestone', 'Passes when', 'Test'], tests.map((t) => tr([`<b>${esc(t.milestone)}</b>${msName.has(str(t.milestone)) ? ` ${esc(msName.get(str(t.milestone)))}` : ''}`, esc(t.passes_when), esc(t.test)]))),
    });
  }

  S.forEach((s, i) => { s.n = i + 1; });
  return S;
}

// ── the page ─────────────────────────────────────────────────────────────────────────────────────────────────
// Mono appears in exactly two rules: .hdr and .titleblock. selftest-deck.sh fails any other rule that names it.
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap');
:root{--paper:#F8F8F4;--ink:#1A1A1A;--meta:#6B6B66;--hair:#D4D4CE;--hl:#D5F860;--sheet:#FFFFFF}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:Inter,-apple-system,"Helvetica Neue",Helvetica,Arial,sans-serif;font-size:14.5px;line-height:1.5;-webkit-font-smoothing:antialiased;background-image:linear-gradient(to right,rgba(26,26,26,.035) 1px,transparent 1px),linear-gradient(to bottom,rgba(26,26,26,.035) 1px,transparent 1px);background-size:24px 24px}
.deck{max-width:1160px;margin:0 auto;padding:28px 18px 80px}
.sheet{background:var(--sheet);border:1px solid var(--ink);margin-bottom:26px;padding:0 48px 32px;position:relative}
.sheet:before,.sheet:after,.sheet .rm:before,.sheet .rm:after{content:"";position:absolute;width:14px;height:14px;border-color:var(--ink);border-style:solid}
.sheet:before{top:-8px;left:-8px;border-width:0 1px 1px 0}
.sheet:after{top:-8px;right:-8px;border-width:0 0 1px 1px}
.sheet .rm:before{bottom:-8px;left:-8px;border-width:1px 1px 0 0}
.sheet .rm:after{bottom:-8px;right:-8px;border-width:1px 0 0 1px}
.hdr{display:flex;justify-content:space-between;margin:0 -48px 28px;padding:10px 48px;border-bottom:1px solid var(--ink);font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--meta)}
.titleblock{display:grid;grid-template-columns:2fr 2fr 1fr 1fr;border:1px solid var(--ink);margin-top:32px;font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:11.5px}
.titleblock>div{padding:8px 12px;border-left:1px solid var(--ink)}
.titleblock>div:first-child{border-left:none}
.titleblock p{margin:0 0 2px;font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--meta)}
.lab{font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--meta);margin:0 0 10px;font-weight:600}
h1{font-size:44px;line-height:1.05;letter-spacing:-.03em;font-weight:600;margin:0 0 10px}
h2{font-size:28px;line-height:1.1;letter-spacing:-.025em;font-weight:600;margin:0 0 6px}
p{margin:0 0 14px}
.sub{color:var(--meta);margin:0 0 24px;font-size:14px}
.ask{font-size:20px;line-height:1.3;font-weight:600;letter-spacing:-.01em;border-left:2px solid var(--ink);padding:2px 0 2px 14px;margin:0 0 24px}
mark{background:var(--hl);color:var(--ink);padding:0 3px}
a{color:var(--ink)}
ul{margin:0 0 8px;padding:0;list-style:none}
li{padding:6px 0 6px 16px;position:relative;border-bottom:1px solid var(--hair)}
li:last-child{border-bottom:none}
li:before{content:"";position:absolute;left:0;top:15px;width:7px;height:1px;background:var(--ink)}
.cols{display:grid;gap:0;border-top:1px solid var(--ink);margin-top:22px}
.c1{grid-template-columns:1fr}.c2{grid-template-columns:1fr 1fr}.c3{grid-template-columns:1fr 1fr 1fr}
.cols>div{padding:20px 26px 10px 0}
.cols>div+div{padding-left:26px;border-left:1px solid var(--hair)}
.c1{padding-top:20px}
table{width:100%;border-collapse:collapse;font-size:13px;margin:0 0 8px}
th{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--meta);font-weight:600;text-align:left;padding:8px 10px 8px 0;border-bottom:1px solid var(--ink);vertical-align:bottom}
td{padding:7px 10px 7px 0;border-bottom:1px solid var(--hair);vertical-align:top}
td.n{white-space:nowrap;font-size:12px}
.map tr.g td{font-weight:600;font-size:13.5px;padding-top:16px;border-bottom:1px solid var(--ink)}
.gap td,.gap th{text-align:center}
.gap td:first-child,.gap th:first-child{text-align:left}
.gap td.dot{font-size:15px}
.gap td.us{background:#F3FBD9}
.gapt{margin-top:22px}
.id{color:var(--meta);font-size:12px;white-space:nowrap}
.small{font-size:12.5px;color:var(--meta)}
.strip{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--ink);margin:6px 0 4px}
.strip>div{padding:14px 16px;border-left:1px solid var(--hair)}
.strip>div:first-child{border-left:none}
.strip>div.hl{background:var(--hl)}
.strip>div.hl .small{color:var(--ink)}
.big{font-size:30px;font-weight:700;letter-spacing:-.03em;line-height:1.05;display:block;font-variant-numeric:tabular-nums}
.mods{display:grid;grid-template-columns:repeat(3,1fr);border-top:1px solid var(--ink);border-left:1px solid var(--ink);margin:0 0 22px}
.mod{padding:12px 14px;border-right:1px solid var(--ink);border-bottom:1px solid var(--ink)}
.mod .mh{display:flex;justify-content:space-between;font-size:12px;color:var(--meta);margin:0 0 4px}
.mod p{margin:4px 0 0}
.key{font-size:12.5px;color:var(--meta);margin:14px 0 0}
.note{border-left:2px solid var(--ink);padding:4px 0 4px 14px;margin:18px 0 0;font-size:13.5px}
svg{display:block;margin:0 0 18px}
h2+svg,h2+table,h2+div{margin-top:24px}
svg text{font-family:Inter,-apple-system,"Helvetica Neue",Helvetica,Arial,sans-serif}
@media(max-width:760px){.sheet{padding:0 18px 24px;overflow-x:auto}.hdr{margin:0 -18px 20px;padding:10px 18px}.c2,.c3,.strip,.mods,.titleblock{grid-template-columns:1fr}.cols>div+div{border-left:none;padding-left:0}h1{font-size:32px}}
@media print{body{background:#fff}.sheet{break-inside:avoid;break-after:page}}
`;

function sheetHtml(s, total, m, all) {
  const body = typeof s.body === 'function' ? s.body(all) : s.body;
  const asOf = isDay(m.asOf) ? fmtDay(m.asOf) : filled(m.asOf) || 'not reviewed yet';
  return `<section class="sheet" id="p-${pad(s.n)}"><i class="rm"></i>
<div class="hdr"><span>§ ${pad(s.n)} — ${esc(s.section)}</span><span>P. ${pad(s.n)}</span></div>
${s.cover ? `<p class="lab">${esc(m.title)} · Blueprint &amp; Roadmap</p><h1>${esc(s.title)}</h1>` : `<h2>${esc(s.title)}</h2>`}
${s.sub ? `<p class="sub">${esc(s.sub)}</p>` : ''}
${body}
<div class="titleblock"><div><p>Product</p>${esc(m.title)}</div><div><p>Sheet</p>${esc(s.name)}</div><div><p>As of</p>${esc(asOf)}</div><div><p>No.</p>${pad(s.n)} / ${pad(total)}</div></div>
</section>`;
}

export function renderDeck(m, data, scoping) {
  const all = sheets(m, data, scoping);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${MARK('', '')}
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; base-uri 'none'; form-action 'none'">
<title>${esc(m.title)}: Blueprint deck</title>
<style>${CSS}</style>
</head>
<body>
<!-- GENERATED by Bob's scripts/blueprint/render-deck.mjs from docs/blueprint/. Never edit by hand: change the fact files and rebuild. -->
<div class="deck">
${all.map((s) => sheetHtml(s, all.length, m, all)).join('\n\n')}
</div>
</body>
</html>
`;
}

const MODEL_FIELDS = ['title', 'asOf', 'goal', 'forWhom', 'risk', 'read', 'waiting', 'objectives', 'how', 'ladder', 'conflicts', 'notDoing', 'modules', 'planes', 'capabilities', 'open', 'done', 'loop', 'milestones', 'research', 'recentlyShipped', 'ready', 'go', 'held', 'sideQuests', 'waitingRows', 'late', 'shown', 'older', 'numbers'];

// The saved deck's path under a product root; render-blueprint.mjs writes it there on every build.
export const deckPath = (root) => path.join(root, 'docs', 'blueprint', 'BLUEPRINT-deck.html');

/**
 * The deck for a product, as text (render-blueprint.mjs calls this on every build, so the two pages never drift).
 * `data` is the fact files as loadData read them; the page builder passes its own, so the files are read and checked
 * once. The deck builds its own model from them, without the page's clock and commit. → { html, sheets, asOf }.
 */
export function buildDeck(root, data = loadData(root)) {
  // No clock and no commit: the deck is byte-identical for the same fact files, so it can be saved in the repo.
  const model = buildModel(data, { root, commit: 'none', now: null, builtAt: null });
  // The deck reads these from the page builder's model. If one is renamed or removed there, stop loudly: a missing
  // list would otherwise read as empty, and whole sheets would vanish without a word.
  const missing = MODEL_FIELDS.filter((k) => model[k] === undefined);
  if (missing.length) setupError(`render-blueprint.mjs's model no longer has ${missing.join(', ')}; update render-deck.mjs to match`);
  // The fingerprint lets deck-check.mjs, copied into the project, tell when the facts or the page changed since.
  const html = stampDeck(renderDeck(model, data, loadScoping(root)), root);
  return { html, sheets: (html.match(/<section class="sheet"/g) || []).length, asOf: model.asOf };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(opts.root, 'docs', 'blueprint'))) setupError(`no docs/blueprint/ under ${opts.root}`);
  const { html, sheets, asOf } = buildDeck(opts.root);
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, html);
  const rel = path.relative(process.cwd(), opts.out);
  console.log(`render-deck: wrote ${rel && !rel.startsWith('..') ? rel : opts.out} (${sheets} sheets, as of ${asOf})`);
}

if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))) main();
