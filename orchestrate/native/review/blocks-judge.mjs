// blocks-judge.mjs — "diff confined to Blueprint blocks" (D-060): the one test that lets a roadmap tick carry a file
// outside its tick paths, used by after-merge-check.mjs, merge-pr --tick and land-roadmap.mjs.
//
// WHY ITS OWN FILE, WITH NO IMPORTS. after-merge-check.mjs judges a push to main, so the code that judges must not come
// from the push. A product copies this file beside after-merge-check.mjs into .github/workflows/, where a push needs a
// token with the workflows permission to change it; after-merge-check imports it as a sibling and nothing else. Loading
// the judge from the pushed checkout's scripts/blueprint/rules.mjs would let a push rewrite it to say "confined".
//
// The block parser here is a small copy of scripts/blueprint/rules.mjs findBlocks, which the page builder and the
// fact-twice check use; blocks-judge.test.mjs runs both on the same fixtures and fails when they disagree.
//
//   diffConfinedToBlocks(before, after) → bool
//   parseBlocks(text) → { blocks: [{ kind, open, close }], problems: [{ line }] }

// The block kinds the page builder fills (rules.mjs BLOCK_KINDS; the agreement test keeps the two lists the same).
export const JUDGE_KINDS = Object.freeze(['goal', 'objectives', 'not-doing', 'modules', 'roadmap']);
const OPEN = /^\s*<!--\s*blueprint:([a-z-]+)\s*-->\s*$/;
const CLOSE = /^\s*<!--\s*\/blueprint:([a-z-]+)\s*-->\s*$/;

/** The well-formed blocks of a text, skipping fenced code examples, and the lines that break one. */
export function parseBlocks(text) {
  const lines = String(text).split(/\r?\n/);
  const blocks = [];
  const problems = [];
  let cur = null;
  let fence = null;
  lines.forEach((l, i) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(l);
    if (f) { if (fence === null) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return; }
    if (fence !== null) return;
    const o = OPEN.exec(l);
    const c = CLOSE.exec(l);
    if (o) {
      if (cur) problems.push({ line: cur.open + 1 });
      if (!JUDGE_KINDS.includes(o[1])) { problems.push({ line: i + 1 }); cur = null; return; }
      cur = { kind: o[1], open: i };
    } else if (c) {
      if (!cur || c[1] !== cur.kind) { problems.push({ line: i + 1 }); return; }
      blocks.push({ ...cur, close: i });
      cur = null;
    }
  });
  if (cur) problems.push({ line: cur.open + 1 });
  return { blocks, problems };
}

// The text with every block body taken out, markers kept: what a refill may not touch.
function outsideBlocks(text) {
  const lines = String(text).split(/\r?\n/);
  for (const b of [...parseBlocks(text).blocks].reverse()) lines.splice(b.open + 1, b.close - b.open - 1);
  return lines.join('\n');
}

/**
 * True only when a file's change from `before` to `after` (both its whole text) sits entirely inside its Blueprint
 * blocks: both texts hold the same well-formed blocks, of the same kinds in the same order, and everything outside the
 * block bodies is byte for byte the same. A new or removed block, a line edited outside one, an added or deleted file
 * (a text that is not a string) → false.
 */
export function diffConfinedToBlocks(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  const a = parseBlocks(before);
  const b = parseBlocks(after);
  if (a.problems.length || b.problems.length || !b.blocks.length) return false;
  if (a.blocks.map((x) => x.kind).join(',') !== b.blocks.map((x) => x.kind).join(',')) return false;
  return outsideBlocks(before) === outsideBlocks(after);
}
