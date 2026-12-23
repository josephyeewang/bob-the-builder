// The tick checks' block judge (D-060): its own small parser agrees with the page builder's (rules.mjs findBlocks) on
// every fixture, its kinds are the page builder's, and only a change wholly inside the blocks is "confined".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOCK_KINDS, findBlocks } from '../../../scripts/blueprint/rules.mjs';
import { JUDGE_KINDS, diffConfinedToBlocks, parseBlocks } from './blocks-judge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const B = (kind, body = 'x') => `<!-- blueprint:${kind} -->\n${body}\n<!-- /blueprint:${kind} -->`;
const FIXTURES = [
  'no blocks at all\n',
  `# Spec\n\n${B('goal')}\n\ntext\n\n${B('roadmap', '| a | b |\n|---|---|')}\n`,
  `  <!--  blueprint:objectives  -->\nbody\n  <!-- /blueprint:objectives -->\n`,
  `${B('modules')}\r\n${B('not-doing')}\r\n`,
  '```\n<!-- blueprint:goal -->\nexample\n<!-- /blueprint:goal -->\n```\n',
  '~~~\n<!-- blueprint:goal -->\n~~~\n<!-- /blueprint:goal -->\n',
  '<!-- blueprint:goal -->\nnever closed\n',
  '<!-- /blueprint:goal -->\n',
  '<!-- blueprint:vision -->\nx\n<!-- /blueprint:vision -->\n',
  '<!-- blueprint:goal -->\n<!-- blueprint:roadmap -->\nx\n<!-- /blueprint:roadmap -->\n',
  '<!-- blueprint:goal -->\nx\n<!-- /blueprint:roadmap -->\n',
  'text <!-- blueprint:goal --> inline\n',
  readFileSync(join(HERE, '..', '..', '..', 'templates', 'blueprint-roadmap', 'chapters', 'product-spec.md'), 'utf8'),
];

test('blocks-judge: its parser and the page builder\'s agree on every fixture (two parsers, kept in step here)', () => {
  assert.deepEqual([...JUDGE_KINDS], [...BLOCK_KINDS], 'the same block kinds');
  for (const text of FIXTURES) {
    const a = findBlocks(text);
    const b = parseBlocks(text);
    assert.deepEqual(b.blocks, a.blocks.map(({ kind, open, close }) => ({ kind, open, close })), JSON.stringify(text.slice(0, 60)));
    assert.deepEqual(b.problems.map((p) => p.line), a.problems.map((p) => p.line), JSON.stringify(text.slice(0, 60)));
  }
});

test('blocks-judge: only a change wholly inside the same blocks is confined', () => {
  const spec = (rows, extra = '') => `# Product\n\nWhy.${extra}\n\n${B('roadmap', rows)}\n`;
  assert.equal(diffConfinedToBlocks(spec('| R-1 | a |'), spec('_none_')), true, 'a refill');
  assert.equal(diffConfinedToBlocks(spec('| R-1 | a |'), spec('_none_', ' More.')), false, 'a line outside');
  assert.equal(diffConfinedToBlocks(spec('a'), `${spec('a')}\n${B('goal')}\n`), false, 'a new block');
  assert.equal(diffConfinedToBlocks(`${spec('a')}\n${B('goal')}\n`, spec('a')), false, 'a removed block');
  assert.equal(diffConfinedToBlocks('no blocks\n', 'no blocks, changed\n'), false, 'no block at all');
  assert.equal(diffConfinedToBlocks(null, spec('a')), false, 'an added file');
  assert.equal(diffConfinedToBlocks(spec('a'), null), false, 'a deleted file');
  assert.equal(diffConfinedToBlocks('```\n<!-- blueprint:goal -->\na\n<!-- /blueprint:goal -->\n```\n', '```\n<!-- blueprint:goal -->\nb\n<!-- /blueprint:goal -->\n```\n'), false, 'a code example is not a block');
});

test('blocks-judge: a file with no imports, so a product copies it alone beside after-merge-check.mjs', () => {
  const src = readFileSync(join(HERE, 'blocks-judge.mjs'), 'utf8');
  assert.doesNotMatch(src, /^\s*import\b|\bimport\s*\(|\brequire\s*\(/m);
  assert.match(readFileSync(join(HERE, 'after-merge-check.mjs'), 'utf8'), /^import \{ diffConfinedToBlocks \} from '\.\/blocks-judge\.mjs';$/m);
});
