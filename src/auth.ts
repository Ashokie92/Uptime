import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { accountCode, enqueueAccountCode, localRegistrationCode, type CodePurpose } from './account-code';
import { database, transaction } from './db';
import { InputError, type Monitor } from './model';
import { enqueueOpenIncident } from './monitor';

export const sessionCookie = 'uptime_session';
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const makeToken = () => randomBytes(32).toString('base64url');

export async function requestCode(email: string, purpose: 'signin'|'register') {
  return transaction(async (client) => {
    if (purpose==='signin') {
      const account=await client.query('SELECT 1 FROM users WHERE email=$1 AND verified_at IS NOT NULL',[email]);
      if (!account.rowCount) return {challengeId:randomUUID()};
    }
    const demoCode=purpose==='register'?localRegistrationCode():null;
    if (demoCode) {
      const account=await client.query('SELECT 1 FROM users WHERE email=$1',[email]);
      if (account.rowCount) throw new InputError('This email already has an account. Use Sign in.','email',409);
      return {challengeId:await enqueueAccountCode(client,email,'register-demo'),demoCode};
    }
    return {challengeId:await enqueueAccountCode(client,email,purpose)};
  });
}

export async function resendCode(email: string, challengeId: string) {
  return transaction(async (client) => {
    const previous=(await client.query<{purpose:CodePurpose;monitor_id:string|null}>(`DELETE FROM account_challenges
      WHERE id=$1 AND email=$2 AND expires_at>now()-interval '1 hour' RETURNING purpose,monitor_id`,[challengeId,email])).rows[0];
    if (previous?.purpose==='register-demo' && !localRegistrationCode()) return randomUUID();
    return previous ? enqueueAccountCode(client,email,previous.purpose,previous.monitor_id) : randomUUID();
  });
}

export async function redeemCode(email: string, challengeId: string, code: string) {
  const session=await transaction(async (client) => {
    const challenge=(await client.query<{purpose:CodePurpose;monitor_id:string|null}>(`SELECT purpose,monitor_id FROM account_challenges
      WHERE id=$1 AND email=$2 AND expires_at>now() AND failed_attempts<5 FOR UPDATE`,[challengeId,email])).rows[0];
    if (!challenge) return null;
    const expected=challenge.purpose==='register-demo'?localRegistrationCode():accountCode(challengeId);
    if (!expected) return null;
    if (!timingSafeEqual(Buffer.from(code),Buffer.from(expected))) {
      await client.query('UPDATE account_challenges SET failed_attempts=failed_attempts+1 WHERE id=$1',[challengeId]);
      return null;
    }
    const account=await accountForCode(client,email,challenge.purpose);
    const user=account.rows[0];
    if (!user) return null;
    if (challenge.monitor_id) {
      const updated=await client.query<Monitor>(`UPDATE monitors SET pending_owner=false,alert_verified=true
        WHERE id=$1 AND user_id=$2 AND pending_owner AND
        (SELECT count(*) FROM monitors WHERE user_id=$2 AND NOT pending_owner AND archived_at IS NULL)<20 RETURNING *`,[challenge.monitor_id,user.id]);
      await confirmAlerts(client,updated.rows);
    }
    await client.query('DELETE FROM account_challenges WHERE id=$1',[challengeId]);
    const session=makeToken();
    await client.query('INSERT INTO sessions(hash,user_id) VALUES ($1,$2)',[tokenHash(session),user.id]);
    return session;
  });
  if (!session) throw new InputError('This code is invalid, expired, or already used. Try again or request a new code.','code');
  return session;
}

async function accountForCode(client: PoolClient, email: string, purpose: CodePurpose) {
  if (purpose==='signin') return client.query<{id:string}>('SELECT id FROM users WHERE email=$1 AND verified_at IS NOT NULL',[email]);
  if (purpose==='register-demo') {
    // A demo challenge can create a fresh account. An intervening registration makes the address ineligible.
    return client.query<{id:string}>(`INSERT INTO users(email,verified_at) VALUES ($1,now())
      ON CONFLICT(email) DO NOTHING RETURNING id`,[email]);
  }
  return client.query<{id:string}>(`INSERT INTO users(email,verified_at) VALUES ($1,now())
    ON CONFLICT(email) DO UPDATE SET verified_at=COALESCE(users.verified_at,now()) RETURNING id`,[email]);
}

export async function redeemLink(token: unknown) {
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw invalidLink();
  return transaction(async (client) => {
    const redeemed = (await client.query<{ user_id: string; monitor_id: string | null; recipient_id: string | null; recipient: string; purpose: 'alert'|'recipient' }>(`DELETE FROM email_tokens
      WHERE hash=$1 AND expires_at>now() AND purpose IN ('alert','recipient') RETURNING user_id,monitor_id,recipient_id,recipient,purpose`, [tokenHash(token)])).rows[0];
    if (!redeemed) throw invalidLink();
    if (redeemed.purpose === 'recipient') {
      const subscription=(await client.query<{monitor_id:string|null;project_id:string|null}>(`UPDATE notification_recipients
        SET verified_at=now() WHERE id=$1 AND user_id=$2 AND email=$3 AND verified_at IS NULL RETURNING monitor_id,project_id`,
      [redeemed.recipient_id,redeemed.user_id,redeemed.recipient])).rows[0];
      if (!subscription) throw invalidLink();
      const monitors=await client.query<Monitor>(`SELECT * FROM monitors WHERE user_id=$1 AND NOT pending_owner AND archived_at IS NULL
        AND (id=$2 OR project_id=$3)`,[redeemed.user_id,subscription.monitor_id,subscription.project_id]);
      await confirmAlerts(client,monitors.rows);
      return;
    }
    if (redeemed.purpose === 'alert') {
      const result = await client.query<Monitor>(`UPDATE monitors SET alert_email=$3,alert_verified=true,pending_email=NULL
        WHERE id=$1 AND user_id=$2 AND pending_email=$3 RETURNING *`, [redeemed.monitor_id,redeemed.user_id,redeemed.recipient]);
      if (!result.rowCount) throw invalidLink();
      await confirmAlerts(client, result.rows);
    }
  });
}

async function confirmAlerts(client: PoolClient, monitors: Monitor[]) {
  for (const monitor of monitors) await enqueueOpenIncident(client, monitor);
}

function invalidLink() { return new InputError('This link is invalid, expired, or already used. Request a fresh confirmation link.', undefined, 400); }

export async function getUser(token: string | undefined) {
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  return (await database().query<{ id: string; email: string }>(`SELECT u.id,u.email FROM sessions s
    JOIN users u ON u.id=s.user_id WHERE s.hash=$1 AND s.expires_at>now() AND u.verified_at IS NOT NULL`, [tokenHash(token)])).rows[0] ?? null;
}

export async function signOut(token: string | undefined) {
  if (token) await database().query('DELETE FROM sessions WHERE hash=$1', [tokenHash(token)]);
}

export async function rateLimit(key: string, limit: number, seconds: number, message = 'Too many requests. Please try again later.') {
  const result = await database().query(`INSERT INTO rate_limits (key,count,reset_at) VALUES ($1,1,now()+make_interval(secs=>$3))
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.reset_at<=now() THEN 1 ELSE rate_limits.count+1 END,
    reset_at=CASE WHEN rate_limits.reset_at<=now() THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
    WHERE rate_limits.reset_at<=now() OR rate_limits.count<$2 RETURNING count`, [tokenHash(key),limit,seconds]);
  if (!result.rowCount) throw new InputError(message, undefined, 429);
}
