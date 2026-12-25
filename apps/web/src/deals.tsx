// Shared by the order, message and inbox pages: types, who may do what, plain-language errors, cached names.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from './api';
import { money, shortId } from './ui';

export type Order = {
  id: string;
  retailerId: string;
  wholesalerId: string;
  status: string;
  paymentStatus?: string | null;
  total: number;
  items: { productId: number; qty: number; unitPrice: number }[];
  createdAt: string;
  updatedAt: string;
};
export type Product = { id: number; name: string; moq: number; basePrice: number; priceTiers?: { minQty: number; unitPrice: number }[]; imageIds?: string[] };
export type Offer = { productId: string; qty: number; unitPrice: number; status: string };
export type Message = { id: string; senderId: string; kind: 'text' | 'offer'; text?: string; offer?: Offer; createdAt: string };
export type Notification = { id: string; title: string; body: string; refType: string; refId: string; read: boolean; createdAt: string };

export const STEPS = ['placed', 'confirmed', 'paid', 'shipped', 'delivered'];

export type Step = 'confirmed' | 'shipped' | 'delivered' | 'cancelled' | 'pay' | 'review';
/** What each side may do to an order now; the same rules as order-payment and reviews. */
const ALLOWED: Record<string, Record<string, Step[]>> = {
  wholesaler: { placed: ['confirmed', 'cancelled'], confirmed: ['cancelled'], paid: ['shipped'], shipped: ['delivered'] },
  retailer: { placed: ['cancelled'], confirmed: ['pay', 'cancelled'], delivered: ['review'] },
};
export const allowed = (role: string, status: string): Step[] => ALLOWED[role]?.[status] ?? [];

const ERRORS: Record<string, string> = {
  INVALID_TRANSITION: 'This order changed in the meantime. The page now shows the latest.',
  ORDER_NOT_PAYABLE: 'This order cannot be paid now. The page shows its latest state.',
  PAYMENT_PROVIDER_ERROR: 'The payment could not be started. Try again in a minute.',
  OFFER_NOT_OPEN: 'This offer was already answered. The latest is shown here.',
  OFFER_NOT_ACCEPTED: 'This offer is not accepted yet, so it cannot be ordered.',
  OFFER_MISMATCH: 'This offer no longer matches the saree. Ask for a new offer.',
  OFFER_NOT_FOUND: 'This offer is no longer there. Ask for a new one.',
  PRODUCT_NOT_FOUND: 'The seller no longer lists this saree.',
  BELOW_MOQ: 'This is below the smallest quantity the seller accepts. Agree on a larger quantity.',
  OUT_OF_STOCK: 'The seller does not have enough stock for this order. Ask them when more will be ready.',
  CATALOG_UNAVAILABLE: 'The order was not placed. Try again in a minute.',
  INVENTORY_UNAVAILABLE: 'The order was not placed. Try again in a minute.',
  CHAT_UNAVAILABLE: 'The order was not placed. Try again in a minute.',
  RESERVATION_EXPIRED: 'The order was not placed. Try again in a minute.',
  RATE_LIMITED: 'Too many tries. Wait a minute, then try again.',
  UNAUTHENTICATED: 'You have been signed out. Log in again.',
};

/** What to tell the user about a failed write. No clear answer means it may still have gone through. */
export function say(err: unknown) {
  if (!(err instanceof ApiError)) return 'The connection dropped. Check here whether it went through before you try again.';
  if (ERRORS[err.code]) return ERRORS[err.code];
  if (err.status >= 500) return 'No clear answer came back. Check here whether it went through before you try again.';
  return 'This did not work. Reload the page and try again.';
}

/** Runs a write; if it fails, re-reads the state and explains in plain words. */
export async function write<T>(action: () => Promise<T>, reread: () => unknown): Promise<T> {
  try {
    return await action();
  } catch (err) {
    reread();
    throw new Error(say(err));
  }
}

export const startThread = (participantId: string) => api<{ id: string }>('POST', '/chat/threads', { participantId });

/** The catalog's price for a quantity: the highest tier it reaches, else the base price. */
export function priceAt(p: Product, qty: number) {
  const tier = (p.priceTiers ?? []).filter((t) => t.minQty <= qty).sort((a, b) => b.minQty - a.minQty)[0];
  return tier?.unitPrice ?? p.basePrice;
}

/** Joins messages by id, oldest first. An answered offer never turns back to open, whichever reply arrives last. */
export function merge(held: Message[], incoming: Message[]) {
  const byId = new Map(held.map((m) => [m.id, m]));
  for (const m of incoming) {
    const old = byId.get(m.id);
    if (old?.offer && old.offer.status !== 'open' && m.offer?.status === 'open') continue;
    byId.set(m.id, m);
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Notification bodies carry raw ids and "4500.00 INR"; show neither. */
export function plain(n: Pick<Notification, 'body' | 'refId'>) {
  return n.body
    .replace(`Order ${n.refId} placed for`, 'A shop placed an order for')
    .replace(`Order ${n.refId}`, 'The order')
    .replace(`Piece ${n.refId}`, 'A piece')
    .replace(/(\d+(?:\.\d+)?) INR/, (_, amount) => money(Number(amount)));
}

export function refLink(n: Pick<Notification, 'refType' | 'refId'>) {
  const base = { order: '/orders/', thread: '/chat/', piece: '/pieces/' }[n.refType];
  return base && n.refId ? base + encodeURIComponent(n.refId) : null;
}

// Names and products repeat across rows and visits; each is asked for once per page load. null = does not exist.
const known = new Map<string, unknown>();
const asked = new Map<string, Promise<void>>();

function useLookup<T>(path: string): { data: T | null | undefined; settled: boolean } {
  const [answered, setAnswered] = useState<string>();
  useEffect(() => {
    if (known.has(path)) return setAnswered(path); // another row's request may have just finished
    let live = true;
    let request = asked.get(path);
    if (!request) {
      request = api('GET', path)
        .then(
          (data) => void known.set(path, data),
          (err) => void (err instanceof ApiError && err.status === 404 && known.set(path, null)),
        )
        .finally(() => asked.delete(path));
      asked.set(path, request);
    }
    request.then(() => live && setAnswered(path));
    return () => {
      live = false;
    };
  }, [path]);
  return { data: known.get(path) as T | null | undefined, settled: known.has(path) || answered === path };
}

export const useProduct = (id: string | number) => useLookup<Product>(`/products/${encodeURIComponent(id)}`).data;
export const productName = (p: Product | null | undefined) => (p ? p.name : p === null ? 'A saree no longer listed' : 'Saree');

/** Like BusinessName, but asked for once: lists repeat the same few businesses. */
export function Party({ userId, link = false }: { userId: string; link?: boolean }) {
  const { data: profile, settled } = useLookup<{ businessName: string }>(`/profiles/${encodeURIComponent(userId)}`);
  const name = profile?.businessName ?? (settled ? shortId(userId) : '…');
  return link ? <Link to={`/sellers/${encodeURIComponent(userId)}`}>{name}</Link> : <>{name}</>;
}
