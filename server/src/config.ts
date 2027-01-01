import { readFileSync } from 'node:fs';
import { z } from 'zod';

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false', ''])
    .default('')
    .transform((v) => (v === '' ? fallback : v === 'true'));
const int = (fallback: number, min: number, max: number) =>
  z
    .string()
    .default('')
    .transform((v) => (v.trim() === '' ? fallback : Number(v)))
    .pipe(z.number().int().min(min).max(max));
const hosts = z
  .string()
  .default('')
  .transform((v) => v.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));

const webAddress = (v: string): URL | null => {
  const url = URL.canParse(v) ? new URL(v) : null;
  return url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !url.search && !url.hash ? url : null;
};
const isOrigin = (v: string) => webAddress(v)?.pathname === '/';

/** Secrets that can also come from a file, whose path is in the variable with _FILE at the end. */
const FROM_FILE = ['DATABASE_URL', 'SECRET_KEY', 'SETUP_CODE', 'OIDC_CLIENT_SECRET'];

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  SECRET_KEY: z
    .string()
    .default('')
    .transform((v, ctx) => {
      const key = Buffer.from(v, 'base64');
      if (key.length !== 32) ctx.addIssue({ code: 'custom', message: 'must be 32 bytes in base64, for example from: openssl rand -base64 32' });
      return key;
    }),
  SETUP_CODE: z
    .string()
    .trim()
    .default('')
    // The code opens the whole installation to whoever is first, so one that can be guessed is not taken.
    .refine((v) => v === '' || (v.length >= 16 && v.length <= 100), 'must have 16 to 100 characters, for example from: openssl rand -hex 16'),
  HOST: z.string().default('127.0.0.1'),
  PORT: int(8530, 0, 65_535),
  MODE: z.enum(['all', 'api', 'worker']).default('all'),
  WORKER_CONCURRENCY: int(4, 1, 64),
  COOKIE_SECURE: flag(false),
  TRUST_PROXY: flag(false),
  CLIENT_DIR: z.string().default(''),
  SESSION_IDLE_MINUTES: int(480, 5, 43_200),
  SESSION_MAX_HOURS: int(168, 1, 8760),
  MAX_UPLOAD_MB: int(20, 1, 200),
  RETENTION_DAYS: int(90, 1, 3650),
  SAMPLE_DATA: z.enum(['', 'false', 'en', 'fi']).default(''),
  PUBLIC_URL: z.string().trim().default('').refine((v) => v === '' || isOrigin(v), 'must be an address without a path, such as https://workflows.example.com').transform((v) => v.replace(/\/$/, '')),
  SUMMARY_ORIGIN: z.string().trim().default('').refine((v) => v === '' || isOrigin(v), 'must be one address without a path, such as https://start.example.com').transform((v) => (v ? new URL(v).origin : '')),
  OIDC_ISSUER: z.string().trim().default('').refine((v) => v === '' || webAddress(v) !== null, 'must be an address that begins with https://'),
  OIDC_CLIENT_ID: z.string().trim().default(''),
  OIDC_CLIENT_SECRET: z.string().trim().default(''),
  OIDC_PROVIDER_NAME: z.string().trim().max(60).default(''),
  OIDC_ORGANIZATION: z.string().trim().max(120).default(''),
  OIDC_ALLOW_HTTP: flag(false),
  AUTH_LOCAL_LOGIN: flag(true),
  OUTBOUND_DISABLED: flag(false),
  OUTBOUND_ALLOWED_HOSTS: hosts,
  OUTBOUND_PRIVATE_HOSTS: hosts,
});

export interface Config {
  databaseUrl: string;
  secretKey: Buffer;
  /** The code of the first administrator, or empty: then the server makes one and writes it to the log. */
  setupCode: string;
  host: string;
  port: number;
  mode: 'all' | 'api' | 'worker';
  workerConcurrency: number;
  /** How long a worker holds a job without renewing the lease. */
  leaseMs: number;
  pollMs: number;
  cookieSecure: boolean;
  trustProxy: boolean;
  clientDir: string;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  maxUploadBytes: number;
  retentionDays: number;
  sampleData: '' | 'en' | 'fi';
  /** Single sign-on, or null: then people sign in only with passwords of this application. */
  oidc: OidcConfig | null;
  /** Whether people can sign in with a password of this application. */
  localLogin: boolean;
  /** The address whose page may read the summary with the session of the person, or empty: none. */
  summaryOrigin: string;
  outbound: OutboundConfig;
}

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** What the button of the sign-in page calls the service, or empty. */
  providerName: string;
  /** The name of the organisation that the roles are for, or empty: the only one. */
  organization: string;
  /** The address where people open this application, without a slash at the end. */
  publicUrl: string;
}

export interface OutboundConfig {
  /** No connections out at all, whatever else is set. The sign-in service of single sign-on is not one of these. */
  disabled: boolean;
  /** When not empty, only these hosts. "*.example.com" means the subdomains. */
  allowedHosts: string[];
  /** Hosts that may be at a private address and may use plain HTTP, such as an Ollama server in the same network. */
  privateHosts: string[];
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = Env.safeParse(withFiles(env));
  if (!parsed.success) {
    // Names and reasons only: a value may be a password.
    throw new Error(`Settings are not valid. ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  const e = parsed.data;
  const oidc = oidcOf(e);
  return {
    databaseUrl: e.DATABASE_URL,
    secretKey: e.SECRET_KEY,
    setupCode: e.SETUP_CODE,
    host: e.HOST,
    port: e.PORT,
    mode: e.MODE,
    workerConcurrency: e.WORKER_CONCURRENCY,
    leaseMs: 30_000,
    pollMs: 500,
    // People who come over HTTPS never need the cookies over plain HTTP.
    cookieSecure: e.COOKIE_SECURE || (oidc?.publicUrl.startsWith('https:') ?? false),
    trustProxy: e.TRUST_PROXY,
    clientDir: e.CLIENT_DIR,
    sessionIdleMinutes: e.SESSION_IDLE_MINUTES,
    sessionMaxHours: e.SESSION_MAX_HOURS,
    maxUploadBytes: e.MAX_UPLOAD_MB * 1024 * 1024,
    retentionDays: e.RETENTION_DAYS,
    sampleData: e.SAMPLE_DATA === 'en' || e.SAMPLE_DATA === 'fi' ? e.SAMPLE_DATA : '',
    oidc,
    // Without single sign-on there would be no way in.
    localLogin: oidc === null || e.AUTH_LOCAL_LOGIN,
    summaryOrigin: e.SUMMARY_ORIGIN,
    outbound: { disabled: e.OUTBOUND_DISABLED, allowedHosts: e.OUTBOUND_ALLOWED_HOSTS, privateHosts: e.OUTBOUND_PRIVATE_HOSTS },
  };
}

/** The settings with the contents of the files that they name. */
export function withFiles(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const all = { ...env };
  for (const name of FROM_FILE) {
    const path = env[`${name}_FILE`];
    if (!path) continue;
    if (env[name]) throw new Error(`Settings are not valid. ${name} and ${name}_FILE are both set: keep one of them`);
    try {
      all[name] = readFileSync(path, 'utf8').trim();
    } catch (err) {
      throw new Error(`Settings are not valid. The file of ${name}_FILE cannot be read (${(err as { code?: string }).code ?? 'unknown'})`, { cause: err });
    }
  }
  return all;
}

function oidcOf(e: z.output<typeof Env>): OidcConfig | null {
  const fail = (message: string): never => {
    throw new Error(`Settings are not valid. ${message}`);
  };
  const names = (all: Record<string, string>, set: boolean) => Object.entries(all).filter(([, v]) => (v !== '') === set).map(([k]) => k).join(', ');
  const client = { OIDC_CLIENT_ID: e.OIDC_CLIENT_ID, OIDC_CLIENT_SECRET: e.OIDC_CLIENT_SECRET };
  if (!e.OIDC_ISSUER) {
    const alone = names({ ...client, OIDC_ORGANIZATION: e.OIDC_ORGANIZATION }, true);
    return alone ? fail(`Single sign-on is only half set: ${alone} without OIDC_ISSUER`) : null;
  }
  const missing = names({ ...client, PUBLIC_URL: e.PUBLIC_URL }, false);
  if (missing) fail(`Single sign-on is only half set: OIDC_ISSUER also needs ${missing}`);
  const { protocol, hostname } = new URL(e.OIDC_ISSUER);
  if (protocol === 'http:' && hostname !== 'localhost' && !hostname.endsWith('.localhost') && !e.OIDC_ALLOW_HTTP) {
    fail('OIDC_ISSUER must begin with https://. Set OIDC_ALLOW_HTTP=true only for a network where nobody else can listen');
  }
  return { issuer: e.OIDC_ISSUER, clientId: e.OIDC_CLIENT_ID, clientSecret: e.OIDC_CLIENT_SECRET, providerName: e.OIDC_PROVIDER_NAME, organization: e.OIDC_ORGANIZATION, publicUrl: e.PUBLIC_URL };
}
