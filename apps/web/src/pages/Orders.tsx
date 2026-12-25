import { Link, useSearchParams } from 'react-router-dom';
import { Party, productName, STEPS, useProduct, type Order } from '../deals';
import '../deals.css';
import { useApi, useSession } from '../hooks';
import { Empty, ErrorNote, Loading, money, PageHead, Photo, Status, when } from '../ui';

// Orders in these states wait for this side; the text says for what.
const TODO: Record<string, [status: string, todo: string][]> = {
  wholesaler: [['paid', 'Pack and ship'], ['placed', 'Confirm or cancel'], ['shipped', 'Mark delivered when it arrives']],
  retailer: [['confirmed', 'Pay for this order']],
};

export function Orders() {
  const { role } = useSession()!.user;
  const [params] = useSearchParams();
  const status = params.get('status') ?? '';
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const link = (s: string, p = 1) => `/orders?${new URLSearchParams({ ...(s && { status: s }), ...(p > 1 && { page: String(p) }) })}`;

  const list = useApi<Order[]>(`/orders?limit=20&page=${page}${status && `&status=${encodeURIComponent(status)}`}`);
  const front = !status && page === 1;
  // The API filters by one status, so each waiting state is its own request. Always three hooks, unused ones idle.
  const todos = TODO[role] ?? [];
  const waiting = [0, 1, 2].map((i) => useApi<Order[]>(front && todos[i] ? `/orders?limit=20&status=${todos[i][0]}` : null));
  const groups = todos.map(([s, todo], i) => ({ status: s, todo, orders: waiting[i].data ?? [], total: waiting[i].meta?.total ?? 0 })).filter((g) => g.orders.length);
  const above = new Set(groups.flatMap((g) => g.orders.map((o) => o.id)));
  const rest = list.data?.filter((o) => !above.has(o.id));
  const failed = list.error ?? waiting.find((w) => w.error)?.error;
  const reload = () => [list, ...waiting].forEach((r) => r.reload());

  return (
    <>
      <PageHead title="Orders" />
      <nav className="deal-filter" aria-label="Filter orders">
        {['', ...STEPS, 'cancelled'].map((s) => (
          <Link key={s} to={link(s)} aria-current={s === status ? 'page' : undefined}>{s || 'All'}</Link>
        ))}
      </nav>
      {failed && <ErrorNote retry={reload}>Some orders did not load. Check your connection.</ErrorNote>}
      {(list.loading || waiting.some((w) => w.loading)) && <Loading rows={5} />}

      {!waiting.some((w) => w.loading) && groups.length > 0 && (
        <section className="deal-section">
          <h2>Waiting for you</h2>
          <ul className="deal-orders">
            {groups.flatMap((g) => g.orders.map((o) => <Row key={o.id} order={o} role={role} todo={g.todo} />))}
          </ul>
          {groups.filter((g) => g.total > g.orders.length).map((g) => (
            <p key={g.status}><Link to={link(g.status)}>See all {g.total} {g.status} orders</Link></p>
          ))}
        </section>
      )}

      {rest && rest.length > 0 && (
        <section className="deal-section">
          <h2 className={groups.length ? undefined : 'sr-only'}>{groups.length ? 'Other orders' : 'Your orders'}</h2>
          <ul className="deal-orders">{rest.map((o) => <Row key={o.id} order={o} role={role} />)}</ul>
        </section>
      )}
      {list.data?.length === 0 && (status || page > 1
        ? <Empty title={status ? `No ${status} orders` : 'No more orders'}><Link to="/orders">See all orders</Link></Empty>
        : role === 'wholesaler'
          ? <Empty title="No orders yet"><p>When a shop orders your sarees, the order appears here for you to confirm.</p><Link to="/sell">See your listings</Link></Empty>
          : <Empty title="No orders yet"><p>Pick a saree, choose how many, and place your first order.</p><Link className="button" to="/catalog">Browse sarees</Link></Empty>)}
      {(page > 1 || list.meta?.hasMore) && (
        <nav className="actions" aria-label="Pages">
          {page > 1 && <Link className="button second" to={link(status, page - 1)}>Newer orders</Link>}
          {list.meta?.hasMore && <Link className="button second" to={link(status, page + 1)}>Older orders</Link>}
        </nav>
      )}
    </>
  );
}

function Row({ order: o, role, todo }: { order: Order; role: string; todo?: string }) {
  const first = useProduct(o.items[0].productId);
  const more = o.items.length - 1;
  return (
    <li>
      <Photo id={first?.imageIds?.[0]} seed={String(o.items[0].productId)} alt="" />
      <div className="deal-what">
        <Link to={`/orders/${o.id}`}>{productName(first)}{more > 0 && ` and ${more} more`}</Link>
        <span>{role === 'wholesaler' ? 'For' : 'From'} <Party userId={role === 'wholesaler' ? o.retailerId : o.wholesalerId} /></span>
        <span className="muted">{when(o.createdAt)}</span>
      </div>
      <div className="deal-state">
        <strong className="num">{money(o.total)}</strong>
        <Status value={o.status} />
        {o.paymentStatus === 'refund_due' && <span className="status bad">Refund due</span>}
        {todo && <span className="deal-todo">{todo}</span>}
      </div>
    </li>
  );
}
