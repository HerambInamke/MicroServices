import { useEffect, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../hooks';
import { ListingGrid, Pager, usePage, type Listing } from '../shop';
import { Empty, ErrorNote, Loading, PageHead } from '../ui';

type Category = { id: number; name: string; parentId: number | null };

// The URL holds the state: ?q= searches every kind, ?category= browses one. The search service cannot do both.
export function Catalog() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q')?.trim().slice(0, 200) ?? '';
  const category = q ? '' : params.get('category') ?? '';
  const page = usePage();
  const { data: categories } = useApi<Category[]>('/categories');
  const query = q
    ? `/search?${new URLSearchParams({ q, type: 'product', page: String(Math.min(page, 100)), limit: '24' })}`
    : `/products?${new URLSearchParams({ ...(category && { categoryId: category }), page: String(page), limit: '24' })}`;
  const { data, meta, error, loading, reload } = useApi<Listing[]>(query);

  useEffect(() => {
    window.scrollTo(0, 0); // may return a promise, which an effect must not
  }, [page]);

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get('q')).trim();
    setParams(text ? { q: text } : {});
  }

  const label = (c: Category) => {
    const parent = categories?.find((x) => x.id === c.parentId);
    return parent ? `${parent.name}: ${c.name}` : c.name;
  };

  return (
    <>
      <PageHead title="Sarees" intro="Wholesale prices. Every listing has a minimum order." />
      <div className="shop-filters">
        <form className="inline-form" role="search" onSubmit={search}>
          <label className="field">
            <span>Search all sarees</span>
            <input key={q} type="search" name="q" maxLength={200} defaultValue={q} />
          </label>
          <button type="submit">Search</button>
        </form>
        {!!categories?.length && (
          <label className="field">
            <span>Or choose a kind</span>
            <select value={category} onChange={(e) => setParams(e.target.value ? { category: e.target.value } : {})}>
              <option value="">All kinds</option>
              {categories.map((c) => ({ id: c.id, text: label(c) })).sort((a, b) => a.text.localeCompare(b.text)).map((c) => <option key={c.id} value={c.id}>{c.text}</option>)}
            </select>
          </label>
        )}
      </div>
      {q && !!data?.length && (
        <p className="shop-found" role="status">
          {meta.total} {meta.total === 1 ? 'saree' : 'sarees'} found for “{q}”. <Link to="/catalog">Clear search</Link>
        </p>
      )}
      {error && !data && <ErrorNote retry={reload}>The sarees could not be loaded. Check your internet and try again.</ErrorNote>}
      {loading && <Loading rows={6} />}
      {data && !data.length && (
        page > 1 ? <Empty title="There are no more sarees"><Link to="/catalog">Go to the first page</Link></Empty>
          : q ? <Empty title={`No sarees found for “${q}”`}><p>Try fewer words, or another spelling.</p><Link to="/catalog">See all sarees</Link></Empty>
            : category ? <Empty title="Nothing of this kind yet"><Link to="/catalog">See all sarees</Link></Empty>
              : <Empty title="No sarees are listed yet"><p>Sarees appear here as soon as a wholesaler lists them.</p></Empty>
      )}
      {!!data?.length && <ListingGrid items={data} />}
      <Pager meta={meta} label="Pages of sarees" />
    </>
  );
}
