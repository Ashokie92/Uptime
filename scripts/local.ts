import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { SMTPServer } from 'smtp-server';
import { database } from '../src/db';
import { inboxRequestId, inboxRequestParam, renderLocalInbox } from '../src/local-inbox';
import { migrate } from '../src/migrate';

const host='127.0.0.1';
const origin='http://localhost:3000';
const inboxOrigin='http://localhost:8025';
const data=resolve('.uptime-local');
const databaseDir=join(data,'postgres');
const pgPort=55432;
const stop=new AbortController();
const children:ChildProcess[]=[];
const messages:string[]=[];

const smtp=new SMTPServer({
  disabledCommands:['AUTH','STARTTLS'],
  size:64*1024,
  onData(stream,_session,done) {
    const chunks:Buffer[]=[];
    stream.on('data',(chunk:Buffer) => { if (!stream.sizeExceeded) chunks.push(chunk); });
    stream.once('end',() => {
      if (stream.sizeExceeded) {
        done(Object.assign(new Error('Message exceeds 64 KiB'),{responseCode:552}));
        return;
      }
      messages.unshift(Buffer.concat(chunks).toString('utf8'));
      if (messages.length>50) messages.pop();
      done();
    });
  },
});

const inbox=createServer((req,res) => {
  if (!['localhost:8025','127.0.0.1:8025'].includes(req.headers.host ?? '') || req.method!=='GET' || !req.url?.startsWith('/')) {
    res.writeHead(404).end(); return;
  }
  const url=new URL(inboxOrigin+req.url);
  const request=url.searchParams.get(inboxRequestParam);
  if (url.pathname!=='/' || (request!==null && !inboxRequestId.test(request))) {
    res.writeHead(404).end(); return;
  }
  res.writeHead(200,{
    'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  }).end(renderLocalInbox(messages,origin,request ?? undefined));
});

function launch(label:string,args:string[]) {
  const child=spawn(process.execPath,args,{stdio:'inherit',windowsHide:true});
  children.push(child);
  child.once('error',(error) => stop.abort(error));
  child.once('exit',(code,signal) => stop.abort(new Error(`${label} stopped (${code ?? signal}).`)));
  return child;
}

async function localSecret(name: string) {
  const path=join(data,name);
  try { return (await readFile(path,'utf8')).trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
    const value=randomBytes(32).toString('base64url');
    await writeFile(path,value,{flag:'wx',mode:0o600});
    return value;
  }
}

async function main() {
  let pg:EmbeddedPostgres|undefined;
  let connected=false;
  let smtpReady=false;
  for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,() => stop.abort());
  try {
    const inboxReady=once(inbox,'listening');
    inbox.listen(8025,host);
    await inboxReady;
    await new Promise<void>((resolve,reject) => {
      smtp.once('error',reject);
      smtp.listen(1025,host,() => { smtp.off('error',reject); resolve(); });
    });
    smtpReady=true;
    smtp.on('error',(error) => stop.abort(error));
    await mkdir(data,{recursive:true});
    const secret=await localSecret('postgres-password');
    const codeSecret=await localSecret('account-code-secret');
    Object.assign(process.env,{
      NODE_ENV:'production', NEXT_TELEMETRY_DISABLED:'1', APP_ORIGIN:origin,
      DATABASE_URL:`postgresql://uptime:${secret}@${host}:${pgPort}/postgres`,
      ACCOUNT_CODE_SECRET:codeSecret,
      UPTIME_LOCAL_REGISTRATION:'true',
      LOCAL_INBOX_ORIGIN:inboxOrigin,
      SMTP_HOST:host, SMTP_PORT:'1025', SMTP_FROM:'Uptime Desk <monitor@uptime.test>',
      SMTP_USER:'', SMTP_PASSWORD:'', SMTP_REQUIRE_TLS:'false', SMTP_SECURE:'false', TRUST_PROXY:'false',
    });
    pg=new EmbeddedPostgres({
      databaseDir,port:pgPort,user:'uptime',password:secret,authMethod:'scram-sha-256',persistent:true,
      autoRehydrateSymlinks:true,postgresFlags:['-h',host],onLog:() => {},onError:(error) => console.error(String(error)),
    });
    if (!await access(join(databaseDir,'PG_VERSION')).then(() => true,() => false)) await pg.initialise();
    await pg.start();
    connected=true;
    await migrate();
    stop.signal.throwIfAborted();
    if (!await access('.next/BUILD_ID').then(() => true,() => false)) {
      const builder=spawn(process.execPath,['node_modules/next/dist/bin/next','build'],{stdio:'inherit',windowsHide:true});
      children.push(builder);
      const [code]=await once(builder,'exit');
      if (code!==0) throw new Error('Next.js build failed.');
    }
    stop.signal.throwIfAborted();
    launch('Worker',['--import','tsx','scripts/worker.ts']);
    launch('Web server',['node_modules/next/dist/bin/next','start','--hostname',host,'--port','3000']);
    console.log(`Uptime Desk ${origin} | Local email inbox ${inboxOrigin}`);
    if (!stop.signal.aborted) await once(stop.signal,'abort');
    if (stop.signal.reason instanceof Error && stop.signal.reason.name!=='AbortError') throw stop.signal.reason;
  } finally {
    await Promise.allSettled(children.map(async (child) => {
      if (!child.pid || child.exitCode!==null || child.signalCode!==null) return;
      const ended=once(child,'exit',{signal:AbortSignal.timeout(20_000)});
      child.kill();
      await ended;
    }));
    inbox.closeAllConnections();
    inbox.close();
    if (smtpReady) await new Promise<void>((resolve) => smtp.close(() => resolve()));
    if (connected) {
      await database().end();
      await pg?.stop();
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
});
