'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { websiteAddress } from '../../src/model';
import { api, dateText, percent, Status, useResource } from '../client';
import type { MonitorSummary } from './types';

type MonitorAction={kind:'edit'|'delete'; monitor:MonitorSummary};

export default function MonitorList() {
  const [archived,setArchived]=useState(false);
  const {data,error,refresh}=useResource<MonitorSummary[]>(archived?'/api/monitors?archived=true':'/api/monitors');
  const [url,setUrl]=useState('');
  const [open,setOpen]=useState(false);
  const [formError,setFormError]=useState('');
  const [busy,setBusy]=useState(false);
  const [action,setAction]=useState<MonitorAction|null>(null);
  const [notice,setNotice]=useState('');

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault(); setFormError('');
    try { websiteAddress(url); } catch (error) { setFormError((error as Error).message); return; }
    setBusy(true);
    try { await api('/api/monitors',{method:'POST',body:JSON.stringify({url})}); setUrl(''); setOpen(false); await refresh(); }
    catch (error) { setFormError((error as Error).message); }
    finally { setBusy(false); }
  }

  return <>
    <div className="page-heading"><div><h1>{archived?'Archived URLs':'Website monitors'}</h1>
      <p>{archived?'View the check and incident history for replaced URLs.':'Track availability, response times, and outages by URL.'}</p></div>
      <div className="buttons">
        <Link className="button quiet" href="/dashboard/email">Email reports</Link>
        <button className="button quiet" onClick={() => {setArchived(!archived);setOpen(false);setNotice('');}}>{archived?'Current monitors':'Archived URLs'}</button>
        {!archived && <button className="button primary" aria-expanded={open} aria-controls="add-monitor" onClick={() => {setOpen(!open); setFormError('');}}>{open?'Close form':'Add website'}</button>}
      </div>
    </div>
    {notice && <p className="message" role="status">{notice}</p>}
    {open && <form className="panel add-form" id="add-monitor" noValidate onSubmit={submit}>
      <div className="field"><label htmlFor="new-url">Domain name or website URL</label>
        <input id="new-url" autoFocus inputMode="url" autoCapitalize="none" spellCheck={false} required placeholder="example.com" value={url}
          onChange={(e) => setUrl(e.target.value)} aria-invalid={Boolean(formError)} aria-describedby={formError?'new-url-error':undefined}/>
        {formError && <small id="new-url-error" className="error" role="alert">{formError}</small>}
      </div><button className="button primary" disabled={busy}>{busy?'Running first check…':'Start monitoring'}</button>
    </form>}
    {!archived && !!data?.length && <section className="overview" aria-label="Monitor overview">
      <div><span>Monitored websites</span><strong>{data.length}</strong></div>
      <div><span>Open incidents</span><strong>{data.filter((item) => item.open).length}</strong></div>
      <div><span>Unknown status</span><strong>{data.filter((item) => item.state==='Unknown').length}</strong></div>
    </section>}
    <section className="panel list-panel" aria-label="Monitors">
      {error && <div className="message error" role="alert">{error} <button className="button quiet" onClick={refresh}>Retry</button></div>}
      {!data && !error && <p className="empty" role="status">Loading monitors…</p>}
      {data?.length===0 && <p className="empty">{archived?'No archived URLs.':'Add a website to start monitoring it.'}</p>}
      {!!data?.length && <div className="table-scroll" tabIndex={0} role="region" aria-label="Monitor statistics"><table>
        <thead><tr><th scope="col">Website</th><th scope="col">Actions</th><th scope="col">{archived?'Archived':'Status'}</th><th scope="col">Last checked</th><th scope="col">24h uptime</th><th scope="col">7d uptime</th><th scope="col">24h coverage</th><th scope="col">7d coverage</th></tr></thead>
        <tbody>{data.map((item) => <tr key={item.id}>
          <td className="url-cell"><Link href={`/dashboard/${item.id}`}>{item.url}</Link>{item.open && <small className="error">Open incident</small>}
            {item.failedDeliveries>0 && <small className="error">{item.failedDeliveries} failed {item.failedDeliveries===1?'alert':'alerts'}</small>}</td>
          <td><div className="row-actions">
            {!archived && <button type="button" className="button quiet" aria-label={`Edit ${item.url}`} onClick={() => setAction({kind:'edit',monitor:item})}>Edit</button>}
            <button type="button" className="button quiet error" aria-label={`Delete ${item.url}`} onClick={() => setAction({kind:'delete',monitor:item})}>Delete</button>
          </div></td>
          <td>{archived?dateText(item.archivedAt):<Status state={item.state}/>}</td><td>{dateText(item.lastCheck)}</td><td>{percent(item.recent.uptime)}</td><td>{percent(item.week.uptime)}</td>
          <td>{percent(item.recent.coverage)}</td><td>{percent(item.week.coverage)}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
    {action && <MonitorDialog action={action} close={() => setAction(null)} saved={(message) => {
      setAction(null); setNotice(message); void refresh();
    }}/>}
  </>;
}

function MonitorDialog({action,close,saved}:{action:MonitorAction;close:()=>void;saved:(message:string)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [url,setUrl]=useState(action.monitor.url);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const editing=action.kind==='edit';

  useEffect(() => {
    const element=dialog.current;
    element?.showModal();
    return () => element?.close();
  },[]);

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError('');
    if (editing) {
      try { websiteAddress(url); } catch (error) { setError((error as Error).message); return; }
    }
    setBusy(true);
    try {
      const path=`/api/monitors/${action.monitor.id}`;
      if (editing) {
        const result=await api<{replaced:boolean}>(path,{method:'PATCH',body:JSON.stringify({url})});
        saved(result.replaced?'Website URL updated. Previous results are in Archived URLs.':'The URL is already up to date.');
      } else {
        await api(path,{method:'DELETE'});
        saved('Website monitor deleted.');
      }
    } catch (error) {
      setError((error as Error).message);
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="monitor-dialog" aria-labelledby="monitor-action-title" aria-describedby="monitor-action-description"
    onCancel={(event) => {event.preventDefault(); if (!busy) close();}}>
    <form noValidate onSubmit={submit}>
      <h2 id="monitor-action-title">{editing?'Edit website URL':'Delete website monitor?'}</h2>
      <p id="monitor-action-description">{editing?'The new URL starts with a fresh history. Earlier results stay in Archived URLs.':
        <>This permanently removes <strong>{action.monitor.url}</strong> and its check and incident history.</>}</p>
      {editing && <div className="field"><label htmlFor="edit-url">Domain name or website URL</label>
        <input id="edit-url" value={url} required maxLength={2048} inputMode="url" autoCapitalize="none" spellCheck={false} autoFocus disabled={busy}
          aria-invalid={Boolean(error)} aria-describedby={error?'monitor-action-error':undefined} onChange={(event) => setUrl(event.target.value)}/>
      </div>}
      {error && <p id="monitor-action-error" className="error" role="alert">{error}</p>}
      <div className="buttons">
        <button type="button" className="button quiet" autoFocus={!editing} disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className={`button ${editing?'primary':'danger'}`} disabled={busy}>
          {editing?(busy?'Saving…':'Save URL'):(busy?'Deleting…':'Delete monitor')}
        </button>
      </div>
    </form>
  </dialog>;
}
