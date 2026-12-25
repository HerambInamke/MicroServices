import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useApi, useSession } from '../hooks';
import { priceAt, priceSteps, say, type Listing } from '../shop';
import { Empty, ErrorNote, Loading, money, Photo, useAction } from '../ui';

type Full = Listing & { moq: number; basePrice: number };
type Stock = { tracked: boolean; total: number };
type Trust = { score: number; reviewCount: number; delivered: number; cancelled: number };

const MAX_QTY = 1_000_000;
const count = (n: number, one: string) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : `${one}s`}`;

export function Product() {
  const { id = '' } = useParams();
  const { data: p, error, status, reload } = useApi<Full>(`/products/${encodeURIComponent(id)}`);
  if (p) return <Listed key={p.id} p={p} />;
  if (status === 404 || status === 400) {
    return <Empty title="This saree is not listed any more"><p>The seller may have removed it.</p><Link className="button" to="/catalog">See all sarees</Link></Empty>;
  }
  if (error) return <ErrorNote retry={reload}>This saree could not be loaded. Check your internet and try again.</ErrorNote>;
  return <Loading rows={5} />;
}

function Listed({ p }: { p: Full }) {
  const images = p.imageIds ?? [];
  const [shown, setShown] = useState(0);
  return (
    <div className="shop-product">
      <div className="shop-gallery">
        <Photo id={images[shown]} seed={`product:${p.id}`} alt={`${p.name}, photo ${shown + 1}`} />
        {!images.length && <p className="muted">No photo yet. This is a pattern, not the saree.</p>}
        {images.length > 1 && (
          <div className="shop-thumbs">
            {images.map((image, i) => (
              <button key={image} type="button" aria-label={`Show photo ${i + 1}`} aria-pressed={i === shown} onClick={() => setShown(i)}>
                <Photo id={image} seed={image} alt="" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="stack">
        <h1>{p.name}</h1>
        {p.description && <p className="shop-text">{p.description}</p>}
        <Buy p={p} />
        <SellerBox id={p.wholesalerId} />
      </div>
    </div>
  );
}

function Buy({ p }: { p: Full }) {
  const session = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [text, setText] = useState(params.get('qty') ?? String(p.moq));
  const { data: stock, reload: recount } = useApi<Stock>(`/inventory/${p.id}`);
  const { busy, error, run } = useAction();
  const [unsure, setUnsure] = useState(false);

  const steps = priceSteps(p);
  const left = stock?.tracked ? stock.total : undefined; // undefined: this seller does not count stock here, or we could not ask
  const soldOut = left !== undefined && left < p.moq;
  const qty = Number(text);
  const problem = !Number.isInteger(qty) || qty < 1 ? 'Type how many pieces you want, as a whole number.'
    : qty < p.moq ? `The minimum order is ${count(p.moq, 'piece')}.`
      : qty > MAX_QTY ? `One order can have at most ${count(MAX_QTY, 'piece')}.`
        : left !== undefined && qty > left ? `Only ${count(left, 'piece')} left.` : undefined;
  const price = priceAt(p, qty);
  const step = problem ? undefined : steps.filter((s) => s.minQty <= qty).at(-1);
  const cheaper = problem ? undefined : steps.find((s) => s.minQty > qty && s.unitPrice < price && (left === undefined || s.minQty <= left));

  function order(e: FormEvent) {
    e.preventDefault();
    if (unsure || problem || session?.user.role !== 'retailer') return; // Enter submits even with no button
    run(async () => {
      try {
        const placed = await api<{ id: string }>('POST', '/orders', { items: [{ productId: Number(p.id), qty }] });
        navigate(`/orders/${encodeURIComponent(placed.id)}`);
      } catch (err) {
        // No clear answer: the order may exist, so do not offer to send it again.
        if (!(err instanceof ApiError) || err.status === 504 || ['UPSTREAM_UNAVAILABLE', 'INTERNAL', 'HTTP_ERROR'].includes(err.code)) {
          setUnsure(true);
          return;
        }
        if (err.code === 'OUT_OF_STOCK') recount();
        throw new Error(say(err, {
          OUT_OF_STOCK: 'There are not enough pieces left. Someone may have just bought some. Choose a smaller quantity.',
          BELOW_MOQ: 'The seller has raised the minimum order. Reload the page to see it.',
          PRODUCT_NOT_FOUND: 'The seller has removed this saree.',
        }));
      }
    });
  }

  function message() {
    run(async () => {
      try {
        const thread = await api<{ id: string }>('POST', '/chat/threads', { participantId: p.wholesalerId });
        navigate(`/chat/${encodeURIComponent(thread.id)}`);
      } catch (err) {
        throw new Error(say(err));
      }
    });
  }

  return (
    <form className="shop-buy" onSubmit={order} noValidate>
      <table>
        <thead><tr><th scope="col">If you buy</th><th scope="col">Each piece costs</th></tr></thead>
        <tbody>
          {steps.map((s) => (
            <tr key={s.minQty} className={s === step ? 'on' : undefined} aria-current={s === step || undefined}>
              <td>{s.maxQty === undefined ? `${s.minQty} or more` : s.maxQty === s.minQty ? s.minQty : `${s.minQty} to ${s.maxQty}`}</td>
              <td>{money(s.unitPrice)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {soldOut ? (
        <p className="note bad">{left === 0 ? 'Out of stock.' : `Only ${count(left!, 'piece')} left. The minimum order is ${p.moq}.`} Ask the seller when more will come.</p>
      ) : (
        <div className="shop-sum">
          <label className="field">
            <span>How many pieces?</span>
            <input type="number" inputMode="numeric" min={p.moq} max={left} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!!problem} />
            <small>Minimum {p.moq}{left !== undefined && `, ${left.toLocaleString('en-IN')} in stock`}</small>
          </label>
          <output className="num">
            {problem ? <span className="shop-problem">{problem}</span> : (
              <>
                <strong>{money((Math.round(price * 100) * qty) / 100)}</strong>
                <span>{count(qty, 'piece')} at {money(price)} each</span>
              </>
            )}
          </output>
          {stock && !stock.tracked && <p className="muted">This seller does not show stock here. Send a message to ask.</p>}
          {cheaper && <p className="note good">Add {cheaper.minQty - qty} more, and each piece costs {money(cheaper.unitPrice)}.</p>}
        </div>
      )}

      <ErrorNote>{error}</ErrorNote>
      {unsure ? (
        <div className="shop-verdict wait" role="alert">
          <h2>We are not sure your order went through</h2>
          <p>The connection broke before we got an answer. Look in your orders before you order again.</p>
          <Link className="button" to="/orders">See my orders</Link>
        </div>
      ) : !session ? (
        <>
          <div className="actions"><Link className="button" to={`/login?next=${encodeURIComponent(`/products/${p.id}${problem ? '' : `?qty=${qty}`}`)}`}>{soldOut ? 'Log in to ask the seller' : 'Log in to order'}</Link></div>
          <p className="muted">You need a retailer account to order or to message the seller.</p>
        </>
      ) : session.user.role === 'retailer' ? (
        <div className="actions">
          {!soldOut && <button type="submit" disabled={busy || !!problem}>Place order</button>}
          <button type="button" className="second" disabled={busy} onClick={message}>Message the seller</button>
        </div>
      ) : session.user.id === p.wholesalerId ? (
        <div className="actions"><Link className="button second" to={`/sell/${p.id}`}>Edit your listing</Link></div>
      ) : (
        <p className="note">Only retailer accounts can order.</p>
      )}
    </form>
  );
}

function SellerBox({ id }: { id: string }) {
  const { data: profile } = useApi<{ businessName: string }>(`/profiles/${encodeURIComponent(id)}`);
  const { data: trust } = useApi<Trust>(`/trust-score/${encodeURIComponent(id)}`);
  const known = trust && trust.reviewCount + trust.delivered + trust.cancelled > 0;
  return (
    <section className="shop-seller">
      <div>
        <h2>{profile ? `Sold by ${profile.businessName}` : 'The seller'}</h2>
        {trust && <p className="muted">{known ? `${count(trust.reviewCount, 'review')}, ${count(trust.delivered, 'order')} delivered` : 'New seller. No reviews or finished orders yet.'}</p>}
        <p><Link to={`/sellers/${encodeURIComponent(id)}`}>See this seller</Link></p>
      </div>
      {known && <p className="shop-score num"><strong>{trust.score}</strong> trust score out of 100</p>}
    </section>
  );
}
