import nodemailer from 'nodemailer';
import { accountCode, type CodePurpose } from './account-code';
import { appOrigin } from './config';
import { database, errorCode, log } from './db';
import { makeToken, tokenHash } from './auth';
import { dailyReportText } from './daily-report';
import { localOtpInboxUrl, otpRequestHeader } from './local-inbox';

type AccessJob = { id: string; lease_id: string; recipient: string; attempts: number; purpose: 'signin'|'onboard'|'alert'|'recipient'|'otp' };
type AlertJob = { id: string; lease_id: string; recipient: string; subject: string; body: string; attempts: number;
  event:'down'|'recovered'|'daily'; monitor_id:string|null; user_id:string|null; day_key:string|null };
let transporter: ReturnType<typeof nodemailer.createTransport> | undefined;

function sendMail(to: string, subject: string, text: string, id: string, headers?:Record<string,string>) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_FROM) throw new Error('SMTP_HOST and SMTP_FROM are required');
  const port = Number(process.env.SMTP_PORT ?? 587);
  const secure = port === 465 || process.env.SMTP_SECURE === 'true';
  transporter ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST, port, secure,
    requireTLS: !secure && process.env.SMTP_REQUIRE_TLS !== 'false',
    ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } } : {}),
    connectionTimeout: 5_000, greetingTimeout: 5_000, socketTimeout: 10_000, dnsTimeout: 5_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return transporter.sendMail({ from: process.env.SMTP_FROM, to, subject, text, headers, messageId: `<${id}@${new URL(appOrigin()).hostname}>` });
}

export async function claimAccessMail(limit: number) {
  return (await database().query<AccessJob>(`WITH due AS (
    SELECT id FROM access_mail WHERE next_at<=now() AND expires_at>now()
      AND (lease_until IS NULL OR lease_until<=now())
    ORDER BY next_at LIMIT $1 FOR UPDATE SKIP LOCKED
  ) UPDATE access_mail m SET lease_id=gen_random_uuid(),lease_until=now()+interval '90 seconds'
    FROM due WHERE m.id=due.id RETURNING m.*`, [limit])).rows;
}

export async function claimAlerts(limit: number) {
  return (await database().query<AlertJob>(`WITH due AS (
    SELECT n.id FROM notifications n WHERE n.next_at<=now() AND n.sent_at IS NULL AND n.failed_at IS NULL AND n.cancelled_at IS NULL
      AND (n.lease_until IS NULL OR n.lease_until<=now()) AND (n.event<>'recovered' OR NOT EXISTS (
        SELECT 1 FROM notifications preceding WHERE preceding.incident_id=n.incident_id AND preceding.event='down'
        AND preceding.recipient=n.recipient AND preceding.failed_at IS NULL AND preceding.sent_at IS NULL AND preceding.cancelled_at IS NULL
      )) ORDER BY (n.event='daily'),n.next_at LIMIT $1 FOR UPDATE OF n SKIP LOCKED
  ) UPDATE notifications n SET lease_id=gen_random_uuid(),lease_until=now()+interval '90 seconds'
    FROM due WHERE n.id=due.id RETURNING n.*,to_char(n.report_date,'YYYY-MM-DD') AS day_key`, [limit])).rows;
}

const retryDelay = (attempts: number) => 30 * 2 ** attempts;

async function accessContent(job: AccessJob, key: string[]) {
  if (job.purpose==='otp') {
    const challenge=(await database().query<{id:string;purpose:CodePurpose}>(`SELECT c.id,c.purpose FROM access_mail a
      JOIN account_challenges c ON c.id=a.challenge_id WHERE a.id=$1 AND a.lease_id=$2 AND c.expires_at>now() AND c.failed_attempts<5`,key)).rows[0];
    if (!challenge) return null;
    const subject=challenge.purpose==='register'?'Your registration code | Uptime Desk':'Your sign-in code | Uptime Desk';
    const text=`Your 6-digit code is ${accountCode(challenge.id)}.\n\nEnter it in Uptime Desk within 10 minutes. If you did not request this code, you can ignore this email.`;
    return {subject,text,headers:localOtpInboxUrl(challenge.id)?{[otpRequestHeader]:challenge.id}:undefined};
  }
  const token = makeToken();
  const created = await database().query(`INSERT INTO email_tokens(hash,user_id,monitor_id,recipient,purpose,recipient_id)
    SELECT $3,a.user_id,a.monitor_id,a.recipient,a.purpose,a.recipient_id FROM access_mail a
    LEFT JOIN monitors m ON m.id=a.monitor_id
    LEFT JOIN notification_recipients r ON r.id=a.recipient_id
    WHERE a.id=$1 AND a.lease_id=$2 AND a.expires_at>now() AND
    ((a.purpose='alert' AND m.pending_email=a.recipient)
      OR (a.purpose='recipient' AND r.user_id=a.user_id AND r.email=a.recipient AND r.verified_at IS NULL))`,
  [...key,tokenHash(token)]);
  if (!created.rowCount) return null;
  const invited=job.purpose==='recipient';
  const subject=invited?'Confirm website notification subscription | Uptime Desk':'Verify your alert email | Uptime Desk';
  const intro=invited?'You were added as a recipient for website status reports and incident alerts. Confirm to receive them.\n\n':'';
  const text=`${intro}Open this link within 15 minutes:\n${appOrigin()}/verify#${token}\n\nIf you did not request this link, you can ignore this email.`;
  return {subject,text};
}

export async function deliverAccess(job: AccessJob) {
  const key = [job.id,job.lease_id];
  try {
    const content=await accessContent(job,key);
    if (content) await sendMail(job.recipient,content.subject,content.text,job.id,content.headers);
    await database().query('DELETE FROM access_mail WHERE id=$1 AND lease_id=$2', key);
  } catch (error) {
    log('access_email_retry', { code: errorCode(error), attempt: job.attempts + 1 });
    await database().query(`UPDATE access_mail SET attempts=attempts+1,next_at=now()+make_interval(secs=>$3),
      lease_id=NULL,lease_until=NULL WHERE id=$1 AND lease_id=$2`, [...key,retryDelay(job.attempts)]);
  }
}

async function notificationContent(job: AlertJob) {
  if (job.event==='daily') return dailyReportText(job.user_id!,job.recipient,job.day_key!);
  const target=await database().query('SELECT 1 FROM monitor_mail_targets WHERE monitor_id=$1 AND email=$2',[job.monitor_id,job.recipient]);
  return target.rowCount ? job.body : null;
}

export async function deliverAlert(job: AlertJob) {
  const key = [job.id,job.lease_id];
  try {
    const content=await notificationContent(job);
    if (content===null) {
      await database().query('UPDATE notifications SET cancelled_at=now(),lease_id=NULL,lease_until=NULL WHERE id=$1 AND lease_id=$2',key);
      return;
    }
    await sendMail(job.recipient, job.subject, content, job.id);
  } catch (error) {
    log('alert_email_failed_attempt', { id: job.id, code: errorCode(error), attempt: job.attempts + 1 });
    await database().query(`UPDATE notifications SET attempts=attempts+1,next_at=now()+make_interval(secs=>$3),
      failed_at=CASE WHEN attempts>=5 THEN now() END,lease_id=NULL,lease_until=NULL WHERE id=$1 AND lease_id=$2`,
    [...key,retryDelay(job.attempts)]);
    return;
  }
  await database().query('UPDATE notifications SET sent_at=now(),lease_id=NULL,lease_until=NULL WHERE id=$1 AND lease_id=$2', key);
}
