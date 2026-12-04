import type { Pool, PoolClient } from 'pg';
import { database } from './db';
import { currentState, InputError, retentionDays, type Monitor } from './model';

const day = 86_400_000;
export type Range = { from: Date; to: Date };
type ActiveMonitor = Monitor & { active_since: Date; incident_open: boolean; failed_deliveries: number };
export type CheckRow = { id: string; checked_at: Date; ok: boolean; http_status: number | null; response_ms: number; reason: string | null };
export type IncidentRow = { id: string; started_at: Date; ended_at: Date | null; reason: string; end_reason: 'paused' | 'recovered' | null };

export function dateRange(query: URLSearchParams, now = new Date()): Range {
  const preset = query.get('range') ?? '24h';
  const days = new Map([['24h',1],['7d',7],['30d',30]]).get(preset);
  const custom = query.has('from') || query.has('to');
  if (!custom && days) return { from: new Date(+now - days * day), to: now };
  const from = new Date(query.get('from') ?? '');
  const to = new Date(query.get('to') ?? '');
  if (!custom || !Number.isFinite(+from + +to) || from >= to || +to > +now + 60_000 || +from < +now - retentionDays * day - 60_000) {
    throw new InputError('Choose a valid date range within the past 90 days.');
  }
  return { from, to: new Date(Math.min(+to,+now)) };
}

const monitorInfo = `SELECT m.*,p.starts_at AS active_since,
  EXISTS(SELECT 1 FROM incidents i WHERE i.monitor_id=m.id AND i.ended_at IS NULL) AS incident_open,
  (SELECT count(*)::int FROM notifications n WHERE n.monitor_id=m.id AND n.failed_at IS NOT NULL) AS failed_deliveries
  FROM monitors m JOIN monitor_periods p ON p.monitor_id=m.id AND p.ends_at IS NULL
  WHERE m.user_id=$1 AND NOT m.pending_owner`;

function publicMonitor(monitor: ActiveMonitor) {
  return {
    id: monitor.id, url: monitor.url, interval: monitor.interval_s, timeout: monitor.timeout_s,
    email: monitor.alert_email, pendingEmail: monitor.pending_email, state: currentState(monitor, Date.now(), monitor.active_since),
    archivedAt: monitor.archived_at, lastCheck: monitor.last_at, latestOk: monitor.latest_ok, latestStatus: monitor.latest_code,
    latestMs: monitor.latest_ms, latestReason: monitor.latest_reason, open: monitor.incident_open, failedDeliveries: monitor.failed_deliveries,
  };
}

export async function ownMonitor(userId: string, id: string, db: Pool | PoolClient = database()) {
  const monitor = (await db.query<ActiveMonitor>(`${monitorInfo} AND m.id=$2`, [userId,id])).rows[0];
  if (!monitor) throw new InputError('Monitor not found.', undefined, 404);
  return monitor;
}

export function rates(success: number, completed: number, expected: number, covered: number) {
  return { uptime: completed ? success / completed : null, coverage: expected ? covered / expected : null };
}

async function metrics(ids: string[], range: Range, db: Pool | PoolClient = database()) {
  if (!ids.length) return new Map<string, ReturnType<typeof rates>>();
  const { rows } = await db.query<{ id: string; successful: number; completed: number; expected: number; covered: number }>(`
    SELECT ids.id,h.successful,h.completed,c.covered,e.expected FROM unnest($1::uuid[]) AS ids(id)
    CROSS JOIN LATERAL (SELECT count(*)::int AS completed,count(*) FILTER (WHERE ok)::int AS successful
      FROM checks WHERE monitor_id=ids.id AND checked_at >= $2 AND checked_at < $3) h
    CROSS JOIN LATERAL (SELECT count(*)::int AS covered FROM checks
      WHERE monitor_id=ids.id AND scheduled_at >= $2 AND scheduled_at < $3 AND checked_at < $3) c
    CROSS JOIN LATERAL (SELECT COALESCE(sum(
      ceil(extract(epoch FROM (LEAST(COALESCE(ends_at,$3),$3)-starts_at))/interval_s) -
      ceil(extract(epoch FROM (GREATEST(starts_at,$2)-starts_at))/interval_s)
    ),0)::int AS expected FROM monitor_periods WHERE monitor_id=ids.id AND NOT paused
      AND starts_at < $3 AND (ends_at IS NULL OR ends_at > $2)) e`, [ids,range.from,range.to]);
  return new Map(rows.map(({id,successful,completed,expected,covered}) => [id,rates(successful,completed,expected,covered)]));
}

export async function singleMetrics(id: string, range: Range, db: Pool | PoolClient = database()) {
  return (await metrics([id],range,db)).get(id)!;
}

export async function listMonitors(userId: string, archived = false) {
  const { rows } = await database().query<ActiveMonitor>(`${monitorInfo} AND (m.archived_at IS NOT NULL)=$2`,[userId,archived]);
  const ids = rows.map(({id}) => id);
  const now = new Date();
  const [recent, week] = await Promise.all([metrics(ids,{from:new Date(+now-day),to:now}),metrics(ids,{from:new Date(+now-7*day),to:now})]);
  return rows.map(publicMonitor).map((monitor) => ({ ...monitor, recent: recent.get(monitor.id)!, week: week.get(monitor.id)! }))
    .sort((a,b) => Number(b.open)-Number(a.open) || Number(b.state==='Unknown')-Number(a.state==='Unknown') || a.url.localeCompare(b.url));
}

export async function queryChecks(id: string, range: Range, limit: number, cursor?: { at: Date; id: string }, db: Pool | PoolClient = database()) {
  return (await db.query<CheckRow>(`SELECT id,checked_at,ok,http_status,response_ms,reason FROM checks
    WHERE monitor_id=$1 AND checked_at >= $2 AND checked_at < $3
    AND ($5::timestamptz IS NULL OR (checked_at,id)<($5,$6::bigint))
    ORDER BY checked_at DESC,id DESC LIMIT $4`, [id,range.from,range.to,limit,cursor?.at ?? null,cursor?.id ?? null])).rows;
}

export async function queryIncidents(id: string, range: Range, limit: number, cursor?: { at: Date; id: string }, db: Pool | PoolClient = database()) {
  return (await db.query<IncidentRow>(`SELECT id,started_at,ended_at,reason,end_reason FROM incidents
    WHERE monitor_id=$1 AND started_at < $3 AND (ended_at IS NULL OR ended_at > $2)
    AND ($5::timestamptz IS NULL OR (started_at,id)<($5,$6::uuid))
    ORDER BY started_at DESC,id DESC LIMIT $4`, [id,range.from,range.to,limit,cursor?.at ?? null,cursor?.id ?? null])).rows;
}

type Bucket = { at: Date; until: Date; avg_ms: number | null; max_ms: number | null; up: number; down: number; paused: number; unknown: number };
async function chartBuckets(id: string, range: Range) {
  const width = Math.max(15, Math.ceil((+range.to - +range.from) / 1000 / 96));
  return (await database().query<Bucket>(`WITH
    settings AS (SELECT $2::timestamptz AS lo,$3::timestamptz AS hi,$4::integer AS step),
    periods AS (SELECT p.* FROM monitor_periods p,settings s WHERE monitor_id=$1 AND starts_at<s.hi
      AND (ends_at IS NULL OR ends_at>s.lo)),
    history AS (SELECT c.checked_at,c.state,c.response_ms,p.ends_at,p.interval_s,p.timeout_s,
      lead(c.checked_at) OVER (PARTITION BY p.id ORDER BY c.checked_at,c.id) AS next_check
      FROM periods p CROSS JOIN settings s JOIN checks c ON c.monitor_id=$1 AND c.checked_at>=p.starts_at
      AND c.checked_at>=s.lo-interval '3 hours' AND c.checked_at<LEAST(COALESCE(p.ends_at,s.hi),s.hi) WHERE NOT p.paused),
    segments AS (SELECT GREATEST(checked_at,lo) AS lo,
      LEAST(next_check,ends_at,hi,checked_at+make_interval(secs=>2*interval_s+timeout_s)) AS hi,state
      FROM history CROSS JOIN settings UNION ALL
      SELECT GREATEST(starts_at,lo),LEAST(ends_at,hi),'Paused' FROM periods CROSS JOIN settings WHERE paused),
    bucket_parts AS (SELECT s.lo+make_interval(secs=>bucket*step) AS at,state,
      SUM(extract(epoch FROM (LEAST(g.hi,s.lo+make_interval(secs=>(bucket+1)*step))-
        GREATEST(g.lo,s.lo+make_interval(secs=>bucket*step)))))::float AS seconds
      FROM segments g CROSS JOIN settings s
      CROSS JOIN LATERAL generate_series(floor(extract(epoch FROM (g.lo-s.lo))/step)::int,
        ceil(extract(epoch FROM (g.hi-s.lo))/step)::int-1) AS bucket
      WHERE g.hi>g.lo GROUP BY at,state),
    latency AS (SELECT lo+make_interval(secs=>floor(extract(epoch FROM (checked_at-lo))/step)::int*step) AS at,
      round(avg(response_ms))::int AS avg_ms,max(response_ms) AS max_ms FROM history CROSS JOIN settings
      WHERE checked_at>=lo AND checked_at<hi GROUP BY at),
    bins AS (SELECT at,LEAST(at+make_interval(secs=>step),hi) AS until FROM settings,
      LATERAL generate_series(lo,hi,make_interval(secs=>step)) AS at WHERE at<hi),
    totals AS (SELECT b.at,b.until,l.avg_ms,l.max_ms,
      COALESCE(sum(o.seconds) FILTER (WHERE o.state='Up'),0)::float AS up,
      COALESCE(sum(o.seconds) FILTER (WHERE o.state='Down'),0)::float AS down,
      COALESCE(sum(o.seconds) FILTER (WHERE o.state='Paused'),0)::float AS paused
      FROM bins b LEFT JOIN latency l USING(at) LEFT JOIN bucket_parts o USING(at)
      GROUP BY b.at,b.until,l.avg_ms,l.max_ms)
    SELECT *,GREATEST(0,extract(epoch FROM (until-at))-up-down-paused)::float AS unknown FROM totals ORDER BY at`,
  [id,range.from,range.to,width])).rows;
}

export async function monitorDetails(userId: string, id: string, range: Range) {
  const monitor = await ownMonitor(userId,id);
  const [summary,chart,checks,incidents] = await Promise.all([
    singleMetrics(id,range),chartBuckets(id,range),queryChecks(id,range,26),queryIncidents(id,range,26),
  ]);
  return { monitor: publicMonitor(monitor), range, summary, chart, checks: checks.slice(0,25), moreChecks: checks.length>25,
    incidents:incidents.slice(0,25), moreIncidents:incidents.length>25 };
}
