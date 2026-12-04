'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { emailAddress } from '../../../src/model';
import { api, dateText, duration, percent, reasonLabel, Status, useResource } from '../../client';
import type { Detail, Monitor, CheckRow, IncidentRow } from '../types';
import { MonitorCharts } from './charts';

const historyModes=[['24h','24 hours'],['7d','7 days'],['30d','30 days'],['custom','Custom']] as const;
type Mode=typeof historyModes[number][0];

export default function MonitorDetail({id}:{id:string}) {
  const endpoint=`/api/monitors/${id}`;
  const [mode,setMode]=useState<Mode>('24h');
  const [range,setRange]=useState('range=24h');
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [rangeError,setRangeError]=useState('');
  const [settings,setSettings]=useState(false);
  const [confirmDelete,setConfirmDelete]=useState(false);
  const [busy,setBusy]=useState(false);
  const [actionError,setActionError]=useState('');
  const [notice,setNotice]=useState('');
  const {data,error,refresh}=useResource<Detail>(`${endpoint}?${range}`);

  async function update(method:'PATCH'|'DELETE', fields?:Record<string,unknown>) {
    setBusy(true); setActionError(''); setNotice('');
    try {
      await api(endpoint,{method,body:fields?JSON.stringify(fields):undefined});
      if (method==='DELETE') { window.location.replace('/dashboard'); return; }
      setSettings(false);
      setNotice('Monitor updated.');
      await refresh();
    } catch (error) { setActionError((error as Error).message); }
    finally { setBusy(false); }
  }

  function customRange(event:FormEvent) {
    event.preventDefault();
    const begin=new Date(from), end=new Date(to);
    if (!Number.isFinite(+begin + +end) || begin>=end || +end>Date.now()+60_000 || +begin<Date.now()-90*86_400_000-60_000) {
      setRangeError('Choose a start and end within the past 90 days.'); return;
    }
    setRangeError('');
    setRange(new URLSearchParams({from:begin.toISOString(),to:end.toISOString()}).toString());
  }

  const monitor=data?.monitor;
  const download=data ? `${endpoint}/excel?${new URLSearchParams({from:data.range.from,to:data.range.to,
    tz:Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'})}` : '';

  return <>
    <Link className="back" href="/dashboard">Website monitors</Link>
    <div className="page-heading detail-heading"><div><h1>{monitor?.url ?? 'Website details'}</h1>
      {monitor && <p>{monitor.archivedAt?<span className="status status-paused">Archived</span>:<Status state={monitor.state}/>} Last check {dateText(monitor.lastCheck)}</p>}</div>
      {monitor && !monitor.archivedAt && <div className="buttons">
        <Link className="button quiet" href={`/dashboard/email?domain=${monitor.id}`}>Email recipients</Link>
        <button className="button quiet" disabled={busy} onClick={() => update('PATCH',{paused:monitor.state!=='Paused'})}>{monitor.state==='Paused'?'Resume':'Pause'}</button>
        <button className="button quiet" aria-expanded={settings} onClick={() => {setSettings(!settings);setActionError('');setConfirmDelete(false);}}>Settings</button>
      </div>}
    </div>
    {error && <div className="message error" role="alert">{error} <button className="button quiet" onClick={refresh}>Retry</button></div>}
    {!data && !error && <p className="empty" role="status">Loading website details…</p>}
    {actionError && <p className="message error" role="alert">{actionError}</p>}
    {notice && <p className="message" role="status">{notice}</p>}
    {monitor && data && <>
      <div className="monitor-notices">
        {monitor.archivedAt && <p className="message">Archived {dateText(monitor.archivedAt)}. You can still view and download its past results.</p>}
        {monitor.open && <p className="message error">An incident is open for this website.</p>}
        {monitor.failedDeliveries>0 && <p className="message error">{monitor.failedDeliveries} alert {monitor.failedDeliveries===1?'delivery has':'deliveries have'} permanently failed.</p>}
        {monitor.pendingEmail && <p className="message">Verification pending for {monitor.pendingEmail}. Alerts currently go to {monitor.email}.</p>}
      </div>
      {settings && !monitor.archivedAt && <section className="panel settings" aria-label="Monitor settings">
        <Settings monitor={monitor} busy={busy} save={(fields) => update('PATCH',fields)}/>
        <div className="delete-section">
          {confirmDelete ? <><p>This removes the monitor and its check and incident history.</p><div className="buttons">
            <button className="button danger" disabled={busy} onClick={() => update('DELETE')}>Confirm deletion</button>
            <button className="button quiet" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</button>
          </div></> : <button className="button quiet error" onClick={() => setConfirmDelete(true)}>Delete monitor</button>}
        </div>
      </section>}
      <div className="panel range-controls"><div className="field compact"><label htmlFor="range">Date range</label>
        <select id="range" value={mode} onChange={(event) => {
          const value=event.target.value as Mode; setMode(value); setRangeError('');
          if (value!=='custom') setRange(`range=${value}`);
        }}>{historyModes.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></div>
        {mode==='custom' && <form className="custom-range" onSubmit={customRange}>
          <div className="field compact"><label htmlFor="range-start">Start</label><input id="range-start" type="datetime-local" value={from} required onChange={(e) => setFrom(e.target.value)}/></div>
          <div className="field compact"><label htmlFor="range-end">End</label><input id="range-end" type="datetime-local" value={to} required onChange={(e) => setTo(e.target.value)}/></div>
          <button className="button quiet" type="submit">Apply</button>
        </form>}
        <a className="button primary download" href={download} download>Download Excel</a>
        {rangeError && <p className="error" role="alert">{rangeError}</p>}
      </div>
      <section className="overview" aria-label="Selected range statistics">
        <div><span>Uptime</span><strong>{percent(data.summary.uptime)}</strong></div>
        <div><span>Check coverage</span><strong>{percent(data.summary.coverage)}</strong></div>
        <div><span>Latest individual check</span><strong>{monitor.latestOk===null?'No data':monitor.latestOk?'Success':'Failed'}</strong>
          <small>{monitor.latestReason ? reasonLabel(monitor.latestReason):monitor.latestMs===null?'—':`${monitor.latestMs} ms`}</small></div>
      </section>
      <MonitorCharts chart={data.chart}/>
      <History key={range} endpoint={endpoint} data={data}/>
    </>}
  </>;
}

function Settings({monitor,busy,save}:{monitor:Monitor;busy:boolean;save:(fields:Record<string,unknown>)=>void}) {
  const original=monitor.pendingEmail ?? monitor.email;
  const [interval,setInterval]=useState(String(monitor.interval));
  const [timeout,setTimeout]=useState(String(monitor.timeout));
  const [email,setEmail]=useState(original);
  const [error,setError]=useState('');

  function submit(event:FormEvent) {
    event.preventDefault(); setError('');
    try { emailAddress(email); } catch (error) { setError((error as Error).message); return; }
    const fields:Record<string,unknown>={interval:Number(interval),timeout:Number(timeout)};
    if (email.trim().toLowerCase()!==original) fields.email=email;
    save(fields);
  }

  return <><h2>Monitor settings</h2><form className="settings-form" onSubmit={submit}>
    <div className="field"><label htmlFor="interval">Interval (seconds)</label><input id="interval" type="number" min={60} max={3600} value={interval} required onChange={(e) => setInterval(e.target.value)}/></div>
    <div className="field"><label htmlFor="timeout">Timeout (seconds)</label><input id="timeout" type="number" min={1} max={30} value={timeout} required onChange={(e) => setTimeout(e.target.value)}/></div>
    <div className="field"><label htmlFor="alert-email">Primary email</label><input id="alert-email" type="email" value={email} required aria-invalid={Boolean(error)} onChange={(e) => setEmail(e.target.value)}/></div>
    <button className="button primary" type="submit" disabled={busy}>{busy?'Saving…':'Save settings'}</button>
    {error && <p className="error" role="alert">{error}</p>}
  </form></>;
}

function History({endpoint,data}:{endpoint:string;data:Detail}) {
  const [olderChecks,setOlderChecks]=useState<CheckRow[]>([]);
  const [olderIncidents,setOlderIncidents]=useState<IncidentRow[]>([]);
  const [more,setMore]=useState<{checks?:boolean;incidents?:boolean}>({});
  const [loading,setLoading]=useState('');
  const [error,setError]=useState('');
  const [pinned,setPinned]=useState<Detail|null>(null);
  const base=pinned ?? data;
  const checks=[...base.checks,...olderChecks];
  const incidents=[...base.incidents,...olderIncidents];
  useEffect(() => { if (!pinned) setMore({}); },[pinned]);

  async function next(kind:'checks'|'incidents') {
    setLoading(kind); setError('');
    const row=kind==='checks'?checks.at(-1):incidents.at(-1);
    if (!row) { setLoading(''); return; }
    const timestamp='checked_at' in row?row.checked_at:row.started_at;
    const query=new URLSearchParams({...base.range,cursorAt:timestamp,cursorId:row.id});
    try {
      if (kind==='checks') {
        const page=await api<{rows:CheckRow[];more:boolean}>(`${endpoint}/checks?${query}`);
        setOlderChecks((current) => [...current,...page.rows]); setMore((current) => ({...current,checks:page.more}));
      } else {
        const page=await api<{rows:IncidentRow[];more:boolean}>(`${endpoint}/incidents?${query}`);
        setOlderIncidents((current) => [...current,...page.rows]); setMore((current) => ({...current,incidents:page.more}));
      }
      setPinned(base);
    } catch (error) { setError((error as Error).message); }
    finally { setLoading(''); }
  }

  return <>
    {pinned && <button className="button quiet" onClick={() => {setPinned(null);setOlderChecks([]);setOlderIncidents([]);setMore({});}}>Show latest history</button>}
    {error && <p className="message error" role="alert">{error}</p>}
    <section className="panel history"><h2>Incident history</h2>{!incidents.length?<p className="empty">No incidents in this range.</p>:
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Incidents"><table><thead><tr><th>Start</th><th>End</th><th>Duration</th><th>Failure reason</th><th>Resolution</th></tr></thead>
        <tbody>{incidents.map((row)=><tr key={row.id}><td>{dateText(row.started_at)}</td><td>{dateText(row.ended_at)}</td><td>{duration(row.started_at,row.ended_at)}</td><td>{reasonLabel(row.reason)}</td>
          <td>{row.end_reason==='paused'?'Monitoring paused':row.end_reason==='recovered'?'Recovered':'Open'}</td></tr>)}</tbody></table></div>}
      {(more.incidents ?? base.moreIncidents) && <button className="button quiet load-more" type="button" disabled={Boolean(loading)} onClick={() => next('incidents')}>{loading==='incidents'?'Loading…':'Load more incidents'}</button>}
    </section>
    <section className="panel history"><h2>Recent checks</h2>{!checks.length?<p className="empty">No checks in this range.</p>:
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Checks"><table><thead><tr><th>Timestamp</th><th>Result</th><th>HTTP status</th><th>Response time</th><th>Failure reason</th></tr></thead>
        <tbody>{checks.map((row)=><tr key={row.id}><td>{dateText(row.checked_at)}</td><td>{row.ok?'Success':'Failed'}</td><td>{row.http_status ?? '—'}</td><td>{row.response_ms} ms</td><td>{reasonLabel(row.reason)}</td></tr>)}</tbody></table></div>}
      {(more.checks ?? base.moreChecks) && <button className="button quiet load-more" type="button" disabled={Boolean(loading)} onClick={() => next('checks')}>{loading==='checks'?'Loading…':'Load more checks'}</button>}
    </section>
  </>;
}
