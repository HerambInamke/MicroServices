import { useEffect, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useApi } from '../hooks';
import { plainly } from '../signing';
import { BusinessName, Empty, ErrorNote, Loading, PageHead, Photo, useAction } from '../ui';
import './custody.css';

type Design = { id: string; productId: number; wholesalerId: string; mediaId: string };
type Match = { results: { design: Design }[] };

async function findSimilar(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('This file is not a photo we can read. Use a JPEG, PNG or WebP photo.');
  if (file.size > 10 * 1024 * 1024) throw new Error('This photo is larger than 10 MB. Choose a smaller one.');
  const form = new FormData();
  form.append('file', file);
  // The service's own match flag and scores are not calibrated on real sarees, so only the order is used.
  return (await api<Match>('POST', '/designs/match', form)).results.map((r) => r.design);
}

function Result({ design }: { design: Design }) {
  const { data, status } = useApi<{ name: string }>(`/products/${design.productId}`);
  return (
    <li>
      <Photo id={design.mediaId} seed={design.id} alt={data ? `Registered design for ${data.name}` : 'Registered design'} />
      {data ? <Link to={`/products/${design.productId}`}>{data.name}</Link> : <span>{status === undefined ? 'Loading' : status === 404 ? 'No longer listed' : 'Listing not available now'}</span>}
      <span className="muted">Registered by <BusinessName userId={design.wholesalerId} /></span>
    </li>
  );
}

export function CheckDesign() {
  const [photo, setPhoto] = useState<{ file: File; url: string }>();
  const [results, setResults] = useState<Design[]>();
  const { busy, error, run } = useAction();
  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.url);
  }, [photo]);

  const check = (file: File) => run(async () => setResults(await plainly(findSimilar(file))));

  function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setResults(undefined);
    setPhoto({ file, url: URL.createObjectURL(file) });
    check(file);
  }

  // Two inputs: with capture alone, many phones open the camera and hide the gallery.
  const input = (label: string, camera: boolean) => (
    <label className={`button cust-file${camera ? '' : ' second'}${busy ? ' cust-off' : ''}`}>
      {label}
      <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" capture={camera ? 'environment' : undefined} disabled={busy} onChange={choose} />
    </label>
  );

  return (
    <>
      <PageHead title="Check a design" intro="Take a photo of a saree to see registered designs that look like it, and who registered them." />
      <div className="cust-check">
        <section className="stack">
          {photo && <div className="photo"><img src={photo.url} alt="What you are checking" /></div>}
          <div className="actions">{input('Take a photo', true)}{input('Choose a photo', false)}</div>
          <p className="muted">Lay the cloth flat in daylight and fill the photo with the motif.</p>
        </section>
        <section className="stack" aria-live="polite">
          <ErrorNote retry={photo && (() => check(photo.file))}>{error}</ErrorNote>
          {busy && <><p>Looking for similar designs</p><Loading /></>}
          {!busy && results && results.length > 0 && (
            <>
              <h2>Similar registered designs</h2>
              <p>The closest looking design is first. Compare the motifs yourself: this list always shows the nearest designs, even when none of them is the same. It cannot tell you if a saree is genuine.</p>
              <ol className="cust-designs">{results.map((d) => <Result key={d.id} design={d} />)}</ol>
            </>
          )}
          {!busy && results?.length === 0 && <Empty title="No designs are registered yet"><p>There is nothing to compare your photo with. Try again when wholesalers have registered their designs.</p></Empty>}
          {!busy && !results && !error && <p>To check who has held one saree, scan its tag or <Link to="/verify">type the code printed on it</Link>.</p>}
        </section>
      </div>
    </>
  );
}
