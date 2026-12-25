import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api } from '../api';
import { Cloth } from '../Cloth';
import { useApi, useSession } from '../hooks';
import { createKey, explain, hasWallet, loadProblem, plainly, signHandoff, useSigningKey } from '../signing';
import { BusinessName, Dialog, Empty, ErrorNote, Loading, PageHead, Photo, ROLE_LABEL, useAction, when } from '../ui';
import { Picker, pieceName, type Offer, type PieceData } from './custody';

type Entry = { index: number; type: string; role: string; userId: string; actorAddress?: string; dataHash?: string; txHash?: string; timestamp: string };
type History = { piece: PieceData; events: Entry[] };
type Check = { verified: boolean; onChainCount: number; mirroredCount: number; mismatch?: { index: number } | null };
type Profile = { userId: string; businessName: string; businessType: string };
type Tag = { code: string; pngBase64: string };
/** Runs a write. When it fails, the piece is read again: the write counts as done if `landed` says so. */
type Write = (work: () => Promise<unknown>, landed: (p: PieceData) => boolean) => Promise<void>;

const CHAIN = ['weaver', 'dye-house', 'wholesaler', 'retailer']; // a piece only moves forward along it
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const role = (r: string) => (ROLE_LABEL[r] ?? r).toLowerCase();

function Accept({ piece, offer, userId, write }: { piece: PieceData; offer: Offer; userId: string; write: Write }) {
  const { state, failed, reload } = useSigningKey(userId);
  const { busy, error, run } = useAction();
  const accept = (newKey: boolean) =>
    run(async () => {
      try {
        if (newKey) await plainly(createKey(userId));
        const signature = await plainly(signHandoff(userId, offer.dataHash));
        await write(() => api('POST', `/pieces/${piece.id}/handoffs/accept`, { signature }), (p) => p.currentOwnerId === userId || !!p.pendingHandoff?.accepting);
      } finally {
        reload();
      }
    });
  const ready = state === 'device' || state === 'wallet';
  return (
    <section className="panel stack">
      <h2>This piece is waiting for you</h2>
      <p><BusinessName userId={offer.fromUserId} /> offered it to you on {when(offer.offeredAt)}. Accept only when the piece is in your hands. Your signature stays on its record.</p>
      {failed && <ErrorNote retry={reload}>{failed}</ErrorNote>}
      {!state && !failed && <Loading rows={1} />}
      {state === 'none' && <p>You have no signing key yet. We make one on this device when you accept. It only signs for pieces and never holds money.</p>}
      {state === 'missing' && <p>Your signing key is not on this device. <Link to="/signing-key">Restore your backup</Link>, or make a new key here. A new key replaces the old one.</p>}
      <ErrorNote>{error}</ErrorNote>
      {state && (
        <div className="actions">
          <button disabled={busy} onClick={() => accept(!ready)}>{busy ? 'Signing and recording' : state === 'missing' ? 'Make a new key and accept' : 'Accept and sign'}</button>
          {state === 'missing' && hasWallet() && <button className="second" disabled={busy} onClick={() => accept(false)}>Sign with my wallet app</button>}
        </div>
      )}
      {busy ? <p className="muted" role="status">This can take a minute. Keep this page open.</p> : <p className="muted">Not expecting this piece? You can ignore the offer. Nothing changes until you accept.</p>}
    </section>
  );
}

function OfferForm({ piece, write, onDone }: { piece: PieceData; write: Write; onDone?: () => void }) {
  const [to, setTo] = useState<{ id: string; name?: string }>();
  const { busy, error, run } = useAction();
  const later = CHAIN.slice(CHAIN.indexOf(piece.currentOwnerRole) + 1);
  const send = () =>
    run(async () => {
      await write(() => api('POST', `/pieces/${piece.id}/handoffs`, { toUserId: to!.id }), (p) => p.pendingHandoff?.toUserId === to!.id);
      onDone?.();
    });
  if (to) {
    return (
      <div className="stack">
        <p>Offer this piece to <b>{to.name ?? <BusinessName userId={to.id} link={false} />}</b>? You hold it until they accept and sign.</p>
        <ErrorNote>{error}</ErrorNote>
        <div className="actions">
          <button disabled={busy} onClick={send}>{busy ? 'Offering' : 'Offer piece'}</button>
          <button className="quiet" disabled={busy} onClick={() => setTo(undefined)}>Choose someone else</button>
        </div>
      </div>
    );
  }
  return (
    <Picker<{ id: string; name?: string }>
      label="Who are you sending it to?"
      hint={`Search by business name, or paste the ID they sent you. It can go to a ${new Intl.ListFormat('en', { type: 'disjunction' }).format(later.map(role))}.`}
      path={(q) => (UUID.test(q) ? `/profiles/${q.toLowerCase()}` : `/profiles?limit=50&q=${encodeURIComponent(q)}`)}
      items={(found: Profile | Profile[]) =>
        [found].flat().filter((p) => later.includes(p.businessType) && p.userId !== piece.currentOwnerId).slice(0, 8).map((p) => ({
          key: p.userId,
          value: { id: p.userId, name: p.businessName },
          content: <span className="cust-what"><b>{p.businessName}</b><span className="muted">{ROLE_LABEL[p.businessType]}</span></span>,
        }))}
      onPick={setTo}
      none="We found no business that can receive this piece from you. Ask them for the ID on their Custody page."
      byId={(q) => (UUID.test(q) ? { id: q.toLowerCase() } : undefined)}
    />
  );
}

function Handoff({ piece, write }: { piece: PieceData; write: Write }) {
  const { busy, error, run } = useAction();
  const [changing, setChanging] = useState(false);
  const offer = piece.pendingHandoff;
  if (!offer) {
    if (piece.currentOwnerRole === 'retailer') return null;
    return <section className="panel stack"><h2>Send it on</h2><OfferForm piece={piece} write={write} /></section>;
  }
  return (
    <section className="panel stack">
      <h2>Offered to <BusinessName userId={offer.toUserId} /></h2>
      {offer.accepting ? <p role="status">They signed for it. The handoff is being recorded, which can take a few minutes.</p> : (
        <>
          <p>Offered on {when(offer.offeredAt)}. You hold the piece until they accept and sign.</p>
          <ErrorNote>{error}</ErrorNote>
          <div className="actions">
            <button className="second" disabled={busy} onClick={() => setChanging(true)}>Send to someone else</button>
            <button className="quiet" disabled={busy} onClick={() => run(() => write(() => api('DELETE', `/pieces/${piece.id}/handoffs`), (p) => !p.pendingHandoff && p.currentOwnerId === piece.currentOwnerId))}>{busy ? 'Withdrawing' : 'Withdraw offer'}</button>
          </div>
          <Dialog open={changing} onClose={() => setChanging(false)} title="Send to someone else">
            <p>The new offer replaces this one.</p>
            <OfferForm piece={piece} write={write} onDone={() => setChanging(false)} />
          </Dialog>
        </>
      )}
    </section>
  );
}

const Label = ({ tag, piece }: { tag: Tag; piece: PieceData }) => (
  <>
    <img src={`data:image/png;base64,${tag.pngBase64}`} alt="QR code that opens this piece's record" />
    <b>{pieceName(piece)}</b>
    <span>Scan to see who made it and who has held it</span>
    <code>{tag.code}</code>
  </>
);

function TagPanel({ piece, tag, onTag }: { piece: PieceData; tag?: Tag; onTag: (t: Tag) => void }) {
  const { busy, error, run } = useAction();
  return (
    <section className="panel stack">
      <h2>Tag</h2>
      {tag ? (
        <>
          <div className="cust-tag"><Label tag={tag} piece={piece} /></div>
          <div className="actions"><button onClick={() => print()}>Print tag</button></div>
          <p className="muted">Prints one label, 62 by 90 mm. Sew or tie it to the piece.</p>
        </>
      ) : (
        <>
          <p>Each piece has one QR code for life. Printing it again gives the same code.</p>
          <ErrorNote>{error}</ErrorNote>
          <div><button className="second" disabled={busy} onClick={() => run(async () => onTag(await plainly(api<Tag>('POST', `/qr/${piece.id}/generate`))))}>{busy ? 'Making the tag' : 'Show the tag'}</button></div>
        </>
      )}
    </section>
  );
}

function Listing({ id }: { id: number }) {
  const { data } = useApi<{ name: string; imageIds?: string[] }>(`/products/${id}`);
  if (!data) return null;
  return <Link className="cust-chosen" to={`/products/${id}`}><span className="cust-thumb"><Photo id={data.imageIds?.[0]} seed={String(id)} alt="" /></span><span className="cust-what"><b>{data.name}</b><span className="muted">See the listing</span></span></Link>;
}

// Fewer handoffs in the contract than here, and none that differs: the newest is still being confirmed.
const unconfirmed = (c: Check) => c.onChainCount < c.mirroredCount && (c.mismatch?.index ?? -1) < 0;

function Verdict({ check, status, retry }: { check?: Check; status?: number; retry: () => void }) {
  const again = <button type="button" className="quiet" onClick={retry}>Check again</button>;
  if (!check) return status === undefined ? <p className="note" role="status">Checking the signatures</p> : <p className="note">We could not check the signatures right now. This says nothing about the piece. {again}</p>;
  if (check.verified) return check.onChainCount ? <p className="note good">Checked now: every handoff matches its signed copy.</p> : <p className="note">Nobody has signed for this piece yet. It is still with its weaver.</p>;
  if (unconfirmed(check)) return <p className="note">The newest handoff is not confirmed yet. This can take a few minutes. {again}</p>;
  return <p className="note bad" role="alert">This record does not match the signed copy. Do not rely on it, and ask the seller about it.</p>;
}

function PieceView({ id, userId }: { id: string; userId?: string }) {
  const path = `/pieces/${encodeURIComponent(id)}/history`;
  const { data, error, status, reload } = useApi<History>(path);
  const { state: arrived } = useLocation();
  const [tag, setTag] = useState<Tag>();
  const [accepted, setAccepted] = useState(false);
  const entries = data?.events.length;
  // The entry count is there only to check again when a handoff is added.
  const check = useApi<Check>(entries ? `/pieces/${encodeURIComponent(id)}/verify?entries=${entries}` : null);

  const recording = !!data?.piece.pendingHandoff?.accepting;
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [recording, reload]);

  // The gateway gives up after 30 seconds while the ledger carries on, so a failed write is judged by the piece itself.
  const write: Write = async (work, landed) => {
    try {
      await work();
    } catch (err) {
      const now = await api<History>('GET', path).catch(() => null);
      if (!now) throw new Error('We lost the connection before the answer came. Check your internet, then reload this page to see if it went through.');
      if (!landed(now.piece)) throw new Error(explain(err));
    } finally {
      reload();
    }
  };

  if (!data) {
    if (status === 404) return <Empty title="We have no piece with this address"><p>Check the link, or type the code printed on the tag.</p><Link className="button" to="/verify">Type a tag code</Link></Empty>;
    return error ? <ErrorNote retry={reload}>{loadProblem(status)}</ErrorNote> : <Loading rows={5} />;
  }
  const { piece, events } = data;
  const offer = piece.pendingHandoff;
  const mine = !!userId && piece.currentOwnerId === userId;
  const incoming = !!offer && offer.toUserId === userId;
  const brokenAt = check.data && !check.data.verified && !unconfirmed(check.data) ? check.data.mismatch?.index : undefined;
  const name = pieceName(piece);
  return (
    <>
      <PageHead title={name} intro={mine ? 'You hold this piece.' : <>Held by <BusinessName userId={piece.currentOwnerId} />, {role(piece.currentOwnerRole)}.</>} />
      {arrived?.added && mine && events.length === 1 && !offer && !tag && <p className="note good cust-gap">Piece added. Now show its tag and print it.</p>}
      {accepted && mine && <p className="note good cust-gap">The piece is yours. Your signature is on its record. If your signing key is new, <Link to="/signing-key">save a backup</Link>.</p>}
      <div className={`cust-piece${mine || incoming ? '' : ' cust-public'}`}>
        {(mine || incoming) && (
          <div className="stack cust-side">
            {incoming && (offer.accepting
              ? <section className="panel stack"><h2>You signed for this piece</h2><p role="status">The handoff is being recorded. This can take a few minutes. You do not need to sign again, and you can close this page.</p></section>
              : <Accept piece={piece} offer={offer} userId={userId!} write={(work, landed) => write(work, landed).then(() => setAccepted(true))} />)}
            {mine && <TagPanel piece={piece} tag={tag} onTag={setTag} />}
            {mine && <Handoff piece={piece} write={write} />}
          </div>
        )}
        <section className="stack">
          <Verdict check={check.data} status={check.status} retry={check.reload} />
          <h2 className="sr-only">Who has held it</h2>
          <div className="cust-record">
            <div className="cust-cloth"><Cloth bands={events.map((e) => ({ role: e.role, seed: e.dataHash ?? piece.id, broken: e.index === brokenAt }))} /></div>
            <ol className="cust-entries">
              {events.map((e) => (
                <li key={e.index}>
                  <h3><BusinessName userId={e.userId} /></h3>
                  <p>{e.type === 'registered' ? 'Wove and registered it' : `Received and signed for it as ${role(e.role)}`}</p>
                  <p className="muted">{when(e.timestamp)}</p>
                  {e.index === brokenAt && <p className="cust-broken">This entry does not match its signed copy</p>}
                </li>
              ))}
            </ol>
          </div>
          {piece.description && name !== piece.description.trim() && <p className="cust-text">{piece.description}</p>}
          {!!piece.productId && <Listing id={piece.productId} />}
          <details className="cust-more">
            <summary>Technical details</summary>
            <dl className="cust-tech">
              <dt>Piece ID</dt><dd><code>{piece.id}</code></dd>
              {check.data && <><dt>Handoffs in the contract</dt><dd>{check.data.onChainCount} of {check.data.mirroredCount}</dd></>}
              {events.filter((e) => e.txHash).map((e) => (
                <div key={e.index}><dt>Handoff {e.index}</dt><dd>Signer <code>{e.actorAddress}</code></dd><dd>Hash <code>{e.dataHash}</code></dd><dd>Transaction <code>{e.txHash}</code></dd></div>
              ))}
            </dl>
          </details>
        </section>
      </div>
      {tag && mine && <div className="cust-label" aria-hidden="true"><Label tag={tag} piece={piece} /></div>}
    </>
  );
}

// Keyed by login too: who is looking decides whether an open offer is shown.
export function Piece() {
  const { id } = useParams();
  const userId = useSession()?.user.id;
  return <PieceView key={`${id} ${userId}`} id={id!} userId={userId} />;
}
