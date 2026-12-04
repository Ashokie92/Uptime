import { dailyReportSchedule } from './config';
import { database, transaction } from './db';
import { InputError } from './model';

type Scope = 'project'|'domain';

export async function emailSettings(userId: string) {
  const db=database();
  const [projects,domains,recipients]=await Promise.all([
    db.query('SELECT id,name FROM projects WHERE user_id=$1 ORDER BY lower(name)',[userId]),
    db.query(`SELECT id,url,project_id AS "projectId",alert_email AS "primaryEmail",alert_verified AS "primaryVerified"
      FROM monitors WHERE user_id=$1 AND NOT pending_owner AND archived_at IS NULL ORDER BY url`,[userId]),
    db.query(`SELECT r.id,r.email,r.project_id AS "projectId",r.monitor_id AS "monitorId",r.verified_at IS NOT NULL AS verified
      FROM notification_recipients r WHERE r.user_id=$1 ORDER BY r.email`,[userId]),
  ]);
  return { projects:projects.rows, domains:domains.rows, recipients:recipients.rows, schedule:dailyReportSchedule() };
}

export async function createProject(userId: string, input: unknown) {
  const name=typeof input==='string'?input.trim():'';
  if (!name || name.length>80 || /[\u0000-\u001f\u007f]/.test(name)) throw new InputError('Enter a project name of 1 to 80 characters.','name');
  const saved=await database().query<{id:string;name:string}>(`INSERT INTO projects(user_id,name) VALUES ($1,$2)
    ON CONFLICT DO NOTHING RETURNING id,name`,[userId,name]);
  if (!saved.rowCount) throw new InputError('A project with that name already exists.','name',409);
  return saved.rows[0];
}

export async function assignProject(userId: string, monitorId: string, projectId: string|null) {
  const result=await database().query(`UPDATE monitors SET project_id=$3 WHERE id=$1 AND user_id=$2
    AND archived_at IS NULL AND NOT pending_owner AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM projects WHERE id=$3 AND user_id=$2))`,
  [monitorId,userId,projectId]);
  if (!result.rowCount) throw new InputError('Website or project not found.',undefined,404);
}

export async function setRecipient(user: {id:string;email:string}, scope: Scope, target: string, email: string) {
  return transaction(async (client) => {
    const domain=scope==='domain';
    const own=await client.query<{alert_email?:string;alert_verified?:boolean}>(domain
      ? `SELECT alert_email,alert_verified FROM monitors WHERE id=$1 AND user_id=$2 AND NOT pending_owner AND archived_at IS NULL FOR UPDATE`
      : 'SELECT id FROM projects WHERE id=$1 AND user_id=$2 FOR UPDATE', [target,user.id]);
    if (!own.rowCount) throw new InputError('Website or project not found.',undefined,404);
    if (domain && own.rows[0].alert_email===email && own.rows[0].alert_verified) {
      throw new InputError('This address already receives email as the primary recipient.','email',409);
    }
    const column=domain?'monitor_id':'project_id';
    const recipient=(await client.query<{id:string;verified:boolean}>(`INSERT INTO notification_recipients(user_id,${column},email,verified_at)
      VALUES ($1,$2,$3,CASE WHEN $4::boolean THEN now() END) ON CONFLICT (${column},email)
      DO UPDATE SET email=EXCLUDED.email RETURNING id,verified_at IS NOT NULL AS verified`,[user.id,target,email,email===user.email])).rows[0];
    if (!recipient.verified) {
      await client.query(`INSERT INTO access_mail(user_id,recipient,recipient_id,purpose) VALUES ($1,$2,$3,'recipient')`,[user.id,email,recipient.id]);
    }
    return recipient;
  });
}

export async function removeRecipient(userId: string, id: string) {
  const removed=await database().query('DELETE FROM notification_recipients WHERE id=$1 AND user_id=$2',[id,userId]);
  if (!removed.rowCount) throw new InputError('Recipient not found.',undefined,404);
}
