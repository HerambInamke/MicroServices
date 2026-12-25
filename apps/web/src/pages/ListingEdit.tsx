import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, apiFull, ApiError, uploadImage } from '../api';
import { useApi, useSession } from '../hooks';
import { shrinkPhoto, UPLOAD_ERRORS } from '../image';
import { StockEditor } from '../StockEditor';
import { categoryPaths, checkTiers, explain, loadError, parsePrice, parseQty, priceLadder, unsure, type Category, type Paged, type Product, type Stock } from '../seller';
import { Dialog, Empty, ErrorNote, Field, Loading, mediaUrl, money, PageHead, useAction } from '../ui';
import '../seller.css';

const MAX_PHOTOS = 8;
const MAX_TIERS = 20;
type Item = { key: number; file?: File; id?: string; error?: string };

export function ListingEdit() {
  const { id } = useParams();
  const me = useSession()!.user.id;
  const product = useApi<Product>(id ? `/products/${encodeURIComponent(id)}` : null);
  const categories = useApi<Category[]>('/categories');

  if (product.status === 404 || product.status === 400) return <Empty title="This listing does not exist"><p>It may have been deleted.</p><Link to="/sell" className="button">My listings</Link></Empty>;
  if (product.data && product.data.wholesalerId !== me) {
    return (
      <Empty title="This listing belongs to another seller">
        <p>You can only change your own listings.</p>
        <div className="actions">
          <Link to={`/products/${product.data.id}`} className="button">See the listing</Link>
          <Link to="/sell" className="button second">My listings</Link>
        </div>
      </Empty>
    );
  }
  const failed = !product.data && product.error ? product : !categories.data && categories.error ? categories : undefined;
  if (failed) return <ErrorNote retry={failed.reload}>{loadError(failed.status)}</ErrorNote>;
  if ((id && !product.data) || !categories.data) return <Loading rows={6} />;
  return <Editor initial={product.data} categories={categories.data} me={me} />;
}

const fieldsOf = (p?: Product) => ({
  name: p?.name ?? '', description: p?.description ?? '', categoryId: p ? String(p.categoryId) : '', moq: p ? String(p.moq) : '', basePrice: p ? String(p.basePrice) : '',
});
const tierRows = (p?: Product) => (p?.priceTiers ?? []).map((t, i) => ({ key: -1 - i, minQty: String(t.minQty), unitPrice: String(t.unitPrice) }));
const plainTiers = (p: Product) => JSON.stringify(p.priceTiers.map(({ minQty, unitPrice }) => ({ minQty, unitPrice })));

function Editor({ initial, categories, me }: { initial?: Product; categories: Category[]; me: string }) {
  const navigate = useNavigate();
  const created = (useLocation().state as { created?: boolean } | null)?.created;
  const [saved, setSaved] = useState(initial); // what the catalog holds; undefined until a new listing is stored
  const [f, setF] = useState(fieldsOf(initial));
  const [rows, setRows] = useState(tierRows(initial));
  const [photos, setPhotos] = useState<Item[]>((initial?.imageIds ?? []).map((id, i) => ({ key: -1 - i, id })));
  const [tried, setTried] = useState(0);
  const [notice, setNotice] = useState<string | undefined>(created ? 'Your listing is on sale. Next, add how many pieces you have.' : undefined);
  const [deleting, setDeleting] = useState(false);
  const lost = useRef<object>(undefined); // a create that got no answer
  const form = useRef<HTMLFormElement>(null);
  const nextKey = useRef(1);
  const { busy, error, run } = useAction();

  const moq = parseQty(f.moq);
  const basePrice = parsePrice(f.basePrice);
  const check = checkTiers(rows, moq, basePrice);
  const imageIds = photos.flatMap((p) => p.id ?? []);
  const uploading = photos.some((p) => !p.id && !p.error);
  const failedPhotos = photos.some((p) => p.error);
  const now = JSON.stringify([f, rows.map((r) => [r.minQty, r.unitPrice]), photos.map((p) => p.id ?? p.key)]);
  const [clean, setClean] = useState(now);
  const dirty = now !== clean;
  const errs = {
    name: f.name.trim() ? undefined : 'Give the saree a name.',
    categoryId: f.categoryId ? undefined : 'Choose a category.',
    moq: moq === null ? 'Enter a whole number, 1 or more.' : undefined,
    basePrice: basePrice === null ? 'Enter a price, like 2500 or 2500.50.' : undefined,
  };
  const ready = !Object.values(errs).some(Boolean) && check.errors.every((e) => !e.minQty && !e.unitPrice);
  const show = (e?: string) => tried > 0 && e;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (tried) form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
  }, [tried]);

  const set = (part: Partial<typeof f>) => {
    setF({ ...f, ...part });
    setNotice(undefined);
  };
  const setRow = (key: number, part: { minQty?: string; unitPrice?: string }) => setRows(rows.map((r) => (r.key === key ? { ...r, ...part } : r)));

  // Finds the listing a create without an answer may have stored. New listings come last, so only the end is read.
  async function findLost(body: any) {
    const path = `/products?wholesalerId=${encodeURIComponent(me)}&limit=100&page=`;
    const first = await apiFull<Product[]>('GET', path + 1);
    const last = Math.ceil((first.meta as Paged).total / 100);
    const list = last > 1 ? await api<Product[]>('GET', path + last) : first.data;
    return list.reverse().find((p) => p.name === body.name && p.categoryId === body.categoryId && p.moq === body.moq && p.basePrice === body.basePrice
      && (p.description ?? '') === body.description && (p.imageIds ?? []).join() === body.imageIds.join());
  }

  async function store(body: object): Promise<Product> {
    let id = saved?.id;
    if (!id && lost.current) {
      id = (await findLost(lost.current))?.id;
      lost.current = undefined;
    }
    if (id) return api<Product>('PATCH', `/products/${id}`, body);
    try {
      return await api<Product>('POST', '/products', body);
    } catch (err) {
      if (!unsure(err)) throw err;
      lost.current = body;
      const found = await findLost(body).catch(() => undefined);
      if (!found) throw err;
      lost.current = undefined;
      return found;
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    setNotice(undefined);
    if (!ready) {
      setTried(tried + 1);
      return;
    }
    run(async () => {
      let p: Product;
      try {
        p = await store({ name: f.name.trim(), description: f.description.trim(), categoryId: Number(f.categoryId), moq, basePrice, imageIds });
      } catch (err) {
        throw explain(err, {
          INVALID_CATEGORY: 'This category is no longer there. Reload the page and choose another.',
          PRODUCT_NOT_FOUND: 'This listing was deleted, so it cannot be changed.',
        });
      }
      // From here the listing exists: another save changes it, and so does one after a reload.
      setSaved(p);
      if (!initial) history.replaceState(history.state, '', `/sell/${p.id}`);
      if (JSON.stringify(check.tiers) !== plainTiers(p)) {
        try {
          p = await api<Product>('POST', `/products/${p.id}/price-tiers`, { tiers: check.tiers });
        } catch (err) {
          throw new Error(`Your listing is saved, but the bulk prices are not. ${explain(err).message}`);
        }
        setSaved(p);
      }
      setClean(now);
      if (!initial) navigate(`/sell/${p.id}`, { replace: true, state: { created: true } });
      else setNotice('Your changes are saved.');
    });
  }

  return (
    <>
      <PageHead title={saved ? saved.name : 'Add a listing'} intro={!saved && 'Retailers see this as soon as you save it.'}>
        {saved && <Link to={`/products/${saved.id}`} className="button second">See it as a buyer</Link>}
        <Link to="/sell" className="button second">My listings</Link>
      </PageHead>
      {!categories.length && <p className="note bad">There are no categories yet, and every listing needs one. Ask the marketplace admin to add a category first.</p>}
      <div className="sell-edit">
      <form ref={form} className="sell-form" noValidate onSubmit={save}>
        <Photos photos={photos} setPhotos={setPhotos} nextKey={nextKey} name={f.name} />

        <section className="panel stack">
          <h2>Details</h2>
          <Field label="Name" hint={show(errs.name) && <span className="sell-bad">{errs.name}</span>}>
            <input value={f.name} maxLength={200} aria-invalid={!!show(errs.name)} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Description" hint="Silk, zari, colours, length, blouse piece, time to deliver. Buyers ask about these first.">
            <textarea value={f.description} maxLength={2000} onChange={(e) => set({ description: e.target.value })} />
          </Field>
          <Field label="Category" hint={show(errs.categoryId) && <span className="sell-bad">{errs.categoryId}</span>}>
            <select value={f.categoryId} aria-invalid={!!show(errs.categoryId)} onChange={(e) => set({ categoryId: e.target.value })}>
              <option value="" disabled>Choose one</option>
              {categoryPaths(categories).map((c) => <option key={c.id} value={c.id}>{c.path}</option>)}
            </select>
          </Field>
        </section>

        <section className="panel stack">
          <h2>Price</h2>
          <div className="sell-pair">
            <Field label="Price for one piece, in rupees" hint={show(errs.basePrice) && <span className="sell-bad">{errs.basePrice}</span>}>
              <input inputMode="decimal" autoComplete="off" value={f.basePrice} aria-invalid={!!show(errs.basePrice)} onChange={(e) => set({ basePrice: e.target.value })} />
            </Field>
            <Field label="Minimum order, in pieces" hint={show(errs.moq) && <span className="sell-bad">{errs.moq}</span>}>
              <input inputMode="numeric" autoComplete="off" value={f.moq} aria-invalid={!!show(errs.moq)} onChange={(e) => set({ moq: e.target.value })} />
            </Field>
          </div>
          <h3>Lower prices for bigger orders</h3>
          {rows.length === 0 && <p className="muted">Optional. For example, 50 pieces or more at a lower price each.</p>}
          {rows.map((r, i) => (
            <fieldset key={r.key} className="sell-tier">
              <legend className="sr-only">Bulk price {i + 1}</legend>
              <Field label="From pieces" hint={show(check.errors[i].minQty) && <span className="sell-bad">{check.errors[i].minQty}</span>}>
                <input inputMode="numeric" autoComplete="off" value={r.minQty} aria-invalid={!!show(check.errors[i].minQty)} onChange={(e) => setRow(r.key, { minQty: e.target.value })} />
              </Field>
              <Field label="Price each" hint={show(check.errors[i].unitPrice) && <span className="sell-bad">{check.errors[i].unitPrice}</span>}>
                <input inputMode="decimal" autoComplete="off" value={r.unitPrice} aria-invalid={!!show(check.errors[i].unitPrice)} onChange={(e) => setRow(r.key, { unitPrice: e.target.value })} />
              </Field>
              <button type="button" className="quiet" aria-label={`Remove bulk price ${i + 1}`} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>Remove</button>
            </fieldset>
          ))}
          {rows.length < MAX_TIERS && <div><button type="button" className="second" onClick={() => setRows([...rows, { key: nextKey.current++, minQty: '', unitPrice: '' }])}>Add a bulk price</button></div>}
          {check.warnings.map((w) => <p key={w} className="note sell-warn">{w}</p>)}
          {ready && check.tiers.length > 0 && (
            <table className="sell-stock">
              <caption>What buyers will pay</caption>
              <thead><tr><th scope="col">Pieces</th><th scope="col" className="sell-right">Each</th></tr></thead>
              <tbody>{priceLadder(moq!, basePrice!, check.tiers).map((s) => <tr key={s.from}><td>{s.to === undefined ? `${s.from} or more` : s.to === s.from ? s.from : `${s.from} to ${s.to}`}</td><td className="sell-right">{money(s.price)}</td></tr>)}</tbody>
            </table>
          )}
        </section>

        <div className="sell-save">
          <ErrorNote>{error}</ErrorNote>
          {notice && <p className="note good" role="status">{notice} {created && <a href="#stock">Add stock</a>}</p>}
          {tried > 0 && !ready && <p className="note bad" role="alert">Some boxes need your attention. They are marked above.</p>}
          {failedPhotos && <p className="note bad">A photo did not upload. Try it again or remove it, then save.</p>}
          <div className="actions">
            <button type="submit" disabled={busy || uploading || failedPhotos || !categories.length}>{busy ? 'Saving' : saved ? 'Save changes' : 'Save and put on sale'}</button>
            {uploading ? <span role="status">Waiting for your photos to upload.</span> : dirty && saved && !busy && <span className="muted">You have changes that are not saved.</span>}
          </div>
        </div>
      </form>

      {saved && (
        <div className="sell-after">
          <StockSection id={saved.id} />
          <Designs product={saved} me={me} />
          <section className="panel stack">
            <h2>Delete this listing</h2>
            <p>Buyers will no longer find it. Orders already placed stay as they are.</p>
            <div><button type="button" className="danger" onClick={() => setDeleting(true)}>Delete listing</button></div>
            <Dialog open={deleting} onClose={() => setDeleting(false)} title="Delete this listing?">
              <DeleteListing product={saved} onKeep={() => setDeleting(false)} />
            </Dialog>
          </section>
        </div>
      )}
      </div>
    </>
  );
}

function StockSection({ id }: { id: number }) {
  const { data, status, reload } = useApi<Stock>(`/inventory/${id}`);
  const [changed, setChanged] = useState<Stock>();
  return (
    <section className="panel stack" id="stock">
      <h2>Stock</h2>
      <StockEditor productId={id} stock={changed ?? data} error={status} reload={reload} onChange={setChanged} />
    </section>
  );
}

function DeleteListing({ product, onKeep }: { product: Product; onKeep: () => void }) {
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  const gone = (err: unknown) => err instanceof ApiError && err.status === 404;
  const remove = () => run(async () => {
    try {
      await api('DELETE', `/products/${product.id}`);
    } catch (err) {
      const deleted = gone(err) || (unsure(err) && (await api('GET', `/products/${product.id}`).then(() => false, gone)));
      if (!deleted) throw explain(err);
    }
    navigate('/sell', { state: { deleted: product.name } });
  });
  return (
    <>
      <p>{product.name} will be taken off sale. You cannot bring it back.</p>
      <ErrorNote>{error}</ErrorNote>
      <div className="actions">
        <button type="button" className="danger" disabled={busy} onClick={remove}>Delete listing</button>
        <button type="button" className="second" disabled={busy} onClick={onKeep}>Keep it</button>
      </div>
    </>
  );
}

function Photos({ photos, setPhotos, nextKey, name }: {
  photos: Item[]; setPhotos: React.Dispatch<React.SetStateAction<Item[]>>; nextKey: React.RefObject<number>; name: string;
}) {
  const queue = useRef(Promise.resolve()); // one at a time: decoding several big photos at once can kill a small phone's tab
  const [said, setSaid] = useState('');
  const patch = (key: number, part: Partial<Item>) => setPhotos((all) => all.map((p) => (p.key === key ? { ...p, ...part } : p)));

  function send(key: number, file: File) {
    patch(key, { error: undefined });
    queue.current = queue.current.then(async () => {
      try {
        const { id } = await uploadImage(await shrinkPhoto(file));
        patch(key, { id, file: undefined });
      } catch (err) {
        patch(key, { error: explain(err, UPLOAD_ERRORS).message });
      }
    });
  }

  function add(files: File[]) {
    const room = MAX_PHOTOS - photos.length;
    const items = files.slice(0, room).map((file) => ({ key: nextKey.current++, file }));
    setPhotos((all) => [...all, ...items]);
    items.forEach((p) => send(p.key, p.file));
    setSaid(files.length > room ? `Only ${room} more could be added. A listing can have ${MAX_PHOTOS} photos.` : '');
  }

  function move(i: number, to: number) {
    const next = [...photos];
    next.splice(to, 0, ...next.splice(i, 1));
    setPhotos(next);
    setSaid(to === 0 ? 'This photo is now the cover.' : `Photo moved to place ${to + 1} of ${photos.length}.`);
  }

  return (
    <section className="panel stack">
      <h2>Photos</h2>
      <p className="muted">Up to {MAX_PHOTOS}. The first one is the cover, the photo buyers see in the list.</p>
      {photos.length > 0 && (
        <ol className="sell-photos">
          {photos.map((p, i) => (
            <li key={p.key}>
              <div className="photo">
                {p.id ? <img src={mediaUrl(p.id)} alt={`Photo ${i + 1} of ${name || 'this saree'}`} loading="lazy" decoding="async" />
                  : p.error ? <p className="sell-photo-note sell-bad" role="alert">{p.error}</p>
                  : <p className="sell-photo-note" role="status">Uploading</p>}
              </div>
              <strong>{i === 0 ? 'Cover' : `Photo ${i + 1}`}</strong>
              <div className="sell-photo-actions">
                {/* aria-disabled keeps the focus when the photo reaches an end */}
                <button type="button" className="second" aria-disabled={i === 0} aria-label={`Move photo ${i + 1} earlier`} onClick={() => i > 0 && move(i, i - 1)}>Earlier</button>
                <button type="button" className="second" aria-disabled={i === photos.length - 1} aria-label={`Move photo ${i + 1} later`} onClick={() => i < photos.length - 1 && move(i, i + 1)}>Later</button>
                {p.error && p.file && <button type="button" onClick={() => send(p.key, p.file!)}>Try again</button>}
                <button type="button" className="quiet" aria-label={`Remove photo ${i + 1}`} onClick={() => { setPhotos((all) => all.filter((x) => x.key !== p.key)); setSaid('Photo removed.'); }}>Remove</button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {photos.length < MAX_PHOTOS && (
        <Field label={photos.length ? 'Add more photos' : 'Add photos'} hint="JPEG, PNG or WebP. Big photos are made smaller for you.">
          <input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ''; }} />
        </Field>
      )}
      <p className={said ? 'muted' : 'sr-only'} role="status">{said}</p>
    </section>
  );
}

type Design = { id: string; productId: number; wholesalerId: string; mediaId: string };

// shortcut: reads at most 1,000 designs to find the seller's own, add a wholesalerId filter to GET /designs beyond that.
async function myDesigns(me: string): Promise<Set<string>> {
  const mine = new Set<string>();
  for (let page = 1; page <= 10; page++) {
    const { data, meta } = await apiFull<Design[]>('GET', `/designs?limit=100&page=${page}`);
    for (const d of data) if (d.wholesalerId === me) mine.add(d.mediaId);
    if (!(meta as Paged).hasMore) break;
  }
  return mine;
}

function Designs({ product, me }: { product: Product; me: string }) {
  const [mine, setMine] = useState<Set<string>>();
  const [failed, setFailed] = useState<string>();
  const [tick, setTick] = useState(0);
  const [clash, setClash] = useState<{ mediaId: string; design?: string }>();
  const [working, setWorking] = useState<string>();
  const { busy, error, run } = useAction();
  useEffect(() => {
    let live = true;
    myDesigns(me).then((m) => { if (live) { setMine(m); setFailed(undefined); } }, (err) => live && setFailed(explain(err).message));
    return () => {
      live = false;
    };
  }, [me, tick]);

  const protect = (mediaId: string) => run(async () => {
    setClash(undefined);
    setWorking(mediaId);
    try {
      await api('POST', '/designs', { productId: product.id, mediaId });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DESIGN_CONFLICT') return setClash({ mediaId, design: err.message.match(/[0-9a-f-]{36}/i)?.[0] });
      // Checking a photo is slow, so an answer can be lost after the design was stored.
      const stored = unsure(err) && (await myDesigns(me).then((m) => m.has(mediaId), () => false));
      if (!stored) {
        throw explain(err, {
          BUSY: 'Many photos are being checked right now. Wait a minute, then try again.',
          INVALID_IMAGE: 'This photo could not be read. Upload it again, or use another one.',
          MEDIA_NOT_FOUND: 'This photo is no longer stored. Upload it again, save, then protect it.',
        });
      }
    } finally {
      setWorking(undefined);
    }
    setMine((m) => new Set(m).add(mediaId));
  });

  const ids = product.imageIds ?? [];
  return (
    <section className="panel stack">
      <h2>Protect your design</h2>
      <p>Choose a clear, close photo of the pattern. If someone checks a photo of a saree that looks like it, they will see that the design is yours.</p>
      {failed && <ErrorNote retry={() => setTick(tick + 1)}>{failed}</ErrorNote>}
      {!ids.length && <p className="muted">Add a photo and save the listing first.</p>}
      {ids.length > 0 && !mine && !failed && <Loading rows={1} />}
      <ErrorNote>{error}</ErrorNote>
      {clash && (
        <div className="note sell-warn stack" role="alert">
          <p><strong>Photo {ids.indexOf(clash.mediaId) + 1} looks close to a design another seller has protected.</strong></p>
          <p>Photos are compared by likeness, and that is not exact. Two different sarees can look alike to it, so this does not mean you copied anyone. Your listing stays on sale.</p>
          <p>Try a closer photo of the border or the pallu. If the design is yours, ask the marketplace admin to look at it.</p>
          {clash.design && <details><summary>Details for the admin</summary><p>Design reference: <code>{clash.design}</code></p></details>}
        </div>
      )}
      {mine && ids.length > 0 && (
        <ul className="sell-designs">
          {ids.map((id, i) => (
            <li key={id}>
              <div className="photo"><img src={mediaUrl(id)} alt={`Photo ${i + 1}`} loading="lazy" decoding="async" /></div>
              {mine.has(id) ? <span className="status good">Protected</span>
                : <button type="button" className="second" disabled={busy} aria-label={`Protect photo ${i + 1}`} onClick={() => protect(id)}>{working === id ? 'Checking' : 'Protect'}</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
