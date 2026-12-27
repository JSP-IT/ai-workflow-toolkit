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
  outbound: OutboundConfig;
}

export interface OutboundConfig {
  /** No connections out at all, whatever else is set. */
  disabled: boolean;
  /** When not empty, only these hosts. "*.example.com" means the subdomains. */
  allowedHosts: string[];
  /** Hosts that may be at a private address and may use plain HTTP, such as an Ollama server in the same network. */
  privateHosts: string[];
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    // Names and reasons only: a value may be a password.
    throw new Error(`Settings are not valid. ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  const e = parsed.data;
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
    cookieSecure: e.COOKIE_SECURE,
    trustProxy: e.TRUST_PROXY,
    clientDir: e.CLIENT_DIR,
    sessionIdleMinutes: e.SESSION_IDLE_MINUTES,
    sessionMaxHours: e.SESSION_MAX_HOURS,
    maxUploadBytes: e.MAX_UPLOAD_MB * 1024 * 1024,
    retentionDays: e.RETENTION_DAYS,
    sampleData: e.SAMPLE_DATA === 'en' || e.SAMPLE_DATA === 'fi' ? e.SAMPLE_DATA : '',
    outbound: { disabled: e.OUTBOUND_DISABLED, allowedHosts: e.OUTBOUND_ALLOWED_HOSTS, privateHosts: e.OUTBOUND_PRIVATE_HOSTS },
  };
}
