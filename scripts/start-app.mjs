// Starts the real server on a fresh database, for the browser tests and the screenshots.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('..', import.meta.url));
export const DATABASE_SERVER = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:8539/postgres';

async function admin(work) {
  const client = new pg.Client({ connectionString: DATABASE_SERVER });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
}

/** sample: '', 'en' or 'fi'. The result has the address, the setup code, and restart() and stop(). */
export async function startApp({ port, sample = '', env = {} }) {
  const name = `awt_browser_${port}_${randomBytes(4).toString('hex')}`;
  await admin((c) => c.query(`CREATE DATABASE ${name}`));
  const database = new URL(DATABASE_SERVER);
  database.pathname = `/${name}`;
  const settings = {
    ...process.env, DATABASE_URL: database.href, SECRET_KEY: randomBytes(32).toString('base64'), HOST: '127.0.0.1', PORT: String(port), CLIENT_DIR: `${root}client/dist`, SAMPLE_DATA: sample, ...env,
  };
  const url = `http://127.0.0.1:${port}`;
  let child;
  let output = '';
  const start = async () => {
    output = '';
    child = spawn(process.execPath, ['server/src/index.ts'], { cwd: root, env: settings, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    for (let i = 0; i < 300; i++) {
      if (child.exitCode !== null) throw new Error(`The server ended:\n${output}`);
      if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`The server did not start:\n${output}`);
  };
  const halt = (signal) =>
    new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill(signal);
    });
  await start();
  return {
    url,
    setupCode: () => /setup code: (\S+)/.exec(output)?.[1],
    output: () => output,
    restart: async (signal = 'SIGTERM') => {
      await halt(signal);
      await start();
    },
    stop: async () => {
      await halt('SIGTERM');
      await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    },
  };
}
