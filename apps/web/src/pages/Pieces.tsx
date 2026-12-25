import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { User } from '../api';
import { Swatch } from '../Cloth';
import { useApi, useSession } from '../hooks';
import { loadProblem } from '../signing';
import { BusinessName, Empty, ErrorNote, Field, Loading, PageHead, when } from '../ui';
import { pieceName, type Mine, type PieceData } from './custody';

function Row({ piece, children }: { piece: PieceData; children: ReactNode }) {
  return (
    <li>
      <Link to={`/pieces/${piece.id}`}>
        <span className="cust-thumb"><Swatch seed={piece.id} /></span>
        <span className="cust-what"><b>{pieceName(piece)}</b><span className="muted">{children}</span></span>
      </Link>
    </li>
  );
}

function MyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <details className="cust-more">
      <summary>Is someone sending you a piece?</summary>
      <div className="stack">
        <p>They can find you by your business name. If they cannot, copy your ID and send it to them.</p>
        <div className="inline-form">
          <Field label="Your ID"><input readOnly value={id} onFocus={(e) => e.target.select()} /></Field>
          {/* The clipboard is missing on plain http; the ID can still be selected and copied by hand. */}
          {navigator.clipboard && <button type="button" className="second" onClick={() => navigator.clipboard.writeText(id).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy ID'}</button>}
        </div>
      </div>
    </details>
  );
}

function PiecesOf({ user }: { user: User }) {
  const { data, error, status, reload } = useApi<Mine>('/pieces/mine');
  const [shown, setShown] = useState(40);
  const weaver = user.role === 'weaver';
  return (
    <>
      <PageHead title="Custody" intro="The pieces offered to you and the pieces you hold.">
        {weaver && <Link to="/pieces/new" className="button">Add a piece</Link>}
      </PageHead>
      {error && <ErrorNote retry={reload}>{loadProblem(status)}</ErrorNote>}
      {!data && !error && <Loading />}
      {data && (
        <div className="cust-lists">
          {data.incoming.length > 0 && (
            <section className="cust-waiting">
              <h2>Waiting for you</h2>
              <p>Check that you have the piece in your hands, then accept it.</p>
              <ul className="cust-list">
                {data.incoming.map((p) => (
                  <Row key={p.id} piece={p}>
                    {p.pendingHandoff?.accepting ? 'You signed. It is being recorded.' : <>From <BusinessName userId={p.currentOwnerId} link={false} />{p.pendingHandoff && `, ${when(p.pendingHandoff.offeredAt)}`}</>}
                  </Row>
                ))}
              </ul>
            </section>
          )}
          <section>
            <h2>You hold {data.owned.length > 0 && <span className="muted num">{data.owned.length}</span>}</h2>
            {data.owned.length > 0 ? (
              <ul className="cust-list">
                {data.owned.slice(0, shown).map((p) => (
                  <Row key={p.id} piece={p}>
                    {p.pendingHandoff ? <>Offered to <BusinessName userId={p.pendingHandoff.toUserId} link={false} />. {p.pendingHandoff.accepting ? 'They signed. It is being recorded.' : 'Waiting for them to accept.'}</> : `Added ${when(p.createdAt)}`}
                  </Row>
                ))}
              </ul>
            ) : (
              <Empty title={weaver ? 'Add your first piece' : 'You hold no pieces yet'}>
                <p>{weaver ? 'Add each saree when it leaves the loom. You get a tag to print, and every buyer can see that you wove it.' : 'When someone offers you a piece, it appears here for you to accept.'}</p>
                {weaver && <Link to="/pieces/new" className="button">Add a piece</Link>}
              </Empty>
            )}
            {data.owned.length > shown && <button type="button" className="second" onClick={() => setShown(shown + 40)}>Show more</button>}
          </section>
          {!weaver && user.role !== 'admin' && <MyId id={user.id} />}
        </div>
      )}
    </>
  );
}

// Keyed by login: another tab may switch to a second account on the same phone.
export function Pieces() {
  const { user } = useSession()!;
  return <PiecesOf key={user.id} user={user} />;
}
