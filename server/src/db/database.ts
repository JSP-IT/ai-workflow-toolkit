import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
/** Any fixed number: only one process at a time may migrate a database. */
const MIGRATION_LOCK = 7_301_522;

const { builtins } = pg.types;
const types = new pg.TypeOverrides();
types.setTypeParser(builtins.INT8, Number);
types.setTypeParser(builtins.NUMERIC, Number);

/** Runs queries: the pool itself, or one connection inside a transaction. */
export interface Queryable {
  query<R extends object = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

export interface Db extends Queryable {
  /** Runs fn in a transaction and rolls back on any error. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function connect(options: { url: string; maxConnections?: number; onError?: (err: Error) => void }): Db {
  const pool = new pg.Pool({
    connectionString: options.url,
    max: options.maxConnections ?? 10,
    connectionTimeoutMillis: 10_000,
    application_name: 'ai-workflow-toolkit',
    types,
  });
  pool.on('error', (err) => options.onError?.(err));
  return {
    query: (text, values) => pool.query(text, values),
    async transaction(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query('BEGIN');
        const result = await fn({ query: (text, values) => client.query(text, values) });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        // A connection that cannot even roll back is not given to the next request.
        await client.query('ROLLBACK').catch((e: Error) => (broken = e));
        throw err;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/** The first row, or null. */
export async function one<R extends object>(db: Queryable, text: string, values: unknown[] = []): Promise<R | null> {
  return (await db.query<R>(text, values)).rows[0] ?? null;
}

export async function many<R extends object>(db: Queryable, text: string, values: unknown[] = []): Promise<R[]> {
  return (await db.query<R>(text, values)).rows;
}

/** JSON for a json or jsonb column. PostgreSQL cannot store the character U+0000, which a file's text may have. */
export const json = (v: unknown): string =>
  JSON.stringify(v ?? null, (_key, x: unknown) => (typeof x === 'string' && x.includes('\0') ? x.replaceAll('\0', '') : x));

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export function loadMigrations(dir = MIGRATIONS_DIR): Migration[] {
  return readdirSync(dir)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((f) => ({ version: Number.parseInt(f.slice(0, 3), 10), name: f, sql: readFileSync(join(dir, f), 'utf8') }));
}

/** Applies the migrations that are missing, all in one transaction, and returns their versions. */
export function migrate(db: Db, migrations = loadMigrations()): Promise<number[]> {
  return db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await tx.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const applied = new Set((await many<{ version: number }>(tx, 'SELECT version FROM schema_migrations')).map((r) => r.version));
    const newest = Math.max(0, ...migrations.map((m) => m.version));
    if ([...applied].some((v) => v > newest)) throw new Error('The database belongs to a newer version of the application');
    const done: number[] = [];
    for (const m of migrations.filter((x) => !applied.has(x.version))) {
      await tx.query(m.sql);
      await tx.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
      done.push(m.version);
    }
    return done;
  });
}

/** The name of the constraint that a database error reports, or null for another error. */
export function violatedConstraint(err: unknown): string | null {
  return err instanceof pg.DatabaseError && err.code?.startsWith('23') ? (err.constraint ?? null) : null;
}
