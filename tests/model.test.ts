import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkWebsite, isPublicAddress, monitorTarget } from '../src/check';
import { assertSafeStartup } from '../src/config';
import { currentState, emailAddress, transition, type Check, type Monitor, type Failure } from '../src/model';
import { dateRange, rates } from '../src/report';

test('normalizes URLs and emails, preserving the monitored path and query', () => {
  assert.equal(monitorTarget('Example.COM./checkout?currency=USD#total').href,'https://example.com/checkout?currency=USD');
  assert.equal(monitorTarget('http://example.com:80').href,'http://example.com/');
  assert.equal(emailAddress('  Test+demo@EXAMPLE.COM '),'test+demo@example.com');
  for (const input of ['https://user@example.com','ftp://example.com','example.com:8443','not a url']) assert.throws(() => monitorTarget(input));
  assert.throws(() => emailAddress('example.com'));
});

test('blocks private and reserved addresses before connecting, including mixed DNS answers', async () => {
  for (const ip of ['0.0.0.0','127.0.0.1','10.0.0.1','172.16.0.1','192.168.0.1','169.254.169.254','100.64.0.1',
    '198.18.0.1','192.0.2.1','240.0.0.1','255.255.255.255','224.0.0.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1',
    'ff00::1','2001:db8::1','3fff::1']) assert.equal(isPublicAddress(ip),false,ip);
  for (const ip of ['8.8.8.8','2606:4700:4700::1111']) assert.equal(isPublicAddress(ip),true);
  for (const url of ['localhost','http://127.0.0.1','http://[::1]','http://192.168.0.1']) assert.throws(() => monitorTarget(url));
  const mixed=await checkWebsite('http://example.com',1,async () => [{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]);
  assert.equal(mixed.reason,'blocked');
  const failed=await checkWebsite('http://example.com',1,async () => { throw new Error('DNS failed'); });
  assert.equal(failed.reason,'dns');
});

test('disallows the test origin in production', () => {
  const before=process.env.NODE_ENV;
  Object.assign(process.env,{NODE_ENV:'production',TEST_TARGET_ORIGIN:'http://127.0.0.1:9000'});
  try { assert.throws(assertSafeStartup,/only supported in tests/); }
  finally {
    if (before===undefined) Reflect.deleteProperty(process.env,'NODE_ENV');
    else Object.assign(process.env,{NODE_ENV:before});
    delete process.env.TEST_TARGET_ORIGIN;
  }
});

const at=new Date('2026-12-03T08:00:00Z');
const baseline={state:'Pending',interval_s:60,timeout_s:10,streak:0,last_at:null,created_at:at,paused:false} as Monitor;
const check=(ok:boolean,reason:Failure|null=null):Check => ({ok,reason,http_status:ok?200:503,response_ms:10});

test('first result sets state, then two opposite results change it, and a gap resets the streak', () => {
  const fail=check(false,'http');
  const first=transition(baseline,fail,at);
  assert.equal(first.state,'Down');
  assert.equal(first.streak,-1);
  const down={...baseline,state:first.state,streak:-1,streak_at:at,streak_reason:'http' as const,last_at:at};
  assert.equal(transition(down,fail,new Date(+at+60_000)).streak,-2);
  assert.equal(transition(down,check(true),new Date(+at+60_000)).state,'Down');
  assert.equal(transition({...down,streak:1},check(true),new Date(+at+60_000)).state,'Up');
  assert.equal(transition(down,fail,new Date(+at+130_000)).streak,-1);
  assert.equal(currentState(down,+at+129_999),'Down');
  assert.equal(currentState(down,+at+130_000),'Unknown');
  assert.equal(currentState({...down,paused:true},+at+140_000),'Paused');
});

test('reports no uptime for zero completed checks and rejects invalid ranges', () => {
  assert.deepEqual(rates(0,0,5,0),{uptime:null,coverage:0});
  assert.deepEqual(rates(4,5,10,5),{uptime:0.8,coverage:0.5});
  assert.deepEqual(rates(0,0,0,0),{uptime:null,coverage:null});
  assert.equal(+dateRange(new URLSearchParams('range=7d'),at).from,+at-7*86400000);
  assert.throws(() => dateRange(new URLSearchParams('from=invalid&to=invalid'),at));
});
