import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useApi } from '../hooks';
import { explain, plainly } from '../signing';
import { BusinessName, ErrorNote, Field, PageHead, Photo, useAction } from '../ui';
import { Picker, type Mine, type PieceData } from './custody';

type Hit = { id: string; name: string; wholesalerId: string; imageIds?: string[] };

const Listing = ({ hit }: { hit: Hit }) => (
  <>
    <span className="cust-thumb"><Photo id={hit.imageIds?.[0]} seed={String(hit.id)} alt="" /></span>
    <span className="cust-what"><b>{hit.name}</b><span className="muted">Sold by <BusinessName userId={hit.wholesalerId} link={false} /></span></span>
  </>
);

export function PieceNew() {
  const navigate = useNavigate();
  const { data: before } = useApi<Mine>('/pieces/mine');
  const [description, setDescription] = useState('');
  const [listing, setListing] = useState<Hit>();
  const { busy, error, run } = useAction();

  async function add(): Promise<PieceData> {
    const body = { description: description.trim(), productId: listing ? Number(listing.id) : undefined };
    try {
      return await api<PieceData>('POST', '/pieces', body);
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) throw err;
      // The piece may have been saved although the answer was lost. Adding it again would make two.
      const now = before && (await api<Mine>('GET', '/pieces/mine').catch(() => null));
      if (!now) throw new Error(`${explain(err)} First look in Custody: the piece may already be there.`);
      const known = new Set(before.owned.map((p) => p.id));
      const saved = now.owned.find((p) => !known.has(p.id) && p.description === body.description && (p.productId || undefined) === body.productId);
      if (!saved) throw err;
      return saved;
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(() => plainly(add().then((p) => navigate(`/pieces/${p.id}`, { state: { added: true }, replace: true }))));
  }

  return (
    <>
      <PageHead title="Add a piece" intro="Add one saree at a time. Next you make its tag." />
      <form className="cust-form stack" onSubmit={submit}>
        <Field label="Describe the piece" hint="Buyers see this when they scan the tag. Say the silk, the colours and the motif.">
          <textarea required maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Peacock blue silk, rani border, mango motif in zari" />
        </Field>
        {listing ? (
          <div className="stack">
            <h2>Linked listing</h2>
            <div className="cust-chosen"><Listing hit={listing} /><button type="button" className="quiet" onClick={() => setListing(undefined)}>Remove</button></div>
          </div>
        ) : (
          <Picker<Hit>
            label="Link it to a listing (optional)"
            hint="If a wholesaler already sells this design, search for it by name."
            path={(q) => `/search?type=product&limit=6&q=${encodeURIComponent(q)}`}
            items={(hits: Hit[]) => hits.map((h) => ({ key: String(h.id), value: h, content: <Listing hit={h} /> }))}
            onPick={setListing}
            none="No listing has that name. You can add the piece without one."
          />
        )}
        <ErrorNote>{error}</ErrorNote>
        <div><button disabled={busy || !description.trim()}>{busy ? 'Adding' : 'Add piece'}</button></div>
      </form>
    </>
  );
}
