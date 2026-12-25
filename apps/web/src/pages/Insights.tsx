import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useSession } from '../hooks';
import { categoryPaths, fillWeeks, loadError, niceMax, type Category, type Product } from '../seller';
import { ErrorNote, Field, Loading, money, PageHead } from '../ui';
import '../seller.css';

type Summary = { period: string; revenue: number; paidOrders: number; ordersByStatus: Record<string, number>; topProducts: { productId: number; qty: number }[] };
type Trend = { period: string; weeks: { week: string; categoryId: number; qty: number }[] };

const PERIOD: Record<string, string> = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '365d': 'Last 12 months' };
const STATUSES: Record<string, string> = {
  placed: 'Waiting for you to confirm', confirmed: 'Waiting for payment', paid: 'Paid, ready to send', shipped: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled',
};
const pieces = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'piece' : 'pieces'}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// While a new period loads, the last answer stays on screen, dimmed.
function useHeld<T>(path: string) {
  const r = useApi<T>(path);
  const held = useRef<T>(undefined);
  useEffect(() => {
    if (r.data) held.current = r.data;
  }, [r.data]);
  return { ...r, shown: r.data ?? held.current };
}

export function Insights() {
  return (
    <>
      <PageHead title="Sales insights" intro="Your own sales, and what retailers are ordering across the marketplace.">
        <Link to="/sell" className="button second">My listings</Link>
      </PageHead>
      <div className="sell-after">
        <MySales />
        <Market />
      </div>
    </>
  );
}

function PeriodSelect({ value, options, onChange }: { value: string; options: string[]; onChange: (p: string) => void }) {
  return (
    <Field label="Period">
      <select value={value} onChange={(e) => onChange(e.target.value)}>{options.map((p) => <option key={p} value={p}>{PERIOD[p]}</option>)}</select>
    </Field>
  );
}

function MySales() {
  const me = useSession()!.user.id;
  const [period, setPeriod] = useState('30d');
  const { shown: s, data, error, status, reload } = useHeld<Summary>(`/analytics/seller/${encodeURIComponent(me)}/summary?period=${period}`);
  const known = s ? Object.keys(STATUSES).filter((k) => s.ordersByStatus[k]) : [];
  const empty = s && !known.length && !s.paidOrders && !s.topProducts.length;
  return (
    <section className="panel stack">
      <div className="sell-filters">
        <h2>Your sales</h2>
        <PeriodSelect value={period} options={['7d', '30d', '90d']} onChange={setPeriod} />
      </div>
      {error && <ErrorNote retry={reload}>{loadError(status)}</ErrorNote>}
      {!s && !error && <Loading rows={4} />}
      {empty && !error && (
        <div className="stack">
          <p><strong>No orders in the {PERIOD[s.period].toLowerCase()}.</strong> When a retailer places an order, you will see here what sold and what you were paid.</p>
          <p>Listings with a photo and a bulk price give a buyer more to decide on.</p>
          <div><Link to="/sell" className="button second">Check my listings</Link></div>
        </div>
      )}
      {s && !empty && (
        <div className={data || error ? 'stack' : 'stack sell-dim'}>
          <p className="sell-hero"><strong>{money(s.revenue)}</strong> <span>paid by buyers for {s.paidOrders} {s.paidOrders === 1 ? 'order' : 'orders'}, {PERIOD[s.period].toLowerCase()}</span></p>
          <div className="cols">
            <Bars caption="Orders placed, by where they are now" head={['Order', 'Orders']} rows={known.map((k) => ({ key: k, label: STATUSES[k], n: s.ordersByStatus[k] }))} none="No new orders in this period." />
            <Bars caption="Most ordered listings" head={['Listing', 'Pieces']} rows={s.topProducts.map((t) => ({ key: String(t.productId), label: <ProductName id={t.productId} />, n: t.qty }))} none="Nothing was ordered in this period." />
          </div>
          <p className="muted"><Link to="/orders">See your orders</Link></p>
        </div>
      )}
    </section>
  );
}

function ProductName({ id }: { id: number }) {
  const { data, loading } = useApi<Product>(`/products/${id}`);
  return data ? <Link to={`/sell/${id}`}>{data.name}</Link> : <>{loading ? '…' : 'A deleted listing'}</>;
}

// The table is the chart's own text version: every bar sits beside its label and its number.
function Bars({ caption, head, rows, none }: { caption: string; head: [string, string]; rows: { key: string; label: ReactNode; n: number }[]; none: string }) {
  const max = Math.max(...rows.map((r) => r.n));
  return (
    <table className="sell-bars">
      <caption>{caption}</caption>
      <thead className="sr-only"><tr><th scope="col">{head[0]}</th><th scope="col">{head[1]}</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">
              {r.label}
              <svg aria-hidden="true" width="100%" height="12">
                <svg width={`${Math.max(1, (r.n / max) * 100)}%`} height="12"><rect x="-4" width="100%" height="12" rx="4" style={{ width: 'calc(100% + 4px)' }} /></svg>
              </svg>
            </th>
            <td>{r.n.toLocaleString('en-IN')}</td>
          </tr>
        ))}
        {!rows.length && <tr><td colSpan={2}>{none}</td></tr>}
      </tbody>
    </table>
  );
}

function Market() {
  const [period, setPeriod] = useState('90d');
  const [category, setCategory] = useState('');
  const categories = useApi<Category[]>('/categories').data ?? [];
  const { shown, data, error, status, reload } = useHeld<Trend>(`/analytics/trends?period=${period}${category && `&category=${category}`}`);
  const weeks = shown && fillWeeks(shown.weeks, shown.period === '365d' ? 365 : parseInt(shown.period, 10));
  const total = weeks?.reduce((n, w) => n + w.qty, 0);
  return (
    <section className="panel stack">
      <div className="sell-filters">
        <h2>What the marketplace is ordering</h2>
        <PeriodSelect value={period} options={['30d', '90d', '365d']} onChange={setPeriod} />
        <Field label="Category">
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {categoryPaths(categories).map((c) => <option key={c.id} value={c.id}>{c.path}</option>)}
          </select>
        </Field>
      </div>
      {error && <ErrorNote retry={reload}>{loadError(status)}</ErrorNote>}
      {!shown && !error && <Loading rows={4} />}
      {weeks && total === 0 && <p>No orders in this category and period yet. Try a longer period or all categories.</p>}
      {weeks && !!total && (
        <div className={data || error ? 'stack' : 'stack sell-dim'}>
          <p>{pieces(total)} ordered from all sellers, {PERIOD[shown!.period].toLowerCase()}. The last bar is this week so far.</p>
          <WeekChart weeks={weeks} />
          <details>
            <summary>Show as a table</summary>
            <div className="table-wrap">
              <table className="sell-stock">
                <thead><tr><th scope="col">Week starting</th><th scope="col" className="sell-right">Pieces</th></tr></thead>
                <tbody>{weeks.map((w) => <tr key={w.week}><td>{day(w.week)} {w.week.slice(0, 4)}</td><td className="sell-right">{w.qty.toLocaleString('en-IN')}</td></tr>)}</tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </section>
  );
}

const H = 200;
const TOP = 8;
const BOTTOM = 26;
const LEFT = 52;

function WeekChart({ weeks }: { weeks: { week: string; qty: number }[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number>();
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);

  const n = weeks.length;
  const max = niceMax(Math.max(...weeks.map((w) => w.qty)));
  const band = Math.max(0, width - LEFT) / n;
  const bar = Math.min(24, Math.max(1, band - 2));
  const floor = H - BOTTOM;
  const y = (v: number) => floor - (v / max) * (floor - TOP);
  const mid = (i: number) => LEFT + band * (i + 0.5);
  const every = Math.ceil(64 / (band || 64)); // a date needs about 64px
  const i = at !== undefined && at < n ? at : undefined;

  const key = (e: KeyboardEvent) => {
    const to = { ArrowLeft: (i ?? n) - 1, ArrowRight: (i ?? n - 2) + 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setAt(Math.min(n - 1, Math.max(0, to)));
  };
  const best = weeks.reduce((a, b) => (b.qty > a.qty ? b : a));

  return (
    <div ref={box} className="sell-chart" role="group" tabIndex={0} onKeyDown={key} onFocus={() => setAt((x) => x ?? n - 1)} onBlur={() => setAt(undefined)}
      onPointerMove={(e) => { const x = e.clientX - box.current!.getBoundingClientRect().left - LEFT; setAt(x < 0 ? undefined : Math.min(n - 1, Math.floor(x / band))); }}
      onPointerLeave={() => setAt(undefined)}
      aria-label={`Pieces ordered each week. The busiest week started ${day(best.week)}, with ${pieces(best.qty)}. Use the left and right arrow keys to read each week.`}>
      {width > 0 && (
        <svg width={width} height={H} aria-hidden="true">
          {[0, max / 2, max].map((v) => (
            <g key={v}>
              <line x1={LEFT} x2={width} y1={y(v) + 0.5} y2={y(v) + 0.5} />
              <text x={LEFT - 8} y={y(v) + 4} textAnchor="end">{v >= 10_000 ? Intl.NumberFormat('en-IN', { notation: 'compact' }).format(v) : v.toLocaleString('en-IN')}</text>
            </g>
          ))}
          {i !== undefined && <rect className="sell-band" x={LEFT + band * i} width={band} y={TOP} height={floor - TOP} />}
          {weeks.map((w, k) => {
            if (!w.qty) return null;
            const h = Math.max(2, floor - y(w.qty));
            const r = Math.min(4, h, bar / 2);
            const x = mid(k) - bar / 2;
            return <path key={w.week} d={`M${x} ${floor}v${r - h}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`} />;
          })}
          {weeks.map((w, k) => (n - 1 - k) % every === 0 && mid(k) - LEFT > 20 && (
            <text key={w.week} x={Math.min(mid(k), width - 24)} y={H - 6} textAnchor="middle">{day(w.week)}</text>
          ))}
        </svg>
      )}
      {i !== undefined && (
        <p className="sell-tip" style={{ left: Math.min(Math.max(mid(i), 80), width - 80) }}><strong>{pieces(weeks[i].qty)}</strong><span>Week of {day(weeks[i].week)}</span></p>
      )}
      <span className="sr-only" role="status">{i !== undefined && `Week of ${day(weeks[i].week)}: ${pieces(weeks[i].qty)}`}</span>
    </div>
  );
}
