import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseConfig } from '../../src/config.js';

test('recipe/example.recipe.json: its config parses (but for the placeholder seed path)', () => {
  const recipe = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'recipe', 'example.recipe.json'), 'utf8'));
  const { seedFile, ...config } = recipe.extensions.dreams.config;
  expect(seedFile).toContain('/ABSOLUTE/PATH/TO/');
  expect(parseConfig(config).dreams.dreaming?.trigger).toEqual({ idleMinutes: 240 });
  expect(Object.keys(recipe.extensions)).toEqual(['dreams']);
});
