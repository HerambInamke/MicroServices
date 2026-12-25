import { expect, test } from 'vitest';
import { draft, hash } from './weave';

test('a draft is a stable fingerprint of the custody record', () => {
  const bands = [{ role: 'weaver', seed: '0xabc' }, { role: 'retailer', seed: '0xdef', broken: true }];
  const a = draft(80, 40, bands);
  expect(a.cells).toEqual(draft(80, 40, bands).cells);
  expect(a.cells).not.toEqual(draft(80, 40, [{ role: 'weaver', seed: '0xabd' }, bands[1]]).cells);
  expect(a.rows).toBe(80);
  expect(a.broken).toEqual([false, true]);
  expect(new Set(a.cells)).toEqual(new Set([0, 1, 2]));
});

test('unknown roles still weave', () => {
  expect(draft(30, 30, [{ role: 'admin', seed: String(hash('x')) }]).cells.some((c) => c > 0)).toBe(true);
});
