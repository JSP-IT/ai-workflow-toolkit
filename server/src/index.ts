import { buildApp } from './app.ts';
import { ssoOrganization } from './auth/link.ts';
import { loadConfig } from './config.ts';
import { connect, migrate, one } from './db/database.ts';
import { Worker } from './engine/worker.ts';
import { addSampleData } from './samples/sample-data.ts';
import { applyRetention } from './services/maintenance.ts';
import { runSchedules } from './services/triggers.ts';
import { VERSION } from './version.ts';

const config = loadConfig(process.env);
const out = (line: string) => process.stdout.write(line);
const db = connect({ url: config.databaseUrl, maxConnections: config.workerConcurrency + 10, onError: (err) => out(`Database connection: ${err.message}\n`) });

// The database may start at the same time and be ready a little later.
for (let attempt = 1; ; attempt++) {
  try {
    const applied = await migrate(db);
    if (applied.length > 0) out(`Database migrations applied: ${applied.join(', ')}\n`);
    break;
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    if (attempt >= 30 || !['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', '57P03'].includes(code)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const app = await buildApp({ config, db, logTo: { write: out } });
const { engine, setupCode } = app.context;
if (config.sampleData) await addSampleData(app.context, config.sampleData);
// Fails now, and not at somebody's first sign-in, when the settings do not tell the organisation.
if (config.oidc && config.mode !== 'worker') await ssoOrganization(db, config.oidc);

const timers: NodeJS.Timeout[] = [];
let worker: Worker | null = null;
if (config.mode !== 'api') {
  worker = new Worker(engine);
  worker.start();
  // Each round starts when the one before has ended.
  const every = (ms: number, name: string, work: () => Promise<unknown>) => {
    let busy = false;
    timers.push(
      setInterval(() => {
        if (busy) return;
        busy = true;
        work()
          .catch((err: unknown) => app.log.error({ error: err instanceof Error ? err.message : typeof err }, `${name} failed`))
          .finally(() => (busy = false));
      }, ms),
    );
  };
  every(5_000, 'Schedules', () => runSchedules(engine));
  every(3_600_000, 'Retention', () => applyRetention(engine));
}

await app.listen({ host: config.host, port: config.port });
app.log.info({ version: VERSION, mode: config.mode }, 'AI Workflow Toolkit is running');
if (config.mode !== 'worker' && config.localLogin && !(await one(db, 'SELECT 1 FROM users LIMIT 1'))) {
  out(config.setupCode ? '\nThe first administrator is made in the browser with the code of the setting SETUP_CODE.\n\n' : `\nThe first administrator is made in the browser with this setup code: ${setupCode}\n\n`);
}

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  timers.forEach(clearInterval);
  await app.close();
  await worker?.stop();
  await app.context.outbound.close();
  await db.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
