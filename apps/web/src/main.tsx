import { Component, Fragment, lazy, StrictMode, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import '@fontsource-variable/anek-latin/wdth.css';
import './style.css';
import { listen, logout } from './api';
import { useApi, useSession } from './hooks';
import { Empty, Loading, ROLE_LABEL } from './ui';

const page = (load: () => Promise<Record<string, () => ReactNode>>, name: string) => lazy(async () => ({ default: (await load())[name] }));

const Home = page(() => import('./pages/Home'), 'Home');
const Login = page(() => import('./pages/Login'), 'Login');
const Catalog = page(() => import('./pages/Catalog'), 'Catalog');
const Product = page(() => import('./pages/Product'), 'Product');
const Seller = page(() => import('./pages/Seller'), 'Seller');
const Verify = page(() => import('./pages/Verify'), 'Verify');
const Orders = page(() => import('./pages/Orders'), 'Orders');
const OrderPage = page(() => import('./pages/Order'), 'Order');
const Chat = page(() => import('./pages/Chat'), 'Chat');
const Notifications = page(() => import('./pages/Notifications'), 'Notifications');
const Listings = page(() => import('./pages/Listings'), 'Listings');
const ListingEdit = page(() => import('./pages/ListingEdit'), 'ListingEdit');
const Insights = page(() => import('./pages/Insights'), 'Insights');
const Account = page(() => import('./pages/Account'), 'Account');
const Admin = page(() => import('./pages/Admin'), 'Admin');
const Pieces = page(() => import('./pages/Pieces'), 'Pieces');
const PieceNew = page(() => import('./pages/PieceNew'), 'PieceNew');
const Piece = page(() => import('./pages/Piece'), 'Piece');
const SigningKey = page(() => import('./pages/SigningKey'), 'SigningKey');
const CheckDesign = page(() => import('./pages/CheckDesign'), 'CheckDesign');

// Unread count in the header, refreshed by the live inbox socket.
function Unread() {
  const { data, reload } = useApi<unknown[]>('/notifications?unread=true');
  const { pathname } = useLocation();
  useEffect(reload, [pathname, reload]);
  useEffect(() => listen('/notifications', reload), [reload]);
  return data?.length ? <span className="count" aria-label={`${data.length} unread`}>{data.length}</span> : null;
}

function Header() {
  const session = useSession();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [pathname]);
  const role = session?.user.role;
  return (
    <header className="top">
      <div className="top-row">
        <Link to="/" className="brand">Provenance</Link>
        <nav aria-label="Main">
          <NavLink to="/catalog">Sarees</NavLink>
          <NavLink to="/verify">Verify a piece</NavLink>
          {role === 'wholesaler' && <NavLink to="/sell">My listings</NavLink>}
          {(role === 'wholesaler' || role === 'retailer') && <NavLink to="/orders">Orders</NavLink>}
          {(role === 'wholesaler' || role === 'retailer') && <NavLink to="/chat">Messages</NavLink>}
          {session && role !== 'admin' && <NavLink to="/pieces">Custody</NavLink>}
          {role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
          {session && <NavLink to="/notifications">Inbox<Unread key={session.user.id} /></NavLink>}
        </nav>
        {session ? (
          <details className="account-menu" ref={menu}>
            <summary>{session.user.email}</summary>
            <div>
              <span className="muted" style={{ padding: '0.4rem 0.75rem' }}>{ROLE_LABEL[session.user.role] ?? session.user.role}</span>
              <Link to="/account">Business profile</Link>
              {role !== 'admin' && <Link to="/signing-key">Signing key</Link>}
              {role === 'wholesaler' && <Link to="/sell/insights">Sales insights</Link>}
              <Link to="/check-design">Check a design</Link>
              <button type="button" onClick={() => logout().then(() => navigate('/'))}>Log out</button>
            </div>
          </details>
        ) : (
          <Link to="/login" className="button">Log in</Link>
        )}
      </div>
    </header>
  );
}

// Sends the visitor to log in and back again; `roles` limits a page to those roles.
function Private({ roles, children }: { roles?: string[]; children: ReactNode }) {
  const session = useSession();
  const { pathname, search } = useLocation();
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />;
  if (roles && !roles.includes(session.user.role)) {
    return <Empty title="This page is for another kind of account"><p>You are signed in as a {ROLE_LABEL[session.user.role]?.toLowerCase()}. It is open to: {roles.map((r) => ROLE_LABEL[r].toLowerCase()).join(', ')}.</p></Empty>;
  }
  return <Fragment key={session.user.id}>{children}</Fragment>; // another account starts from an empty page
}

// A crashed page (or a chunk replaced by a new deploy) must not blank the whole app.
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <Empty title="This page could not be shown"><p>Reload to get the latest version.</p><button onClick={() => location.reload()}>Reload</button></Empty>;
  }
}

const homeTitle = document.title;

function App() {
  const { pathname } = useLocation();
  const session = useSession();
  const shown = useRef(pathname);
  useEffect(() => {
    window.scrollTo(0, 0);
    const main = document.getElementById('main')!;
    // Screen readers announce a new page by its title and the focus moving, which a client-side route does not do.
    if (shown.current !== pathname) main.focus({ preventScroll: true });
    shown.current = pathname;
    const setTitle = () => {
      const heading = pathname === '/' ? null : main.querySelector('h1')?.textContent;
      const title = heading ? `${heading} | Provenance` : homeTitle;
      if (document.title !== title) document.title = title;
    };
    setTitle();
    const headings = new MutationObserver(setTitle); // headings arrive with the page's data
    headings.observe(main, { childList: true, subtree: true, characterData: true });
    return () => headings.disconnect();
  }, [pathname]);
  const trade = ['wholesaler', 'retailer'];
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <Header />
      <main id="main" tabIndex={-1}>
        <Boundary key={pathname}>
          <Suspense fallback={<Loading />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/login" element={<Login />} />
              <Route path="/catalog" element={<Catalog />} />
              <Route path="/products/:id" element={<Product />} />
              <Route path="/sellers/:id" element={<Seller />} />
              <Route path="/verify/:code?" element={<Verify />} />
              <Route path="/orders" element={<Private roles={trade}><Orders /></Private>} />
              <Route path="/orders/:id" element={<Private roles={trade}><OrderPage /></Private>} />
              <Route path="/chat/:threadId?" element={<Private roles={trade}><Chat /></Private>} />
              <Route path="/notifications" element={<Private><Notifications /></Private>} />
              <Route path="/sell" element={<Private roles={['wholesaler']}><Listings /></Private>} />
              <Route path="/sell/new" element={<Private roles={['wholesaler']}><ListingEdit /></Private>} />
              <Route path="/sell/insights" element={<Private roles={['wholesaler']}><Insights /></Private>} />
              <Route path="/sell/:id" element={<Private roles={['wholesaler']}><ListingEdit /></Private>} />
              <Route path="/account" element={<Private><Account /></Private>} />
              <Route path="/admin" element={<Private roles={['admin']}><Admin /></Private>} />
              <Route path="/pieces" element={<Private><Pieces /></Private>} />
              <Route path="/pieces/new" element={<Private roles={['weaver']}><PieceNew /></Private>} />
              <Route path="/pieces/:id" element={<Piece key={session?.user.id} />} />
              <Route path="/signing-key" element={<Private><SigningKey /></Private>} />
              <Route path="/check-design" element={<Private><CheckDesign /></Private>} />
              <Route path="*" element={<Empty title="There is no page here"><Link to="/catalog">Browse sarees</Link></Empty>} />
            </Routes>
          </Suspense>
        </Boundary>
      </main>
      <footer className="foot"><p>Provenance. Every handoff signed by the person who received the piece.</p></footer>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
