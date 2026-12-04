export const retentionDays = 90;
export const intervalDefault = 60;
export const timeoutDefault = 10;

export const failureLabels: Record<string, string> = {
  dns: 'DNS lookup failed', tls: 'TLS verification failed', connection: 'Connection failed',
  timeout: 'Request timed out', http: 'Unexpected HTTP status', redirect: 'Redirect limit reached',
  blocked: 'Target is blocked',
};

export type Failure = 'dns' | 'tls' | 'connection' | 'timeout' | 'http' | 'redirect' | 'blocked';
export type State = 'Pending' | 'Up' | 'Down' | 'Unknown' | 'Paused';
export type Check = { ok: boolean; http_status: number | null; response_ms: number; reason: Failure | null };

export class InputError extends Error {
  constructor(message: string, public field?: string, public status = 400) { super(message); }
}

export function emailAddress(input: unknown, field = 'email') {
  const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(email)
    || email.startsWith('.') || email.includes('..') || email.includes('.@')) {
    throw new InputError('Enter a valid email address.', field);
  }
  return email;
}

export function websiteAddress(input: unknown) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw || raw.length > 2048 || /[\s\\\u0000-\u001f\u007f]/u.test(raw)) {
    throw new InputError('Enter a domain name or a full website URL.', 'url');
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  const expanded = hasScheme ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(expanded);
  } catch {
    throw new InputError('Enter a domain name or a full website URL.', 'url');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || expanded.split('/')[2]?.includes('@')) {
    throw new InputError('Use an HTTP or HTTPS URL without credentials.', 'url');
  }
  url.hostname = url.hostname.replace(/\.$/, '');
  url.hash = '';
  return url;
}

export function numberSetting(value: unknown, field: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new InputError(`Enter a whole number between ${min} and ${max}.`, field);
  }
  return value;
}

export type Monitor = {
  id: string; user_id: string; url: string; interval_s: number; timeout_s: number;
  alert_email: string; alert_verified: boolean; pending_email: string | null;
  pending_owner: boolean;
  archived_at: Date | null;
  project_id: string | null;
  paused: boolean; state: 'Pending' | 'Up' | 'Down'; streak: number; streak_at: Date | null;
  streak_reason: Failure | null; last_at: Date | null; latest_ok: boolean | null;
  latest_code: number | null; latest_ms: number | null; latest_reason: Failure | null;
  next_at: Date; lease_id: string | null; created_at: Date;
};

export function staleAt(last: Date, interval: number, timeout: number) {
  return last.getTime() + (2 * interval + timeout) * 1_000;
}

export function currentState(monitor: Monitor, now = Date.now(), activeSince = monitor.created_at): State {
  if (monitor.paused) return 'Paused';
  const last = monitor.last_at && monitor.last_at > activeSince ? monitor.last_at : activeSince;
  if (now >= staleAt(last, monitor.interval_s, monitor.timeout_s)) return 'Unknown';
  return !monitor.last_at || monitor.last_at < activeSince ? 'Pending' : monitor.state;
}

export function transition(monitor: Monitor, check: Check, at: Date) {
  const gap = !monitor.last_at || at.getTime() >= staleAt(monitor.last_at, monitor.interval_s, monitor.timeout_s);
  const sameDirection = !gap && (check.ok ? monitor.streak > 0 : monitor.streak < 0);
  const streak = sameDirection ? monitor.streak + (check.ok ? 1 : -1) : check.ok ? 1 : -1;
  const state = monitor.state === 'Pending' || Math.abs(streak) >= 2 ? check.ok ? 'Up' : 'Down' : monitor.state;
  return {
    streak, state,
    start: sameDirection ? monitor.streak_at ?? at : at,
    reason: check.ok ? null : sameDirection ? monitor.streak_reason ?? check.reason : check.reason,
  } as const;
}
