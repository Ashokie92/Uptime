import { createHmac } from 'node:crypto';
import type { PoolClient } from 'pg';
import { appOrigin } from './config';

export type CodePurpose = 'signin'|'register'|'onboard'|'register-demo';

export function localRegistrationCode() {
  if (process.env.UPTIME_LOCAL_REGISTRATION!=='true') return null;
  return ['localhost','127.0.0.1','[::1]'].includes(new URL(appOrigin()).hostname)?'000000':null;
}

export function accountCodeSecret() {
  const secret=process.env.ACCOUNT_CODE_SECRET ?? '';
  if (secret.length<32) throw new Error('ACCOUNT_CODE_SECRET must contain at least 32 characters');
  if (secret==='uptime-desk-local-compose-otp-only-v1' && !['localhost','127.0.0.1','[::1]'].includes(new URL(appOrigin()).hostname)) {
    throw new Error('Set a unique ACCOUNT_CODE_SECRET for deployments');
  }
  return secret;
}

export function accountCode(challengeId: string) {
  const hash=createHmac('sha256',accountCodeSecret()).update(`uptime-desk-otp:${challengeId}`).digest();
  return (hash.readUIntBE(0,6)%1_000_000 || 1).toString().padStart(6,'0');
}

export async function enqueueAccountCode(client: PoolClient, email: string, purpose: CodePurpose, monitorId: string|null = null) {
  accountCodeSecret();
  const {rows:[challenge]}=await client.query<{id:string;expires_at:Date}>(`INSERT INTO account_challenges(email,purpose,monitor_id)
    VALUES ($1,$2,$3) RETURNING id,expires_at`,[email,purpose,monitorId]);
  if (purpose!=='register-demo') {
    await client.query(`INSERT INTO access_mail(recipient,purpose,challenge_id,expires_at) VALUES ($1,'otp',$2,$3)`,
      [email,challenge.id,challenge.expires_at]);
  }
  return challenge.id;
}
