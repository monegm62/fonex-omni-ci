import { Redis } from 'ioredis';

/**
 * Drops cached workspace access when omni-core changes a member's role or removes them
 * (Phase 11 design §8).
 */

// The plain name is the one in the design. omni-core publishes through redis-namespace, which
// is expected to put "alfred:" in front of it, so both are subscribed. Pub/sub ignores the database
// number of the URL.
const CHANNELS = ['omni:access:invalidate', 'alfred:omni:access:invalidate'];
const RETRY_MS = 1_000;

export interface AccessCache {
  invalidate: (accountId: number, userId: number) => void;
  clear: () => void;
}

/** The part of an ioredis connection used here. */
export interface Subscriber {
  on: (event: string, listener: (...args: string[]) => void) => unknown;
  subscribe: (...channels: string[]) => Promise<unknown>;
  disconnect: (reconnect?: boolean) => void;
}

const connectRedis = (url: string): Subscriber =>
  // Subscribing is done on every 'ready', so that the cache is cleared only once it is in place.
  new Redis(url, { autoResubscribe: false, retryStrategy: () => RETRY_MS });

function isId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function parseMember(message: string): [number, number] | null {
  try {
    const body = JSON.parse(message) as { account_id?: unknown; user_id?: unknown } | null;
    const accountId = body?.account_id;
    const userId = body?.user_id;
    return isId(accountId) && isId(userId) ? [accountId, userId] : null;
  } catch {
    return null;
  }
}

/** Listens until the returned function is called. Never blocks or fails its caller. */
export function listenForAccessInvalidation(
  redisUrl: string,
  cache: AccessCache,
  log: (line: string) => void,
  connect: (url: string) => Subscriber = connectRedis,
): () => void {
  const client = connect(redisUrl);
  let stopped = false;
  let lost = false;

  client.on('error', () => {
    if (!lost) log('Access invalidation is not listening: Redis connection error');
    lost = true;
  });
  client.on('ready', () => {
    if (stopped) return;
    client.subscribe(...CHANNELS).then(
      () => {
        cache.clear(); // messages may have been missed while not subscribed
        lost = false;
      },
      () => {
        if (stopped) return;
        if (!lost) log('Access invalidation is not listening: subscribe failed');
        lost = true;
        client.disconnect(true);
      },
    );
  });
  client.on('message', (_channel, message = '') => {
    const member = parseMember(message);
    if (member) cache.invalidate(...member);
    else log('Ignored a malformed access invalidation message');
  });

  return () => {
    stopped = true;
    client.disconnect();
  };
}
