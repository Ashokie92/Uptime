'use client';

import { useState } from 'react';
import { api } from '../client';

export function SignOutButton() {
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  return <><button className="button quiet" disabled={busy} onClick={async () => {
    setBusy(true); setError('');
    try { await api('/api/sign-out',{method:'POST'}); window.location.replace('/'); }
    catch (error) { setError((error as Error).message); setBusy(false); }
  }}>Sign out</button>{error && <span className="error" role="alert">{error}</span>}</>;
}
