import { useEffect, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError, listen, poke } from '../api';
import { plain, refLink, write, type Notification } from '../deals';
import '../deals.css';
import { useApi } from '../hooks';
import { Empty, ErrorNote, Loading, PageHead, useAction, when } from '../ui';

const markRead = (id: string) => api('PATCH', `/notifications/${encodeURIComponent(id)}/read`);

export function Notifications() {
  const { data, error, reload } = useApi<Notification[]>('/notifications');
  const action = useAction();
  useEffect(() => listen('/notifications', reload), [reload]);

  const unread = data?.filter((n) => !n.read) ?? [];
  const read = data?.filter((n) => n.read) ?? [];

  // One at a time: up to 200 at once would hit the gateway's rate limit.
  const markAll = () => action.run(() => write(async () => {
    for (const n of unread) {
      await markRead(n.id).catch((err) => {
        if (!(err instanceof ApiError && err.status === 404)) throw err; // 404: it expired, nothing to mark
      });
    }
    poke('/notifications'); // this page and the header's unread count
  }, reload));

  return (
    <>
      <PageHead title="Inbox" intro={data && data.length > 0 ? (unread.length ? `${unread.length} new` : 'You have read everything.') : undefined}>
        {unread.length > 0 && <button type="button" className="second" disabled={action.busy} onClick={markAll}>Mark all read</button>}
      </PageHead>
      {error && <ErrorNote retry={reload}>Your inbox did not load. Check your connection.</ErrorNote>}
      {action.error && <ErrorNote>Some messages are still unread. Wait a minute, then try again.</ErrorNote>}
      {!data && !error && <Loading rows={5} />}
      {data?.length === 0 && (
        <Empty title="Nothing here yet"><p>News about your orders, offers and pieces will appear here.</p></Empty>
      )}
      {unread.length > 0 && <section className="deal-section"><h2>New</h2><List items={unread} /></section>}
      {read.length > 0 && <section className="deal-section"><h2>Earlier</h2><List items={read} /></section>}
    </>
  );
}

function List({ items }: { items: Notification[] }) {
  const navigate = useNavigate();
  async function open(e: MouseEvent, n: Notification, to: string) {
    if (n.read) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) return void markRead(n.id).catch(() => {});
    e.preventDefault();
    // The header counts again when the page changes, so mark it first; a slow or failed mark must not hold the user up.
    await Promise.race([markRead(n.id).catch(() => {}), new Promise((r) => setTimeout(r, 700))]);
    navigate(to);
  }
  return (
    <ul className="deal-inbox">
      {items.map((n) => {
        const to = refLink(n);
        return (
          <li key={n.id} className={n.read ? undefined : 'new'}>
            {to ? <Link to={to} onClick={(e) => open(e, n, to)}>{n.title}</Link> : <strong>{n.title}</strong>}
            <span>{plain(n)}</span>
            <time className="muted" dateTime={n.createdAt}>{when(n.createdAt)}</time>
          </li>
        );
      })}
    </ul>
  );
}
