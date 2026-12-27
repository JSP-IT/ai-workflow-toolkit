/** An answer that is not a success. The code is stable: the client translates it. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = () => new HttpError(404, 'not_found', 'Not found');
export const conflict = (code: string, message: string, details?: unknown) => new HttpError(409, code, message, details);
export const badRequest = (code: string, message: string, details?: unknown) => new HttpError(400, code, message, details);

/** Why a step failed. `retryable` errors may pass by themselves, such as a busy server. */
export class StepError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly details: unknown;
  /** What was asked for has ended, so another attempt is new work and not the same request again. */
  readonly ended: boolean;

  constructor(code: string, message: string, options: { retryable?: boolean; details?: unknown; ended?: boolean } = {}) {
    super(message);
    this.name = 'StepError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
    this.ended = options.ended ?? code === 'provider_answer';
  }
}

export interface FailedItem {
  /** The place in the list, from 0. */
  index: number;
  code: string;
  message: string;
}

/** Some items of a list failed. The others are ready, and another attempt does only the failed ones. */
export class ItemsError extends StepError {
  readonly output: { items: unknown[]; count: number; failed: FailedItem[] };

  constructor(items: unknown[], errors: Map<number, StepError>) {
    const failed = [...errors].map(([index, e]) => ({ index, code: e.code, message: e.message }));
    const all = [...errors.values()];
    super('items_failed', `${failed.length} of ${items.length} items failed. Item ${failed[0]!.index + 1}: ${failed[0]!.message}`, {
      retryable: all.some((e) => e.retryable), ended: all.some((e) => e.ended), details: { failed: failed.slice(0, 100) },
    });
    this.output = { items, count: items.length, failed };
  }
}

/** Why the steps are stopped when the server stops: they go on after the next start, so what they wait for must not be cancelled. */
export class ServerStopping extends Error {
  constructor() {
    super('The server is stopping');
    this.name = 'ServerStopping';
  }
}
