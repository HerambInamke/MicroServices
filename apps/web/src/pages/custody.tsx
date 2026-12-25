// Shared by the custody pages.
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../hooks';
import { loadProblem } from '../signing';
import { ErrorNote, Field } from '../ui';
import './custody.css';

export type Offer = { fromUserId: string; toUserId: string; role: string; dataHash: string; offeredAt: string; accepting?: boolean };
export type PieceData = {
  id: string; productId?: number; description?: string; weaverId: string; currentOwnerId: string; currentOwnerRole: string;
  pendingHandoff?: Offer; createdAt: string;
};
export type Mine = { owned: PieceData[]; incoming: PieceData[] };

export const pieceName = (p: PieceData) => {
  const line = p.description?.trim().split('\n')[0] || 'Handwoven piece';
  return line.length > 70 ? `${line.slice(0, 68).replace(/\s+\S*$/, '')}…` : line;
};

/** Search box with a list to pick from. `path` turns the text into a GET. */
export function Picker<T>({ label, hint, path, items, onPick, none, byId }: {
  label: string; hint?: string; path: (text: string) => string;
  items: (data: any) => { key: string; value: T; content: ReactNode }[]; onPick: (value: T) => void; none: ReactNode;
  byId?: (text: string) => T | undefined; // for a pasted ID the search does not know
}) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const { data, error, status, loading, reload } = useApi<any>(query ? path(query) : null);
  const found = data ? items(data) : [];
  const unlisted = status === 404 ? byId?.(query) : undefined;
  return (
    <div className="stack">
      <Field label={label} hint={hint}>
        <input type="search" maxLength={100} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
      </Field>
      <div className="stack" aria-live="polite">
        {loading && <p className="muted">Searching</p>}
        {!data && error && status !== 404 && <ErrorNote retry={reload}>{loadProblem(status)}</ErrorNote>}
        {unlisted && (
          <>
            <p>This ID has no business page. Check it with them before you continue.</p>
            <div><button type="button" className="second" onClick={() => onPick(unlisted)}>Use this ID</button></div>
          </>
        )}
        {(data ? !found.length : status === 404 && !unlisted) && <p className="muted">{none}</p>}
        {found.length > 0 && (
          <ul className="cust-picks">
            {found.map((f) => <li key={f.key}><button type="button" onClick={() => onPick(f.value)}>{f.content}</button></li>)}
          </ul>
        )}
      </div>
    </div>
  );
}
