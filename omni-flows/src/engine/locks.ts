/**
 * One activation per conversation: `SET NX PX` with a token of its own, renewed while the work
 * lasts. It can still be lost (a stalled process), so every save also carries the Postgres fence.
 */
import { randomUUID } from 'node:crypto';
import type { Locks } from './ports.js';

const PREFIX = 'omni-flows:lock:';
const DEFAULT_TTL_MS = 30_000;
/** Well inside omni-core's two seconds for a dispatch. */
const DEFAULT_PING_MS = 500;
/** Only the holder may touch its key. */
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end return 0`;

export interface LockRedis {
  ping(): Promise<unknown>;
  set(key: string, value: string, px: 'PX', ttlMs: number, nx: 'NX'): Promise<unknown>;
  eval(script: string, keys: number, key: string, ...args: Array<string | number>): Promise<unknown>;
}

export function createRedisLocks(
  redis: LockRedis,
  { ttlMs = DEFAULT_TTL_MS, pingMs = DEFAULT_PING_MS } = {},
): Locks {
  return {
    async ping() {
      let timer: NodeJS.Timeout | undefined;
      // ioredis queues commands while it reconnects, so a lost Redis hangs rather than fails.
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Redis did not answer')), pingMs);
      });
      try {
        await Promise.race([redis.ping(), late]);
      } finally {
        clearTimeout(timer);
      }
    },

    async acquire(name) {
      const key = PREFIX + name;
      const token = randomUUID();
      if ((await redis.set(key, token, 'PX', ttlMs, 'NX')) !== 'OK') return null;
      // A missed renewal is not an error here: the fence refuses a late writer.
      const renew = setInterval(() => void redis.eval(RENEW, 1, key, token, ttlMs).catch(() => {}), ttlMs / 3);
      renew.unref();
      return {
        async release() {
          clearInterval(renew);
          // With Redis gone the key expires by itself.
          await redis.eval(RELEASE, 1, key, token).catch(() => {});
        },
      };
    },
  };
}
