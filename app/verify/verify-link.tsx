'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '../client';

export default function VerifyLink() {
  const [token,setToken]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [done,setDone]=useState(false);
  const [busy,setBusy]=useState(false);
  useEffect(() => {
    const fragment=window.location.hash.slice(1);
    if (fragment) { setToken(fragment); window.history.replaceState(null,'',window.location.pathname); }
    else setToken((current) => current ?? '');
  },[]);

  async function verify() {
    setBusy(true); setError('');
    try {
      await api('/api/verify',{method:'POST',body:JSON.stringify({token})});
      setDone(true);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="access-card">
    <h1>{done?'Email verified':'Verify your email'}</h1>
    {done ? <p role="status">This address can now receive its website reports and incident alerts.</p> : <>
      <p>Confirm this email address to continue.</p>
      {token && <button className="button primary full" type="button" disabled={busy} onClick={verify}>{busy?'Verifying…':'Verify email'}</button>}
      {token==='' && <p className="message error" role="alert">This link is missing its verification code.</p>}
      {error && <p className="message error" role="alert">{error}</p>}
    </>}
    {!done && <div className="form-footer"><Link href="/sign-in">Sign in</Link></div>}
  </section>;
}
