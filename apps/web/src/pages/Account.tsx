import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, uploadImage } from '../api';
import { useApi, useSession } from '../hooks';
import { MAX_UPLOAD_BYTES, shrinkPhoto, UPLOAD_ERRORS } from '../image';
import { explain, loadError, unsure } from '../seller';
import { ErrorNote, Field, Loading, PageHead, ROLE_LABEL, useAction, when } from '../ui';
import '../seller.css';

type Certification = { id: string; name: string; issuer: string | null; documentUrl: string | null; addedAt: string };
type Profile = { userId: string; businessName: string; gstNumber: string | null; businessType: string; certifications: Certification[] };
type Trust = { score: number; reviewCount: number; avgRating: number | null; delivered: number; cancelled: number };

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function Account() {
  const user = useSession()!.user;
  const path = `/profiles/${encodeURIComponent(user.id)}`;
  const { data, error, status, loading, reload } = useApi<Profile>(user.role === 'admin' ? null : path);
  const [changed, setChanged] = useState<Profile>();
  const profile = changed ?? data;
  const missing = !profile && status === 404;

  return (
    <>
      <PageHead title="Business profile" intro={`${user.email}, ${ROLE_LABEL[user.role]?.toLowerCase() ?? user.role}`}>
        {profile && <Link to={`/sellers/${encodeURIComponent(user.id)}`} className="button second">See my public page</Link>}
      </PageHead>
      <div className="sell-account">
        <div className="stack">
          {user.role === 'admin' && <p className="panel">Admin accounts do not need a business profile.</p>}
          {loading && <Loading rows={4} />}
          {error && !missing && !profile && <ErrorNote retry={reload}>{loadError(status)}</ErrorNote>}
          {(profile || missing) && <ProfileForm profile={profile} userId={user.id} onSaved={setChanged} />}
          {profile && <Certifications profile={profile} onSaved={setChanged} />}
        </div>
        <div className="stack">
          <MyId id={user.id} />
          {user.role === 'wholesaler' && <TrustScore id={user.id} />}
        </div>
      </div>
    </>
  );
}

function ProfileForm({ profile, userId, onSaved }: { profile?: Profile; userId: string; onSaved: (p: Profile) => void }) {
  const [name, setName] = useState(profile?.businessName ?? '');
  const [gst, setGst] = useState(profile?.gstNumber ?? '');
  const [bad, setBad] = useState<{ name?: string; gst?: string }>({});
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();

  function save(e: FormEvent) {
    e.preventDefault();
    const gstNumber = gst.replace(/\s/g, '').toUpperCase();
    const wrong = {
      name: name.trim() ? undefined : 'Enter your business name.',
      gst: gstNumber && !GSTIN.test(gstNumber) ? 'A GST number has 15 letters and numbers, like 27AAPFU0939F1ZV. Check it, or leave it empty.' : undefined,
    };
    setBad(wrong);
    setDone(false);
    if (wrong.name || wrong.gst) return;
    run(async () => {
      const body = { businessName: name.trim(), gstNumber };
      const change = () => api<Profile>('PATCH', `/profiles/${encodeURIComponent(userId)}`, body);
      try {
        // A create whose answer was lost shows up as PROFILE_EXISTS on the next try: then change it.
        onSaved(await (profile ? change() : api<Profile>('POST', '/profiles', body).catch((err) => {
          if (err instanceof ApiError && err.code === 'PROFILE_EXISTS') return change();
          throw err;
        })));
      } catch (err) {
        throw explain(err);
      }
      setDone(true);
    });
  }

  return (
    <form className="panel stack" noValidate onSubmit={save}>
      <h2>{profile ? 'Your business' : 'Tell people who you are'}</h2>
      {!profile && <p>Buyers and partners find you by your business name. Until you add it, they only see a code in place of your name on orders, messages and pieces.</p>}
      <Field label="Business name" hint={bad.name ? <span className="sell-bad">{bad.name}</span> : 'As people know your shop, loom or dye house. Everybody can see it.'}>
        <input autoComplete="organization" value={name} maxLength={200} aria-invalid={!!bad.name} onChange={(e) => { setName(e.target.value); setDone(false); }} />
      </Field>
      <Field label="GST number, if you have one" hint={bad.gst ? <span className="sell-bad">{bad.gst}</span> : 'Everybody can see this too.'}>
        <input autoComplete="off" autoCapitalize="characters" spellCheck={false} value={gst} aria-invalid={!!bad.gst} onChange={(e) => { setGst(e.target.value); setDone(false); }} />
      </Field>
      <ErrorNote>{error}</ErrorNote>
      <div className="actions">
        <button type="submit" disabled={busy}>{profile ? 'Save changes' : 'Save my profile'}</button>
        <span role="status">{done && 'Your profile is saved.'}</span>
      </div>
    </form>
  );
}

function Certifications({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const [name, setName] = useState('');
  const [issuer, setIssuer] = useState('');
  const [bad, setBad] = useState<string>();
  const [done, setDone] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const uploaded = useRef<{ file: File; url: string }>(undefined); // so a second try does not upload it again
  const { busy, error, run } = useAction();

  function add(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    setBad(name.trim() ? undefined : 'Enter the name of the certificate.');
    if (!name.trim()) return;
    run(async () => {
      const chosen = file.current?.files?.[0];
      try {
        if (chosen && uploaded.current?.file !== chosen) {
          const pdf = chosen.type === 'application/pdf';
          if (pdf && chosen.size > MAX_UPLOAD_BYTES) throw new Error(UPLOAD_ERRORS.FILE_TOO_LARGE);
          uploaded.current = { file: chosen, url: (await uploadImage(pdf ? chosen : await shrinkPhoto(chosen))).url };
        }
      } catch (err) {
        throw explain(err, { ...UPLOAD_ERRORS, UNSUPPORTED_TYPE: 'This kind of file is not accepted. Use a PDF or a photo.' });
      }
      const path = `/profiles/${encodeURIComponent(profile.userId)}`;
      const body = { name: name.trim(), issuer: issuer.trim(), documentUrl: chosen ? uploaded.current!.url : '' };
      let next: Profile;
      try {
        next = await api<Profile>('POST', `${path}/certifications`, body);
      } catch (err) {
        // It cannot be removed later, so look before letting anyone add it twice.
        const now = unsure(err) ? await api<Profile>('GET', path).catch(() => undefined) : undefined;
        if (!now || now.certifications.length <= profile.certifications.length) throw explain(err);
        next = now;
      }
      onSaved(next);
      setName('');
      setIssuer('');
      if (file.current) file.current.value = '';
      uploaded.current = undefined;
      setDone(true);
    });
  }

  return (
    <section className="panel stack">
      <h2>Certifications</h2>
      <p className="muted">For example Silk Mark, Handloom Mark or a GI tag. They are shown on your public page as you write them.</p>
      {profile.certifications.length > 0 && (
        <ul className="rows">
          {profile.certifications.map((c) => (
            <li key={c.id}>
              <div><strong>{c.name}</strong>{c.issuer && <div>From {c.issuer}</div>}<div className="muted">Added {when(c.addedAt)}</div></div>
              {c.documentUrl && <a href={c.documentUrl} target="_blank" rel="noreferrer">Open the document</a>}
            </li>
          ))}
        </ul>
      )}
      <form className="stack" noValidate onSubmit={add}>
        <div className="sell-pair">
          <Field label="Certificate name" hint={bad && <span className="sell-bad">{bad}</span>}>
            <input value={name} maxLength={200} aria-invalid={!!bad} onChange={(e) => { setName(e.target.value); setDone(false); }} />
          </Field>
          <Field label="Given by, if you like">
            <input value={issuer} maxLength={200} onChange={(e) => setIssuer(e.target.value)} />
          </Field>
        </div>
        <Field label="Photo or PDF of it, if you like" hint="Everybody can open this file.">
          <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
        </Field>
        <p className="muted">Check it before you add it. A certificate cannot be changed or removed later.</p>
        <ErrorNote>{error}</ErrorNote>
        <div className="actions">
          <button type="submit" className="second" disabled={busy}>Add certificate</button>
          <span role="status">{done && 'Your certificate is added.'}</span>
        </div>
      </form>
    </section>
  );
}

function MyId({ id }: { id: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState('');
  async function copy() {
    input.current!.select();
    try {
      await navigator.clipboard.writeText(id);
      setSaid('Copied.');
    } catch {
      setSaid('It is selected. Use Copy on your phone or keyboard.'); // no clipboard access without https
    }
  }
  return (
    <section className="panel stack">
      <h2>Your account ID</h2>
      <p>Give this to someone who is handing a piece over to you, so it goes to the right person. It is safe to share.</p>
      <Field label="Account ID"><input ref={input} readOnly value={id} onFocus={(e) => e.target.select()} /></Field>
      <div className="actions"><button type="button" className="second" onClick={copy}>Copy ID</button><span role="status">{said}</span></div>
    </section>
  );
}

function TrustScore({ id }: { id: string }) {
  const { data: t, error, status, reload } = useApi<Trust>(`/trust-score/${encodeURIComponent(id)}`);
  return (
    <section className="panel stack">
      <h2>Your trust score</h2>
      {error && !t && <ErrorNote retry={reload}>{loadError(status)}</ErrorNote>}
      {!t && !error && <Loading rows={2} />}
      {t && (
        <>
          <p className="sell-hero"><strong>{t.score}</strong> <span>out of 100</span></p>
          {t.reviewCount + t.delivered + t.cancelled === 0 ? <p>Every seller starts at 50. It moves when orders are delivered and buyers review them.</p> : (
            <dl className="sell-facts">
              <div><dt>Buyer reviews</dt><dd>{t.avgRating === null ? 'None yet' : `${t.avgRating} out of 5, from ${t.reviewCount}`}</dd></div>
              <div><dt>Orders delivered</dt><dd>{t.delivered}</dd></div>
              <div><dt>Orders cancelled</dt><dd>{t.cancelled}</dd></div>
            </dl>
          )}
          <p className="muted">Good reviews and delivered orders raise it. Cancelled orders lower it. Buyers see this number.</p>
        </>
      )}
    </section>
  );
}
