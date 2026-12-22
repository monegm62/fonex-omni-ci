import { describe, expect, it, vi } from 'vitest';

const added = vi.fn(async () => undefined);
type Listener = (job: { data: unknown; attemptsMade: number; opts: { attempts?: number } }) => void;
const workers: Array<{
  name: string;
  run: (job: { data: unknown }) => Promise<void>;
  on: Record<string, Listener>;
}> = [];
/** Redis down: the worker's close never comes back. */
let hang = false;

vi.mock('bullmq', () => ({
  Queue: class {
    add = added;
    on() {}
    async close() {}
  },
  Worker: class {
    listeners: Record<string, Listener> = {};
    constructor(name: string, run: (job: { data: unknown }) => Promise<void>) {
      workers.push({ name, run, on: this.listeners });
    }
    on(event: string, listener: Listener) {
      this.listeners[event] = listener;
    }
    close() {
      return hang ? new Promise(() => {}) : Promise.resolve();
    }
  },
}));

const { AUDIT_QUEUE, createQueueHandle } = await import('../src/queue.js');

describe('audit retry queue', () => {
  it('retries with backoff and hands each job to the delivery function', async () => {
    const handle = createQueueHandle('redis://127.0.0.1:6379/0');
    const deliver = vi.fn(async () => {});
    handle.onAudit(deliver);
    await handle.queueAudit({ action: 'flows.flow.created' });

    expect(added).toHaveBeenCalledWith(
      'entry',
      { action: 'flows.flow.created' },
      {
        attempts: 12,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: { age: 7 * 24 * 60 * 60, count: 1_000 },
      },
    );
    expect(workers[0].name).toBe(AUDIT_QUEUE);
    await workers[0].run({ data: { id: 1 } });
    expect(deliver).toHaveBeenCalledWith({ id: 1 });
  });

  it('reports an entry only when its last attempt has failed', () => {
    const lost = vi.fn();
    createQueueHandle('redis://127.0.0.1:6379/0').onAudit(async () => {}, lost);
    const failed = workers.at(-1)!.on.failed;

    failed({ data: { id: 1 }, attemptsMade: 11, opts: { attempts: 12 } });
    expect(lost).not.toHaveBeenCalled();
    failed({ data: { id: 1 }, attemptsMade: 12, opts: { attempts: 12 } });
    expect(lost).toHaveBeenCalledWith({ id: 1 });
  });

  it('closes within five seconds when Redis never answers', async () => {
    const handle = createQueueHandle('redis://127.0.0.1:6379/0');
    handle.onAudit(async () => {});
    hang = true;
    vi.useFakeTimers();
    try {
      let closed = false;
      void handle.close().then(() => (closed = true));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(closed).toBe(true);
    } finally {
      vi.useRealTimers();
      hang = false;
    }
  });
});
