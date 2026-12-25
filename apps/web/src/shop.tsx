// Shared by the public pages: home, catalogue, product, seller, verify, login.
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from './api';
import { money, Photo } from './ui';
import './shop.css';

export type Tier = { minQty: number; unitPrice: number };
/** A row of /products, or of /search?type=product, which has no moq or priceTiers. */
export type Listing = { id: number | string; name: string; description?: string; basePrice?: number | null; moq?: number; priceTiers?: Tier[]; imageIds?: string[]; wholesalerId: string };

export type Custody = { index: number; type: string; role: string; userId: string; actorAddress?: string; dataHash?: string; txHash?: string; timestamp: string };
export type Check = { verified: boolean; onChainCount: number; mirroredCount: number; mismatch: { index: number; reason: string } | null };

/** Price of one piece at qty, by the catalog's rule: the highest tier reached, else the base price. */
export function priceAt(p: { basePrice: number; priceTiers?: Tier[] }, qty: number) {
  let best: Tier = { minQty: 0, unitPrice: p.basePrice };
  for (const t of p.priceTiers ?? []) if (t.minQty <= qty && t.minQty > best.minQty) best = t;
  return best.unitPrice;
}

/** The price steps a buyer can reach, starting at the minimum order (which may be above old tiers). */
export function priceSteps(p: { basePrice: number; moq: number; priceTiers?: Tier[] }) {
  const later = (p.priceTiers ?? []).filter((t) => t.minQty > p.moq).sort((a, b) => a.minQty - b.minQty);
  return [{ minQty: p.moq, unitPrice: priceAt(p, p.moq) }, ...later].map((t, i) => ({ ...t, maxQty: later[i] ? later[i].minQty - 1 : undefined }));
}

/** The tag code in what someone typed, scanned or pasted: a bare code, a /verify/ link, or an older tag's /qr/ link. */
export function codeFrom(text: string) {
  const code = /(?:^|\/)(?:verify|qr)\/([^/?#\s]+)/i.exec(text)?.[1];
  if (!code) return text.replace(/\s+/g, '');
  try {
    return decodeURIComponent(code);
  } catch {
    return code;
  }
}

/** Where to go after logging in. Only pages of this site: ?next= is written by whoever made the link. */
export function safeNext(next: string | null, origin = location.origin) {
  try {
    const url = new URL(next || '/', origin);
    const path = url.pathname + url.search + url.hash;
    // "/.//evil.com" stays on this origin but its path reads as another site's address.
    if (url.origin === origin && !path.startsWith('//') && url.pathname !== '/login') return path;
  } catch {
    // not a URL
  }
  return '/';
}

/** What a check says about a custody record, and which entries (by index) it is about. */
export function judge(events: Custody[], check: Check): { result: 'match' | 'unsigned' | 'unconfirmed' | 'changed' | 'missing'; indexes: number[] } {
  const handoffs = events.filter((e) => e.type === 'handoff');
  if (!check.mismatch) return { result: handoffs.length ? 'match' : 'unsigned', indexes: [] };
  if (check.mismatch.index >= 0) return { result: 'changed', indexes: [check.mismatch.index] };
  // Only the counts differ. Fewer in the contract is a late or reset chain, not proof of tampering.
  if (check.onChainCount < check.mirroredCount) return { result: 'unconfirmed', indexes: handoffs.slice(check.onChainCount).map((e) => e.index) };
  return { result: 'missing', indexes: [] };
}

/** What to tell someone when a request fails. Server messages are for developers. */
export function say(err: unknown, byCode: Record<string, string> = {}) {
  if (err instanceof ApiError) {
    if (byCode[err.code]) return byCode[err.code];
    if (err.status === 429) return 'Too many tries in a short time. Wait a minute, then try again.';
    if (err.status === 401) return 'Your login has ended. Log in again.';
    return 'Something went wrong on our side. Try again in a few minutes.';
  }
  return 'We could not connect. Check your internet and try again.';
}

/** `current` is the code on screen: typing it again calls onSame, since the address would not change. */
export function CodeForm({ initial = '', current, onSame }: { initial?: string; current?: string; onSame?: () => void }) {
  const navigate = useNavigate();
  const [text, setText] = useState(initial);
  function submit(e: FormEvent) {
    e.preventDefault();
    const code = codeFrom(text);
    if (!code) return;
    if (code === current) onSame?.();
    else navigate(`/verify/${encodeURIComponent(code)}`);
  }
  return (
    <form className="inline-form shop-code" onSubmit={submit}>
      <label className="field">
        <span>Code on the tag</span>
        <input required value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </label>
      <button type="submit">Check</button>
    </form>
  );
}

export function ListingGrid({ items }: { items: Listing[] }) {
  return (
    <ul className="shop-grid">
      {items.map((p) => {
        const steps = p.moq && p.basePrice != null ? priceSteps({ basePrice: p.basePrice, moq: p.moq, priceTiers: p.priceTiers }) : [];
        const first = steps[0]?.unitPrice ?? p.basePrice;
        const lowest = Math.min(...steps.map((s) => s.unitPrice));
        return (
          <li key={p.id}>
            <Link to={`/products/${p.id}`}>
              <Photo id={p.imageIds?.[0]} seed={`product:${p.id}`} alt="" />
              <h3>{p.name}</h3>
              {first != null && <p className="num"><b>{money(first)}</b> a piece{lowest < first && `, down to ${money(lowest)} in bulk`}</p>}
              {p.moq != null && <p className="muted num">Minimum {p.moq} {p.moq === 1 ? 'piece' : 'pieces'}</p>}
              {!p.imageIds?.length && <p className="muted">No photo yet</p>}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** A page number kept in the URL under `name`. */
export function usePage(name = 'page') {
  const n = Number(useSearchParams()[0].get(name));
  return Number.isInteger(n) && n > 0 && n <= 10_000 ? n : 1;
}

export function Pager({ meta, name = 'page', label }: { meta?: { page: number; limit: number; total: number; hasMore: boolean }; name?: string; label: string }) {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  if (!meta || (meta.page === 1 && !meta.hasMore)) return null;
  const to = (page: number) => {
    const next = new URLSearchParams(params);
    if (page > 1) next.set(name, String(page));
    else next.delete(name);
    return `${pathname}?${next}`;
  };
  return (
    <nav className="shop-pager" aria-label={label}>
      {meta.page > 1 && <Link className="button second" to={to(meta.page - 1)}>Previous</Link>}
      <span className="num">Page {meta.page} of {Math.max(meta.page, Math.ceil(meta.total / meta.limit))}</span>
      {meta.hasMore && <Link className="button second" to={to(meta.page + 1)}>Next</Link>}
    </nav>
  );
}
