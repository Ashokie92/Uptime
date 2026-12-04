import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import EmbeddedPostgres from 'embedded-postgres';
import ExcelJS from 'exceljs';
import { SMTPServer } from 'smtp-server';
import { checkWebsite } from '../src/check';
import { database } from '../src/db';
import { localRegistrationCode } from '../src/account-code';
import { redeemCode, requestCode } from '../src/auth';
import { renderLocalInbox } from '../src/local-inbox';
import { queueDailyReports } from '../src/daily-report';
import { migrate } from '../src/migrate';
import { claimChecks, recordCheck } from '../src/monitor';
import type { Detail, MonitorSummary } from '../app/dashboard/types';

async function portOf(server: Server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return (server.address() as AddressInfo).port;
}

async function freePort() {
  const server=createServer();
  const port=await portOf(server);
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function eventually<T>(work:()=>Promise<T|null|undefined|false>, ms=12_000):Promise<T> {
  const until=Date.now()+ms;
  do {
    const result=await work();
    if (result!==null && result!==undefined && result!==false) return result;
    await delay(130);
  } while (Date.now()<until);
  throw new Error('Timed out waiting for expected result');
}

test('runs the web app, worker, PostgreSQL and SMTP through the monitoring workflow', {timeout:210_000}, async (t) => {
  const root=await mkdtemp(join(tmpdir(),'uptime-desk-'));
  const processes:ChildProcess[]=[];
  let dbStarted=false;
  let poolOpened=false;
  const pgPort=await freePort();
  const webPort=await freePort();
  let status=200;
  const hits=new Map<string,number>();
  const target=createServer((req,res) => {
    const path=req.url ?? '';
    hits.set(path,(hits.get(path)??0)+1);
    if (path==='/redirect') { res.writeHead(302,{Location:'/live'}).end(); return; }
    if (path==='/loop') { res.writeHead(302,{Location:'/loop'}).end(); return; }
    if (path==='/blocked') { res.writeHead(302,{Location:'http://127.0.0.1/'}).end(); return; }
    if (path==='/slow') return;
    res.writeHead(path==='/live'?status:200).end('test');
  });
  const messages:string[]=[];
  let smtpFailures=0;
  const smtp=new SMTPServer({
    disabledCommands:['AUTH','STARTTLS'],
    onData(stream,_session,done) {
      const chunks:Buffer[]=[];
      stream.on('data',(chunk:Buffer) => {chunks.push(chunk);});
      stream.on('end',() => {
        if (smtpFailures>0) { smtpFailures--; done(Object.assign(new Error('Temporary failure'),{responseCode:451})); return; }
        messages.push(Buffer.concat(chunks).toString('utf8')); done();
      });
    },
  });

  const pg=new EmbeddedPostgres({
    databaseDir:join(root,'postgres'),user:'uptime',password:'test-only',port:pgPort,persistent:true,autoRehydrateSymlinks:true,
    onLog:() => {},onError:(error) => t.diagnostic(String(error)),
  });

  const origin=`http://127.0.0.1:${webPort}`;
  const diagnostics:string[]=[];
  function launch(args:string[]) {
    const child=spawn(process.execPath,args,{env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    processes.push(child);
    for (const stream of [child.stdout,child.stderr]) stream?.on('data',(chunk:Buffer) => {
      diagnostics.push(chunk.toString()); if (diagnostics.length>45) diagnostics.shift();
    });
    child.on('error',(error) => {diagnostics.push(String(error));});
    return child;
  }
  async function stop(child:ChildProcess) {
    if (child.exitCode!==null || child.signalCode!==null || !child.pid) return;
    child.kill();
    const keepAlive=new AbortController();
    try { await Promise.race([once(child,'exit',{signal:keepAlive.signal}),delay(8_000,null,{signal:keepAlive.signal})]); }
    finally { keepAlive.abort(); }
    if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');
  }

  const request=(path:string,method='GET',data?:object,cookie?:string) => fetch(`${origin}${path}`,{
    method,redirect:'manual',signal:AbortSignal.timeout(30_000),
    headers:{...(method==='GET'?{}:{Origin:origin}),...(data?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},
    body:data?JSON.stringify(data):undefined,
  });

  try {
    const targetPort=await portOf(target);
    const targetOrigin=`http://127.0.0.1:${targetPort}`;
    const live=`${targetOrigin}/live`;
    const other=`${targetOrigin}/second`;
    smtp.listen(0,'127.0.0.1');
    await once(smtp.server,'listening');
    const smtpPort=(smtp.server.address() as AddressInfo).port;
    Object.assign(process.env,{
      NODE_ENV:'test',TEST_TARGET_ORIGIN:targetOrigin, APP_ORIGIN:origin,
      DATABASE_URL:`postgresql://uptime:test-only@127.0.0.1:${pgPort}/postgres`,
      SMTP_HOST:'127.0.0.1',SMTP_PORT:String(smtpPort),SMTP_FROM:'Uptime Desk <test@uptime.test>',
      SMTP_REQUIRE_TLS:'false',SMTP_SECURE:'false',SMTP_USER:'',TRUST_PROXY:'false',NEXT_TELEMETRY_DISABLED:'1',
      DAILY_REPORT_TIME_ZONE:'Asia/Kolkata',DAILY_REPORT_HOUR:'9',
      ACCOUNT_CODE_SECRET:'temporary-integration-test-code-secret-v1',
      UPTIME_LOCAL_REGISTRATION:'false',
      LOCAL_INBOX_ORIGIN:'http://localhost:8025',
    });
    await pg.initialise();
    await pg.start(); dbStarted=true;
    poolOpened=true;
    await Promise.all([migrate(),migrate()]);
    const db=database();
    assert.deepEqual((await db.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map((row) => row.version),
      ['001_initial.sql','002_archive_replaced_urls.sql','003_email_recipients_and_daily_reports.sql','004_account_email_codes.sql','005_local_demo_registration.sql']);
    t.diagnostic(`PostgreSQL ${(await db.query('SHOW server_version')).rows[0].server_version}`);

    assert.equal((await checkWebsite(`${targetOrigin}/redirect`,2)).http_status,200);
    assert.equal((await checkWebsite(`${targetOrigin}/loop`,2)).reason,'redirect');
    assert.equal((await checkWebsite(`${targetOrigin}/blocked`,2)).reason,'blocked');
    assert.equal((await checkWebsite(`${targetOrigin}/slow`,1)).reason,'timeout');
    const tlsTarget=createSecureServer({
      key:await readFile('tests/fixtures/test-key.pem'),cert:await readFile('tests/fixtures/test-cert.pem'),
    },(_req,res) => res.end('untrusted'));
    tlsTarget.listen(0,'127.0.0.1');
    await once(tlsTarget,'listening');
    const tlsOrigin=`https://127.0.0.1:${(tlsTarget.address() as AddressInfo).port}`;
    process.env.TEST_TARGET_ORIGIN=tlsOrigin;
    try { assert.equal((await checkWebsite(tlsOrigin,2)).reason,'tls'); }
    finally {
      tlsTarget.closeAllConnections();
      await new Promise<void>((resolve) => tlsTarget.close(() => resolve()));
      process.env.TEST_TARGET_ORIGIN=targetOrigin;
    }

    const startWorker=() => launch(['--import','tsx','scripts/worker.ts']);
    let worker=startWorker();
    launch(['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(webPort)]);
    await eventually(async () => (await request('/api/health').catch(() => null))?.ok,25_000);
    const home=await request('/');
    assert.equal(home.status,200);
    const html=await home.text();
    assert.match(html,/Email address/);
    assert.match(html,/Send sign-in code/);
    assert.doesNotMatch(html,/Domain name or website URL/);
    assert.match(html,/Register/);
    assert.equal((await request('/dashboard')).status,307);
    assert.equal((await request('/api/monitors')).status,401);
    assert.equal((await fetch(`${origin}/api/start`,{method:'POST',headers:{Origin:'https://wrong.example'}})).status,403);
    assert.equal((await request('/api/start','POST',{email:'owner@example.com',url:'http://127.0.0.1/'})).status,400);

    const codeIn=(mail:string) => mail.replace(/=\r?\n/g,'').match(/Your 6-digit code is (\d{6})\./)?.[1];
    const receiveCode=(email:string,after=0) => eventually(async () => messages.slice(after)
      .filter((mail) => mail.includes(`To: ${email}`)).map(codeIn).find(Boolean));
    const verifyCode=(email:string,challengeId:string,code:string) => request('/api/verify-code','POST',{email,challengeId,code});
    const tokenIn=(mail:string) => mail.match(/\/verify#([A-Za-z0-9_-]{43})/)?.[1];

    const registrationPage=await request('/register');
    assert.equal(registrationPage.status,200);
    const registerHtml=await registrationPage.text();
    assert.match(registerHtml,/Create an account/);
    assert.doesNotMatch(registerHtml,/Domain name or website URL/);
    const signInPage=await request('/sign-in');
    assert.equal(signInPage.status,200);
    const signInHtml=await signInPage.text();
    assert.match(signInHtml,/Send sign-in code/);
    assert.doesNotMatch(signInHtml,/Domain name or website URL/);
    const newEmail='registered@example.com';
    const register=await request('/api/register','POST',{email:newEmail});
    assert.equal(register.status,200,await register.clone().text());
    const registrationData=await register.json();
    const registration=registrationData.challengeId;
    assert.equal(new URL(registrationData.inboxUrl).searchParams.get('request'),registration);
    assert.equal((await db.query('SELECT 1 FROM users WHERE email=$1',[newEmail])).rowCount,0);
    const registrationCode=await receiveCode(newEmail);
    const registered=await verifyCode(newEmail,registration,registrationCode);
    assert.equal(registered.status,200,await registered.clone().text());
    assert.match(registered.headers.get('set-cookie')!,/HttpOnly/);
    assert.equal((await verifyCode(newEmail,registration,registrationCode)).status,400);
    const unknownEmail='nonexistent-account@example.com';
    const unknown=await request('/api/sign-in','POST',{email:unknownEmail});
    assert.equal(unknown.status,200);
    const unknownData=await unknown.json();
    assert.deepEqual(Object.keys(unknownData),['challengeId','inboxUrl']);
    assert.equal(new URL(unknownData.inboxUrl).searchParams.get('request'),unknownData.challengeId);
    assert.equal((await db.query('SELECT 1 FROM account_challenges WHERE email=$1',[unknownEmail])).rowCount,0);

    const lastMail=messages.length;
    const signIn=await request('/api/sign-in','POST',{email:newEmail});
    assert.equal(signIn.status,200);
    const signInData=await signIn.json();
    const signedInChallenge=signInData.challengeId;
    assert.equal(new URL(signInData.inboxUrl).searchParams.get('request'),signedInChallenge);
    const loginCode=await receiveCode(newEmail,lastMail);
    const scoped=renderLocalInbox(messages,origin,signedInChallenge);
    assert.ok(scoped.includes('Your sign-in code') && scoped.includes(loginCode));
    assert.ok(!scoped.includes('Your registration code'));
    const unrelated=`To: different@example.test\r\nSubject: Your sign-in code\r\nX-Uptime-Account-Challenge: ${unknownData.challengeId}\r\n\r\nUnrelated code`;
    assert.ok(!renderLocalInbox([unrelated,...messages],origin,signedInChallenge).includes('different@example.test'));
    assert.match(renderLocalInbox(messages,origin,unknownData.challengeId),/This verification email has not arrived yet/);
    const wrong=loginCode==='000000'?'111111':'000000';
    for (let attempt=0;attempt<5;attempt++) assert.equal((await verifyCode(newEmail,signedInChallenge,wrong)).status,400);
    assert.equal((await verifyCode(newEmail,signedInChallenge,loginCode)).status,400);

    let mailCount=messages.length;
    const resent=await request('/api/resend-code','POST',{email:newEmail,challengeId:signedInChallenge});
    assert.equal(resent.status,200);
    const replacement=await resent.json();
    const replacementChallenge=replacement.challengeId;
    assert.equal(new URL(replacement.inboxUrl).searchParams.get('request'),replacementChallenge);
    const expiredCode=await receiveCode(newEmail,mailCount);
    assert.notEqual(replacementChallenge,signedInChallenge);
    await db.query("UPDATE account_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",[replacementChallenge]);
    assert.equal((await verifyCode(newEmail,replacementChallenge,expiredCode)).status,400);
    mailCount=messages.length;
    const renewed=await request('/api/resend-code','POST',{email:newEmail,challengeId:replacementChallenge});
    assert.equal(renewed.status,200);
    const renewedChallenge=(await renewed.json()).challengeId;
    const renewedCode=await receiveCode(newEmail,mailCount);
    const loggedIn=await verifyCode(newEmail,renewedChallenge,renewedCode);
    assert.equal(loggedIn.status,200);
    const returningCookie=loggedIn.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await request('/dashboard','GET',undefined,returningCookie)).status,200);
    assert.equal((await request('/sign-in','GET',undefined,returningCookie)).headers.get('location'),'/dashboard');

    process.env.UPTIME_LOCAL_REGISTRATION='true';
    try {
      const demoEmail='local-demo@example.com';
      const demo=await requestCode(demoEmail,'register');
      const concurrent=await requestCode(demoEmail,'register');
      assert.equal(demo.demoCode,'000000');
      assert.equal((await db.query('SELECT 1 FROM access_mail WHERE challenge_id=$1',[demo.challengeId])).rowCount,0);
      assert.ok(await redeemCode(demoEmail,demo.challengeId,'000000'));
      await assert.rejects(redeemCode(demoEmail,concurrent.challengeId,'000000'),/invalid/);
      await assert.rejects(requestCode(newEmail,'register'),/already has an account/);
      const returning=await requestCode(demoEmail,'signin');
      assert.equal(returning.demoCode,undefined);
      await assert.rejects(redeemCode(demoEmail,returning.challengeId,'000000'),/invalid/);
      process.env.APP_ORIGIN='https://uptime.example.com';
      assert.equal(localRegistrationCode(),null);
    } finally {
      process.env.APP_ORIGIN=origin;
      process.env.UPTIME_LOCAL_REGISTRATION='false';
    }

    const submitted=performance.now();
    const create=await request('/api/start','POST',{email:'owner@example.com',url:live});
    assert.equal(create.status,201,await create.clone().text());
    const firstMonitor=await create.json();
    assert.equal(firstMonitor.check.ok,true);
    assert.ok(performance.now()-submitted<90_000);
    assert.equal((await request('/api/monitors')).status,401);
    const ownerCode=await receiveCode('owner@example.com');
    const verification=await verifyCode('owner@example.com',firstMonitor.challengeId,ownerCode);
    assert.equal(verification.status,200,await verification.clone().text());
    const cookie=verification.headers.get('set-cookie')!.split(';')[0];
    assert.match(verification.headers.get('set-cookie')!,/HttpOnly/);
    assert.equal((await verifyCode('owner@example.com',firstMonitor.challengeId,ownerCode)).status,400);
    assert.equal((await request('/dashboard','GET',undefined,cookie)).status,200);
    const list=async ():Promise<MonitorSummary[]> => {
      const response=await request('/api/monitors','GET',undefined,cookie);
      assert.equal(response.status,200,await response.clone().text()); return response.json();
    };
    const id=(await list())[0].id;
    const detail=async ():Promise<Detail> => {
      const response=await request(`/api/monitors/${id}`,'GET',undefined,cookie);
      assert.equal(response.status,200,await response.clone().text()); return response.json();
    };
    assert.equal((await detail()).monitor.state,'Up');
    const added=await request('/api/monitors','POST',{url:other},cookie);
    assert.equal(added.status,201,await added.clone().text());
    const otherId=(await added.json()).id;
    assert.equal((await request('/api/monitors','POST',{url:other},cookie)).status,409);

    // Advance only the test's due time so the real worker can process consecutive checks without minute-long sleeps.
    async function nextCheck(monitorId=id) {
      const old=(await db.query('SELECT count(*)::int AS n FROM checks WHERE monitor_id=$1',[monitorId])).rows[0].n;
      await db.query('UPDATE monitors SET next_at=now() WHERE id=$1',[monitorId]);
      await eventually(async () => (await db.query('SELECT count(*)::int AS n FROM checks WHERE monitor_id=$1',[monitorId])).rows[0].n>old);
    }
    const outageMail=() => messages.filter((mail) => /Subject: Website down/.test(mail));
    const recoveryMail=() => messages.filter((mail) => /Subject: Website recovered/.test(mail));
    const incidentCount=async () => (await db.query('SELECT count(*)::int AS n FROM incidents WHERE monitor_id=$1',[id])).rows[0].n;

    status=503;
    await nextCheck();
    assert.equal(await incidentCount(),0);
    assert.equal(outageMail().length,0);
    smtpFailures=1;
    await nextCheck();
    await eventually(async () => (await db.query("SELECT attempts FROM notifications WHERE monitor_id=$1 AND event='down'",[id])).rows[0]?.attempts===1);
    assert.equal(outageMail().length,0);
    await db.query("UPDATE notifications SET next_at=now() WHERE monitor_id=$1 AND event='down'",[id]);
    await eventually(async () => outageMail().length===1);
    assert.equal((await detail()).monitor.state,'Down');
    assert.equal((await list()).find((row) => row.id===otherId)?.state,'Up');

    await stop(worker);
    await db.query("UPDATE worker_heartbeats SET seen_at=now()-interval '30 seconds'");
    await db.query("UPDATE monitor_periods SET starts_at=now()-interval '3 minutes' WHERE monitor_id=$1",[id]);
    await db.query("UPDATE monitors SET last_at=now()-interval '131 seconds' WHERE id=$1",[id]);
    assert.equal((await request('/api/health')).status,503);
    const ready=await request('/api/ready');
    assert.equal(ready.status,200);
    assert.deepEqual(await ready.json(),{database:true});
    assert.equal((await detail()).monitor.state,'Unknown');
    assert.equal((await detail()).monitor.open,true);

    // Two concurrent claimers cannot receive the same due check. An expired lease is reclaimable and fenced.
    await db.query('UPDATE monitors SET next_at=now() WHERE id=$1',[otherId]);
    const claims=(await Promise.all([claimChecks(1),claimChecks(1)])).flat().filter((entry) => entry.id===otherId);
    assert.equal(claims.length,1);
    await db.query("UPDATE monitors SET lease_until=now()-interval '1 second' WHERE id=$1",[otherId]);
    const reclaim=(await claimChecks(5)).find((entry) => entry.id===otherId)!;
    assert.notEqual(reclaim.lease_id,claims[0].lease_id);
    const successful={ok:true,http_status:200,response_ms:2,reason:null};
    assert.equal(await recordCheck(otherId,claims[0].lease_id!,successful),false);
    assert.equal(await recordCheck(otherId,reclaim.lease_id!,successful),true);

    worker=startWorker();
    await eventually(async () => (await request('/api/health')).ok);
    status=200;
    await nextCheck();
    assert.equal((await detail()).monitor.open,true);
    await nextCheck();
    await eventually(async () => recoveryMail().length===1);
    const final=await detail();
    assert.equal(final.monitor.state,'Up');
    assert.equal(final.incidents.length,1);
    assert.equal(final.incidents[0].end_reason,'recovered');
    assert.ok(final.chart.some((point) => point.max_ms!==null && point.down>0));
    assert.equal(final.checks.length,(await db.query('SELECT count(*)::int AS n FROM checks WHERE monitor_id=$1',[id])).rows[0].n);
    assert.equal(final.checks.filter((row) => !row.ok).length,2);
    assert.equal(outageMail().length,1);
    assert.match(recoveryMail()[0],/Duration:/);
    assert.ok((hits.get('/live')??0)>=5);

    const query=new URLSearchParams({...final.range,tz:'Asia/Kolkata'});
    const file=await request(`/api/monitors/${id}/excel?${query}`,'GET',undefined,cookie);
    assert.equal(file.status,200,await file.clone().text().then((text) => text.slice(0,120)));
    assert.match(file.headers.get('content-type')!,/spreadsheetml/);
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(await file.arrayBuffer());
    assert.deepEqual(book.worksheets.map((sheet) => sheet.name),['Summary','Checks','Incidents']);
    assert.equal(book.getWorksheet('Summary')?.getCell('B2').value,live);
    assert.match(String(book.getWorksheet('Summary')?.getCell('B5').value),/^Asia\/(Kolkata|Calcutta)$/);
    assert.ok(book.getWorksheet('Checks')?.getCell('A2').value instanceof Date);
    assert.equal(typeof book.getWorksheet('Checks')?.getCell('D2').value,'number');
    assert.equal(book.getWorksheet('Checks')?.rowCount,final.checks.length+1);
    assert.equal(book.getWorksheet('Checks')?.views[0].state,'frozen');
    assert.equal(book.getWorksheet('Incidents')?.rowCount,2);
    assert.equal(+((book.getWorksheet('Checks')?.getCell('A2').value) as Date)-+new Date(final.checks[0].checked_at),19_800_000);

    const otherSignup=await request('/api/start','POST',{email:'another@example.com',url:other});
    assert.equal(otherSignup.status,201);
    const another=(await otherSignup.json()).challengeId;
    const anotherCode=await receiveCode('another@example.com');
    const anotherCookie=(await verifyCode('another@example.com',another,anotherCode)).headers.get('set-cookie')!.split(';')[0];
    assert.equal((await request(`/api/monitors/${id}`,'GET',undefined,anotherCookie)).status,404);
    assert.equal((await request(`/api/monitors/${id}/excel`,'GET',undefined,anotherCookie)).status,404);
    assert.equal((await request(`/api/monitors/${id}`,'DELETE',undefined,anotherCookie)).status,404);
    assert.equal((await request(`/api/monitors/${id}`,'PATCH',{url:`${targetOrigin}/edited`},anotherCookie)).status,404);

    assert.equal((await request('/dashboard/email','GET',undefined,cookie)).status,200);
    const createdProject=await request('/api/email/projects','POST',{name:'Public sites'},cookie);
    assert.equal(createdProject.status,201,await createdProject.clone().text());
    const project=(await createdProject.json()).id;
    assert.equal((await request(`/api/email/domains/${id}`,'PATCH',{projectId:project},anotherCookie)).status,404);
    assert.equal((await request(`/api/email/domains/${id}`,'PATCH',{projectId:project},cookie)).status,200);

    const addRecipient=async (scope:string,target:string,email:string) => {
      const result=await request('/api/email/recipients','POST',{scope,id:target,email},cookie);
      assert.equal(result.status,201,await result.clone().text()); return result.json();
    };
    const projectEmail='project-reports@example.com', domainEmail='domain-reports@example.com';
    const projectRecipient=await addRecipient('project',project,projectEmail);
    const domainRecipient=await addRecipient('domain',otherId,domainEmail);
    assert.equal(projectRecipient.verified,false);
    assert.equal(domainRecipient.verified,false);
    assert.equal((await addRecipient('project',project,'owner@example.com')).verified,true);
    assert.equal((await request(`/api/email/recipients/${projectRecipient.id}`,'DELETE',undefined,anotherCookie)).status,404);

    const mailTo=(email:string,subject:string) => messages.filter((mail) => mail.includes(`To: ${email}`) && mail.includes(`Subject: ${subject}`));
    const ownerId=(await db.query("SELECT id FROM users WHERE email='owner@example.com'")).rows[0].id;
    const queuedFor=async (day:string) => (await db.query<{recipient:string}>(`SELECT recipient FROM notifications
      WHERE user_id=$1 AND event='daily' AND report_date=$2 ORDER BY recipient`,[ownerId,day])).rows.map(({recipient})=>recipient);
    await queueDailyReports(new Date('2030-01-15T03:29:00Z'));
    assert.deepEqual(await queuedFor('2030-01-15'),[]);
    await queueDailyReports(new Date('2030-01-15T03:30:00Z'));
    assert.deepEqual(await queuedFor('2030-01-15'),['owner@example.com']);

    for (const email of [projectEmail,domainEmail]) {
      const invite=await eventually(async () => mailTo(email,'Confirm website notification subscription')[0]);
      const token=tokenIn(invite.replace(/=\r?\n/g,''));
      assert.ok(token);
      const confirmation=await request('/api/verify','POST',{token});
      assert.equal(confirmation.status,200,await confirmation.clone().text());
      assert.equal(confirmation.headers.get('set-cookie'),null);
    }
    await Promise.all([queueDailyReports(new Date('2030-01-15T03:40:00Z')),queueDailyReports(new Date('2030-01-15T03:40:00Z'))]);
    assert.deepEqual(await queuedFor('2030-01-15'),[domainEmail,'owner@example.com',projectEmail]);
    const daily=async (email:string) => eventually(async () => mailTo(email,'Daily website status')
      .map((mail)=>mail.replace(/=\r?\n/g,'')).find((mail)=>mail.includes('Website status for 2030-01-15')));
    const projectDigest=await daily(projectEmail);
    assert.ok(projectDigest.includes('Public sites') && projectDigest.includes(live) && !projectDigest.includes(other));
    const domainDigest=await daily(domainEmail);
    assert.ok(domainDigest.includes(other) && !domainDigest.includes(live));

    status=503;
    await nextCheck(); await nextCheck();
    await eventually(async () => mailTo(projectEmail,'Website down').length===1);
    assert.equal(mailTo(domainEmail,'Website down').length,0);
    status=200;
    await nextCheck(); await nextCheck();
    await eventually(async () => mailTo(projectEmail,'Website recovered').length===1);
    assert.equal((await request(`/api/email/recipients/${projectRecipient.id}`,'DELETE',undefined,cookie)).status,200);
    await queueDailyReports(new Date('2030-01-16T03:30:00Z'));
    assert.deepEqual(await queuedFor('2030-01-16'),[domainEmail,'owner@example.com']);

    assert.equal((await request(`/api/monitors/${otherId}`,'PATCH',{paused:true,interval:120,timeout:5},cookie)).status,200);
    assert.equal((await list()).find((row) => row.id===otherId)?.state,'Paused');
    assert.equal((await request(`/api/monitors/${otherId}`,'PATCH',{paused:false},cookie)).status,200);

    const otherPath=`/api/monitors/${otherId}`;
    const unchanged=await request(otherPath,'PATCH',{url:`${other}#fragment`},cookie);
    assert.equal(unchanged.status,200);
    assert.deepEqual(await unchanged.json(),{id:otherId,replaced:false});
    assert.equal((await request(otherPath,'PATCH',{url:live},cookie)).status,409);
    const edited=`${targetOrigin}/edited`;
    const changed=await request(otherPath,'PATCH',{url:edited},cookie);
    assert.equal(changed.status,200,await changed.clone().text());
    const {id:editedId,replaced}=await changed.json();
    assert.equal(replaced,true);
    assert.notEqual(editedId,otherId);
    const active=await list();
    assert.ok(!active.some((row) => row.id===otherId));
    assert.equal(active.find((row) => row.id===editedId)?.interval,120);
    assert.equal(active.find((row) => row.id===editedId)?.timeout,5);
    const archives=await request('/api/monitors?archived=true','GET',undefined,cookie);
    assert.equal(archives.status,200);
    assert.deepEqual((await archives.json()).map((row:MonitorSummary) => row.id),[otherId]);
    const oldDetail:Detail=await (await request(otherPath,'GET',undefined,cookie)).json();
    const newDetail:Detail=await (await request(`/api/monitors/${editedId}`,'GET',undefined,cookie)).json();
    assert.equal(oldDetail.monitor.url,other);
    assert.ok(oldDetail.monitor.archivedAt);
    assert.ok(oldDetail.checks.length>0);
    assert.equal(newDetail.monitor.url,edited);
    assert.equal(newDetail.checks.length,1);
    assert.equal((await db.query('SELECT monitor_id FROM notification_recipients WHERE id=$1',[domainRecipient.id])).rows[0].monitor_id,editedId);
    assert.equal((await request(otherPath,'PATCH',{paused:false},cookie)).status,404);
    assert.equal((await request(`/api/monitors/${editedId}`,'DELETE',undefined,cookie)).status,200);
    assert.equal((await request(`/api/monitors/${otherId}`,'DELETE',undefined,cookie)).status,200);
    assert.equal((await db.query('SELECT 1 FROM checks WHERE monitor_id=$1',[otherId])).rowCount,0);

    const batchStarted=performance.now();
    await db.query(`WITH batch_users AS (
      INSERT INTO users(email,verified_at) SELECT 'test-capacity-'||n||'@example.com',now() FROM generate_series(1,25) n RETURNING id,email
    ), batch_monitors AS (
      INSERT INTO monitors(user_id,url,alert_email,alert_verified)
      SELECT u.id,$1||'/capacity/'||n,u.email,true FROM batch_users u CROSS JOIN generate_series(1,20) n
      RETURNING id,created_at,interval_s,timeout_s
    ) INSERT INTO monitor_periods(monitor_id,starts_at,paused,interval_s,timeout_s)
      SELECT id,created_at,false,interval_s,timeout_s FROM batch_monitors`,[targetOrigin]);
    await eventually(async () => (await db.query(`SELECT count(*)::int AS n FROM monitors m
      JOIN checks c ON c.monitor_id=m.id WHERE m.url LIKE $1 AND c.ok`,[`${targetOrigin}/capacity/%`])).rows[0].n===500,59_000);
    t.diagnostic(`500 due monitors processed in ${Math.round(performance.now()-batchStarted)} ms against the local target`);
    await stop(worker);
  } catch (error) {
    t.diagnostic(diagnostics.join(''));
    throw error;
  } finally {
    await Promise.allSettled(processes.slice().reverse().map(stop));
    target.closeAllConnections();
    await Promise.allSettled([
      new Promise<void>((done) => target.close(() => done())),
      new Promise<void>((done) => smtp.close(() => done())),
      poolOpened?database().end():Promise.resolve(),
    ]);
    if (dbStarted) await pg.stop();
    await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:200});
  }
});
