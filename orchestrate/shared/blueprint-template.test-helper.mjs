// A copy of Bob's Blueprint template for tests, as a project holds it once the owner has stated the goal (D-058).
//
// The template ships a placeholder goal and strict_goal: true, and the schema check fails a placeholder goal once a
// real row is planned or building. A test that adds or ticks a row is testing the roadmap tools, not that check, so it
// starts from a template copy whose goal is filled in and cited to a decision entry with the owner's words, as a real
// project's would be.
// The check itself is proved in scripts/blueprint/selftest-blueprint.sh and in add-row-native.test.mjs (an unfilled
// template refuses a new row).

import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BOB = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TEMPLATE_GOAL = 'Help a small team plan its week in five minutes.';

/** Copy the template to <root>/docs/blueprint and, unless filled is false, state the goal with its source. → root */
export function copyBlueprintTemplate(root, { filled = true } = {}) {
  const bp = join(root, 'docs', 'blueprint');
  cpSync(join(BOB, 'templates', 'blueprint-roadmap'), bp, { recursive: true });
  if (!filled) return root;
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'decision-log.md'), `# Decision log\n\n### D-001: The goal\n\nOwner's words (2031-01-05): "${TEMPLATE_GOAL}"\n`);
  const file = join(bp, 'decided.yaml');
  const text = readFileSync(file, 'utf8')
    .replace(/^goal: .*$/m, `goal: "${TEMPLATE_GOAL}"`)
    .replace(/^goal_source: .*$/m, 'goal_source: "docs/decision-log.md#D-001"');
  if (!text.includes(`goal: "${TEMPLATE_GOAL}"`) || !text.includes('goal_source: "docs/decision-log.md#D-001"')) {
    throw new Error('copyBlueprintTemplate: the template has no goal or goal_source line to fill in (Bob\'s template changed?)');
  }
  writeFileSync(file, text);
  return root;
}
