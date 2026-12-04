import { database, transaction } from './db';

export async function readiness() {
  const result=await database().query('SELECT version FROM schema_migrations LIMIT 1');
  return {database:Boolean(result.rowCount)};
}

export async function health() {
  const { rows: [row] } = await database().query<{ worker: boolean }>(`SELECT EXISTS(SELECT 1 FROM worker_heartbeats
    WHERE seen_at>now()-interval '20 seconds') AS worker`);
  return { database: true, worker: row.worker };
}

export async function workerMetrics() {
  return (await database().query(`SELECT
    (SELECT count(*)::int FROM monitors WHERE NOT paused AND next_at<now()-make_interval(secs=>timeout_s+5)) AS overdue_checks,
    (SELECT count(*)::int FROM notifications WHERE failed_at IS NOT NULL) AS failed_deliveries,
    (SELECT count(*)::int FROM notifications WHERE sent_at IS NULL AND failed_at IS NULL AND cancelled_at IS NULL) AS queued_alerts`)).rows[0];
}

export async function prune() {
  await transaction(async (db) => {
    if (!(await db.query<{ locked: boolean }>('SELECT pg_try_advisory_xact_lock(6315903) AS locked')).rows[0].locked) return;
    await db.query("DELETE FROM checks WHERE id IN (SELECT id FROM checks WHERE checked_at<now()-interval '90 days' ORDER BY checked_at LIMIT 10000)");
    await db.query("DELETE FROM incidents WHERE ended_at<now()-interval '90 days'");
    await db.query("DELETE FROM monitor_periods WHERE ends_at<now()-interval '90 days'");
    await db.query("DELETE FROM monitors WHERE archived_at<now()-interval '90 days'");
    await db.query("DELETE FROM monitors WHERE pending_owner AND created_at<now()-interval '24 hours'");
    await db.query("DELETE FROM notifications WHERE event='daily' AND report_date<current_date-90");
    await db.query('DELETE FROM email_tokens WHERE expires_at<=now()');
    await db.query("DELETE FROM account_challenges WHERE expires_at<now()-interval '1 hour'");
    await db.query('DELETE FROM sessions WHERE expires_at<=now()');
    await db.query('DELETE FROM rate_limits WHERE reset_at<=now()');
    await db.query('DELETE FROM access_mail WHERE expires_at<=now()');
    await db.query("DELETE FROM worker_heartbeats WHERE seen_at<now()-interval '1 hour'");
  });
}
