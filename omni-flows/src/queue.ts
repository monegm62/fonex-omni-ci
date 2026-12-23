import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUE_NAMES = {
  timers: 'omni-flows-timers',
  delays: 'omni-flows-delays',
  resumes: 'omni-flows-resumes',
} as const;

/** Audit entries waiting for omni-core: 12 tries, 5 s doubling, a little under three hours. */
export const AUDIT_QUEUE = 'omni-flows-audit';
const AUDIT_JOB = {
  attempts: 12,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: true,
  // Kept a week for a look, not for ever.
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 1_000 },
} as const;
const CLOSE_DEADLINE_MS = 5_000;

export interface ParsedRedisOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db: number;
  tls?: Record<string, never>;
  maxRetriesPerRequest: null;
}

export function parseRedisUrl(redisUrl: string): ParsedRedisOptions {
  const parsed = new URL(redisUrl);
  const dbPath = parsed.pathname.replace(/^\/+/, '');
  const db = dbPath ? Number.parseInt(dbPath, 10) : 0;

  const opts: ParsedRedisOptions = {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number.parseInt(parsed.port, 10) : 6379,
    db: Number.isFinite(db) && db >= 0 ? db : 0,
    maxRetriesPerRequest: null,
  };
  if (parsed.username) {
    opts.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    opts.password = decodeURIComponent(parsed.password);
  }
  if (parsed.protocol === 'rediss:') {
    opts.tls = {};
  }
  return opts;
}

export interface QueueHandle {
  timers: Queue;
  delays: Queue;
  resumes: Queue;
  /** Holds an audit entry and hands it to `onAudit` until it succeeds. */
  queueAudit: (entry: object) => Promise<unknown>;
  onAudit: (deliver: (entry: never) => Promise<void>, onLost?: (entry: never) => void) => void;
  ping: () => Promise<boolean>;
  close: () => Promise<void>;
}

export function createQueueHandle(redisUrl: string): QueueHandle {
  const connectionOptions = parseRedisUrl(redisUrl) as ConnectionOptions;
  const healthClient = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    enableOfflineQueue: false,
  });
  healthClient.on('error', () => {
    // Handled via ping() return value; avoids unhandled EventEmitter crashes
  });

  const timers = new Queue(QUEUE_NAMES.timers, { connection: connectionOptions });
  const delays = new Queue(QUEUE_NAMES.delays, { connection: connectionOptions });
  const resumes = new Queue(QUEUE_NAMES.resumes, { connection: connectionOptions });
  timers.on('error', () => {});
  delays.on('error', () => {});
  resumes.on('error', () => {});
  const audit = new Queue(AUDIT_QUEUE, { connection: connectionOptions });
  audit.on('error', () => {});
  let auditWorker: Worker | undefined;

  return {
    timers,
    delays,
    resumes,
    queueAudit: (entry) => audit.add('entry', entry, AUDIT_JOB),
    onAudit(deliver, onLost) {
      auditWorker = new Worker(AUDIT_QUEUE, (job) => deliver(job.data as never), {
        connection: connectionOptions,
      });
      auditWorker.on('error', () => {});
      auditWorker.on('failed', (job) => {
        if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) onLost?.(job.data as never);
      });
    },
    async ping(): Promise<boolean> {
      try {
        if (healthClient.status === 'wait') {
          await healthClient.connect();
        }
        const pong = await healthClient.ping();
        return pong === 'PONG';
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      const closing = Promise.allSettled([
        timers.close(),
        delays.close(),
        resumes.close(),
        audit.close(),
        auditWorker?.close(),
        healthClient.quit(),
      ]);
      // With Redis down a worker's close waits for it to come back; shutdown must not.
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(resolve, CLOSE_DEADLINE_MS);
      });
      await Promise.race([closing, deadline]);
      clearTimeout(timer);
    },
  };
}
