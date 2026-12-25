import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useApi, useSession } from '../hooks';
import { StockEditor } from '../StockEditor';
import { loadError, type Paged, type Product, type Stock } from '../seller';
import { Dialog, Empty, ErrorNote, Loading, money, PageHead, Photo } from '../ui';
import '../seller.css';

const LIMIT = 20;

export function Listings() {
  const me = useSession()!.user.id;
  const deleted = (useLocation().state as { deleted?: string } | null)?.deleted;
  const [params] = useSearchParams();
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const { data, meta, error, status, loading, reload } = useApi<Product[]>(`/products?wholesalerId=${encodeURIComponent(me)}&page=${page}&limit=${LIMIT}`);
  const paged = meta as Paged | undefined;
  const none = data && paged?.total === 0;

  return (
    <>
      <PageHead title="My listings" intro={paged && paged.total > 0 && `${paged.total} ${paged.total === 1 ? 'listing' : 'listings'} on sale.`}>
        <Link to="/sell/insights" className="button second">Sales insights</Link>
        {!none && <Link to="/sell/new" className="button">Add a listing</Link>}
      </PageHead>
      <div className="stack">
        {deleted && <p className="note good" role="status">{deleted} is deleted.</p>}
        {error && <ErrorNote retry={reload}>{loadError(status)}</ErrorNote>}
        {loading && <Loading rows={5} />}
        {none && (
          <Empty title="List your first saree">
            <p>Add a photo, a price and the smallest order you accept. Retailers can then find it, ask you about it and place an order.</p>
            <Link to="/sell/new" className="button">Add your first listing</Link>
          </Empty>
        )}
        {data && !data.length && !none && <Empty title="Nothing on this page"><Link to="/sell">Go to the first page</Link></Empty>}
        {!!data?.length && <ul className="sell-list">{data.map((p) => <Row key={p.id} p={p} />)}</ul>}
        {paged && paged.total > LIMIT && !!data?.length && (
          <nav className="sell-pages" aria-label="Pages of listings">
            {page > 1 ? <Link className="button second" to={`?page=${page - 1}`}>Previous</Link> : <span />}
            <span>Page {page} of {Math.ceil(paged.total / LIMIT)}</span>
            {paged.hasMore ? <Link className="button second" to={`?page=${page + 1}`}>Next</Link> : <span />}
          </nav>
        )}
      </div>
    </>
  );
}

function Row({ p }: { p: Product }) {
  const { data, status, reload } = useApi<Stock>(`/inventory/${p.id}`);
  const [changed, setChanged] = useState<Stock>();
  const [open, setOpen] = useState(false);
  const stock = changed ?? data;
  const last = p.priceTiers.at(-1);
  return (
    <li>
      <Photo id={p.imageIds?.[0]} seed={String(p.id)} alt="" />
      <div className="sell-name">
        <h2><Link to={`/sell/${p.id}`}>{p.name}</Link></h2>
        {!p.imageIds?.length && <span className="muted">No photo yet</span>}
      </div>
      <dl>
        <div><dt>Price</dt><dd>{money(p.basePrice)}{last && <small>{money(last.unitPrice)} from {last.minQty}</small>}</dd></div>
        <div><dt>Minimum order</dt><dd>{p.moq.toLocaleString('en-IN')}</dd></div>
        <div><dt>Stock</dt><dd>{stock ? <StockLevel stock={stock} moq={p.moq} /> : status === undefined ? '…' : 'Could not load'}</dd></div>
      </dl>
      <div className="actions">
        <button type="button" className="second" onClick={() => setOpen(true)} aria-label={`Change stock of ${p.name}`}>Change stock</button>
        <Link to={`/sell/${p.id}`} className="button second" aria-label={`Edit ${p.name}`}>Edit</Link>
      </div>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Stock of ${p.name}`}>
        <StockEditor productId={p.id} stock={stock} error={status} reload={reload} onChange={setChanged} />
      </Dialog>
    </li>
  );
}

function StockLevel({ stock, moq }: { stock: Stock; moq: number }) {
  if (!stock.tracked) return <>Not counted</>;
  if (stock.total === 0) return <span className="status bad">Sold out</span>;
  return <>{stock.total.toLocaleString('en-IN')}{stock.total < moq && <small className="sell-bad">Less than one minimum order</small>}</>;
}
