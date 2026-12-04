import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { accountCodeSecret } from '../src/account-code';
import { checkWebsite } from '../src/check';
import { appOrigin, assertSafeStartup, dailyReportSchedule, workerConcurrency } from '../src/config';
import { queueDailyReports } from '../src/daily-report';
import { database, errorCode, log } from '../src/db';
import { claimAccessMail, claimAlerts, deliverAccess, deliverAlert } from '../src/mail';
import { claimChecks, recordCheck } from '../src/monitor';
import { prune, workerMetrics } from '../src/operations';

const id = randomUUID();
const controller = new AbortController();
const { signal } = controller;
for (const event of ['SIGTERM','SIGINT'] as const) process.once(event, () => controller.abort());

async function repeating(name: string, interval: number, work: () => Promise<void>) {
  while (!signal.aborted) {
    try { await work(); } catch (error) { log('worker_task_error',{task:name,code:errorCode(error)}); }
    await delay(interval,undefined,{ signal }).catch(() => {});
  }
}

async function jobs<T>(name: string, limit: number, claim: (capacity: number) => Promise<T[]>, run: (job: T) => Promise<unknown>) {
  const active = new Set<Promise<void>>();
  await repeating(name,500,async () => {
    if (active.size>=limit) return;
    const claimed = await claim(limit-active.size);
    for (const job of claimed) {
      const done: Promise<void> = run(job).then(() => {}).catch((error) => {
        log('worker_job_error',{task:name,code:errorCode(error)});
      }).finally(() => { active.delete(done); });
      active.add(done);
    }
  });
  await Promise.allSettled(active);
}

async function main() {
  assertSafeStartup();
  appOrigin();
  accountCodeSecret();
  const concurrency = workerConcurrency();
  dailyReportSchedule();
  if (!process.env.SMTP_HOST || !process.env.SMTP_FROM) throw new Error('SMTP_HOST and SMTP_FROM are required');
  await database().query('SELECT 1 FROM schema_migrations LIMIT 1');
  log('worker_started',{id,concurrency});
  await Promise.all([
    jobs('checks',concurrency,claimChecks,async (job) => {
      const result = await checkWebsite(job.url,job.timeout_s);
      await recordCheck(job.id,job.lease_id!,result);
    }),
    jobs('access_mail',3,claimAccessMail,deliverAccess),
    jobs('alerts',5,claimAlerts,deliverAlert),
    repeating('daily_reports',60_000,async () => { await queueDailyReports(); }),
    repeating('heartbeat',5_000,async () => {
      await database().query(`INSERT INTO worker_heartbeats(id,seen_at) VALUES ($1,now())
        ON CONFLICT (id) DO UPDATE SET seen_at=EXCLUDED.seen_at`,[id]);
    }),
    repeating('maintenance',60_000,async () => { await prune(); log('worker_metrics',await workerMetrics()); }),
  ]);
  await database().query('DELETE FROM worker_heartbeats WHERE id=$1',[id]);
  log('worker_stopped',{id});
}

main().catch((error) => {
  log('worker_start_or_shutdown_error',{code:errorCode(error)});
  process.exitCode=1;
}).finally(async () => { if (process.env.DATABASE_URL) await database().end(); });
