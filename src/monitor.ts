import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { enqueueAccountCode } from './account-code';
import { checkWebsite, monitorTarget } from './check';
import { database, transaction } from './db';
import { type Check, type Monitor, InputError, failureLabels, transition } from './model';

type Incident = { id: string; started_at: Date; ended_at: Date | null; reason: string };

async function queueAlert(client: PoolClient, monitor: Monitor, incident: Incident, event: 'down' | 'recovered') {
  const failure = failureLabels[incident.reason] ?? incident.reason;
  const duration = incident.ended_at ? Math.round((+incident.ended_at - +incident.started_at) / 1_000) : null;
  const body = [monitor.url, `Incident started: ${incident.started_at.toISOString()}`, `Failure: ${failure}`];
  if (incident.ended_at) body.push(`Recovered: ${incident.ended_at.toISOString()}`, `Duration: ${duration} seconds`);
  await client.query(`INSERT INTO notifications (monitor_id,incident_id,event,recipient,subject,body)
    SELECT $1,$2,$3,email,$4,$5 FROM monitor_mail_targets WHERE monitor_id=$1
    ON CONFLICT (incident_id,event,recipient) DO NOTHING`,
  [monitor.id, incident.id, event, event === 'down' ? 'Website down | Uptime Desk' : 'Website recovered | Uptime Desk', body.join('\n')]);
}

export async function enqueueOpenIncident(client: PoolClient, monitor: Monitor) {
  const open = (await client.query<Incident>('SELECT * FROM incidents WHERE monitor_id=$1 AND ended_at IS NULL', [monitor.id])).rows[0];
  if (open) await queueAlert(client, monitor, open, 'down');
}

async function addPeriod(client: PoolClient, id: string, at: Date, paused: boolean, interval: number, timeout: number) {
  await client.query(`INSERT INTO monitor_periods(monitor_id,starts_at,paused,interval_s,timeout_s)
    VALUES ($1,$2,$3,$4,$5)`, [id,at,paused,interval,timeout]);
}

async function endActivePeriod(client: PoolClient, id: string, at: Date) {
  await client.query('UPDATE monitor_periods SET ends_at=$2 WHERE monitor_id=$1 AND ends_at IS NULL', [id,at]);
}

async function closePausedIncident(client: PoolClient, id: string, at: Date) {
  await client.query("UPDATE incidents SET ended_at=$2,end_reason='paused' WHERE monitor_id=$1 AND ended_at IS NULL", [id,at]);
}

export async function createMonitor(input: { email?: string; userId?: string; url: string }) {
  const url = monitorTarget(input.url).href;
  const lease = randomUUID();
  const monitor = await transaction(async (client) => {
    const { rows: [user] } = input.userId
      ? await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [input.userId])
      : await client.query('INSERT INTO users(email) VALUES ($1) ON CONFLICT(email) DO UPDATE SET email=EXCLUDED.email RETURNING *', [input.email]);
    if (!user) throw new InputError('Please sign in again.', undefined, 401);

    const existing = (await client.query<{ id: string; pending_owner: boolean }>(`SELECT id,pending_owner FROM monitors
      WHERE user_id=$1 AND url=$2 AND archived_at IS NULL`, [user.id, url])).rows[0];
    const counts = (await client.query<{ total: number; provisional: number }>(`SELECT count(*) FILTER (WHERE NOT pending_owner)::int AS total,
      count(*) FILTER (WHERE pending_owner)::int AS provisional FROM monitors WHERE user_id=$1 AND archived_at IS NULL`, [user.id])).rows[0];
    const total = counts.total;
    if (input.userId && existing && !existing.pending_owner) throw new InputError('You already monitor this URL.', 'url', 409);
    if (input.userId && total >= 20) throw new InputError('You can monitor up to 20 URLs.', 'url', 409);
    if (input.userId && existing?.pending_owner) {
      await client.query('DELETE FROM monitors WHERE id=$1', [existing.id]);
    } else if (!input.userId && (existing || total >= 20 || counts.provisional >= 20)) {
      const provisional = existing?.pending_owner ? existing.id : null;
      const challengeId=await enqueueAccountCode(client,user.email,'onboard',provisional);
      return {added:null,challengeId};
    }
    const added = (await client.query<Monitor>(`INSERT INTO monitors(user_id,url,alert_email,alert_verified,lease_id,lease_until,pending_owner)
      VALUES ($1,$2,$3,$4,$5,now()+interval '60 seconds',$6) RETURNING *`, [user.id, url, user.email, Boolean(input.userId), lease,!input.userId])).rows[0];
    await addPeriod(client,added.id,added.created_at,false,added.interval_s,added.timeout_s);
    const challengeId=input.userId?null:await enqueueAccountCode(client,user.email,'onboard',added.id);
    return {added,challengeId};
  });
  // A fresh probe also gives repeat anonymous requests the same response shape without revealing saved history.
  const check = await checkWebsite(url, monitor.added?.timeout_s ?? 10);
  if (monitor.added) await recordCheck(monitor.added.id, lease, check);
  return { url, check, ...(input.userId && monitor.added ? { id: monitor.added.id } : {}),
    ...(monitor.challengeId ? { challengeId:monitor.challengeId } : {}) };
}

export async function replaceMonitorUrl(userId: string, id: string, input: unknown) {
  const url = monitorTarget(input).href;
  const lease = randomUUID();
  const replacement = await transaction(async (client) => {
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[userId]);
    const monitor = (await client.query<Monitor>(`SELECT * FROM monitors
      WHERE id=$1 AND user_id=$2 AND NOT pending_owner AND archived_at IS NULL FOR UPDATE`,[id,userId])).rows[0];
    if (!monitor) throw new InputError('Monitor not found or already archived.',undefined,404);
    if (monitor.url===url) return null;
    const duplicate = await client.query('SELECT 1 FROM monitors WHERE user_id=$1 AND url=$2 AND archived_at IS NULL',[userId,url]);
    if (duplicate.rowCount) throw new InputError('You already monitor this URL.', 'url', 409);

    const at = new Date();
    await client.query(`UPDATE monitors SET archived_at=$2,paused=true,lease_id=NULL,lease_until=NULL,pending_email=NULL
      WHERE id=$1`, [id,at]);
    if (!monitor.paused) {
      await endActivePeriod(client,id,at);
      await addPeriod(client,id,at,true,monitor.interval_s,monitor.timeout_s);
      await closePausedIncident(client,id,at);
    }
    const added = (await client.query<Monitor>(`INSERT INTO monitors
      (user_id,url,interval_s,timeout_s,alert_email,alert_verified,pending_email,paused,lease_id,lease_until,project_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $8 THEN NULL ELSE now()+interval '60 seconds' END,$10) RETURNING *`,
    [userId,url,monitor.interval_s,monitor.timeout_s,monitor.alert_email,monitor.alert_verified,monitor.pending_email,monitor.paused,monitor.paused?null:lease,monitor.project_id])).rows[0];
    await addPeriod(client,added.id,added.created_at,added.paused,added.interval_s,added.timeout_s);
    await client.query('UPDATE notification_recipients SET monitor_id=$2 WHERE monitor_id=$1 AND user_id=$3',[id,added.id,userId]);
    if (added.pending_email) {
      await client.query("INSERT INTO access_mail(user_id,monitor_id,recipient,purpose) VALUES ($1,$2,$3,'alert')",[userId,added.id,added.pending_email]);
    }
    return added;
  });
  if (!replacement) return { id, replaced:false };
  if (!replacement.paused) {
    const result = await checkWebsite(url,replacement.timeout_s);
    await recordCheck(replacement.id,lease,result);
  }
  return { id:replacement.id, replaced:true };
}

export async function claimChecks(limit: number) {
  return (await database().query<Monitor>(`WITH due AS (
    SELECT id FROM monitors WHERE NOT paused AND next_at<=now()
      AND (lease_until IS NULL OR lease_until<=now())
    ORDER BY next_at LIMIT $1 FOR UPDATE SKIP LOCKED
  ) UPDATE monitors m SET lease_id=gen_random_uuid(),lease_until=now()+interval '60 seconds',
    next_at=m.next_at+make_interval(secs => floor(extract(epoch FROM (now()-m.next_at))/m.interval_s)::int*m.interval_s)
    FROM due WHERE m.id=due.id RETURNING m.*`, [limit])).rows;
}

export async function recordCheck(id: string, lease: string, check: Check, at = new Date()) {
  return transaction(async (client) => {
    const monitor = (await client.query<Monitor>('SELECT * FROM monitors WHERE id=$1 AND lease_id=$2 AND NOT paused FOR UPDATE', [id, lease])).rows[0];
    if (!monitor) return false;
    const next = transition(monitor, check, at);
    await client.query(`INSERT INTO checks(monitor_id,checked_at,scheduled_at,ok,http_status,response_ms,reason,state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, at, monitor.next_at, check.ok, check.http_status, check.response_ms, check.reason, next.state]);
    await client.query(`UPDATE monitors SET state=$2,streak=$3,streak_at=$4,streak_reason=$5,last_at=$6,
      latest_ok=$7,latest_code=$8,latest_ms=$9,latest_reason=$10,lease_id=NULL,lease_until=NULL,
      next_at=next_at+make_interval(secs => (1+GREATEST(0,floor(extract(epoch FROM ($6::timestamptz-next_at))/interval_s)))::int*interval_s)
      WHERE id=$1`, [id, next.state, next.streak, next.start, next.reason, at, check.ok, check.http_status, check.response_ms, check.reason]);

    if (next.streak === -2) {
      const incident = (await client.query<Incident>(`INSERT INTO incidents(monitor_id,started_at,reason)
        VALUES ($1,$2,$3) ON CONFLICT (monitor_id) WHERE ended_at IS NULL DO NOTHING RETURNING *`, [id, next.start, next.reason ?? 'connection'])).rows[0];
      if (incident) await queueAlert(client, monitor, incident, 'down');
    }
    if (next.streak === 2) {
      const recovered = (await client.query<Incident>(`UPDATE incidents SET ended_at=$2,end_reason='recovered'
        WHERE monitor_id=$1 AND ended_at IS NULL RETURNING *`, [id, next.start])).rows[0];
      if (recovered) await queueAlert(client, monitor, recovered, 'recovered');
    }
    return true;
  });
}

export async function changeMonitor(userId: string, id: string, change: {
  paused?: boolean; interval?: number; timeout?: number; email?: string;
}) {
  await transaction(async (client) => {
    const locked = (await client.query<Monitor & { primary_email: string }>(`SELECT m.*,u.email AS primary_email
      FROM monitors m JOIN users u ON u.id=m.user_id WHERE m.id=$1 AND m.user_id=$2 AND NOT m.pending_owner
      AND m.archived_at IS NULL FOR UPDATE OF m`, [id,userId])).rows[0];
    if (!locked) throw new InputError('Monitor not found.', undefined, 404);
    const paused = change.paused ?? locked.paused;
    const interval = change.interval ?? locked.interval_s;
    const timeout = change.timeout ?? locked.timeout_s;
    const newPeriod = paused !== locked.paused || interval !== locked.interval_s || timeout !== locked.timeout_s;
    const at = new Date();
    if (newPeriod) {
      await endActivePeriod(client,id,at);
      await addPeriod(client,id,at,paused,interval,timeout);
      await client.query(`UPDATE monitors SET paused=$2,interval_s=$3,timeout_s=$4,streak=0,streak_at=NULL,streak_reason=NULL,
        next_at=$5,lease_id=NULL,lease_until=NULL WHERE id=$1`, [id,paused,interval,timeout,at]);
      if (paused && !locked.paused) await closePausedIncident(client,id,at);
    }
    if (change.email === locked.primary_email && locked.alert_email !== change.email) {
      await client.query('UPDATE monitors SET alert_email=$2,alert_verified=true,pending_email=NULL WHERE id=$1', [id,change.email]);
    } else if (change.email && change.email !== locked.alert_email) {
      await client.query('UPDATE monitors SET pending_email=$2 WHERE id=$1', [id,change.email]);
      await client.query("INSERT INTO access_mail(user_id,monitor_id,recipient,purpose) VALUES ($1,$2,$3,'alert')", [userId,id,change.email]);
    } else if (change.email) {
      await client.query('UPDATE monitors SET pending_email=NULL WHERE id=$1', [id]);
    }
  });
}
