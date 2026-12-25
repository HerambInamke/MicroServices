import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { login, signup } from '../api';
import { useSession } from '../hooks';
import { safeNext, say } from '../shop';
import { ErrorNote, Field, PageHead, ROLE_LABEL, useAction } from '../ui';

const ROLES = {
  retailer: 'I run a shop and buy sarees in bulk.',
  wholesaler: 'I sell sarees in bulk to shops.',
  weaver: 'I weave sarees and register each piece.',
  'dye-house': 'I dye sarees and sign when I receive them.',
};

const MESSAGES = {
  INVALID_CREDENTIALS: 'The email or password is wrong. Check both and try again.',
  USER_EXISTS: 'This email already has an account. Choose "Log in" below instead.',
  INVALID_EMAIL: 'This email address does not look right. Check it and try again.',
  INVALID_PASSWORD: 'Choose a password with 8 to 72 letters, numbers or signs.',
};

export function Login() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const next = safeNext(params.get('next'));
  const joining = params.has('new');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [role, setRole] = useState('retailer');
  const { busy, error, run } = useAction();

  if (session) return <Navigate to={next} replace />;

  function switchTo(join: boolean) {
    const p = new URLSearchParams(params);
    if (join) p.set('new', '1');
    else p.delete('new');
    setParams(p, { replace: true });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      try {
        await (joining ? signup(email.trim(), password, role) : login(email.trim(), password));
      } catch (err) {
        throw new Error(say(err, MESSAGES));
      }
    });
  }

  return (
    <div className="shop-login">
      <PageHead title={joining ? 'Create an account' : 'Log in'} intro={next !== '/' ? 'You will go back to the page you were on.' : undefined} />
      <form className="stack" onSubmit={submit}>
        {joining && (
          <fieldset className="shop-roles">
            <legend>What do you do?</legend>
            {Object.entries(ROLES).map(([id, text]) => (
              <label key={id}>
                <input type="radio" name="role" value={id} checked={role === id} onChange={() => setRole(id)} />
                <span><b>{ROLE_LABEL[id]}</b>{text}</span>
              </label>
            ))}
            <p className="muted">You cannot change this yourself later.</p>
          </fieldset>
        )}
        <Field label="Email">
          <input type="email" name="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password" hint={joining && 'At least 8 characters. Write it down somewhere safe: a lost password cannot be reset yet.'}>
          <input type={shown ? 'text' : 'password'} name="password" autoComplete={joining ? 'new-password' : 'current-password'} required minLength={joining ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <label className="shop-check"><input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} /> Show password</label>
        <ErrorNote>{error}</ErrorNote>
        <button type="submit" disabled={busy}>{joining ? 'Create account' : 'Log in'}</button>
      </form>
      <p className="shop-switch">
        {joining ? 'Already have an account?' : 'New here?'}{' '}
        <button type="button" className="quiet" onClick={() => switchTo(!joining)}>{joining ? 'Log in' : 'Create an account'}</button>
      </p>
    </div>
  );
}
