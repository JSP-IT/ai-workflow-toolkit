import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { generated, root } from '../../scripts/generate.ts';

it('the description of the API, the examples and the list of components are up to date (npm run generate)', async () => {
  const old = Object.entries(await generated()).filter(([path, content]) => !existsSync(root + path) || readFileSync(root + path, 'utf8') !== content);
  expect(old.map(([path]) => path)).toEqual([]);
});
