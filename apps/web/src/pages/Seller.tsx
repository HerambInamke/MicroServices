import { Link, useParams } from 'react-router-dom';
import { useApi } from '../hooks';
import { ListingGrid, Pager, usePage, type Listing } from '../shop';
import { Empty, ErrorNote, Loading, PageHead, Photo, ROLE_LABEL } from '../ui';

type Profile = {
  businessName: string; businessType: string; gstNumber: string | null; images: string[]; createdAt: string;
  certifications: { id: string; name: string; issuer: string | null; documentUrl: string | null }[];
};
type Trust = { score: number; reviewCount: number; avgRating: number | null; delivered: number; cancelled: number };
type Review = { id: string; rating: number; text: string; createdAt: string };

const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' });

/** Public page of any business. Weavers, dye houses and shops have a profile but sell nothing here. */
export function Seller() {
  const id = encodeURIComponent(useParams().id ?? '');
  const { data: p, loading, status, reload } = useApi<Profile>(`/profiles/${id}`);
  if (loading) return <Loading rows={5} />;
  const sells = !p || p.businessType === 'wholesaler';
  // Only our own files: a picture from elsewhere would tell that site who is looking.
  const images = (p?.images ?? []).flatMap((url) => /^\/api\/v1\/media\/([\w-]+)\/content$/.exec(url)?.[1] ?? []);

  return (
    <>
      <PageHead title={p?.businessName ?? 'Seller'} intro={p ? `${ROLE_LABEL[p.businessType] ?? p.businessType}. On Provenance since ${day(p.createdAt)}.` : status === 404 && 'This seller has not added a business name or details yet.'} />
      {!p && status !== 404 && <ErrorNote retry={reload}>The business details could not be loaded. Check your internet and try again.</ErrorNote>}
      <div className="shop-business">
        {sells && <TrustScore id={id} />}
        {p && (
          <section className="stack">
            <h2>Business details</h2>
            <dl className="shop-facts">
              <div><dt>GST number</dt><dd>{p.gstNumber ?? 'Not given'}</dd></div>
              <div>
                <dt>Certificates</dt>
                <dd>
                  {p.certifications.length ? (
                    <ul className="shop-certs">
                      {p.certifications.map((c) => (
                        <li key={c.id}>
                          {c.name}{c.issuer && `, from ${c.issuer}`}
                          {c.documentUrl && /^(https?:\/\/|\/api\/v1\/media\/)/i.test(c.documentUrl) && <> <a href={c.documentUrl} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open the document for ${c.name} in a new tab`}>Open document</a></>}
                        </li>
                      ))}
                    </ul>
                  ) : 'None given'}
                </dd>
              </div>
            </dl>
            <p className="note">The business wrote these details itself. Provenance has not checked them.</p>
            {!!images.length && <div className="shop-thumbs">{images.map((m) => <Photo key={m} id={m} seed={m} alt={`Photo from ${p.businessName}`} />)}</div>}
          </section>
        )}
      </div>
      {sells && <Products id={id} />}
      {sells && <Reviews id={id} />}
    </>
  );
}

function TrustScore({ id }: { id: string }) {
  const { data: t, error, reload } = useApi<Trust>(`/trust-score/${id}`);
  const known = t && t.reviewCount + t.delivered + t.cancelled > 0;
  return (
    <section className="stack">
      <h2>Trust score</h2>
      {!t && error && <ErrorNote retry={reload}>The score could not be loaded.</ErrorNote>}
      {t && !known && <p>New seller. There are no reviews or finished orders yet, so there is no score to show.</p>}
      {t && known && (
        <>
          <p className="shop-score num"><strong>{t.score}</strong> out of 100</p>
          <dl className="shop-facts num">
            <div><dt>Buyers' rating</dt><dd>{t.avgRating === null ? 'No reviews yet' : `${t.avgRating} out of 5, from ${t.reviewCount} ${t.reviewCount === 1 ? 'review' : 'reviews'}`}</dd></div>
            <div><dt>Orders delivered</dt><dd>{t.delivered}</dd></div>
            <div><dt>Orders cancelled</dt><dd>{t.cancelled}</dd></div>
          </dl>
          <p className="muted">Ratings from buyers count most. The rest is how many orders were delivered and not cancelled. Every seller starts at 50.</p>
        </>
      )}
    </section>
  );
}

function Products({ id }: { id: string }) {
  const { data, meta, error, loading, reload } = useApi<Listing[]>(`/products?wholesalerId=${id}&limit=12&page=${usePage()}`);
  return (
    <section className="shop-section">
      <h2>Sarees from this seller</h2>
      {loading && <Loading />}
      {!data && error && <ErrorNote retry={reload}>The sarees could not be loaded. Check your internet and try again.</ErrorNote>}
      {data && !data.length && <Empty title="Nothing listed right now"><Link to="/catalog">See all sarees</Link></Empty>}
      {!!data?.length && <ListingGrid items={data} />}
      <Pager meta={meta} label="Pages of sarees" />
    </section>
  );
}

function Reviews({ id }: { id: string }) {
  const { data, meta, error, loading, reload } = useApi<Review[]>(`/reviews?wholesalerId=${id}&limit=10&page=${usePage('reviews')}`);
  return (
    <section className="shop-section">
      <h2>Reviews</h2>
      <p className="muted">Only a shop that has received its order can write one.</p>
      {loading && <Loading />}
      {!data && error && <ErrorNote retry={reload}>The reviews could not be loaded. Check your internet and try again.</ErrorNote>}
      {data && !data.length && <p>No reviews yet.</p>}
      {!!data?.length && (
        <ul className="shop-reviews">
          {data.map((r) => (
            <li key={r.id}>
              <p className="num"><b>{r.rating} out of 5</b> <span className="muted">{day(r.createdAt)}</span></p>
              {r.text && <p className="shop-text">{r.text}</p>}
            </li>
          ))}
        </ul>
      )}
      <Pager meta={meta} name="reviews" label="Pages of reviews" />
    </section>
  );
}
