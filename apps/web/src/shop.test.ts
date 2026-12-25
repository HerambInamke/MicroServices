import { expect, test } from 'vitest';
import { codeFrom, judge, priceAt, priceSteps, safeNext, type Check, type Custody } from './shop';

test('the price of a piece follows the highest tier reached', () => {
  const p = { basePrice: 2500, moq: 10, priceTiers: [{ minQty: 100, unitPrice: 2000 }, { minQty: 50, unitPrice: 2200 }] };
  expect([10, 49, 50, 99, 100].map((q) => priceAt(p, q))).toEqual([2500, 2500, 2200, 2200, 2000]);
  expect(priceSteps(p)).toEqual([
    { minQty: 10, unitPrice: 2500, maxQty: 49 },
    { minQty: 50, unitPrice: 2200, maxQty: 99 },
    { minQty: 100, unitPrice: 2000, maxQty: undefined },
  ]);
  // The minimum was raised past a tier: that tier's price is where the steps start.
  expect(priceSteps({ ...p, moq: 60 }).map((s) => [s.minQty, s.unitPrice])).toEqual([[60, 2200], [100, 2000]]);
  expect(priceSteps({ basePrice: 5, moq: 1 })).toEqual([{ minQty: 1, unitPrice: 5, maxQty: undefined }]);
});

test('a tag code is found in whatever was typed or pasted', () => {
  const code = 'aB3_x-9QwErTyUiOpAsDfg';
  for (const text of [code, ` ${code}\n`, `http://localhost:8080/verify/${code}`, `shop.example/verify/${code}?x=1`, `https://a.b/api/v1/qr/${code}/resolve`, `/verify/${code}/`]) {
    expect(codeFrom(text)).toBe(code);
  }
  expect(codeFrom('https://a.b/verify/%E0%A4%A')).toBe('%E0%A4%A');
  expect(codeFrom('  ')).toBe('');
});

test('login only returns to pages of this site', () => {
  const at = (next: string | null) => safeNext(next, 'https://shop.example');
  expect(at('/products/5?qty=60#x')).toBe('/products/5?qty=60#x');
  for (const bad of [null, '', '//evil.com', '/\\evil.com', '/\t/evil.com', '/.//evil.com', '/x/..//evil.com', 'https://evil.com/a', 'javascript:alert(1)', 'https://shop.example@evil.com', '/login?next=/a', 'http://[']) {
    expect(at(bad)).toBe('/');
  }
});

test('only a real mismatch counts as a changed record', () => {
  const events = ['registered', 'handoff', 'handoff', 'handoff'].map((type, index) => ({ type, index }) as Custody);
  const check = (index: number | null, onChainCount: number, mirroredCount = 3): Check => ({ verified: index === null, onChainCount, mirroredCount, mismatch: index === null ? null : { index, reason: '' } });
  expect(judge(events, check(null, 3))).toEqual({ result: 'match', indexes: [] });
  expect(judge(events.slice(0, 1), check(null, 0, 0))).toEqual({ result: 'unsigned', indexes: [] });
  expect(judge(events, check(2, 3))).toEqual({ result: 'changed', indexes: [2] });
  expect(judge(events, check(1, 2))).toEqual({ result: 'changed', indexes: [1] });
  expect(judge(events, check(-1, 1))).toEqual({ result: 'unconfirmed', indexes: [2, 3] });
  expect(judge(events, check(-1, 4))).toEqual({ result: 'missing', indexes: [] });
});
