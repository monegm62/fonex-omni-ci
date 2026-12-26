import { describe, expect, it } from 'vitest';
import { createRedisLocks, type LockRedis } from '../src/engine/locks.js';
import { createScheduler, runReleaseJob, runTimerJob, runWakeJob } from '../src/engine/jobs.js';

/** The three commands a lock needs, with a clock the test moves. */
function fakeRedis() {
  const keys = new Map<string, { value: string; expiresAt: number }>();
  let now = 0;
  const live = (key: string) => {
    const entry = keys.get(key);
    return entry && entry.expiresAt > now ? entry : undefined;
  };
  const redis: LockRedis = {
    async set(key, value, _px, ttl) {
      if (live(key)) return null;
      keys.set(key, { value, expiresAt: now + ttl });
      return 'OK';
    },
    async eval(script, _count, key, token, ttl) {
      const entry = live(key);
      if (!entry || entry.value !== token) return 0;
      if (script.includes('pexpire')) entry.expiresAt = now + Number(ttl);
      else keys.delete(key);
      return 1;
    },
  };
  return { redis, keys, advance: (ms: number) => { now += ms; } };
}

describe('redis locks', () => {
  it('lets one holder in at a time, with an expiry', async () => {
    const { redis, keys, advance } = fakeRedis();
    const locks = createRedisLocks(redis, { ttlMs: 1_000 });
    const first = await locks.acquire('1:c7');
    expect(first).not.toBeNull();
    expect(await locks.acquire('1:c7')).toBeNull();
    expect([...keys.keys()]).toEqual(['omni-flows:lock:1:c7']);
    await first!.release();
    const second = await locks.acquire('1:c7');
    expect(second).not.toBeNull();
    // A holder that died is out after the TTL.
    advance(1_001);
    expect(await locks.acquire('1:c7')).not.toBeNull();
  });

  it('never releases a lock somebody else has taken over', async () => {
    const { redis, keys, advance } = fakeRedis();
    const locks = createRedisLocks(redis, { ttlMs: 1_000 });
    const stale = await locks.acquire('k');
    advance(1_001);
    await locks.acquire('k');
    await stale!.release();
    expect(keys.size).toBe(1);
  });

  it('keeps renewing while held', async () => {
    const { redis } = fakeRedis();
    const renewed: string[] = [];
    const locks = createRedisLocks(
      { set: redis.set, eval: async (script, ...rest) => { renewed.push(script); return redis.eval(script, ...rest); } },
      { ttlMs: 30 },
    );
    const lock = await locks.acquire('k');
    await new Promise((resolve) => setTimeout(resolve, 60));
    await lock!.release();
    const count = renewed.length;
    expect(renewed.filter((s) => s.includes('pexpire')).length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(renewed.length).toBe(count);
  });

  it('does not fail the work when Redis is gone at release time', async () => {
    const locks = createRedisLocks({ set: async () => 'OK', eval: async () => { throw new Error('gone'); } });
    const lock = await locks.acquire('k');
    await expect(lock!.release()).resolves.toBeUndefined();
  });
});

describe('delayed jobs', () => {
  const added: Array<{ queue: string; data: unknown; opts: Record<string, unknown> }> = [];
  const queue = (name: string) => ({
    add: async (_job: string, data: object, opts: object) => {
      added.push({ queue: name, data, opts: opts as Record<string, unknown> });
    },
  });
  const scheduler = createScheduler(
    { delays: queue('delays'), timers: queue('timers'), resumes: queue('resumes') },
    () => new Date(1_000),
  );

  it('queues a wake and a timer under ids that make a second add a no-op', async () => {
    await scheduler.wake({ accountId: 1, conversationId: 7 }, new Date(5_000));
    await scheduler.wake({ accountId: 1, runId: 'abc' }, new Date(10));
    await scheduler.timer({ id: 9, accountId: 1 }, new Date(3_000));
    expect(added.map((a) => [a.queue, a.opts['jobId'], a.opts['delay']])).toEqual([
      ['delays', 'wake-1-c7-5000', 4_000],
      ['delays', 'wake-1-rabc-10', 0],
      ['timers', 'timer-1-9-3000', 2_000],
    ]);
    expect(added[0]!.opts['removeOnComplete']).toBe(true);
  });

  it('queues a release that BullMQ retries and a later add can replace', async () => {
    added.length = 3;
    await scheduler.release({ id: 6, accountId: 1 });
    expect(added[3]).toMatchObject({
      queue: 'resumes',
      data: { id: 6, accountId: 1 },
      opts: { jobId: 'release-1-6', attempts: 20, removeOnFail: true },
    });
  });

  it('hands a job to the engine', async () => {
    const seen: unknown[] = [];
    const engine = {
      drive: async (target: unknown) => void seen.push(target),
      fireTimer: async (accountId: number, id: number) => void seen.push([accountId, id]),
      deliverRelease: async (accountId: number, id: number) => void seen.push(['release', accountId, id]),
    };
    await runWakeJob(engine, added[0]!.data);
    await runTimerJob(engine, added[2]!.data);
    await runReleaseJob(engine, { accountId: 1, id: 6 });
    expect(seen).toEqual([{ accountId: 1, conversationId: 7 }, [1, 9], ['release', 1, 6]]);
  });
});
