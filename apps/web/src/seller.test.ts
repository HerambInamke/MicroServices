import { expect, test } from 'vitest';
import { ApiError } from './api';
import { fitWithin } from './image';
import { categoryPaths, checkTiers, explain, fillWeeks, niceMax, parsePrice, parseQty, priceLadder, unsure } from './seller';

test('prices and quantities accept what people type and refuse what the catalog refuses', () => {
  expect(parsePrice('₹ 2,500.50')).toBe(2500.5);
  for (const bad of ['', '0', '-5', '1.234', '1e3', 'abc', '12345678901']) expect(parsePrice(bad)).toBeNull();
  expect(parseQty('1,000')).toBe(1000);
  for (const bad of ['', '0', '1.5', '1000001']) expect(parseQty(bad)).toBeNull();
});

test('tiers: quantities must rise and reach the minimum order; blank rows are ignored', () => {
  const ok = checkTiers([{ minQty: '50', unitPrice: '2200' }, { minQty: '', unitPrice: ' ' }, { minQty: '100', unitPrice: '2000' }], 10, 2500);
  expect(ok.tiers).toEqual([{ minQty: 50, unitPrice: 2200 }, { minQty: 100, unitPrice: 2000 }]);
  expect(ok.errors).toEqual([{}, {}, {}]);
  expect(ok.warnings).toEqual([]);

  const bad = checkTiers([{ minQty: '5', unitPrice: '2200' }, { minQty: '50', unitPrice: '' }, { minQty: '50', unitPrice: '2000' }], 10, 2500);
  expect(bad.errors.map((e) => Object.keys(e))).toEqual([['minQty'], ['unitPrice'], ['minQty']]);
});

test('a price that does not fall is a warning, not an error', () => {
  const t = checkTiers([{ minQty: '50', unitPrice: '2600' }, { minQty: '100', unitPrice: '2600' }], 10, 2500);
  expect(t.errors).toEqual([{}, {}]);
  expect(t.warnings).toHaveLength(2);
});

test('price ladder shows every step, and drops a base price nobody pays', () => {
  expect(priceLadder(10, 2500, [{ minQty: 50, unitPrice: 2200 }])).toEqual([{ from: 10, to: 49, price: 2500 }, { from: 50, to: undefined, price: 2200 }]);
  expect(priceLadder(10, 2500, [{ minQty: 10, unitPrice: 2200 }])).toEqual([{ from: 10, to: undefined, price: 2200 }]);
});

test('category paths include the parent', () => {
  expect(categoryPaths([{ id: 2, name: 'Kanjeevaram', parentId: 1 }, { id: 1, name: 'Silk', parentId: null }]).map((c) => c.path)).toEqual(['Silk', 'Silk / Kanjeevaram']);
});

test('weeks without orders become zero and categories are added up', () => {
  const now = new Date('2026-12-25T10:00:00Z'); // a Friday
  const weeks = fillWeeks([{ week: '2026-12-07', qty: 5 }, { week: '2026-12-07', qty: 7 }, { week: '2026-12-21', qty: 1 }], 30, now);
  expect(weeks).toEqual([
    { week: '2026-11-23', qty: 0 }, { week: '2026-11-30', qty: 0 }, { week: '2026-12-07', qty: 12 }, { week: '2026-12-14', qty: 0 }, { week: '2026-12-21', qty: 1 },
  ]);
  expect([0, 1, 3, 10, 11, 95].map(niceMax)).toEqual([2, 2, 4, 10, 20, 100]);
});

test('only failures without a clear answer make a write unsure', () => {
  expect(unsure(new TypeError('Failed to fetch'))).toBe(true);
  expect(unsure(new ApiError(504, 'UPSTREAM_TIMEOUT', ''))).toBe(true);
  expect(unsure(new ApiError(503, 'BUSY', ''))).toBe(false);
  expect(unsure(new ApiError(409, 'CATEGORY_EXISTS', ''))).toBe(false);
  expect(explain(new ApiError(409, 'X', 'dev words'), { X: 'plain words' }).message).toBe('plain words');
  expect(explain(new ApiError(400, 'VALIDATION_ERROR', 'moq: must be >= 1')).message).not.toContain('moq');
});

test('photos shrink to fit and never grow', () => {
  expect(fitWithin(8000, 6000, 2000)).toEqual([2000, 1500]);
  expect(fitWithin(3000, 9000, 2000)).toEqual([667, 2000]);
  expect(fitWithin(640, 800, 2000)).toEqual([640, 800]);
});
