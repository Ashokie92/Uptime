'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, RequestError } from './client';
import { emailAddress, InputError } from '../src/model';

type Mode='sign-in'|'register';
type Challenge={email:string;challengeId:string;demoCode?:string;inboxUrl?:string};

const content={
  'sign-in':{title:'Sign in',description:'Enter your email address to receive a one-time code.',button:'Send sign-in code'},
  register:{title:'Create an account',description:'Enter your email address to get started.',button:'Continue'},
};

export default function AccessForm({mode}:{mode:Mode}) {
  const [email,setEmail]=useState('');
  const [challenge,setChallenge]=useState<Challenge|null>(null);
  const [code,setCode]=useState('');
  const [errors,setErrors]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState<'request'|'verify'|'resend'|null>(null);
  const [resent,setResent]=useState(false);
  const initial=content[mode];

  function showError(error:unknown) {
    const field=(error instanceof RequestError || error instanceof InputError) && error.field ? error.field:'form';
    setErrors({[field]:error instanceof Error?error.message:'The request could not be completed.'});
  }

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    try {
      const address=emailAddress(email);
      setBusy('request');
      const data=await api<Omit<Challenge,'email'>>(`/api/${mode}`,{
        method:'POST',body:JSON.stringify({email:address}),
      });
      setChallenge({email:address,...data});
    } catch (error) { showError(error); }
    finally { setBusy(null); }
  }

  async function verify(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge) return;
    setErrors({});
    if (!/^\d{6}$/.test(code)) { setErrors({code:'Enter a 6-digit verification code.'}); return; }
    setBusy('verify');
    try {
      await api('/api/verify-code',{method:'POST',body:JSON.stringify({email:challenge.email,challengeId:challenge.challengeId,code})});
      window.location.replace('/dashboard');
    } catch (error) { showError(error); setBusy(null); }
  }

  async function resend() {
    if (!challenge) return;
    setBusy('resend'); setErrors({}); setResent(false);
    try {
      const data=await api<Pick<Challenge,'challengeId'|'inboxUrl'>>('/api/resend-code',{
        method:'POST',body:JSON.stringify({email:challenge.email,challengeId:challenge.challengeId}),
      });
      setChallenge({...challenge,...data});
      setCode(''); setResent(true);
      document.getElementById('code')?.focus();
    } catch (error) { showError(error); }
    finally { setBusy(null); }
  }

  return <section className="access-card" aria-labelledby="form-title">
    <h2 id="form-title">{challenge?'Enter your verification code':initial.title}</h2>
    {!challenge && <p>{initial.description}</p>}
    {challenge?.demoCode && <p>Enter <strong>{challenge.demoCode}</strong> to register <strong>{challenge.email}</strong> in the local demo.</p>}
    {challenge && !challenge.demoCode && <p>{mode==='sign-in'?<>If <strong>{challenge.email}</strong> has an account, you’ll receive a 6-digit code.</>:
      <>We sent a 6-digit code to <strong>{challenge.email}</strong>.</>} The code expires in 10 minutes.</p>}
    {challenge?.inboxUrl && !challenge.demoCode && <p><a href={challenge.inboxUrl} target="_blank" rel="noopener noreferrer">Open this verification email</a></p>}
    {challenge ? <form noValidate onSubmit={verify}>
      <div className="field"><label htmlFor="code">Verification code</label>
        <input id="code" className="code-input" type="text" inputMode="numeric" autoComplete="one-time-code" autoFocus required value={code}
          onChange={(event) => setCode(event.target.value.replace(/\D/g,'').slice(0,6))} aria-invalid={Boolean(errors.code)} aria-describedby={errors.code?'code-error':undefined}/>
        {errors.code && <small id="code-error" className="error" role="alert">{errors.code}</small>}
      </div>
      {errors.form && <p className="message error" role="alert">{errors.form}</p>}
      <button className="button primary full" type="submit" disabled={Boolean(busy)}>{busy==='verify'?'Verifying…':mode==='register'?'Verify and create account':'Verify and sign in'}</button>
      <div className="buttons">
        <button type="button" className="button quiet" disabled={Boolean(busy)} onClick={resend}>
          {busy==='resend'?'Requesting…':challenge.demoCode?'Renew code':'Resend code'}
        </button>
        <button type="button" className="button quiet" disabled={Boolean(busy)} onClick={() => {
          setChallenge(null); setCode(''); setResent(false); setErrors({});
        }}>Change email</button>
      </div>
    </form> : <form noValidate onSubmit={submit}>
      <div className="field"><label htmlFor="email">Email address</label>
        <input id="email" type="email" autoComplete="email" placeholder="you@example.com" required maxLength={254} value={email}
          onChange={(event) => setEmail(event.target.value)} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email?'email-error':undefined}/>
        {errors.email && <small id="email-error" className="error" role="alert">{errors.email}</small>}
      </div>
      {errors.form && <p className="message error" role="alert">{errors.form}</p>}
      <button className="button primary full" type="submit" disabled={Boolean(busy)}>{busy?'Requesting code…':initial.button}</button>
    </form>}
    {resent && <p className="message" role="status">{challenge?.demoCode?'The registration request was renewed.':'Check your inbox and use the latest code.'}</p>}
    <div className="form-footer">{mode==='sign-in'?<>First time here? <Link href="/register">Register</Link></>:
      <>Already have an account? <Link href="/sign-in">Sign in</Link></>}</div>
  </section>;
}
