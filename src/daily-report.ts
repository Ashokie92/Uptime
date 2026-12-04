import { dailyReportSchedule } from './config';
import { database } from './db';
import { currentState, type Monitor } from './model';

export async function queueDailyReports(at = new Date()) {
  const {timeZone,hour}=dailyReportSchedule();
  return database().query(`WITH clock AS (SELECT ($1::timestamptz AT TIME ZONE $2) AS local_time)
    INSERT INTO notifications(user_id,event,recipient,subject,body,report_date)
    SELECT DISTINCT m.user_id,'daily',t.email,'Daily website status | Uptime Desk','',clock.local_time::date
    FROM clock CROSS JOIN monitor_mail_targets t JOIN monitors m ON m.id=t.monitor_id
    WHERE extract(hour FROM clock.local_time)>=$3
    ON CONFLICT (user_id,report_date,recipient) WHERE event='daily' DO NOTHING`,[at,timeZone,hour]);
}

export async function dailyReportText(userId: string, recipient: string, day: string) {
  const { rows }=await database().query<Monitor & {project_name:string|null;active_since:Date;incident_open:boolean}>(`
    SELECT m.*, p.name AS project_name, period.starts_at AS active_since,
      EXISTS(SELECT 1 FROM incidents i WHERE i.monitor_id=m.id AND i.ended_at IS NULL) AS incident_open
    FROM monitor_mail_targets t JOIN monitors m ON m.id=t.monitor_id
    JOIN monitor_periods period ON period.monitor_id=m.id AND period.ends_at IS NULL
    LEFT JOIN projects p ON p.id=m.project_id
    WHERE t.email=$1 AND m.user_id=$2 ORDER BY p.name NULLS LAST,m.url`, [recipient,userId]);
  if (!rows.length) return null;

  const {timeZone}=dailyReportSchedule();
  const date=new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone});
  const groups=new Map<string|null,string[]>();
  const now=Date.now();
  for (const monitor of rows) {
    const state=currentState(monitor,now,monitor.active_since);
    const checked=monitor.last_at?`last checked ${date.format(monitor.last_at)}`:'awaiting first check';
    const line=`${state}${monitor.incident_open?' (open incident)':''} | ${monitor.url} | ${checked}`;
    const items=groups.get(monitor.project_name) ?? [];
    items.push(line);
    groups.set(monitor.project_name,items);
  }
  return [`Website status for ${day} (${timeZone})`,...Array.from(groups,([project,lines])=>[project ?? 'Unassigned websites',...lines].join('\n'))].join('\n\n');
}
