import { expect, test } from 'vitest';
import { ApiError } from './api';
import { allowed, merge, plain, priceAt, refLink, say, type Message } from './deals';

const text = (id: string): Message => ({ id, senderId: 'u', kind: 'text', text: id, createdAt: '' });
const offer = (id: string, status: string): Message => ({ id, senderId: 'u', kind: 'offer', offer: { productId: '1', qty: 5, unitPrice: 10, status }, createdAt: '' });

test('only the right side may act on an order', () => {
  expect(allowed('retailer', 'confirmed')).toEqual(['pay', 'cancelled']);
  expect(allowed('wholesaler', 'confirmed')).toEqual(['cancelled']);
  expect(allowed('retailer', 'paid')).toEqual([]);
  expect(allowed('wholesaler', 'cancelled')).toEqual([]);
});

test('merge keeps order and drops duplicates', () => {
  expect(merge([text('b'), text('c')], [text('c'), text('a'), text('d')]).map((m) => m.id)).toEqual(['a', 'b', 'c', 'd']);
});

test('merge applies an answer, and a late stale read does not undo it', () => {
  const answered = merge([offer('a', 'open')], [offer('a', 'accepted')]);
  expect(answered[0].offer!.status).toBe('accepted');
  expect(merge(answered, [offer('a', 'open')])[0].offer!.status).toBe('accepted');
});

test('notifications show no raw id and link to what they are about', () => {
  expect(plain({ body: 'Order 9f-1 was paid: 4500.50 INR', refId: '9f-1' })).toBe('The order was paid: ₹4,500.50');
  expect(plain({ body: 'Order 9f-1 placed for 132000.00 INR', refId: '9f-1' })).toBe('A shop placed an order for ₹1,32,000');
  expect(plain({ body: 'Piece p1 was accepted by the next owner', refId: 'p1' })).toBe('A piece was accepted by the next owner');
  expect(refLink({ refType: 'thread', refId: 't1' })).toBe('/chat/t1');
  expect(refLink({ refType: 'other', refId: 'x' })).toBeNull();
});

test('list price follows the highest tier reached', () => {
  const p = { id: 1, name: 'x', moq: 5, basePrice: 100, priceTiers: [{ minQty: 50, unitPrice: 80 }, { minQty: 20, unitPrice: 90 }] };
  expect([5, 20, 70].map((q) => priceAt(p, q))).toEqual([100, 90, 80]);
});

test('an unclear failure warns that the write may have happened', () => {
  expect(say(new TypeError('Failed to fetch'))).toMatch(/before you try again/);
  expect(say(new ApiError(504, 'UPSTREAM_TIMEOUT', 'x'))).toMatch(/before you try again/);
  expect(say(new ApiError(409, 'OUT_OF_STOCK', 'x'))).toMatch(/enough stock/);
});
