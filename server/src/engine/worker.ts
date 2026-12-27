import { randomUUID } from 'node:crypto';
import { ServerStopping } from '../errors.ts';
import type { Engine, Job } from './engine.ts';

/** Takes jobs from the queue and does them, several at a time. Any number of processes can do this with the same database. */
export class Worker {
  private readonly engine: Engine;
  private readonly active = new Map<number, { controller: AbortController; done: Promise<void> }>();
  private timer: NodeJS.Timeout | null = null;
  private looking: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(engine: Engine) {
    this.engine = engine;
  }

  start(): void {
    this.engine.onWork = () => this.kick();
    this.timer = setInterval(() => this.kick(), this.engine.deps.config.pollMs);
    this.kick();
  }

  kick(): void {
    if (this.stopped) return;
    if (this.looking) {
      this.again = true;
      return;
    }
    this.looking = this.look()
      .catch((err: unknown) => this.engine.deps.log('error', 'The queue cannot be read', { error: err instanceof Error ? err.message : typeof err }))
      .finally(() => {
        this.looking = null;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  private async look(): Promise<void> {
    while (!this.stopped && this.active.size < this.engine.deps.config.workerConcurrency) {
      const token = randomUUID();
      const job = await this.engine.claim(token);
      if (!job) return;
      const controller = new AbortController();
      const done = this.work(job, token, controller).finally(() => {
        this.active.delete(job.id);
        this.kick();
      });
      this.active.set(job.id, { controller, done });
    }
  }

  private async work(job: Job, token: string, controller: AbortController): Promise<void> {
    // The lease is renewed while the step works. When it is gone, for example after a cancel, the step is stopped.
    const beat = setInterval(() => {
      this.engine.renew(job, token).then(
        (ok) => ok || controller.abort(new Error('The lease is gone')),
        () => undefined,
      );
    }, Math.min(this.engine.deps.config.leaseMs / 3, 2000));
    try {
      await this.engine.perform(job, token, controller.signal);
    } catch (err) {
      this.engine.deps.log('error', 'A job failed', { jobId: job.id, error: err instanceof Error ? (err.stack ?? err.message) : typeof err });
    } finally {
      clearInterval(beat);
      if (this.stopped) await this.engine.release(job, token).catch(() => undefined);
    }
  }

  /** Lets the steps finish for a moment, then stops them. They continue when a worker starts again. */
  async stop(graceMs = 5000): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.engine.onWork = () => undefined;
    await this.looking;
    const all = Promise.allSettled([...this.active.values()].map((a) => a.done));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise((resolve) => (timer = setTimeout(resolve, graceMs)))]);
    clearTimeout(timer);
    for (const a of this.active.values()) a.controller.abort(new ServerStopping());
    await all;
  }
}

/** Does the jobs that are due now, one after another, until none is left. For the example data and for tests. */
export async function drain(engine: Engine, max = 10_000): Promise<number> {
  for (let n = 0; n < max; n++) {
    const token = randomUUID();
    const job = await engine.claim(token);
    if (!job) return n;
    await engine.perform(job, token, new AbortController().signal);
  }
  throw new Error('The queue does not end');
}
