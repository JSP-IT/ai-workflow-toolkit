import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciInit } from 'undici';
import type { OutboundConfig } from './config.ts';

/**
 * The only way out of the server: ESLint refuses fetch and the network modules elsewhere. The address is checked when
 * the connection is made, after the name has been resolved, so a name that changes its address in between gets nowhere.
 * Redirects are never followed and no proxy or cookies are used. The rules are those of webhook-delivery-kit.
 */

export type OutboundCode = 'disabled' | 'dry_run' | 'blocked_host' | 'blocked_address' | 'https_required' | 'bad_url' | 'timeout' | 'network' | 'too_large' | 'cancelled';

export class OutboundError extends Error {
  readonly code: OutboundCode;
  /** False only when it is certain that the request never left. */
  readonly maybeSent: boolean;
  /** The host that a person can allow in the settings of the server, when that would help. */
  readonly details: { host: string } | undefined;

  constructor(code: OutboundCode, message: string, maybeSent = false, host?: string) {
    super(message);
    this.name = 'OutboundError';
    this.code = code;
    this.maybeSent = maybeSent;
    this.details = host === undefined ? undefined : { host };
  }
}

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) blocked.addSubnet(net, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

/** Whether anyone on the internet can have this address. IPv4 inside IPv6 counts as not public. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

const notAllowed = (host: string) => new OutboundError('blocked_address', `The address of ${host} is private, and OUTBOUND_PRIVATE_HOSTS does not have ${host}`, false, host);
const matches = (host: string, patterns: string[]) => patterns.some((p) => (p.startsWith('*.') ? host.endsWith(p.slice(1)) : host === p));
const hostOf = (url: URL) => url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

export interface OutboundRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface OutboundResponse {
  status: number;
  contentType: string;
  retryAfter: string | null;
  text: string;
}

export interface Outbound {
  /** Throws when the settings do not allow this address. The address behind the name is checked later, at connect time. */
  check(url: string): URL;
  request(r: OutboundRequest): Promise<OutboundResponse>;
  /** For libraries that need fetch. The same rules. */
  fetch: typeof globalThis.fetch;
  close(): Promise<void>;
}

/** Refuses everything. A dry run gets this one, so even a mistake in a step cannot reach anything. */
export const refusingOutbound = (code: 'disabled' | 'dry_run'): Outbound => {
  const refuse = () => {
    throw new OutboundError(code, code === 'dry_run' ? 'A dry run does not connect to anything' : 'Outbound connections are turned off');
  };
  return { check: refuse, request: async () => refuse(), fetch: async () => refuse(), close: async () => undefined };
};

function classify(err: unknown, signal?: AbortSignal): OutboundError {
  const chain: { name?: string; code?: string; message?: string }[] = [];
  for (let e = err as { cause?: unknown } | undefined; e && chain.length < 6; e = e.cause as typeof e) {
    if (e instanceof OutboundError) return e;
    chain.push(e as object);
  }
  if (signal?.aborted) return new OutboundError('cancelled', 'Cancelled', true);
  const has = (...codes: string[]) => chain.some((e) => codes.includes(e.code ?? '') || codes.includes(e.name ?? ''));
  if (has('UND_ERR_CONNECT_TIMEOUT')) return new OutboundError('timeout', 'No connection within the time limit');
  if (has('TimeoutError', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT')) return new OutboundError('timeout', 'No complete answer within the time limit', true);
  if (has('ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH')) return new OutboundError('network', 'The server could not be reached');
  const tls = chain.some((e) => /CERT|SSL|TLS/i.test(e.code ?? ''));
  return new OutboundError('network', tls ? 'The secure connection failed' : 'The connection failed', !tls);
}

/**
 * For the sign-in service. Its address is a setting of the server and nothing that a person types in, so it may be in a
 * private network. Plain HTTP only when the setting itself has it.
 */
export function createIssuerFetch(issuer: string): { fetch: typeof globalThis.fetch; close: () => Promise<void> } {
  const agent = new Agent({ connect: { timeout: 10_000 }, connections: 10, headersTimeout: 10_000, bodyTimeout: 10_000, maxResponseSize: 1024 * 1024 });
  const secure = new URL(issuer).protocol === 'https:';
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (secure ? url.protocol !== 'https:' : !['https:', 'http:'].includes(url.protocol)) throw new OutboundError('https_required', 'The sign-in service gave an address without https://');
    return undiciFetch(url, { ...(init as UndiciInit), redirect: 'manual', dispatcher: agent });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, close: () => agent.destroy() };
}

export function createOutbound(config: OutboundConfig, resolve: typeof dnsLookup = dnsLookup): Outbound {
  if (config.disabled) return refusingOutbound('disabled');
  const isPrivateHost = (host: string) => matches(host, config.privateHosts);

  const lookup: LookupFunction = (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (err, found) => {
      const addresses = found as LookupAddress[];
      if (err) return callback(err, '', 0);
      const usable = isPrivateHost(hostname.toLowerCase()) ? addresses : addresses.filter((a) => isPublicAddress(a.address));
      // One private address among public ones is enough to refuse: that is how rebinding looks.
      if (usable.length === 0 || usable.length < addresses.length) {
        return callback(notAllowed(hostname.toLowerCase()) as NodeJS.ErrnoException, '', 0);
      }
      if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, usable);
      else callback(null, usable[0]!.address, usable[0]!.family);
    });
  };
  const agent = new Agent({ connect: { lookup, timeout: 10_000 }, connections: 20, keepAliveTimeout: 5_000 });

  const check = (raw: string): URL => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new OutboundError('bad_url', 'The address is not valid');
    }
    const host = hostOf(url);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) throw new OutboundError('bad_url', 'The address is not valid');
    const isPrivate = isPrivateHost(host);
    if (config.allowedHosts.length > 0 && !isPrivate && !matches(host, config.allowedHosts)) {
      throw new OutboundError('blocked_host', 'The host is not in the list of allowed hosts');
    }
    if (url.protocol === 'http:' && !isPrivate) throw new OutboundError('https_required', `The address must begin with https://, unless OUTBOUND_PRIVATE_HOSTS has ${host}`, false, host);
    if (isIP(host) && !isPrivate && !isPublicAddress(host)) throw notAllowed(host);
    return url;
  };

  const guarded = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = check(input instanceof Request ? input.url : String(input));
    return undiciFetch(url, { ...(init as UndiciInit), redirect: 'manual', dispatcher: agent });
  }) as unknown as typeof globalThis.fetch;

  return {
    check,
    fetch: guarded,
    close: () => agent.destroy(),
    async request(r) {
      const timeout = AbortSignal.timeout(r.timeoutMs);
      const signal = r.signal ? AbortSignal.any([r.signal, timeout]) : timeout;
      const maxBytes = r.maxBytes ?? 5 * 1024 * 1024;
      try {
        const res = await guarded(r.url, {
          method: r.method ?? 'GET',
          headers: { 'User-Agent': 'ai-workflow-toolkit', Accept: 'application/json', ...r.headers },
          ...(r.body === undefined ? {} : { body: r.body }),
          signal,
        });
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of res.body ?? []) {
          size += (chunk as Uint8Array).length;
          if (size > maxBytes) throw new OutboundError('too_large', 'The answer is too large', true);
          chunks.push(chunk as Uint8Array);
        }
        return {
          status: res.status,
          contentType: res.headers.get('content-type') ?? '',
          retryAfter: res.headers.get('retry-after'),
          text: Buffer.concat(chunks).toString('utf8'),
        };
      } catch (err) {
        throw classify(err, r.signal);
      }
    },
  };
}
