import { useState } from 'react';
import { api } from './api';
import { ErrorNote, Field, Loading, useAction } from './ui';
import { explain, loadError, parseQty, unsure, warehouseId, warehouseName, type Stock } from './seller';
import './seller.css';

const NEW = ' new'; // never a stored place: ids hold no spaces

/** Stock per place, with one form to add or take away pieces. The caller loads it and is told of every change. */
export function StockEditor({ productId, stock, error, reload, onChange }: {
  productId: number; stock?: Stock; error?: number; reload: () => void; onChange: (s: Stock) => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const [name, setName] = useState('');
  const [qty, setQty] = useState('');
  const [bad, setBad] = useState<{ name?: string; qty?: string }>({});
  const [done, setDone] = useState<string>();
  const [stale, setStale] = useState(false);
  const { busy, error: failure, run } = useAction();

  if (!stock) return error === undefined ? <Loading rows={1} /> : <ErrorNote retry={reload}>{loadError(error)}</ErrorNote>;

  const place = chosen ?? stock.warehouses[0]?.warehouseId ?? NEW;
  const adding = place === NEW;

  const readAgain = () => run(async () => {
    try {
      onChange(await api<Stock>('GET', `/inventory/${productId}`));
      setStale(false);
    } catch (err) {
      throw explain(err);
    }
  });

  function change(sign: 1 | -1) {
    const id = adding ? warehouseId(name) : place;
    const n = parseQty(qty);
    const wrong = {
      name: /^[A-Za-z0-9_-]{1,64}$/.test(id) ? undefined : 'Use English letters and numbers, like Main shop.',
      qty: n === null ? 'Enter how many pieces, from 1 to 10,00,000.' : undefined,
    };
    setBad(wrong);
    setDone(undefined);
    if (wrong.name || n === null) return;
    run(async () => {
      try {
        onChange(await api<Stock>('PATCH', `/inventory/${productId}`, { warehouseId: id, delta: sign * n }));
        setDone(sign > 0 ? `Added ${n}.` : `Took away ${n}.`);
      } catch (err) {
        if (!unsure(err)) throw explain(err, { INSUFFICIENT_STOCK: 'There are fewer pieces than that in this place. Someone may have just ordered some.' });
        // Adding twice would be wrong, so show the real number instead of trying again.
        setStale(true);
        onChange(await api<Stock>('GET', `/inventory/${productId}`).catch(() => {
          throw new Error('The connection dropped, so we do not know if the stock changed. Read it again before you change it.');
        }));
        setStale(false);
        throw new Error('The connection dropped. The stock shown here is up to date: check it before you change it again.');
      }
      setQty('');
      setName('');
      setChosen(id);
    });
  }

  return (
    <div className="stack">
      {stock.tracked ? (
        <table className="sell-stock">
          <thead><tr><th scope="col">Place</th><th scope="col" className="sell-right">Pieces</th></tr></thead>
          <tbody>
            {stock.warehouses.map((w) => <tr key={w.warehouseId}><td>{warehouseName(w.warehouseId)}</td><td className="sell-right">{w.qty.toLocaleString('en-IN')}</td></tr>)}
            {stock.warehouses.length > 1 && <tr className="sell-total"><th scope="row">Total</th><td className="sell-right">{stock.total.toLocaleString('en-IN')}</td></tr>}
          </tbody>
        </table>
      ) : (
        <p className="note">You have not counted this stock yet, so buyers can order any number. Add your pieces to stop orders you cannot fill.</p>
      )}
      <ErrorNote>{failure}</ErrorNote>
      {stale ? (
        <div className="actions"><button type="button" disabled={busy} onClick={readAgain}>Read the stock again</button></div>
      ) : (
        <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); change(1); }}>
          <div className="sell-pair">
            {stock.tracked && (
              <Field label="Place">
                <select value={place} onChange={(e) => setChosen(e.target.value)}>
                  {stock.warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{warehouseName(w.warehouseId)}</option>)}
                  <option value={NEW}>A new place</option>
                </select>
              </Field>
            )}
            {adding && (
              <Field label="Name of the place" hint={bad.name ? <span className="sell-bad">{bad.name}</span> : 'A shop, godown or loom, like Main shop.'}>
                <input value={name} maxLength={64} aria-invalid={!!bad.name} onChange={(e) => setName(e.target.value)} />
              </Field>
            )}
            <Field label="How many pieces" hint={bad.qty && <span className="sell-bad">{bad.qty}</span>}>
              <input inputMode="numeric" autoComplete="off" value={qty} aria-invalid={!!bad.qty} onChange={(e) => setQty(e.target.value)} />
            </Field>
          </div>
          <div className="actions">
            <button type="submit" disabled={busy}>Add to stock</button>
            {!adding && <button type="button" className="second" disabled={busy} onClick={() => change(-1)}>Take away</button>}
            <span role="status">{done}</span>
          </div>
        </form>
      )}
    </div>
  );
}
