/** Design 8.7: requests a second per API key, and the signatures already used. */

export interface WebhookGuard {
  /** Requests with this key in the current second, this one included. */
  hit(keyId: string): Promise<number>;
  /** False when the mark is there already. */
  claim(mark: string, seconds: number): Promise<boolean>;
  /** For a request that started nothing, so that its sender can try again. */
  release(mark: string): Promise<void>;
}

export interface GuardRedis {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  set(key: string, value: string, ex: 'EX', seconds: number, nx: 'NX'): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

const PREFIX = 'omni-flows:webhook:';

export function createRedisWebhookGuard(redis: GuardRedis): WebhookGuard {
  return {
    async hit(keyId) {
      const key = `${PREFIX}rate:${keyId}:${Math.floor(Date.now() / 1_000)}`;
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, 2);
      return count;
    },
    claim: async (mark, seconds) => (await redis.set(PREFIX + mark, '1', 'EX', seconds, 'NX')) === 'OK',
    release: async (mark) => void (await redis.del(PREFIX + mark)),
  };
}
