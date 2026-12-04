'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { failureLabels, type State } from '../src/model';

export class RequestError extends Error {
  constructor(message:string, public status:number, public field?:string){ super(message); }
}

export async function api<T>(path:string, init?:RequestInit):Promise<T> {
  const response=await fetch(path,{
    cache:'no-store',...init,headers:{...(init?.body?{'Content-Type':'application/json'}:{}),...init?.headers},
  });
  const data=await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(data.error ?? 'The request could not be completed. Try again.',response.status,data.field);
  return data as T;
}

export function useResource<T>(path:string) {
  const [entry,setEntry]=useState<{path:string;data:T}|null>(null);
  const [error,setError]=useState('');
  const sequence=useRef(0);
  const refresh=useCallback(async () => {
    const current=++sequence.current;
    try {
      const data=await api<T>(path);
      if (current===sequence.current) { setEntry({path,data}); setError(''); }
    } catch (error) {
      if (current===sequence.current) setError(error instanceof Error?error.message:'Unable to load data.');
    }
  },[path]);
  useEffect(() => {
    setError('');
    void refresh();
    const timer=setInterval(() => { if (!document.hidden) void refresh(); },15_000);
    const visible=() => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange',visible);
    return () => { ++sequence.current; clearInterval(timer); document.removeEventListener('visibilitychange',visible); };
  },[refresh]);
  return {data:entry?.path===path?entry.data:null,error,refresh};
}

export function Status({state}:{state:State}) {
  return <span className={`status status-${state.toLowerCase()}`}><span aria-hidden="true"/>{state}</span>;
}

export const reasonLabel=(reason:string|null) => reason ? failureLabels[reason] ?? reason : '—';
export const percent=(value:number|null) => value===null?'No data':`${(value*100).toFixed(2)}%`;
export const dateText=(value:string|null) => value ? new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)) : '—';

export function duration(begin:string,end:string|null) {
  if (!end) return 'Ongoing';
  const seconds=Math.max(0,Math.round((+new Date(end)-+new Date(begin))/1000));
  if (seconds<60) return `${seconds} s`;
  const hours=Math.floor(seconds/3600);
  return hours?`${hours} h ${Math.floor(seconds/60)%60} min`:`${Math.floor(seconds/60)} min ${seconds%60} s`;
}
