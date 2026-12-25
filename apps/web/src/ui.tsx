import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Swatch } from './Cloth';
import { api } from './api';

export const ROLE_LABEL: Record<string, string> = { weaver: 'Weaver', 'dye-house': 'Dye house', wholesaler: 'Wholesaler', retailer: 'Retailer', admin: 'Admin' };

export const money = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
export const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
export const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id);
export const mediaUrl = (id: string) => `/api/v1/media/${encodeURIComponent(id)}/content`;

/** Page heading with optional intro line and actions on the right. */
export function PageHead({ title, intro, children }: { title: ReactNode; intro?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {intro && <p className="intro">{intro}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </div>
  );
}

/** Label + control + hint or error. Pass exactly one input/select/textarea as the child. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function ErrorNote({ children, retry }: { children?: ReactNode; retry?: () => void }) {
  if (!children) return null;
  return (
    <p className="note bad" role="alert">
      {children} {retry && <button type="button" className="quiet" onClick={retry}>Try again</button>}
    </p>
  );
}

/** An empty screen says what will appear here and offers the next step. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="loading" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <span key={i} />)}
    </div>
  );
}

const TONE: Record<string, string> = {
  placed: 'wait', open: 'wait', pending: 'wait', confirmed: 'info', paid: 'info', shipped: 'info', delivered: 'good', accepted: 'good', verified: 'good',
  cancelled: 'bad', declined: 'bad', broken: 'bad',
};
export function Status({ value }: { value: string }) {
  return <span className={`status ${TONE[value] ?? ''}`}>{value}</span>;
}

/** A media image, or a woven swatch when there is none or it fails to load. */
export function Photo({ id, seed, alt }: { id?: string | null; seed: string; alt: string }) {
  const [failed, setFailed] = useState<string>();
  return (
    <div className="photo">
      {id && failed !== id ? <img src={mediaUrl(id)} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(id)} /> : <Swatch seed={seed} />}
    </div>
  );
}

// One request per user however many rows show the name.
const names = new Map<string, Promise<string>>();
function nameOf(userId: string) {
  let p = names.get(userId);
  if (!p) {
    p = api<{ businessName: string }>('GET', `/profiles/${encodeURIComponent(userId)}`).then(
      (profile) => profile.businessName,
      () => {
        names.delete(userId); // no profile yet, or a failed call: ask again next time
        return shortId(userId);
      },
    );
    names.set(userId, p);
  }
  return p;
}

/** A user's business name, linked to their public page. Falls back to a short id when they have no profile. */
export function BusinessName({ userId, link = true }: { userId: string; link?: boolean }) {
  const [found, setFound] = useState<{ userId: string; name: string }>();
  useEffect(() => {
    let live = true;
    nameOf(userId).then((name) => live && setFound({ userId, name }));
    return () => {
      live = false;
    };
  }, [userId]);
  const name = found?.userId === userId ? found.name : shortId(userId);
  return link ? <Link to={`/sellers/${encodeURIComponent(userId)}`}>{name}</Link> : <>{name}</>;
}

/** Native modal dialog: focus trap, Escape and backdrop come from the browser. */
export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) ref.current?.showModal();
    else ref.current?.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label={title}>
      {open && (
        <div className="dialog-body">
          <div className="dialog-head">
            <h2>{title}</h2>
            <button type="button" className="quiet" onClick={onClose}>Close</button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** Runs one action at a time: `busy` disables buttons, `error` is the message to show. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const running = useRef(false);
  async function run(action: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}
