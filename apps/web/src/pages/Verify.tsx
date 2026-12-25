import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { Cloth } from '../Cloth';
import { useApi } from '../hooks';
import { CodeForm, judge, type Check, type Custody } from '../shop';
import { Loading, PageHead, ROLE_LABEL, when } from '../ui';

type Resolved = { pieceId: string; history: { piece: { productId?: number; description?: string }; events: Custody[] } };

const roleName = (role: string) => ROLE_LABEL[role] ?? role;

/** Public: anyone holding a tag can check the piece without logging in. */
export function Verify() {
  const { code } = useParams();
  const [tries, setTries] = useState(0);
  const fresh = tries ? `?try=${tries}` : ''; // a new address drops the old answer, so the page shows it is checking
  const tag = useApi<Resolved>(code ? `/qr/${encodeURIComponent(code)}/resolve${fresh}` : null);
  const pieceId = tag.data?.pieceId;
  const check = useApi<Check>(pieceId ? `/pieces/${encodeURIComponent(pieceId)}/verify${fresh}` : null);

  // One scan per visit, however often the page re-renders or checks again.
  const logged = useRef<string>(undefined);
  useEffect(() => {
    if (!code || !pieceId || logged.current === code) return;
    logged.current = code;
    api('POST', `/qr/${encodeURIComponent(code)}/scan-log`).catch(() => {});
  }, [code, pieceId]);

  if (!code) {
    return (
      <>
        <PageHead title="Verify a piece" intro="Scan the tag on the saree with your phone camera, or type the code printed on it. You do not need an account." />
        <CodeForm />
        <p className="muted shop-gap">You can also paste the web link from the tag.</p>
      </>
    );
  }

  const again = () => setTries((n) => n + 1);

  return (
    <>
      <PageHead title="Verify a piece" intro={tag.data?.history.piece.description} />
      {tag.loading && <Loading rows={2} />}
      {!tag.data && tag.error && (tag.status === 404 ? (
        <Verdict tone="bad" title="This code is not registered">
          <p>The piece may be counterfeit. If you typed the code, check every letter: capital and small letters are different.</p>
          <p>If you scanned the tag, do not pay until the seller can show you where the piece came from.</p>
        </Verdict>
      ) : <NoAnswer again={again} />)}
      {tag.data && <Record {...tag.data} check={check.data} failed={!check.data && !!check.error} again={again} />}
      <section className="shop-another">
        <h2>{tag.data ? 'Check another piece' : 'Try a code'}</h2>
        <CodeForm key={`${code} ${tag.status}`} initial={tag.status === 404 ? code : ''} current={code} onSame={again} />
      </section>
    </>
  );
}

function Verdict({ tone, title, children }: { tone: 'good' | 'bad' | 'wait' | 'info'; title: string; children: ReactNode }) {
  return (
    <div className={`shop-verdict ${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

function NoAnswer({ again }: { again: () => void }) {
  return (
    <Verdict tone="wait" title="We could not check right now">
      <p>This does not mean anything is wrong with the piece. Check your internet, wait a minute and try again.</p>
      <button type="button" onClick={again}>Check again</button>
    </Verdict>
  );
}

function Record({ pieceId, history: { piece, events }, check, failed, again }: Resolved & { check?: Check; failed: boolean; again: () => void }) {
  const { result, indexes } = check ? judge(events, check) : { result: undefined, indexes: [] };
  const handoffs = events.filter((e) => e.type === 'handoff');
  const bands = events.map((e) => ({ role: e.role, seed: e.dataHash ?? `${pieceId}:${e.index}`, broken: result === 'changed' && indexes.includes(e.index) }));
  if (result === 'missing') bands.push({ role: 'missing', seed: pieceId, broken: true });
  const changed = events.find((e) => result === 'changed' && e.index === indexes[0]);

  return (
    <>
      {failed && <NoAnswer again={again} />}
      {!check && !failed && <Verdict tone="info" title="Checking the signatures"><p>This can take a few seconds.</p></Verdict>}
      {result === 'match' && (
        <Verdict tone="good" title="This record matches">
          <p>{handoffs.length === 1 ? 'The handoff below matches what was signed when the piece was received.' : `All ${handoffs.length} handoffs below match what was signed when the piece was received.`}</p>
          <p>A tag can be copied. Make sure the saree in your hand is the one described here.</p>
        </Verdict>
      )}
      {result === 'unsigned' && (
        <Verdict tone="info" title="Registered, not handed over yet">
          <p>The weaver has registered this piece, but nobody has signed to receive it. There are no signatures to check yet. If someone other than the weaver is selling it, ask why.</p>
        </Verdict>
      )}
      {result === 'unconfirmed' && (
        <Verdict tone="wait" title="Not confirmed yet">
          <p>The public record does not show {indexes.length === handoffs.length ? 'these handoffs' : 'the latest handoffs'} yet. This can happen when it is running late. It does not mean the piece is fake, but do not rely on the entries marked "not confirmed".</p>
          <button type="button" onClick={again}>Check again</button>
        </Verdict>
      )}
      {(result === 'changed' || result === 'missing') && (
        <Verdict tone="bad" title="This record does not match">
          <p>
            {result === 'missing' ? 'A signed handoff is missing from the list below.' : `${changed ? `The ${roleName(changed.role).toLowerCase()}'s entry` : 'An entry below'} is not what was signed.`}
            {' '}Someone may have changed the record. Do not rely on it, and ask the seller to explain before you pay.
          </p>
        </Verdict>
      )}

      <section className="shop-record">
        <h2>Who has had this piece</h2>
        <div className="shop-chain">
          <div className="shop-chain-cloth">{(check || failed) && <Cloth bands={bands} cell={4} />}</div>
          <ol className="shop-chain-list">
            {events.map((e, i) => (
              <Entry key={e.index} e={e} bad={e === changed}>
                {e === changed ? 'Does not match what was signed'
                  : result === 'unconfirmed' && indexes.includes(e.index) ? 'Not confirmed yet'
                    : i === events.length - 1 && result !== 'missing' && !changed && 'Has the piece now'}
              </Entry>
            ))}
            {result === 'missing' && <li className="bad"><h3>Missing entry</h3><p>The public record has a handoff that is not in our list.</p></li>}
          </ol>
        </div>
        {!!piece.productId && <p><Link to={`/products/${piece.productId}`}>See the listing the weaver linked to this piece</Link></p>}
        <details className="shop-details">
          <summary>Technical details</summary>
          <p>Each handoff is signed with the receiver's wallet and stored in a blockchain contract. This page compares our copy with the contract. The weaver's registration is stored only by us.</p>
          <dl>
            <div><dt>Piece</dt><dd><code>{pieceId}</code></dd></div>
            {handoffs.map((e) => (
              <div key={e.index}>
                <dt>{roleName(e.role)}: wallet</dt><dd><code>{e.actorAddress}</code></dd>
                <dt>Signed hash</dt><dd><code>{e.dataHash}</code></dd>
                <dt>Transaction</dt><dd><code>{e.txHash}</code></dd>
              </div>
            ))}
          </dl>
        </details>
      </section>
    </>
  );
}

function Entry({ e, bad, children }: { e: Custody; bad: boolean; children: ReactNode }) {
  const { data } = useApi<{ businessName: string }>(`/profiles/${encodeURIComponent(e.userId)}`);
  return (
    <li className={bad ? 'bad' : undefined}>
      <h3>{roleName(e.role)}</h3>
      <p>{e.type === 'handoff' ? 'Received and signed' : 'Registered'}{data && <> by <Link to={`/sellers/${encodeURIComponent(e.userId)}`}>{data.businessName}</Link></>}</p>
      <p className="muted">{when(e.timestamp)}</p>
      {children && <p><b>{children}</b></p>}
    </li>
  );
}
