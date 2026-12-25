import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { allowed, Party, productName, startThread, STEPS, useProduct, write, type Order as OrderData } from '../deals';
import '../deals.css';
import { useApi, useSession } from '../hooks';
import { checkout, type Payment } from '../razorpay';
import { Dialog, Empty, ErrorNote, Field, Loading, money, PageHead, Photo, useAction, when } from '../ui';

const POLL_MS = 4000;
const POLL_FOR_MS = 2 * 60_000;

const NOW: Record<string, Record<string, string>> = {
  wholesaler: {
    placed: 'The buyer is waiting for your answer. Check your stock, then confirm.',
    confirmed: 'Waiting for the buyer to pay. Ship only after the payment arrives.',
    paid: 'The buyer has paid. Pack the sarees and send them.',
    shipped: 'The sarees are on the way. Mark the order delivered when the buyer has them.',
    delivered: 'The buyer has the sarees. This order is complete.',
    cancelled: 'This order was cancelled. The sarees are back in your stock.',
  },
  retailer: {
    placed: 'Waiting for the seller to confirm. You pay after that.',
    confirmed: 'The seller confirmed your order. Pay so they can ship it.',
    paid: 'Your payment arrived. The seller will ship the sarees.',
    shipped: 'Your sarees are on the way.',
    delivered: 'Your sarees were delivered. This order is complete.',
    cancelled: 'This order was cancelled. There is nothing to pay.',
  },
};
const MOVE = { confirmed: 'Confirm order', shipped: 'Mark as shipped', delivered: 'Mark as delivered' } as const;

export function Order() {
  const { id } = useParams();
  const { role } = useSession()!.user;
  const navigate = useNavigate();
  const { data: order, error, status: httpStatus, reload } = useApi<OrderData>(`/orders/${encodeURIComponent(id!)}`);
  const action = useAction();
  const [cancelling, setCancelling] = useState(false);
  const [noPayments, setNoPayments] = useState(false);
  // Set once Checkout reports success; remembers whether an older payment already needed a refund.
  const [sent, setSent] = useState<{ refundDue: boolean }>();
  const [slow, setSlow] = useState(false);

  // Only the server learns from Razorpay that an order is paid, so ask it until it knows.
  const confirming = !!sent && order?.status === 'confirmed' && (order.paymentStatus !== 'refund_due' || sent.refundDue);
  useEffect(() => {
    if (!confirming || slow) return;
    const poll = setInterval(reload, POLL_MS);
    const stop = setTimeout(() => setSlow(true), POLL_FOR_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(stop);
    };
  }, [confirming, slow, reload]);

  if (httpStatus === 404 || httpStatus === 403) {
    return <Empty title="This order is not in your account"><p>It may belong to another login.</p><Link to="/orders">See your orders</Link></Empty>;
  }
  if (!order) return error ? <ErrorNote retry={reload}>This order did not load. Check your connection.</ErrorNote> : <Loading rows={4} />;

  const seller = role === 'wholesaler';
  const other = seller ? order.retailerId : order.wholesalerId;
  const steps = allowed(role, order.status);

  const move = (to: string) => action.run(() => write(async () => {
    await api('PATCH', `/orders/${order.id}/status`, { status: to });
    reload();
  }, reload).finally(() => setCancelling(false)));

  const message = () => action.run(async () => {
    const thread = await write(() => startThread(other), () => {});
    navigate(`/chat/${thread.id}`);
  });

  const pay = () => action.run(async () => {
    setNoPayments(false);
    const payment = await write(
      () => api<Payment>('POST', `/orders/${order.id}/payment`).catch((err) => {
        if (!(err instanceof ApiError && err.code === 'PAYMENTS_NOT_CONFIGURED')) throw err;
        setNoPayments(true);
        return null;
      }),
      reload,
    );
    if (!payment) return;
    if (await checkout(payment, 'Saree order')) {
      setSlow(false);
      setSent({ refundDue: order.paymentStatus === 'refund_due' });
    }
    reload();
  });

  return (
    <>
      <p className="deal-back"><Link to="/orders">All orders</Link></p>
      <PageHead title={<span className="deal-title">Order {seller ? 'for' : 'from'} <Party userId={other} /></span>} intro={<>Placed {when(order.createdAt)}</>}>
        <button type="button" className="second" disabled={action.busy} onClick={message}>Message the {seller ? 'buyer' : 'seller'}</button>
      </PageHead>

      {order.status !== 'cancelled' && (
        <ol className="deal-progress">
          {STEPS.map((s, i) => {
            const at = STEPS.indexOf(order.status);
            return (
              <li key={s} className={i <= at ? 'done' : undefined} aria-current={i === at ? 'step' : undefined}>
                {s}<span className="sr-only">{i <= at ? ', done' : ', not yet'}</span>
              </li>
            );
          })}
        </ol>
      )}

      <div className="deal-order">
        <section className="panel stack" aria-label="What happens now">
          {order.paymentStatus === 'refund_due' && (
            <p className="note bad">
              <strong>Refund due.</strong>{' '}
              {seller
                ? `A payment from the buyer arrived but could not be used for this order. It has to be sent back to them.${['placed', 'confirmed'].includes(order.status) ? ' Do not ship because of that payment.' : ''}`
                : 'Your payment arrived but could not be used for this order. The money has to be sent back to you. This is done by hand, so it is not instant.'}
            </p>
          )}
          {confirming ? (
            <p className="note" role="status">
              {slow
                ? 'Your payment is still being confirmed. Do not pay again. You can leave this page: we will put a message in your inbox when it arrives.'
                : 'Your payment is being confirmed. This can take a minute. Do not pay again.'}
            </p>
          ) : (
            <>
              <p className="deal-now">{NOW[role]?.[order.status]}</p>
              {steps.includes('pay') && order.paymentStatus === 'created' && (
                <p className="muted">You opened a payment for this order before. If money already left your account, wait a few minutes and do not pay again.</p>
              )}
              {noPayments && (
                <p className="note" role="status">Online payment is not available yet. Agree with the seller by message how you will pay.</p>
              )}
              <div className="actions">
                {(['confirmed', 'shipped', 'delivered'] as const).filter((s) => steps.includes(s)).map((s) => (
                  <button key={s} type="button" disabled={action.busy} onClick={() => move(s)}>{MOVE[s]}</button>
                ))}
                {steps.includes('pay') && !noPayments && <button type="button" disabled={action.busy} onClick={pay}>Pay {money(order.total)}</button>}
                {steps.includes('cancelled') && <button type="button" className="quiet" disabled={action.busy} onClick={() => setCancelling(true)}>Cancel order</button>}
              </div>
            </>
          )}
          {confirming && slow && <div className="actions"><button type="button" className="second" onClick={() => { setSlow(false); reload(); }}>Check again</button></div>}
          <ErrorNote>{action.error}</ErrorNote>
          {steps.includes('review') && <Review orderId={order.id} />}
        </section>

        <section aria-labelledby="deal-items">
          <h2 id="deal-items">Sarees in this order</h2>
          <ul className="deal-items">{order.items.map((i) => <Item key={i.productId} item={i} />)}</ul>
          <p className="deal-total"><span>Total</span> <strong className="num">{money(order.total)}</strong></p>
        </section>
      </div>

      <Dialog open={cancelling} onClose={() => setCancelling(false)} title="Cancel this order?">
        <p>{seller ? 'The buyer will be told, and the sarees go back into your stock.' : 'The seller will be told, and the sarees are no longer kept for you.'} You cannot undo this.</p>
        <div className="actions">
          <button type="button" className="danger" disabled={action.busy} onClick={() => move('cancelled')}>Cancel order</button>
          <button type="button" className="second" onClick={() => setCancelling(false)}>Keep order</button>
        </div>
      </Dialog>
    </>
  );
}

function Item({ item }: { item: OrderData['items'][number] }) {
  const product = useProduct(item.productId);
  return (
    <li>
      <Photo id={product?.imageIds?.[0]} seed={String(item.productId)} alt="" />
      <div className="deal-what">
        {product === null ? productName(product) : <Link to={`/products/${item.productId}`}>{productName(product)}</Link>}
        <span className="muted num">{item.qty} × {money(item.unitPrice)}</span>
      </div>
      <strong className="num">{money(item.qty * item.unitPrice)}</strong>
    </li>
  );
}

const RATINGS = ['Very bad', 'Bad', 'Okay', 'Good', 'Very good'];

function Review({ orderId }: { orderId: string }) {
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  const [done, setDone] = useState<string>();
  const { busy, error, run } = useAction();

  function submit(e: FormEvent) {
    e.preventDefault();
    run(() => write(async () => {
      try {
        await api('POST', '/reviews', { orderId, rating, text });
        setDone('Thank you. Other shops can now see your review.');
      } catch (err) {
        if (!(err instanceof ApiError && err.code === 'ALREADY_REVIEWED')) throw err;
        setDone('You already reviewed this order.');
      }
    }, () => {}));
  }

  if (done) return <p className="note good" role="status">{done}</p>;
  return (
    <form className="stack deal-review" onSubmit={submit}>
      <h2>Review the seller</h2>
      <fieldset>
        <legend>How was this order?</legend>
        {RATINGS.map((label, i) => (
          <label key={label}>
            <input type="radio" name="rating" required checked={rating === i + 1} onChange={() => setRating(i + 1)} /> {label}
          </label>
        ))}
      </fieldset>
      <Field label="What should other shops know?" hint="You can leave this empty.">
        <textarea maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <ErrorNote>{error}</ErrorNote>
      <div className="actions"><button disabled={busy}>Post review</button></div>
    </form>
  );
}
