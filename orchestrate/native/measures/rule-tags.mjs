// How Bob's rule index tags a rule, read in one place: scripts/rule-tags-check.mjs checks the tags with these readers,
// and the scorecard's Learning section (learning.mjs) counts the checks a rule's tag names with them. They live inside
// orchestrate/ so the installed copy carries them (scripts/ imports from orchestrate/, never the reverse).

/** The core's rule index: Map(rule number → its tag text, e.g. "`SCRIPT` (in part)"). */
export function readIndex(coreText) {
  const index = new Map();
  for (const l of String(coreText).split('\n')) {
    const m = l.match(/^\| (\d+) \|.*\|\s*([^|]*`(?:PROSE|SCRIPT|HOOK|GATE)`[^|]*)\|\s*\d+\s*\|\s*$/);
    if (m) index.set(Number(m[1]), m[2].trim());
  }
  return index;
}

/** Each rule's text in rules.md, from its `<!-- Rule N -->` marker to the next marker or section heading. */
export function ruleBodies(rulesText) {
  const body = new Map();
  const parts = String(rulesText).split(/^<!-- Rule (\d+) -->$/m);
  for (let i = 1; i < parts.length; i += 2) body.set(Number(parts[i]), parts[i + 1].split(/^## /m)[0]);
  return body;
}

export const SCRIPT_REF = /(?:~\/\.claude\/skills\/bob\/\.\.\/)?((?:scripts\/[\w./-]+|templates\/[\w.-]+)\.(?:mjs|js|sh|py))(?![\w.])/g;
/** The Bob scripts a rule's text names (scripts/…, or templates/….mjs), each once. */
export const namedScripts = (text) => [...new Set([...String(text).matchAll(SCRIPT_REF)].map((m) => m[1]))];
/** Whether an index tag says something enforces the rule (SCRIPT, HOOK or GATE). */
export const isEnforced = (tag) => /`(SCRIPT|HOOK|GATE)`/.test(tag);

/** The scripts named by the rules the index tags SCRIPT, HOOK or GATE. → Map(script → [rule numbers]) */
export function enforcedScripts(coreText, rulesText) {
  const index = readIndex(coreText);
  const body = ruleBodies(rulesText);
  const out = new Map();
  for (const [n, tag] of index) {
    if (!isEnforced(tag)) continue;
    for (const s of namedScripts(body.get(n) ?? '')) out.set(s, [...(out.get(s) ?? []), n]);
  }
  return out;
}
