'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, useResource } from '../../client';

type Project={id:string;name:string};
type Domain={id:string;url:string;projectId:string|null;primaryEmail:string;primaryVerified:boolean};
type Recipient={id:string;email:string;monitorId:string|null;projectId:string|null;verified:boolean};
type Scope={key:string;id:string;type:'domain'|'project'};
type Settings={projects:Project[];domains:Domain[];recipients:Recipient[];schedule:{hour:number;timeZone:string}};

const route='/api/email';
const payload=(method:string,value:object) => ({method,body:JSON.stringify(value)});

export default function EmailSettings({initialDomain}:{initialDomain?:string}) {
  const {data,error,refresh}=useResource<Settings>(route);
  const [selection,setSelection]=useState(initialDomain?`domain:${initialDomain}`:'');
  const [projectName,setProjectName]=useState('');
  const [email,setEmail]=useState('');
  const [busy,setBusy]=useState(false);
  const [actionError,setActionError]=useState('');
  const [notice,setNotice]=useState('');

  const scopes:Scope[]=data ? [
    ...data.domains.map(({id}) => ({key:`domain:${id}`,id,type:'domain' as const})),
    ...data.projects.map(({id}) => ({key:`project:${id}`,id,type:'project' as const})),
  ] : [];
  const scope=scopes.find((item) => item.key===selection) ?? scopes[0];
  const domain=scope?.type==='domain' ? data?.domains.find((item) => item.id===scope.id) : undefined;
  const projectId=domain?.projectId ?? (scope?.type==='project'?scope.id:null);
  const project=data?.projects.find((item) => item.id===projectId);
  const recipients=data?.recipients.filter((item) => domain ? item.monitorId===domain.id : projectId && item.projectId===projectId) ?? [];
  const inherited=domain && project ? data?.recipients.filter((item) => item.projectId===project.id).length ?? 0 : 0;
  const sites=project ? data?.domains.filter((item) => item.projectId===project.id) ?? [] : [];

  async function save(work:()=>Promise<string>) {
    setBusy(true); setNotice(''); setActionError('');
    try { const result=await work(); await refresh(); setNotice(result); }
    catch (error) { setActionError((error as Error).message); }
    finally { setBusy(false); }
  }

  function addProject(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(async () => {
      const project=await api<Project>(`${route}/projects`,payload('POST',{name:projectName}));
      setProjectName(''); setSelection(`project:${project.id}`);
      return 'Project created. Select a website to assign it to this project.';
    });
  }

  function addRecipient(value:string) {
    if (!scope) return;
    void save(async () => {
      const result=await api<{verified:boolean}>(`${route}/recipients`,payload('POST',{scope:scope.type,id:scope.id,email:value}));
      setEmail('');
      return result.verified?'Recipient is ready to receive emails.':'Confirmation link queued for this address.';
    });
  }

  const schedule=data?.schedule;
  const time=schedule && new Intl.DateTimeFormat('en-IN',{hour:'numeric',minute:'2-digit',timeZone:'UTC'})
    .format(new Date(Date.UTC(2000,0,1,schedule.hour)));
  return <>
    <Link className="back" href="/dashboard">Website monitors</Link>
    <div className="page-heading"><div><h1>Email reports</h1>
      <p>{schedule?`Daily status emails are scheduled for ${time} (${schedule.timeZone}).`:'Manage daily status emails and incident alerts.'}</p></div></div>
    {error && <p className="message error" role="alert">{error} <button className="button quiet" onClick={refresh}>Retry</button></p>}
    {actionError && <p className="message error" role="alert">{actionError}</p>}
    {notice && <p className="message" role="status">{notice}</p>}
    {!data && !error && <p className="empty" role="status">Loading email settings…</p>}
    {data && <>
      <section className="panel settings email-panel" aria-labelledby="project-heading">
        <h2 id="project-heading">Projects</h2>
        <form className="settings-form" onSubmit={addProject}>
          <div className="field"><label htmlFor="project-name">Project name</label>
            <input id="project-name" required maxLength={80} placeholder="e.g. Customer portals" value={projectName} onChange={(event) => setProjectName(event.target.value)}/></div>
          <button className="button quiet" disabled={busy}>Create project</button>
        </form>
      </section>
      <section className="panel settings email-panel" aria-labelledby="recipient-heading">
        <h2 id="recipient-heading">Recipients</h2>
        {!scope ? <p>Add a website or create a project to add recipients.</p> : <>
          <div className="settings-form">
            <div className="field"><label htmlFor="recipient-scope">Website or project</label>
              <select id="recipient-scope" disabled={busy} value={scope.key} onChange={(event) => {setSelection(event.target.value);setNotice('');setActionError('');}}>
                {!!data.domains.length && <optgroup label="Websites">{data.domains.map(({id,url}) => <option key={id} value={`domain:${id}`}>{url}</option>)}</optgroup>}
                {!!data.projects.length && <optgroup label="Projects">{data.projects.map(({id,name}) => <option key={id} value={`project:${id}`}>{name}</option>)}</optgroup>}
              </select>
            </div>
            {domain && <div className="field"><label htmlFor="domain-project">Project for this website</label>
              <select id="domain-project" value={domain.projectId ?? ''} disabled={busy} onChange={(event) => {
                const projectId=event.target.value || null;
                void save(async () => {await api(`${route}/domains/${domain.id}`,payload('PATCH',{projectId}));return 'Website project updated.';});
              }}><option value="">No project</option>{data.projects.map(({id,name}) => <option key={id} value={id}>{name}</option>)}</select>
            </div>}
          </div>
          {domain && project && <p>{inherited} recipients are listed for {project.name}. <button type="button" className="button quiet" disabled={busy} onClick={() => {setSelection(`project:${project.id}`);setNotice('');setActionError('');}}>Manage project recipients</button></p>}
          {scope.type==='project' && <p>{sites.length ? `Recipients receive updates for ${sites.length} assigned ${sites.length===1?'website':'websites'}.`:'Select a website and choose this project to start including it in emails.'}</p>}
          <ul className="recipient-list">
            {domain && <li><span>{domain.primaryEmail}</span><span className="status status-up">{domain.primaryVerified?'Primary':'Primary · pending'}</span></li>}
            {recipients.map((recipient) => <li key={recipient.id}>
              <span>{recipient.email}</span><span className={`status ${recipient.verified?'status-up':'status-unknown'}`}>{recipient.verified?'Verified':'Pending confirmation'}</span>
              <div className="buttons">
                {!recipient.verified && <button type="button" className="button quiet" disabled={busy} aria-label={`Resend confirmation to ${recipient.email}`} onClick={() => addRecipient(recipient.email)}>Resend</button>}
                <button type="button" className="button quiet error" disabled={busy} aria-label={`Remove ${recipient.email}`} onClick={() => save(async () => {
                  await api(`${route}/recipients/${recipient.id}`,{method:'DELETE'}); return 'Recipient removed.';
                })}>Remove</button>
              </div>
            </li>)}
          </ul>
          <form className="settings-form" onSubmit={(event) => {event.preventDefault();addRecipient(email);}}>
            <div className="field"><label htmlFor="recipient-email">Email address</label>
              <input id="recipient-email" type="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)}/></div>
            <button className="button primary" disabled={busy}>Add recipient</button>
          </form>
          <p>New recipients confirm their address before receiving daily reports or incident alerts.</p>
        </>}
      </section>
    </>}
  </>;
}
