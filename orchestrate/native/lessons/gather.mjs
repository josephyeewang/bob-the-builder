// Gathers the week's lessons into one bundle: the owner's corrections (feedback memory notes), the review findings the
// native reviewer posted, the fix commits' Class: lines, and any extra notes files the owner names. It reads only; it
// writes nothing (lessons.mjs saves the bundle next to the list, in the owner's own folder).
//
//   gather({ settings, io, fs }) → { version, since, generated, items, sources, fixHistory }
//     items:   [{ id, source, date, project, text, pointer, occasion, classes?, rung? }]
//              `occasion` is what counts as one separate time a problem came up: a memory note, a pull request, a fix
//              commit, one day's dated entries of an extra notes file, or all of that file's undated entries (kept apart
//              from every dated day, so an undated entry never hides a repeat) (group.mjs needs two of them for a group).
//     sources: [{ name, kind, status: 'read' | 'partial' | 'missing' | 'failed', items, detail? }]
//              A source that failed to read says so: it is never shown as having found nothing.
//     fixHistory: { [repository folder]: { [class]: fix commits in the folder's whole history } }, counted as
//              scripts/recurrence-check.mjs counts them (a fix carries a rung), so group.mjs's Rule 31 flag sees a class
//              fixed last month and again this week, not only the fixes inside the window.
//
// Sources (each on by default; --skip turns one off):
//   memory   ~/.claude/projects/*/memory/*.md whose frontmatter says type: feedback, or named feedback_*.md, changed in
//            the window. Pointer: the file.
//   github   for each repository named: pull requests updated in the window; the findings comments the owner's login
//            posted (review-pr.mjs, read with pr.mjs earlierFindings) and a red bob/review verdict the owner's login
//            posted on a head that has no findings comment. Pointer: the pull request's address.
//   commits  for each repository folder named: commits in the window with a Class: line, read with
//            the parser scripts/recurrence-check.mjs runs on (fix-commits.mjs), plus each class's fix count over the
//            folder's whole history (fixHistory). Pointer: folder@commit.
//   extra    each file or glob named: one item per top-level list entry or paragraph, from files changed in the
//            window. An entry is dated by a YYYY-MM-DD at the very start of its line (after a list marker) or, failing
//            that, by the innermost heading above it that is just a date (date headings nest: a heading ends only the
//            date headings at its own level or deeper); a date mentioned in passing does not date it. A dated entry is
//            kept only when that date is in the window (the older ones skipped are counted in the source's line). An
//            undated entry is shown on the day the file last changed (the whole file is re-read when it changes, so its
//            time can't be told better). One file's dated entries of one day are one occasion; its undated entries are
//            one more occasion of their own, never merged into a dated day. Pointer: file#line.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { json } from '../../ao/gate/github.mjs';
import { allComments, commentedOn, earlierFindings, latestReview, ownerLogin, PAGE } from '../review/pr.mjs';
import { fixCommits, logArgs } from './fix-commits.mjs';
import { localDay } from './config.mjs';

export const TEXT_MAX = 1500;
const short = (sha) => String(sha).slice(0, 7);
const day = (ms) => localDay(new Date(ms));
const clip = (s) => { const t = String(s ?? '').trim(); return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX)} …` : t; };
const why = (e) => String(e?.message ?? e?.code ?? e).slice(0, 300);

export const nodeFs = {
  readdir: (d) => readdirSync(d, { withFileTypes: true }),
  stat: (p) => statSync(p),
  readFile: (p) => readFileSync(p, 'utf8'),
};

const GLOBBY = /[*?[]/;
const segRegex = (seg) => new RegExp(`^${seg.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`);

/**
 * The files an absolute pattern names: `*` and `?` within one folder name, `**` for any depth. A name starting with a
 * dot is matched only by a pattern part that starts with one. → { files, errors, missing } where `missing` means the
 * folder the pattern starts from does not exist, and `errors` lists folders or files that exist but could not be read.
 */
export function expandGlob(pattern, fs = nodeFs) {
  const segs = String(pattern).split(sep).filter((s, i) => s || i === 0);
  const files = [];
  const errors = [];
  const fixed = [];
  for (const s of segs) { if (GLOBBY.test(s) || s === '**') break; fixed.push(s); }
  const start = fixed.join(sep) || sep;
  const kind = (p) => { try { const st = fs.stat(p); return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other'; } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e?.code)) errors.push(`${p}: ${e?.code ?? why(e)}`); return null; } };
  const list = (d) => { try { return fs.readdir(d); } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e?.code)) errors.push(`${d}: ${e?.code ?? why(e)}`); return []; } };
  const walk = (dir, rest) => {
    if (!rest.length) { if (kind(dir) === 'file') files.push(dir); return; }
    const [seg, ...more] = rest;
    if (seg === '**') {
      walk(dir, more);
      for (const e of list(dir)) if (!e.name.startsWith('.') && kind(join(dir, e.name)) === 'dir') walk(join(dir, e.name), rest);
      return;
    }
    if (!GLOBBY.test(seg)) { walk(join(dir, seg), more); return; }
    const re = segRegex(seg);
    for (const e of list(dir)) if (re.test(e.name) && (seg.startsWith('.') || !e.name.startsWith('.'))) walk(join(dir, e.name), more);
  };
  if (!GLOBBY.test(pattern)) {
    const k = kind(pattern);
    return { files: k === 'file' ? [pattern] : [], errors, missing: k === null && !errors.length };
  }
  if (kind(start) !== 'dir') return { files, errors, missing: !errors.length };
  walk(start, segs.slice(fixed.length));
  return { files: [...new Set(files)].sort(), errors, missing: false };
}

/** A markdown file's frontmatter (the block between the first two `---` lines) as { meta, body }. */
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(String(text));
  if (!m) return { meta: {}, body: String(text) };
  const meta = {};
  for (const l of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(l);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { meta, body: String(text).slice(m[0].length) };
}

export const isFeedbackNote = (file, meta) => meta.type === 'feedback' || /^feedback_.*\.md$/.test(basename(file));

/** Changed on or after the window's first day (the file's modification time). */
const inWindow = (st, since) => day(st.mtimeMs) >= since;

function readMemory({ home, since }, fs, add) {
  const root = join(home, '.claude', 'projects');
  const g = expandGlob(join(root, '*', 'memory', '*.md'), fs);
  if (g.missing) return { status: 'missing', detail: `${root} does not exist` };
  const problems = [...g.errors];
  let read = 0;
  for (const f of g.files) {
    if (basename(f) === 'MEMORY.md') continue;
    try {
      const st = fs.stat(f);
      if (!inWindow(st, since)) continue;
      const text = fs.readFile(f);
      read += 1; // counted only once a note in the window was actually read
      const { meta, body } = frontmatter(text);
      if (!isFeedbackNote(f, meta)) continue;
      const head = [meta.name, meta.description].filter(Boolean).join(': ');
      add({ source: 'memory', date: day(st.mtimeMs), project: basename(dirname(dirname(f))), text: clip(`${head ? `${head}\n` : ''}${body}`), pointer: f, occasion: f });
    } catch (e) { problems.push(`${f}: ${why(e)}`); }
  }
  // One note that cannot be read (a cloud-synced file not downloaded, say) leaves the source read in part, as long as
  // another note in the window was read; when no note in the window could be read, the week's input was lost and the
  // source has failed (notes outside the window do not count: they add nothing this week).
  return problems.length ? { status: read ? 'partial' : 'failed', detail: problems.join('; ') } : { status: 'read' };
}

async function readGithub(repo, { since }, io, login, add) {
  const list = json(await io.gh(['pr', 'list', '--repo', repo, '--state', 'all', '--search', `updated:>=${since}`, '--limit', String(PAGE), '--json', 'number,url,updatedAt,headRefOid']), `list the pull requests updated since ${since} in ${repo}`);
  if (!Array.isArray(list)) throw new Error(`list the pull requests of ${repo}: the answer was not a list of pull requests`);
  const problems = list.length >= PAGE ? [`${PAGE} or more pull requests were updated in the window; only the newest ${PAGE} were read (use a shorter --since)`] : [];
  for (const pr of list) {
    const pointer = String(pr.url ?? `https://github.com/${repo}/pull/${pr.number}`);
    const date = String(pr.updatedAt ?? '').slice(0, 10) || since;
    let comments;
    try { comments = await allComments(io, repo, pr.number); } catch (e) { problems.push(`#${pr.number}: ${why(e)}`); continue; }
    for (const f of earlierFindings({ comments, login })) {
      add({ source: 'github', date, project: repo, text: clip(`Material review finding on ${f.on}${f.file ? ` at ${f.file}` : ''}: ${f.says}`), pointer, occasion: pointer });
    }
    if (!pr.headRefOid) continue;
    const commented = new Set(comments.filter((c) => c.author === login).map((c) => commentedOn(c.body)).filter(Boolean));
    try {
      const st = await latestReview(io, repo, pr.headRefOid);
      // Only a red verdict the owner's login posted counts, whoever posted the newest status: anyone with write access
      // can post a status under the same name.
      const red = (st?.materialVerdicts ?? []).find((v) => v.by === login);
      if (red && !commented.has(short(pr.headRefOid))) {
        add({ source: 'github', date, project: repo, text: clip(`A red bob/review verdict on ${short(pr.headRefOid)} with no findings comment: ${red.description}`), pointer, occasion: pointer });
      }
    } catch (e) { problems.push(`#${pr.number} statuses: ${why(e)}`); }
  }
  return problems;
}

/** Each class's fix commits (a Class: line with a rung) in one git log, as recurrence-check counts them. */
function fixCounts(log) {
  const n = {};
  for (const c of fixCommits(log)) if (c.rung !== null) for (const k of c.classes) n[k] = (n[k] ?? 0) + 1;
  return n;
}

async function readCommits(dir, { since }, io, fs, add, history) {
  try { if (!fs.stat(dir).isDirectory()) return { status: 'missing', detail: `${dir} is not a folder` }; } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes(e?.code)) return { status: 'missing', detail: `${dir} does not exist` };
    return { status: 'failed', detail: `${dir}: ${why(e)}` };
  }
  const r = await io.git(logArgs(dir, since));
  if (r.code !== 0) return { status: 'failed', detail: `git log in ${dir} failed (${r.code}): ${String(r.stderr).trim().slice(0, 300)}` };
  const project = basename(dir);
  for (const c of fixCommits(r.stdout)) {
    const rung = c.rung === null ? 'no rung recorded (a mention, not counted as a fix)' : `closed at rung ${c.rung}`;
    add({ source: 'commits', date: c.date, project, text: clip(`Fix commit "${c.subject}" names class ${c.classes.join(', ')}; ${rung}`), pointer: `${project}@${c.sha.slice(0, 9)}`, occasion: `${dir}@${c.sha}`, classes: c.classes, rung: c.rung });
  }
  // The whole history, for Rule 31's count only: what is listed stays the window's.
  const all = await io.git(logArgs(dir));
  if (all.code !== 0) {
    history[dir] = fixCounts(r.stdout);
    return { status: 'partial', detail: `git log of the whole history in ${dir} failed (${all.code}), so repeat fixes were counted in the window only: ${String(all.stderr).trim().slice(0, 300)}` };
  }
  history[dir] = fixCounts(all.stdout);
  return { status: 'read' };
}

const ENTRY = /^(?:[-*+]|\d+[.)])\s+\S/;
const HEADING = /^(#{1,6})\s+(.*)$/;
/**
 * A date that dates an entry: at the very start of its first line (after a list marker), or the innermost heading above
 * it that is only a date. Date headings stack: a heading ends only those at its own level or deeper, so
 * ## 2026-11-01 / ### PR 700 / - finding, and ## 2026-11-01 / ### 2026-10-30 / ### Other / - finding, are both dated
 * 2026-11-01.
 */
const LINE_DATE = /^(?:(?:[-*+]|\d+[.)])\s+)?(\d{4}-\d{2}-\d{2})(?![\w-])/;
const HEADING_DATE = /^(\d{4}-\d{2}-\d{2})$/;

/** An entry's own date (see LINE_DATE and HEADING_DATE) → 'YYYY-MM-DD' | null. */
export const entryDate = (e) => LINE_DATE.exec(e.first ?? '')?.[1] ?? e.headingDate ?? null;

/**
 * A notes file's entries: each top-level list item (with its indented lines) or paragraph, with its first line number,
 * the nearest heading above it, the date of the date heading it sits under (headingDate, or null) and its own first line
 * (entryDate reads the date from the first line, then headingDate).
 */
export function entries(text) {
  const out = [];
  let cur = null;
  let heading = '';
  const dates = []; // the date headings whose sections this is in, outermost first: [{ level, date }]
  const done = () => { if (cur && cur.lines.join('').trim()) out.push({ line: cur.line, heading: cur.heading, headingDate: cur.headingDate, first: cur.lines.find((x) => x.trim())?.trim() ?? '', text: `${cur.heading ? `${cur.heading}: ` : ''}${cur.lines.join('\n').trim()}` }); cur = null; };
  let inFence = false;
  String(text).split(/\r?\n/).forEach((l, i) => {
    // A fence's opening line is read as outside it and its closing line as inside, so the fence stays in one entry.
    const wasIn = inFence;
    if (/^\s*```/.test(l)) inFence = !inFence;
    const start = (list, lines) => ({ line: i + 1, heading, headingDate: dates.at(-1)?.date ?? null, list, lines });
    if (wasIn) { if (!cur) cur = start(false, []); cur.lines.push(l); return; }
    const h = HEADING.exec(l);
    if (h) {
      done();
      const level = h[1].length;
      heading = h[2].trim();
      while (dates.length && dates.at(-1).level >= level) dates.pop();
      const d = HEADING_DATE.exec(heading)?.[1];
      if (d) dates.push({ level, date: d });
      return;
    }
    if (!l.trim()) { if (cur && !cur.list) done(); return; }
    if (ENTRY.test(l)) { done(); cur = start(true, [l]); return; }
    if (cur && cur.list && !/^\s/.test(l)) done();
    if (!cur) cur = start(false, []);
    cur.lines.push(l);
  });
  done();
  return out;
}

function readExtra(pattern, { since }, fs, add) {
  const g = expandGlob(pattern, fs);
  if (g.missing) return { status: 'missing', detail: `nothing at ${pattern}` };
  const problems = [...g.errors];
  let read = 0;
  let older = 0;
  for (const f of g.files) {
    try {
      const st = fs.stat(f);
      read += 1;
      if (!inWindow(st, since)) continue;
      for (const e of entries(fs.readFile(f))) {
        const pointer = `${f}#${e.line}`;
        // A dated entry before the window is an old one the re-read brought back: skipped, and counted.
        const dated = entryDate(e);
        if (dated && dated < since) { older += 1; continue; }
        // An undated entry is shown on the day the file last changed, but it keeps an occasion of its own, apart from
        // the entries dated that day. It may have been written on any earlier day (an edit today re-reads the whole
        // file), so merging it into today's occasion could hide a real repeat. The cost: a session that dates some
        // lines and not others can show as two occasions, which the owner sees on the list rather than never seeing.
        const date = dated ?? day(st.mtimeMs);
        add({ source: 'extra', date, project: basename(dirname(f)), text: clip(e.text), pointer, occasion: `${f}@${dated ?? 'undated'}` });
      }
    } catch (e) { problems.push(`${f}: ${why(e)}`); }
  }
  if (!g.files.length && !problems.length) return { status: 'missing', detail: `no file matches ${pattern}` };
  const notes = [...(older ? [`${older} older entr${older === 1 ? 'y' : 'ies'} skipped`] : []), ...problems].join('; ');
  return problems.length ? { status: read ? 'partial' : 'failed', detail: notes } : { status: 'read', ...(notes ? { detail: notes } : {}) };
}

export async function gather({ settings: s, io, fs = nodeFs, now = new Date() }) {
  const items = [];
  const sources = [];
  const fixHistory = {};
  const skip = new Set(s.skip ?? []);
  const prefix = { memory: 'M', github: 'G', commits: 'C', extra: 'X' };
  const count = { M: 0, G: 0, C: 0, X: 0 };
  const run = async (name, kind, fn) => {
    const before = items.length;
    let res;
    try { res = await fn((it) => { const p = prefix[it.source]; count[p] += 1; items.push({ id: `${p}${count[p]}`, ...it }); }); } catch (e) { res = { status: 'failed', detail: why(e) }; }
    sources.push({ name, kind, status: res.status, items: items.length - before, ...(res.detail ? { detail: res.detail } : {}) });
  };

  if (!skip.has('memory')) await run('feedback memory notes', 'memory', (add) => readMemory(s, fs, add));

  if (!skip.has('github')) {
    if (!s.repos.length) sources.push({ name: 'review findings on GitHub', kind: 'github', status: 'missing', items: 0, detail: 'no repository named (--repo, or "repos" in ~/.bob/lessons.json)' });
    else {
      let login = null;
      let loginWhy = null;
      try { login = await ownerLogin(io); } catch (e) { loginWhy = why(e); }
      for (const repo of s.repos) {
        await run(`review findings in ${repo}`, 'github', async (add) => {
          if (!login) return { status: 'failed', detail: loginWhy };
          const before = items.length;
          const problems = await readGithub(repo, s, io, login, add);
          return problems.length ? { status: items.length > before || problems.every((p) => p.includes('only the newest')) ? 'partial' : 'failed', detail: problems.join('; ') } : { status: 'read' };
        });
      }
    }
  }

  if (!skip.has('commits')) {
    if (!s.repoDirs.length) sources.push({ name: 'fix commits', kind: 'commits', status: 'missing', items: 0, detail: 'no repository folder named (--dir, or "repoDirs" in ~/.bob/lessons.json)' });
    for (const dir of s.repoDirs) await run(`fix commits in ${dir}`, 'commits', (add) => readCommits(dir, s, io, fs, add, fixHistory));
  }

  if (!skip.has('extra')) for (const p of s.extra) await run(`notes ${p}`, 'extra', (add) => readExtra(p, s, fs, add));

  return { version: 1, since: s.since, generated: now.toISOString(), items, sources, fixHistory };
}
