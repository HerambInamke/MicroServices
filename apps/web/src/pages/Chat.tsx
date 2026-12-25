import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, apiFull, listen } from '../api';
import { merge, Party, priceAt, productName, useProduct, write, type Message, type Offer, type Order, type Product } from '../deals';
import '../deals.css';
import { useApi, useSession } from '../hooks';
import { Dialog, Empty, ErrorNote, Field, Loading, money, Photo, Status, useAction, when } from '../ui';

type Thread = { id: string; wholesalerId: string; retailerId: string; lastMessageAt: string };
type Terms = { productId: string; qty: number; unitPrice: number };

// The page is rebuilt for every thread; keeping the last list stops it from flashing empty each time.
let kept: { user: string; threads: Thread[] } | undefined;
// Offers ordered since the page loaded. The API does not say which accepted offers were used.
const ordered = new Map<string, string>();

export function Chat() {
  const { threadId } = useParams();
  const me = useSession()!.user;
  const { data, error, reload } = useApi<Thread[]>('/chat/threads?limit=100');
  if (data) kept = { user: me.id, threads: data };
  const threads = data ?? (kept?.user === me.id ? kept.threads : undefined);

  return (
    <div className={`bleed deal-chat${threadId ? ' open' : ''}`}>
      <aside aria-label="Conversations">
        <h1>Messages</h1>
        {error && <ErrorNote retry={reload}>Your conversations did not load. Check your connection.</ErrorNote>}
        {!threads && !error && <Loading rows={4} />}
        {threads?.length === 0 && (
          <Empty title="No conversations yet">
            {me.role === 'retailer'
              ? <><p>Open a saree and message its seller to ask a question or agree on a price.</p><Link className="button" to="/catalog">Browse sarees</Link></>
              : <p>When a shop writes to you, the conversation appears here. You can also write to a buyer from their order.</p>}
          </Empty>
        )}
        <ul className="deal-threads">
          {threads?.map((t) => (
            <li key={t.id}>
              <NavLink to={`/chat/${t.id}`}>
                <strong><Party userId={t.wholesalerId === me.id ? t.retailerId : t.wholesalerId} /></strong>
                <span className="muted">{when(t.lastMessageAt)}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </aside>
      {threadId
        ? <Conversation key={threadId} id={threadId} thread={threads?.find((t) => t.id === threadId)} onActivity={reload} />
        : <section className="deal-pick">{!!threads?.length && <p className="muted">Pick a conversation to read it.</p>}</section>}
    </div>
  );
}

function Conversation({ id, thread, onActivity }: { id: string; thread?: Thread; onActivity: () => void }) {
  const me = useSession()!.user;
  const base = `/chat/threads/${encodeURIComponent(id)}`;
  const held = useRef<Message[]>([]);
  const [messages, setMessages] = useState<Message[]>();
  const [hasOlder, setHasOlder] = useState(false);
  const [failed, setFailed] = useState<Error>();
  const [offering, setOffering] = useState(false);
  const [text, setText] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const sending = useAction();
  const older = useAction();

  const add = useCallback((incoming: Message[]) => {
    held.current = merge(held.current, incoming);
    setMessages(held.current);
  }, []);

  const page = useCallback((before?: string) => apiFull<Message[]>('GET', `${base}/messages?limit=50${before ? `&before=${before}` : ''}`), [base]);

  // Reads again everything already on screen, so a gap or an answered offer from while we were offline is filled in.
  const refresh = useCallback(async () => {
    const oldest = held.current[0]?.id;
    try {
      const got: Message[] = [];
      let more: boolean;
      do {
        const reply = await page(got.at(-1)?.id);
        got.push(...reply.data);
        more = !!reply.meta.hasMore;
      } while (more && oldest && got.at(-1)!.id > oldest);
      add(got);
      setHasOlder(more);
      setFailed(undefined);
    } catch (err) {
      setFailed(err as Error);
    }
  }, [page, add]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const ready = !!messages;
  useEffect(() => {
    if (!ready) return; // do not keep a socket trying on a thread we cannot read
    const stop = listen(`/chat/${encodeURIComponent(id)}`, (frame) => {
      if (!frame) return void refresh();
      add([frame.message]);
      if (frame.type === 'message') onActivity();
    });
    // The first connect is not announced, so catch what arrived between the first read and the socket opening.
    const catchUp = setTimeout(refresh, 4000);
    return () => {
      stop();
      clearTimeout(catchUp);
    };
  }, [ready, id, refresh, add, onActivity]);

  function sent(m: Message) {
    add([m]);
    onActivity();
    scroller.current?.scrollTo(0, 0); // the list grows upward, so 0 is the newest message
  }

  function send(e?: FormEvent) {
    e?.preventDefault();
    const body = text.trim();
    if (!body) return;
    sending.run(async () => {
      sent(await write(() => api<Message>('POST', `${base}/messages`, { text: body }), refresh));
      setText('');
    });
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  }

  if (!messages && failed) {
    const gone = failed instanceof ApiError && (failed.status === 404 || failed.status === 403);
    return (
      <section>
        {gone
          ? <Empty title="This conversation is not in your account"><p>It may belong to another login.</p><Link to="/chat">See your messages</Link></Empty>
          : <ErrorNote retry={refresh}>This conversation did not load. Check your connection.</ErrorNote>}
      </section>
    );
  }

  const other = thread && (thread.wholesalerId === me.id ? thread.retailerId : thread.wholesalerId);
  return (
    <section aria-label="Conversation">
      <header>
        <Link to="/chat" className="deal-all">All messages</Link>
        <h2>{other ? <Party userId={other} link={me.role === 'retailer'} /> : 'Conversation'}</h2>
        {thread && <button type="button" className="second" onClick={() => setOffering(true)}>Make an offer</button>}
      </header>
      <div className="deal-scroll" ref={scroller} tabIndex={0} role="region" aria-label="Message history">
        <div>
          {!messages && <Loading />}
          {hasOlder && (
            <button type="button" className="quiet" disabled={older.busy} onClick={() => older.run(async () => {
              const reply = await page(held.current[0].id);
              add(reply.data);
              setHasOlder(!!reply.meta.hasMore);
            })}>Show earlier messages</button>
          )}
          {older.error && <ErrorNote>Earlier messages did not load. Try again.</ErrorNote>}
          {messages?.length === 0 && <p className="muted">No messages yet. Ask a question, or make an offer on a saree.</p>}
          <ol className="deal-log" role="log">
            {messages?.map((m) => (
              <li key={m.id} className={m.senderId === me.id ? 'mine' : undefined}>
                <span className="sr-only">{m.senderId === me.id ? 'You:' : 'They:'}</span>
                {m.kind === 'offer' && m.offer
                  ? <OfferCard id={m.id} offer={m.offer} mine={m.senderId === me.id} buyer={me.role === 'retailer'} base={base} onMessage={sent} refresh={refresh} />
                  : <p>{m.text}</p>}
                <time className="muted" dateTime={m.createdAt}>{when(m.createdAt)}</time>
              </li>
            ))}
          </ol>
        </div>
      </div>
      <form className="deal-compose" onSubmit={send}>
        {messages && failed && <ErrorNote retry={refresh}>You may be offline. New messages will show when you are back.</ErrorNote>}
        <ErrorNote>{sending.error}</ErrorNote>
        <div>
          <label className="sr-only" htmlFor="deal-text">Your message</label>
          <textarea id="deal-text" rows={1} maxLength={2000} placeholder="Write a message" enterKeyHint="send" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
          <button disabled={sending.busy || !messages}>Send</button>
        </div>
      </form>
      {thread && (
        <Dialog open={offering} onClose={() => setOffering(false)} title="Make an offer">
          <NewOffer
            sellerId={thread.wholesalerId}
            submit={async (terms) => {
              sent(await write(() => api<Message>('POST', `${base}/offers`, terms), refresh));
              setOffering(false);
            }}
          />
        </Dialog>
      )}
    </section>
  );
}

function OfferCard({ id, offer, mine, buyer, base, onMessage, refresh }: {
  id: string; offer: Offer; mine: boolean; buyer: boolean; base: string; onMessage: (m: Message) => void; refresh: () => void;
}) {
  const product = useProduct(offer.productId);
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  const [countering, setCountering] = useState(false);
  const [used, setUsed] = useState(false);
  const orderId = ordered.get(id);
  const total = offer.qty * offer.unitPrice;

  const respond = (body: object) => write(() => api<Message>('POST', `${base}/offers/${id}/respond`, body), refresh);

  // Safe to press again after a lost answer: the server lets an offer price only one order.
  const order = () => run(() => write(async () => {
    try {
      const o = await api<Order>('POST', '/orders', { items: [{ productId: Number(offer.productId), qty: offer.qty, offerId: id }] });
      ordered.set(id, o.id);
      navigate(`/orders/${o.id}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'OFFER_ALREADY_USED')) throw err;
      setUsed(true);
    }
  }, refresh));

  return (
    <article className={`deal-offer ${offer.status}`}>
      <div className="deal-terms">
        <Photo id={product?.imageIds?.[0]} seed={offer.productId} alt="" />
        <div className="deal-what">
          {product === null ? productName(product) : <Link to={`/products/${offer.productId}`}>{productName(product)}</Link>}
          <span className="num">{offer.qty} × {money(offer.unitPrice)}</span>
          <strong className="num">{money(total)}</strong>
        </div>
        <Status value={offer.status !== 'open' ? offer.status : mine ? 'waiting' : 'new offer'} />
      </div>
      {offer.status === 'open' && mine && <p className="muted">Waiting for their answer.</p>}
      {offer.status === 'open' && !mine && (
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => run(async () => { await respond({ action: 'accept' }); refresh(); })}>Accept</button>
          <button type="button" className="second" disabled={busy} onClick={() => setCountering(true)}>Change the offer</button>
          <button type="button" className="quiet" disabled={busy} onClick={() => run(async () => { await respond({ action: 'decline' }); refresh(); })}>Decline</button>
        </div>
      )}
      {offer.status === 'countered' && <p className="muted">Replaced by a newer offer.</p>}
      {offer.status === 'accepted' && !buyer && <p>Agreed. The buyer can now order at this price.</p>}
      {offer.status === 'accepted' && buyer && (
        orderId
          ? <p>Ordered. <Link to={`/orders/${orderId}`}>See the order</Link></p>
          : used
            ? <p role="status">You already ordered with this offer. <Link to="/orders">See your orders</Link>, or make a new offer to buy more.</p>
            : <div className="actions"><button type="button" disabled={busy} onClick={order}>Place order for {money(total)}</button></div>
      )}
      <ErrorNote>{error}</ErrorNote>
      <Dialog open={countering} onClose={() => setCountering(false)} title="Change the offer">
        <TermsForm
          product={product}
          start={offer}
          submit={async ({ qty, unitPrice }) => {
            onMessage(await respond({ action: 'counter', qty, unitPrice }));
            refresh();
            setCountering(false);
          }}
        />
      </Dialog>
    </article>
  );
}

function NewOffer({ sellerId, submit }: { sellerId: string; submit: (t: Terms) => Promise<void> }) {
  const [page, setPage] = useState(1);
  const [products, setProducts] = useState<Product[]>([]);
  const [chosen, setChosen] = useState('');
  const { data, meta, error, reload } = useApi<Product[]>(`/products?wholesalerId=${encodeURIComponent(sellerId)}&limit=100&page=${page}`);
  useEffect(() => {
    if (data) setProducts((list) => [...list.filter((p) => !data.some((d) => d.id === p.id)), ...data]);
  }, [data]);
  const product = products.find((p) => String(p.id) === chosen);

  if (error) return <ErrorNote retry={reload}>The sarees did not load. Check your connection.</ErrorNote>;
  if (!products.length) return data?.length === 0 ? <p>This seller has no sarees listed now.</p> : <Loading rows={2} />;
  return (
    <>
      <Field label="Saree">
        <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
          <option value="">Choose a saree</option>
          {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      {(!data || meta?.hasMore) && <button type="button" className="quiet" disabled={!data} onClick={() => setPage(page + 1)}>Load more sarees</button>}
      {product && <TermsForm key={product.id} product={product} submit={submit} />}
    </>
  );
}

/** Quantity and price per saree. Below the seller's minimum an offer could be accepted but never ordered. */
function TermsForm({ product, start, submit }: { product: Product | null | undefined; start?: Offer; submit: (t: Terms) => Promise<void> }) {
  const [qty, setQty] = useState(String(start?.qty ?? product!.moq));
  const [price, setPrice] = useState(String(start?.unitPrice ?? priceAt(product!, product!.moq)));
  const { busy, error, run } = useAction();
  const total = Number(qty) * Number(price);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    run(() => submit({ productId: start?.productId ?? String(product!.id), qty: Number(qty), unitPrice: Number(price) }));
  }

  return (
    <form className="stack" onSubmit={onSubmit}>
      {start && <p><strong>{productName(product)}</strong></p>}
      <div className="deal-pair">
        <Field label="How many" hint={product && `At least ${product.moq}`}>
          <input type="number" inputMode="numeric" required min={product?.moq ?? 1} max={1_000_000} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label="Price for one (₹)" hint={product && Number(qty) >= product.moq && `List price ${money(priceAt(product, Number(qty)))}`}>
          <input type="number" inputMode="decimal" required min={0.01} max={100_000_000} step={0.01} value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
      </div>
      <p className="deal-total"><span>Total</span> <strong className="num">{money(total)}</strong></p>
      <ErrorNote>{error}</ErrorNote>
      <div className="actions"><button disabled={busy}>Send offer</button></div>
    </form>
  );
}
