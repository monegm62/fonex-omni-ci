import { Queue, type ConnectionOptions } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUE_NAMES = {
  timers: 'omni-flows-timers',
  delays: 'omni-flows-delays',
  resumes: 'omni-flows-resumes',
} as const;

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

  return {
    timers,
    delays,
    resumes,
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
      await Promise.allSettled([
        timers.close(),
        delays.close(),
        resumes.close(),
        healthClient.quit(),
      ]);
    },
  };
}
