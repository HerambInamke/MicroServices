import { useState, type ChangeEvent } from 'react';
import type { User } from '../api';
import { useSession } from '../hooks';
import { backupText, createKey, hasWallet, linkWallet, plainly, restoreKey, unlinkKey, useSigningKey, type KeyState } from '../signing';
import { Dialog, ErrorNote, Loading, PageHead, useAction } from '../ui';
import './custody.css';

const SAYS: Record<KeyState, [string, string]> = {
  none: ['You have no signing key yet', 'Create one here. It takes a few seconds and costs nothing.'],
  device: ['Your key is ready on this device', 'You can accept pieces here. Save a backup so you can also use it on another phone or computer.'],
  wallet: ['Your key is ready in your wallet app', 'When you accept a piece, the app asks you to sign.'],
  missing: ['Your key is not on this device', 'It was made on another phone, computer or app. Restore your backup here, or create a new key to use instead.'],
};

function KeyOf({ user }: { user: User }) {
  const { address, state, failed, reload } = useSigningKey(user.id);
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string>();
  const [asking, setAsking] = useState<'replace' | 'unlink'>();

  const act = (work: () => Promise<unknown>, says: string) =>
    run(async () => {
      setAsking(undefined);
      setDone(undefined);
      try {
        await plainly(work());
        setDone(says);
      } finally {
        reload();
      }
    });
  const create = () => act(() => createKey(user.id), 'Your new key is ready. Save a backup now.');

  function restore(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // so the same file can be chosen again
    if (file) act(async () => restoreKey(user.id, await file.text()), 'Your key is restored on this device.');
  }

  function download() {
    const url = URL.createObjectURL(new Blob([backupText(user.id, address)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: 'provenance-signing-key.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  return (
    <>
      <PageHead title="Signing key" intro="Your key is your signature. You use it to sign for a piece when you receive it." />
      {failed && <ErrorNote retry={reload}>{failed}</ErrorNote>}
      {!state && !failed && <Loading rows={2} />}
      {state && (
        <div className="cust-key">
          <section className="panel stack" aria-live="polite">
            <h2>{SAYS[state][0]}</h2>
            <p>{SAYS[state][1]}</p>
            {done && <p className="note good">{done}</p>}
            <ErrorNote>{error}</ErrorNote>
            <div className="actions">
              {state === 'none' && <button disabled={busy} onClick={create}>{busy ? 'Creating' : 'Create my key'}</button>}
              {state === 'device' && <button disabled={busy} onClick={download}>Save a backup</button>}
              {state === 'missing' && <button disabled={busy} onClick={() => setAsking('replace')}>Create a new key</button>}
              {(state === 'none' || state === 'missing') && (
                <label className={`button second cust-file${busy ? ' cust-off' : ''}`}>
                  Restore a backup
                  <input type="file" className="sr-only" accept=".json,application/json" disabled={busy} onChange={restore} />
                </label>
              )}
              {(state === 'device' || state === 'wallet') && <button className="second" disabled={busy} onClick={() => setAsking('replace')}>Replace key</button>}
              {state !== 'none' && <button className="quiet" disabled={busy} onClick={() => setAsking('unlink')}>Unlink key</button>}
            </div>
          </section>
          <section className="stack">
            <h2>Good to know</h2>
            <ul className="cust-facts">
              <li>The key only signs for pieces you receive. It never holds money.</li>
              <li>If you lose it, create a new one. The pieces you already signed for stay yours.</li>
              <li>Keep the backup private. Anyone who has it can sign as you.</li>
              {user.role === 'weaver' && <li>Weavers add pieces without a key. Only the people who receive a piece sign for it.</li>}
            </ul>
            <details className="cust-more">
              <summary>Technical details</summary>
              <div className="stack">
                <p>The key is an Ethereum key pair. Your account stores only its public address.{address && <> Linked address: <code>{address}</code></>}</p>
                {hasWallet() ? (
                  <div><button className="second" disabled={busy} onClick={() => act(() => linkWallet(user.id), 'Your wallet app is linked.')}>Link my browser wallet</button></div>
                ) : (
                  <p>You can also use a wallet such as MetaMask. Open this page in a browser that has it.</p>
                )}
              </div>
            </details>
          </section>
        </div>
      )}
      <Dialog open={asking === 'replace'} onClose={() => setAsking(undefined)} title="Create a new key?">
        <p>The new key replaces the one linked to your account. The old key can no longer sign for pieces. What you signed before stays valid.</p>
        <div className="actions"><button onClick={create}>Create new key</button></div>
      </Dialog>
      <Dialog open={asking === 'unlink'} onClose={() => setAsking(undefined)} title="Unlink this key?">
        <p>You cannot accept pieces until you create or restore a key. {state === 'device' && 'The key is also removed from this device, so save a backup first if you want to use it again.'}</p>
        <div className="actions"><button className="danger" onClick={() => act(() => unlinkKey(user.id), 'Your key is unlinked.')}>Unlink key</button></div>
      </Dialog>
    </>
  );
}

// Keyed by login: another tab may switch to a second account on the same phone.
export function SigningKey() {
  const { user } = useSession()!;
  return <KeyOf key={user.id} user={user} />;
}
