import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { InputError, websiteAddress, type Check, type Failure } from './model';

type Address = { address: string; family: number };
type Resolver = (host: string) => Promise<Address[]>;
const ipv6Public = ipaddr.IPv6.parse('2000::');
const ipv4ExtraReserved = ['192.0.0.0/24', '192.88.99.0/24', '192.175.48.0/24'].map((cidr) => ipaddr.IPv4.parseCIDR(cidr));
const ipv6ExtraReserved = ['2001::/23', '2002::/16', '3fff::/20'].map((cidr) => ipaddr.IPv6.parseCIDR(cidr));

export function isPublicAddress(address: string) {
  if (address.includes('%') || !ipaddr.isValid(address)) return false;
  const ip = ipaddr.process(address);
  if (ip.range() !== 'unicast') return false;
  if (ip instanceof ipaddr.IPv4) return !ipv4ExtraReserved.some(([net, mask]) => ip.match(net, mask));
  return ip.match(ipv6Public, 3) && !ipv6ExtraReserved.some(([net, mask]) => ip.match(net, mask));
}

const hostnameOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

function allowTestTarget(url: URL) {
  return Reflect.get(process.env, 'NODE_ENV') === 'test' && process.env.TEST_TARGET_ORIGIN === url.origin
    && hostnameOf(url) === '127.0.0.1';
}

export function monitorTarget(input: unknown) {
  const url = websiteAddress(input);
  const host = hostnameOf(url);
  if (!allowTestTarget(url) && ((url.port && !['80', '443'].includes(url.port))
    || (isIP(host) ? !isPublicAddress(host) : !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|home\.arpa|onion)$/i.test(host)))) {
    throw new InputError('Enter a public website using HTTP or HTTPS on port 80 or 443.', 'url');
  }
  return url;
}

class CheckError extends Error {
  constructor(readonly reason: Failure) { super(reason); }
}

async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new CheckError('timeout'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function resolveTarget(url: URL, resolve: Resolver, signal: AbortSignal) {
  const host = hostnameOf(url);
  const family = isIP(host);
  let addresses: Address[];
  try {
    addresses = family ? [{ address: host, family }] : await abortable(resolve(host), signal);
  } catch (error) {
    throw error instanceof CheckError ? error : new CheckError('dns');
  }
  if (!addresses.length) throw new CheckError('dns');
  if (!allowTestTarget(url) && addresses.some(({ address }) => !isPublicAddress(address))) throw new CheckError('blocked');
  return addresses.find(({ family }) => family === 4) ?? addresses[0];
}

function requestHeaders(url: URL, target: Address, signal: AbortSignal) {
  return new Promise<{ status: number; location?: string }>((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(url, {
      method: 'GET', agent: false, signal, ...{ autoSelectFamily: false }, maxHeaderSize: 16_384,
      lookup: (_host, _options, callback) => callback(null, target.address, target.family),
      headers: { 'User-Agent': 'UptimeDesk/1.0', Accept: '*/*' },
      ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
    }, (response) => {
      resolve({ status: response.statusCode ?? 0, location: response.headers.location });
      response.destroy();
    });
    req.once('error', reject);
    req.end();
  });
}

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export async function checkWebsite(input: string, timeoutS: number, resolve: Resolver = (host) => lookup(host, { all: true })):
Promise<Check> {
  const started = performance.now();
  const signal = AbortSignal.timeout(timeoutS * 1_000);
  const result = (reason: Failure | null, status: number | null = null): Check => ({
    ok: reason === null, http_status: status, reason, response_ms: Math.round(performance.now() - started),
  });
  let target = input;
  let lastStatus: number | null = null;
  try {
    for (let redirects = 0; ; redirects++) {
      const url = monitorTarget(target);
      const address = await resolveTarget(url, resolve, signal);
      const { status, location } = await requestHeaders(url, address, signal);
      lastStatus = status;
      if (redirectStatuses.has(status) && location) {
        if (redirects === 5) return result('redirect', status);
        try { target = new URL(location, url).href; } catch { return result('http', status); }
        continue;
      }
      return result(status >= 200 && status < 300 ? null : 'http', status);
    }
  } catch (error) {
    if (signal.aborted) return result('timeout', lastStatus);
    if (error instanceof CheckError) return result(error.reason, lastStatus);
    if (error instanceof InputError) return result('blocked', lastStatus);
    const code = (error as NodeJS.ErrnoException).code ?? '';
    return result(/CERT|TLS|SSL|SELF_SIGNED|VERIFY|ISSUER/.test(code) ? 'tls' : 'connection', lastStatus);
  }
}
