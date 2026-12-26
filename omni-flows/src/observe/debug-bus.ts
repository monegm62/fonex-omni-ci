/**
 * A debug session lives in the process that holds the browser's stream. The preview chat's next message is a
 * request of its own and may reach another process, which hands it over here, through Redis.
 */
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const PREFIX = 'omni-flows:debug:';
/** A message is recorded in milliseconds; a process that takes this long is gone. */
const ANSWER_MS = 5_000;
/** For how long a request waits for a Redis that is just coming back. */
const LISTEN_MS = 2_000;

export interface DebugMessage {
  runId: string;
  accountId: number;
  userId: number;
  message: { text: string; payload: string | null };
}

export interface DebugBus {
  /** Calls `deliver` for the messages of sessions held here. */
  listen(deliver: (message: DebugMessage) => Promise<boolean>): void;
  /** This process holds the session, for at most so long. */
  hold(runId: string, ttlMs: number): Promise<void>;
  drop(runId: string): Promise<void>;
  /** Hands a message to the process that holds the session; false when none does or it refuses. */
  pass(message: DebugMessage): Promise<boolean>;
  close(): void;
}

type Wire = { ask: string; from: string; body: DebugMessage } | { answer: string; ok: boolean };

export function createDebugBus(redis: Redis, { answerMs = ANSWER_MS } = {}): DebugBus {
  const me = randomUUID();
  const asked = new Map<string, (ok: boolean) => void>();
  let deliver: (message: DebugMessage) => Promise<boolean> = async () => false;
  // Subscribing is done on every 'ready': a first one that failed would not be repeated by ioredis.
  const subscriber = redis.duplicate({ autoResubscribe: false });
  let closed = false;
  let heard = false;
  const waiting = new Set<() => void>();
  subscriber.on('error', () => {}); // It connects again by itself.
  subscriber.on('close', () => (heard = false));
  subscriber.on('ready', () => {
    subscriber.subscribe(PREFIX + me).then(
      () => {
        heard = true;
        for (const go of waiting) go();
      },
      () => void (closed || subscriber.disconnect(true)),
    );
  });
  /** Resolves once answers and messages for this process reach it. */
  const listening = () =>
    new Promise<void>((resolve, reject) => {
      if (heard) return resolve();
      const go = () => {
        clearTimeout(late);
        waiting.delete(go);
        resolve();
      };
      const late = setTimeout(() => {
        waiting.delete(go);
        reject(new Error('Redis did not answer'));
      }, LISTEN_MS);
      waiting.add(go);
    });
  subscriber.on('message', (_channel: string, text: string) => {
    const wire = JSON.parse(text) as Wire;
    if ('answer' in wire) return void asked.get(wire.answer)?.(wire.ok);
    void deliver(wire.body)
      .catch(() => false)
      .then((ok) => redis.publish(PREFIX + wire.from, JSON.stringify({ answer: wire.ask, ok } satisfies Wire)))
      .catch(() => {});
  });

  return {
    listen: (handler) => void (deliver = handler),
    async hold(runId, ttlMs) {
      await listening();
      await redis.set(PREFIX + runId, me, 'PX', ttlMs);
    },
    drop: async (runId) => void (await redis.del(PREFIX + runId)),
    async pass(body) {
      const holder = await redis.get(PREFIX + body.runId);
      if (!holder || holder === me) return false;
      await listening();
      const ask = randomUUID();
      return new Promise<boolean>((resolve, reject) => {
        const end = (ok: boolean) => {
          clearTimeout(late);
          asked.delete(ask);
          resolve(ok);
        };
        const late = setTimeout(() => end(false), answerMs);
        asked.set(ask, end);
        redis.publish(PREFIX + holder, JSON.stringify({ ask, from: me, body } satisfies Wire)).then(
          // Nobody listens any more: that process has ended.
          (receivers) => void (receivers === 0 && end(false)),
          (err: Error) => {
            end(false);
            reject(err);
          },
        );
      });
    },
    close() {
      closed = true;
      subscriber.disconnect();
    },
  };
}
