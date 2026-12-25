// Logic shared by the seller, account and admin pages.
import { ApiError } from './api';

export type Tier = { minQty: number; unitPrice: number };
export type Product = {
  id: number; wholesalerId: string; name: string; description: string | null; categoryId: number; moq: number; basePrice: number;
  imageIds?: string[]; priceTiers: Tier[];
};
export type Category = { id: number; name: string; parentId: number | null };
export type Stock = { tracked: boolean; total: number; warehouses: { warehouseId: string; qty: number }[] };
export type Paged = { page: number; total: number; hasMore: boolean };

export const MAX_QTY = 1_000_000;
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The write may have gone through although no answer came back: read the state before trying it again. */
export const unsure = (err: unknown) => (err instanceof ApiError ? err.status >= 500 && err.code !== 'BUSY' : err instanceof TypeError);

/** What to tell the user. `known` maps service error codes to words; service messages are written for developers. */
export function explain(err: unknown, known: Record<string, string> = {}): Error {
  if (err instanceof TypeError) return new Error('There is no connection. Check your internet, then try again.');
  if (!(err instanceof ApiError)) return err as Error;
  if (known[err.code]) return new Error(known[err.code]);
  if (err.status === 401) return new Error('You have been logged out. Log in and try again.');
  if (err.status === 403) return new Error('Your account is not allowed to do this. If your role changed, log out and log in again.');
  if (err.status === 429) return new Error('That was a lot of requests in a short time. Wait a minute, then try again.');
  if (err.status >= 500) return new Error('We could not finish this right now. Wait a moment, then try again.');
  return new Error('This was not accepted. Check what you entered, then try again.');
}

export const loadError = (status?: number) =>
  status === 0 ? 'There is no connection. Check your internet, then try again.' : 'This could not be loaded. Wait a moment, then try again.';

/** "2,500.50" -> 2500.5, or null when it is not a price the catalog accepts. */
export function parsePrice(text: string): number | null {
  const s = text.replace(/[,\s₹]/g, '');
  return /^\d{1,10}(\.\d{1,2})?$/.test(s) && Number(s) > 0 ? Number(s) : null;
}

export function parseQty(text: string): number | null {
  const s = text.replace(/[,\s]/g, '');
  return /^\d{1,7}$/.test(s) && Number(s) >= 1 && Number(s) <= MAX_QTY ? Number(s) : null;
}

export type TierRow = { minQty: string; unitPrice: string };
export type TierCheck = { tiers: Tier[]; errors: { minQty?: string; unitPrice?: string }[]; warnings: string[] };

/** Rows left fully blank are ignored. Errors block saving; warnings are allowed but probably a slip. */
export function checkTiers(rows: TierRow[], moq: number | null, basePrice: number | null): TierCheck {
  const out: TierCheck = { tiers: [], errors: [], warnings: [] };
  let lastQty = 0;
  let lastPrice = basePrice;
  for (const row of rows) {
    if (!row.minQty.trim() && !row.unitPrice.trim()) {
      out.errors.push({});
      continue;
    }
    const minQty = parseQty(row.minQty);
    const unitPrice = parsePrice(row.unitPrice);
    const e: TierCheck['errors'][number] = {};
    if (minQty === null) e.minQty = 'Enter a whole number of pieces.';
    else if (moq !== null && minQty < moq) e.minQty = `This must be at least your minimum order, ${moq}.`;
    else if (minQty <= lastQty) e.minQty = `This must be more than ${lastQty}, the step above.`;
    if (unitPrice === null) e.unitPrice = 'Enter a price, like 2200 or 2200.50.';
    out.errors.push(e);
    if (minQty !== null && minQty === moq && !lastQty) out.warnings.push(`The first step starts at your minimum order, so nobody will pay the base price.`);
    if (minQty !== null && unitPrice !== null) {
      if (lastPrice !== null && unitPrice >= lastPrice) out.warnings.push(`From ${minQty} pieces the price does not go down. Buyers expect to pay less when they order more.`);
      out.tiers.push({ minQty, unitPrice });
    }
    if (minQty !== null) lastQty = Math.max(lastQty, minQty);
    if (unitPrice !== null) lastPrice = unitPrice;
  }
  return out;
}

/** What buyers pay, as [from, to, price] with no `to` on the last step. */
export function priceLadder(moq: number, basePrice: number, tiers: Tier[]) {
  const steps = [...(tiers[0]?.minQty === moq ? [] : [{ minQty: moq, unitPrice: basePrice }]), ...tiers];
  return steps.map((s, i) => ({ from: s.minQty, to: steps[i + 1] && steps[i + 1].minQty - 1, price: s.unitPrice }));
}

/** "Silk / Kanjeevaram" for every category, sorted by that path. */
export function categoryPaths(all: Category[]) {
  const byId = new Map(all.map((c) => [c.id, c]));
  const path = (c: Category): string => {
    const parent = c.parentId !== null && byId.get(c.parentId);
    return parent ? `${path(parent)} / ${c.name}` : c.name;
  };
  return all.map((c) => ({ id: c.id, path: path(c) })).sort((a, b) => a.path.localeCompare(b.path));
}

/** The API skips weeks with no orders; the chart must show them as zero. Weeks start on Monday, UTC. */
export function fillWeeks(rows: { week: string; qty: number }[], days: number, now = new Date()) {
  const DAY = 86_400_000;
  const monday = (t: number) => Math.floor(t / DAY) - ((new Date(t).getUTCDay() + 6) % 7);
  const sum = new Map<string, number>();
  for (const r of rows) sum.set(r.week.slice(0, 10), (sum.get(r.week.slice(0, 10)) ?? 0) + r.qty);
  const out: { week: string; qty: number }[] = [];
  for (let d = monday(now.getTime() - days * DAY); d <= monday(now.getTime()); d += 7) {
    const week = new Date(d * DAY).toISOString().slice(0, 10);
    out.push({ week, qty: sum.get(week) ?? 0 });
  }
  return out;
}

/** The next of 2, 4, 6, 8, 10, 20, 40...: a round axis top whose half is also a whole number. */
export function niceMax(n: number) {
  const unit = 10 ** Math.floor(Math.log10(Math.max(n, 1)));
  return [1, 2, 4, 6, 8, 10].map((m) => m * unit).find((m) => m >= n && m > 1)!;
}

/** Warehouse names are stored as ids of letters, digits, - and _. */
export const warehouseId = (name: string) => name.trim().replace(/\s+/g, '-');
export const warehouseName = (id: string) => (id[0].toUpperCase() + id.slice(1)).replace(/[-_]/g, ' ');
