import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getUser, rateLimit, redeemCode, redeemLink, requestCode, resendCode, sessionCookie, signOut } from '../../../src/auth';
import { appOrigin } from '../../../src/config';
import { database, errorCode, log } from '../../../src/db';
import { exportMonitor, reportTimezone } from '../../../src/export';
import { emailAddress, InputError, numberSetting } from '../../../src/model';
import { changeMonitor, createMonitor, replaceMonitorUrl } from '../../../src/monitor';
import { health, readiness, workerMetrics } from '../../../src/operations';
import { dateRange, listMonitors, monitorDetails, ownMonitor, queryChecks, queryIncidents } from '../../../src/report';
import { assignProject, createProject, emailSettings, removeRecipient, setRecipient } from '../../../src/recipients';
import { localOtpInboxUrl } from '../../../src/local-inbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ action: string[] }> };
const noCache = { 'Cache-Control':'private, no-store' };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const json = (value: unknown, status = 200) => NextResponse.json(value,{status,headers:noCache});

function clientAddress(req: NextRequest) {
  return process.env.TRUST_PROXY==='true' ? req.headers.get('x-real-ip')?.slice(0,80) ?? 'unknown' : 'shared';
}

async function body(req: NextRequest): Promise<Record<string,unknown>> {
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !req.body) throw new InputError('Send JSON data.');
  try {
    const reader = req.body.getReader();
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let text = '';
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size>8192) { await reader.cancel(); throw new InputError('Request is too large.',undefined,413); }
      text += decoder.decode(part.value,{stream:true});
    }
    const value: unknown = JSON.parse(text+decoder.decode());
    if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('Invalid data');
    return value as Record<string,unknown>;
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError('Send a valid JSON object.');
  }
}

function cursor(query: URLSearchParams, incident: boolean) {
  const id = query.get('cursorId');
  const raw = query.get('cursorAt');
  if (!raw && !id) return undefined;
  const at = new Date(raw ?? '');
  if (!id || !Number.isFinite(+at) || !(incident ? uuid : /^\d{1,18}$/).test(id)) throw new InputError('Invalid page cursor.');
  return {at,id};
}

function challengeId(input: unknown) {
  if (typeof input!=='string' || !uuid.test(input)) throw new InputError('Request a new code to continue.','code');
  return input.toLowerCase();
}

async function handle(req: NextRequest, {params}: Context) {
  try {
    const origin = appOrigin();
    if (req.method!=='GET' && req.headers.get('origin')!==origin) throw new InputError('Request must come from this website.',undefined,403);
    const {action} = await params;
    const [section,id,detail] = action;
    const query = req.nextUrl.searchParams;
    const token = req.cookies.get(sessionCookie)?.value;
    const ip = clientAddress(req);
    if (req.method==='GET' && action.length===1 && section==='ready') {
      try { const status=await readiness(); return json(status,status.database?200:503); }
      catch { return json({database:false},503); }
    }
    if (req.method==='GET' && action.length===1 && section==='health') {
      try { const status=await health(); return json(status,status.worker?200:503); }
      catch { return json({database:false,worker:false},503); }
    }
    if (req.method==='GET' && action.length===1 && section==='metrics') {
      const secret=Buffer.from(process.env.OPS_TOKEN ?? '');
      const actual=Buffer.from(req.headers.get('authorization') ?? '');
      const expected=Buffer.concat([Buffer.from('Bearer '),secret]);
      if (!secret.length || actual.length!==expected.length || !timingSafeEqual(actual,expected)) throw new InputError('Not found.',undefined,404);
      return json(await workerMetrics());
    }
    if (req.method==='POST' && action.length===1 && ['start','sign-in','register','resend-code'].includes(section)) {
      await rateLimit(`public:${ip}`,process.env.TRUST_PROXY==='true'?25:250,900);
      const data=await body(req);
      const email=emailAddress(data.email);
      await rateLimit(`email:${email}`,5,900);
      if (section==='sign-in' || section==='register') {
        const challenge=await requestCode(email,section==='register'?'register':'signin');
        return json({...challenge,inboxUrl:challenge.demoCode?undefined:localOtpInboxUrl(challenge.challengeId)});
      }
      if (section==='resend-code') {
        const id=await resendCode(email,challengeId(data.challengeId));
        return json({challengeId:id,inboxUrl:localOtpInboxUrl(id)});
      }
      return json(await createMonitor({email,url:typeof data.url==='string'?data.url:''}),201);
    }
    if (req.method==='POST' && action.length===1 && section==='verify-code') {
      await rateLimit(`verify:${ip}`,process.env.TRUST_PROXY==='true'?40:400,900);
      const data=await body(req);
      if (typeof data.code!=='string' || !/^\d{6}$/.test(data.code)) throw new InputError('Enter the 6-digit code from your email.','code');
      const session=await redeemCode(emailAddress(data.email),challengeId(data.challengeId),data.code);
      const response=json({signedIn:true});
      response.cookies.set(sessionCookie,session,{
        httpOnly:true,secure:origin.startsWith('https:'),sameSite:'lax',path:'/',maxAge:30*24*3600,
      });
      return response;
    }
    if (req.method==='POST' && action.length===1 && section==='verify') {
      await rateLimit(`verify:${ip}`,process.env.TRUST_PROXY==='true'?40:400,900);
      await redeemLink((await body(req)).token);
      return json({signedIn:false});
    }
    if (req.method==='POST' && action.length===1 && section==='sign-out') {
      await signOut(token);
      const response=json({ok:true});
      response.cookies.set(sessionCookie,'',{path:'/',maxAge:0,httpOnly:true,sameSite:'lax',secure:origin.startsWith('https:')});
      return response;
    }
    if (!['monitors','email'].includes(section) || action.length>3) throw new InputError('Not found.',undefined,404);
    const user=await getUser(token);
    if (!user) throw new InputError('Sign in to open your dashboard.',undefined,401);
    if (section==='email') {
      if (req.method==='GET' && action.length===1) return json(await emailSettings(user.id));
      if (req.method==='POST' && id==='projects' && action.length===2) {
        await rateLimit(`projects:${user.id}`,30,900);
        return json(await createProject(user.id,(await body(req)).name),201);
      }
      if (req.method==='PATCH' && id==='domains' && detail && uuid.test(detail)) {
        const {projectId}=await body(req);
        if (projectId!==null && (typeof projectId!=='string' || !uuid.test(projectId))) throw new InputError('Choose a project.','projectId');
        await assignProject(user.id,detail,projectId);
        return json({ok:true});
      }
      if (req.method==='POST' && id==='recipients' && action.length===2) {
        const input=await body(req);
        if ((input.scope!=='domain' && input.scope!=='project') || typeof input.id!=='string' || !uuid.test(input.id)) {
          throw new InputError('Choose a website or project.');
        }
        const email=emailAddress(input.email);
        await rateLimit(`recipients:${user.id}`,60,900);
        if (email!==user.email) await rateLimit(`email:${email}`,5,900);
        return json(await setRecipient(user,input.scope,input.id,email),201);
      }
      if (req.method==='DELETE' && id==='recipients' && detail && uuid.test(detail)) {
        await removeRecipient(user.id,detail);
        return json({ok:true});
      }
      throw new InputError('Not found.',undefined,404);
    }
    if (id && !uuid.test(id)) throw new InputError('Not found.',undefined,404);
    if (!id && req.method==='GET') return json(await listMonitors(user.id,query.get('archived')==='true'));
    if (!id && req.method==='POST') {
      await rateLimit(`create:${user.id}`,30,900);
      const value=(await body(req)).url;
      return json(await createMonitor({userId:user.id,url:typeof value==='string'?value:''}),201);
    }
    if (req.method==='PATCH' && !detail) {
      const data=await body(req);
      if ('url' in data) {
        if (Object.keys(data).length!==1) throw new InputError('Save the URL separately from other settings.');
        await rateLimit(`create:${user.id}`,30,900);
        return json(await replaceMonitorUrl(user.id,id,data.url));
      }
      const change: Parameters<typeof changeMonitor>[2]={};
      if ('paused' in data) {
        if (typeof data.paused!=='boolean') throw new InputError('Choose whether monitoring is paused.');
        change.paused=data.paused;
      }
      if ('interval' in data) change.interval=numberSetting(data.interval,'interval',60,3600);
      if ('timeout' in data) change.timeout=numberSetting(data.timeout,'timeout',1,30);
      if ('email' in data) {
        change.email=emailAddress(data.email);
        await rateLimit(`change-email:${user.id}`,10,900);
        await rateLimit(`email:${change.email}`,5,900);
      }
      if (!Object.keys(change).length) throw new InputError('Choose a valid monitor setting.');
      await changeMonitor(user.id,id,change);
      return json({ok:true});
    }
    if (req.method==='DELETE' && !detail) {
      const removed=await database().query('DELETE FROM monitors WHERE id=$1 AND user_id=$2 AND NOT pending_owner',[id,user.id]);
      if (!removed.rowCount) throw new InputError('Monitor not found.',undefined,404);
      return json({ok:true});
    }
    if (req.method==='GET') {
      const range=dateRange(query);
      if (!detail) return json(await monitorDetails(user.id,id,range));
      if (detail==='excel') {
        await rateLimit(`export:${user.id}`,12,900);
        const stream=await exportMonitor(user.id,id,range,reportTimezone(query.get('tz')));
        return new Response(stream,{headers:{...noCache,
          'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition':`attachment; filename="uptime-${id.slice(0,8)}-${range.from.toISOString().slice(0,10)}.xlsx"`,
        }});
      }
      if (detail==='checks' || detail==='incidents') {
        await ownMonitor(user.id,id);
        const rows=detail==='checks' ? await queryChecks(id,range,26,cursor(query,false)) : await queryIncidents(id,range,26,cursor(query,true));
        return json({rows:rows.slice(0,25),more:rows.length>25});
      }
    }
    throw new InputError('Not found.',undefined,404);
  } catch (error) {
    if (error instanceof InputError) return json({error:error.message,field:error.field},error.status);
    log('api_error',{code:errorCode(error)});
    return json({error:'The request could not be completed. Try again.'},500);
  }
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
