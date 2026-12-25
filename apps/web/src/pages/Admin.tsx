import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useApi, useSession } from '../hooks';
import { categoryPaths, explain, loadError, unsure, UUID, type Category, type Product } from '../seller';
import { BusinessName, Dialog, ErrorNote, Field, Loading, mediaUrl, PageHead, ROLE_LABEL, useAction, when } from '../ui';
import '../seller.css';

export function Admin() {
  return (
    <>
      <PageHead title="Admin" intro="Categories, accounts, design disputes and upkeep." />
      <div className="sell-admin">
        <Categories />
        <div className="stack">
          <Role />
          <DisputedDesign />
          <Upkeep />
        </div>
      </div>
    </>
  );
}

function Categories() {
  const { data, error, status, loading, reload } = useApi<Category[]>('/categories');
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const [done, setDone] = useState<string>();
  const { busy, error: failure, run } = useAction();
  const paths = categoryPaths(data ?? []);

  function add(e: FormEvent) {
    e.preventDefault();
    setDone(undefined);
    run(async () => {
      if (!name.trim()) throw new Error('Enter a name for the category.');
      try {
        await api('POST', '/categories', { name: name.trim(), parentId: parent ? Number(parent) : null });
      } catch (err) {
        reload();
        throw explain(err, { CATEGORY_EXISTS: 'There is already a category with this name here.' });
      }
      setDone(`${name.trim()} is added.`);
      setName('');
      reload();
    });
  }

  return (
    <section className="panel stack">
      <h2>Categories</h2>
      {loading && <Loading />}
      {error && <ErrorNote retry={reload}>{loadError(status)}</ErrorNote>}
      {data && !data.length && <p className="note sell-warn">There are no categories yet. Wholesalers cannot list anything until you add one.</p>}
      {paths.length > 0 && <ul className="sell-cats">{paths.map((c) => <li key={c.id}>{c.path}</li>)}</ul>}
      <form className="stack" noValidate onSubmit={add}>
        <h3>Add a category</h3>
        <Field label="Name"><input value={name} maxLength={100} onChange={(e) => { setName(e.target.value); setDone(undefined); }} /></Field>
        <Field label="Inside">
          <select value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">Nothing, it is a main category</option>
            {paths.map((c) => <option key={c.id} value={c.id}>{c.path}</option>)}
          </select>
        </Field>
        <p className="muted">Check the spelling. A category cannot be renamed or deleted here.</p>
        <ErrorNote>{failure}</ErrorNote>
        <div className="actions"><button type="submit" disabled={busy}>Add category</button><span role="status">{done}</span></div>
      </form>
    </section>
  );
}

function Role() {
  const me = useSession()!.user.id;
  const [id, setId] = useState('');
  const [role, setRole] = useState('');
  const [asking, setAsking] = useState(false);
  const [bad, setBad] = useState<{ id?: string; role?: string }>({});
  const [done, setDone] = useState<string>();
  const { busy, error, run } = useAction();
  const userId = id.trim().toLowerCase();
  const aRole = role === 'admin' ? 'an admin' : `a ${ROLE_LABEL[role]?.toLowerCase()}`;

  function ask(e: FormEvent) {
    e.preventDefault();
    const wrong = {
      id: !UUID.test(userId) ? 'This is not a full account ID. People can copy theirs from their business profile page.' : userId === me ? 'This is your own account. Ask another admin to change it.' : undefined,
      role: role ? undefined : 'Choose a role.',
    };
    setBad(wrong);
    setDone(undefined);
    setAsking(!wrong.id && !wrong.role);
  }
  const change = () => run(async () => {
    try {
      await api('PATCH', `/users/${userId}/role`, { role }); // sets the same role again on a retry, so repeating is safe
    } catch (err) {
      throw explain(err, { USER_NOT_FOUND: 'There is no account with this ID. Check it and try again.' });
    }
    setAsking(false);
    setId('');
    setRole('');
    setDone(`They are now ${aRole}. It takes effect within 15 minutes, or when they next log in.`);
  });

  return (
    <section className="panel stack">
      <h2>Change someone's role</h2>
      <form className="stack" noValidate onSubmit={ask}>
        <Field label="Account ID" hint={bad.id && <span className="sell-bad">{bad.id}</span>}>
          <input autoComplete="off" autoCapitalize="off" spellCheck={false} value={id} aria-invalid={!!bad.id} onChange={(e) => setId(e.target.value)} />
        </Field>
        <Field label="New role" hint={bad.role && <span className="sell-bad">{bad.role}</span>}>
          <select value={role} aria-invalid={!!bad.role} onChange={(e) => setRole(e.target.value)}>
            <option value="" disabled>Choose one</option>
            {Object.entries(ROLE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <div><button type="submit" className="second">Change role</button></div>
        <p role="status" className={done && 'note good'}>{done}</p>
      </form>
      <Dialog open={asking} onClose={() => setAsking(false)} title="Change this role?">
        <Who userId={userId} />
        <p>They will be able to do everything {aRole} can do, and nothing from their old role.</p>
        {role === 'admin' && <p className="note bad">An admin can change anybody's role and delete any design. Only do this for someone you know.</p>}
        <ErrorNote>{error}</ErrorNote>
        <div className="actions">
          <button type="button" className={role === 'admin' ? 'danger' : ''} disabled={busy} onClick={change}>Make them {aRole}</button>
          <button type="button" className="second" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
        </div>
      </Dialog>
    </section>
  );
}

function Who({ userId }: { userId: string }) {
  const { data, status, loading } = useApi<{ businessName: string; businessType: string }>(`/profiles/${userId}`);
  if (loading) return <Loading rows={1} />;
  if (data) return <p>This account belongs to <strong>{data.businessName}</strong>, now shown as a {(ROLE_LABEL[data.businessType] ?? data.businessType).toLowerCase()}.</p>;
  return <p className="note sell-warn">{status === 404 ? 'This account has no business profile, so we cannot show whose it is.' : 'We could not look up whose account this is.'} Check the ID with them first.</p>;
}

type Design = { id: string; productId: number; wholesalerId: string; mediaId: string; createdAt: string };

function DisputedDesign() {
  const [text, setText] = useState('');
  const [id, setId] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  const [bad, setBad] = useState<string>();
  const design = useApi<Design>(id ? `/designs/${id}` : null);
  const product = useApi<Product>(design.data ? `/products/${design.data.productId}` : null).data;
  const { busy, error, run } = useAction();

  function find(e: FormEvent) {
    e.preventDefault();
    const ref = text.trim().toLowerCase();
    setDone(false);
    setBad(UUID.test(ref) ? undefined : 'This is not a full design reference. The seller sees it when their photo is refused.');
    setId(UUID.test(ref) ? ref : undefined);
    if (ref === id) design.reload();
  }
  const remove = () => run(async () => {
    const gone = (err: unknown) => err instanceof ApiError && err.status === 404;
    try {
      await api('DELETE', `/designs/${id}`);
    } catch (err) {
      const deleted = gone(err) || (unsure(err) && (await api('GET', `/designs/${id}`).then(() => false, gone)));
      if (!deleted) throw explain(err);
    }
    setAsking(false);
    setId(undefined);
    setText('');
    setDone(true);
  });

  return (
    <section className="panel stack">
      <h2>Settle a design dispute</h2>
      <p>If a design was protected by the wrong seller, remove it so the real owner can protect it.</p>
      <form className="stack" noValidate onSubmit={find}>
        <Field label="Design reference" hint={bad && <span className="sell-bad">{bad}</span>}>
          <input autoComplete="off" autoCapitalize="off" spellCheck={false} value={text} aria-invalid={!!bad} onChange={(e) => setText(e.target.value)} />
        </Field>
        <div><button type="submit" className="second">Find the design</button></div>
      </form>
      <p role="status" className={done ? 'note good' : ''}>{done && 'The design is no longer protected.'}</p>
      {design.loading && <Loading rows={2} />}
      {design.error && <ErrorNote retry={design.status === 404 ? undefined : design.reload}>{design.status === 404 ? 'There is no design with this reference. It may already be removed.' : loadError(design.status)}</ErrorNote>}
      {design.data && !design.error && (
        <div className="sell-design">
          <a className="photo" href={mediaUrl(design.data.mediaId)} target="_blank" rel="noreferrer"><img src={mediaUrl(design.data.mediaId)} alt="The protected design, opens full size" /></a>
          <div className="stack">
            <dl className="sell-facts">
              <div><dt>Protected by</dt><dd><BusinessName userId={design.data.wholesalerId} /></dd></div>
              <div><dt>Listing</dt><dd>{product ? <Link to={`/products/${product.id}`}>{product.name}</Link> : 'No longer on sale'}</dd></div>
              <div><dt>Since</dt><dd>{when(design.data.createdAt)}</dd></div>
            </dl>
            <div><button type="button" className="danger" onClick={() => setAsking(true)}>Remove protection</button></div>
          </div>
        </div>
      )}
      <Dialog open={asking} onClose={() => setAsking(false)} title="Remove protection?">
        <p>Photos of this saree will stop matching this seller, and another seller will be able to protect the design. The listing itself stays.</p>
        <p>This cannot be undone. The seller would have to protect it again.</p>
        <ErrorNote>{error}</ErrorNote>
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={remove}>Remove protection</button>
          <button type="button" className="second" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
        </div>
      </Dialog>
    </section>
  );
}

function Upkeep() {
  const [asking, setAsking] = useState(false);
  const [found, setFound] = useState<string>();
  const [filled, setFilled] = useState<string>();
  const search = useAction();
  const reports = useAction();

  const rebuild = () => search.run(async () => {
    setFound(undefined);
    try {
      const r = await api<{ products: number; wholesalers: number; designs: number }>('POST', '/search/reindex');
      setFound(`Search is rebuilt with ${r.products} listings, ${r.wholesalers} businesses and ${r.designs} designs.`);
    } catch (err) {
      if (unsure(err)) throw new Error('We did not hear back. A big rebuild can still be running, so wait a few minutes and try a search before you start it again.');
      throw explain(err);
    } finally {
      setAsking(false);
    }
  });
  const fill = () => reports.run(async () => {
    setFilled(undefined);
    try {
      const { updated } = await api<{ updated: number }>('POST', '/analytics/backfill');
      setFilled(updated ? `${updated} order ${updated === 1 ? 'line' : 'lines'} got a category.` : 'Nothing was missing a category.');
    } catch (err) {
      throw explain(err); // running it twice is harmless
    }
  });

  return (
    <section className="panel stack">
      <h2>Upkeep</h2>
      <div className="stack">
        <h3>Rebuild search</h3>
        <p>Use this when listings or businesses are missing from search, or deleted ones still show.</p>
        <ErrorNote>{search.error}</ErrorNote>
        <p role="status" className={found && 'note good'}>{found}</p>
        <div><button type="button" className="second" disabled={search.busy} onClick={() => setAsking(true)}>Rebuild search</button></div>
      </div>
      <div className="stack">
        <h3>Fill in missing categories</h3>
        <p>Use this when orders are missing from the category view of sales insights.</p>
        <ErrorNote>{reports.error}</ErrorNote>
        <p role="status" className={filled && 'note good'}>{filled}</p>
        <div><button type="button" className="second" disabled={reports.busy} onClick={fill}>{reports.busy ? 'Filling in' : 'Fill in categories'}</button></div>
      </div>
      <Dialog open={asking} onClose={() => setAsking(false)} title="Rebuild search now?">
        <p>For a short time people may find nothing when they search. A quiet hour is best.</p>
        <div className="actions">
          <button type="button" disabled={search.busy} onClick={rebuild}>{search.busy ? 'Rebuilding' : 'Rebuild search'}</button>
          <button type="button" className="second" disabled={search.busy} onClick={() => setAsking(false)}>Cancel</button>
        </div>
      </Dialog>
    </section>
  );
}
