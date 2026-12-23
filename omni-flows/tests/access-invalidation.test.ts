import { EventEmitter } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { listenForAccessInvalidation, type Subscriber } from '../src/access-invalidation.js';
import type { AuthenticatedActor } from '../src/auth.js';
import { WorkspaceAccessClient, type WorkspaceAccessFetchResponse } from '../src/workspace.js';
import { setupApp } from './helpers/auth.js';

const ACTOR: AuthenticatedActor = { subject: 'sub-9', email: 'a@demo.local', role: 'admin' };
const OTHER: AuthenticatedActor = { subject: 'sub-10', email: 'b@demo.local', role: 'admin' };

/** sub-9 is user 77 and sub-10 is user 78, in every workspace. */
function accessClient(beforeAnswer?: (call: number) => void) {
  const calls: string[] = [];
  const client = new WorkspaceAccessClient({
    omniCoreUrl: 'http://core.test',
    oidcIssuer: 'https://auth.example.com/realms/fonex-omni',
    serviceTokenSecret: 'test-service-secret-for-workspace-access',
    fetcher: async (url): Promise<WorkspaceAccessFetchResponse> => {
      const sub = new URL(url).searchParams.get('sub') ?? '';
      calls.push(sub);
      beforeAnswer?.(calls.length);
      const userId = sub === 'sub-9' ? 77 : 78;
      return { status: 200, json: async () => ({ account_id: 5, user_id: userId, role: 'admin' }) };
    },
  });
  return { client, calls };
}

class FakeRedis extends EventEmitter implements Subscriber {
  subscribed: string[] = [];
  failSubscribe = false;
  disconnects: (boolean | undefined)[] = [];
  async subscribe(...channels: string[]) {
    if (this.failSubscribe) throw new Error('NOPERM');
    this.subscribed = channels;
  }
  disconnect(reconnect?: boolean) {
    this.disconnects.push(reconnect);
  }
}

function listening(client: WorkspaceAccessClient) {
  const redis = new FakeRedis();
  const log = vi.fn();
  const stop = listenForAccessInvalidation('redis://x', client, log, () => redis);
  const send = (body: unknown) =>
    redis.emit('message', 'alfred:omni:access:invalidate', JSON.stringify(body));
  return { redis, log, stop, send };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('access invalidation', () => {
  it('subscribes to both channel names and drops the named member only', async () => {
    const { client, calls } = accessClient();
    const { redis, send } = listening(client);
    redis.emit('ready');
    await tick();
    // redis-namespace in omni-core publishes under "alfred:".
    expect(redis.subscribed).toEqual(['omni:access:invalidate', 'alfred:omni:access:invalidate']);

    await client.resolve(ACTOR, 5);
    await client.resolve(OTHER, 5);
    send({ account_id: 6, user_id: 77 });
    await client.resolve(ACTOR, 5);
    expect(calls).toEqual(['sub-9', 'sub-10']);

    send({ account_id: 5, user_id: 77, reason: 'removed', at: 'x' });
    await client.resolve(ACTOR, 5);
    await client.resolve(OTHER, 5);
    expect(calls).toEqual(['sub-9', 'sub-10', 'sub-9']);
  });

  it('logs a malformed message once and ignores it', async () => {
    const { client, calls } = accessClient();
    const { redis, log, send } = listening(client);
    await client.resolve(ACTOR, 5);
    redis.emit('message', 'omni:access:invalidate', 'not json');
    for (const body of [null, [1], {}, { account_id: 5, user_id: '77' }, { account_id: 5, user_id: 0 }]) {
      send(body);
    }
    await client.resolve(ACTOR, 5);
    expect(calls).toHaveLength(1);
    expect(log.mock.calls).toEqual(Array(6).fill(['Ignored a malformed access invalidation message']));
  });

  it('drops everything once subscribed again after a lost connection', async () => {
    const { client, calls } = accessClient();
    const { redis, log } = listening(client);
    redis.emit('ready');
    await tick();
    await client.resolve(ACTOR, 5);
    redis.emit('error', new Error('ECONNRESET'));
    redis.emit('error', new Error('ECONNREFUSED'));
    await client.resolve(ACTOR, 5);
    expect(calls).toHaveLength(1);
    redis.emit('ready');
    await tick();
    await client.resolve(ACTOR, 5);
    expect(calls).toHaveLength(2);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('reconnects when the subscription is refused, and stops without reconnecting', async () => {
    const { client } = accessClient();
    const { redis, log, stop } = listening(client);
    redis.failSubscribe = true;
    redis.emit('ready');
    await tick();
    redis.emit('ready');
    await tick();
    expect(redis.disconnects).toEqual([true, true]);
    expect(log.mock.calls).toEqual([['Access invalidation is not listening: subscribe failed']]);
    stop();
    redis.emit('ready');
    await tick();
    expect(redis.disconnects).toEqual([true, true, undefined]);
  });

  it.each([77, 99])('does not cache a lookup that was in flight (user %i)', async (userId) => {
    let publish: (body: unknown) => void = () => {};
    const { client, calls } = accessClient((call) => {
      if (call === 1) publish({ account_id: 5, user_id: userId });
    });
    publish = listening(client).send;
    await client.resolve(ACTOR, 5);
    await client.resolve(ACTOR, 5);
    expect(calls).toHaveLength(2);
  });

  it('the app starts, answers and closes promptly without Redis', async () => {
    const started = Date.now();
    const { app, headersFor } = await setupApp({ accessInvalidationUrl: 'redis://127.0.0.1:1/0' });
    const res = await app.inject({ url: '/v1/platforms/x/steps', headers: await headersFor() });
    expect(res.statusCode).toBe(404);
    await app.close();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

/** Enough of a Redis server (RESP3) for one subscriber. */
async function redisStub() {
  const bulk = (s: string) => `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
  const sockets: Socket[] = [];
  let subscribed = false;
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => {});
    socket.on('data', (data) => {
      for (const command of data.toString().split(/^\*/m).filter(Boolean)) {
        const [name = '', ...args] = command.split('\r\n').filter((_, i) => i > 0 && i % 2 === 0);
        if (name.toUpperCase() === 'SUBSCRIBE') {
          args.forEach((c, i) => socket.write(`>3\r\n${bulk('subscribe')}${bulk(c)}:${i + 1}\r\n`));
          subscribed = true;
        } else if (name.toUpperCase() === 'HELLO') socket.write(`%1\r\n${bulk('proto')}:3\r\n`);
        else if (name.toUpperCase() === 'INFO') socket.write(bulk('loading:0\r\n'));
        else socket.write('+OK\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `redis://127.0.0.1:${(server.address() as AddressInfo).port}/2`,
    subscribed: () => subscribed,
    publish: (channel: string, message: string) =>
      sockets.at(-1)?.write(`>3\r\n${bulk('message')}${bulk(channel)}${bulk(message)}`),
    close: () => {
      sockets.forEach((s) => s.destroy());
      server.close();
    },
  };
}

describe('a removed member', () => {
  it('is refused by the running app within a second of the message', async () => {
    const redis = await redisStub();
    let removed = false;
    const { app, headersFor } = await setupApp({
      accessInvalidationUrl: redis.url,
      workspaceFetcher: async () => ({
        status: removed ? 404 : 200,
        json: async () => ({ account_id: 1, user_id: 101, role: 'admin' }),
      }),
    });
    const headers = await headersFor();
    const status = async () =>
      (await app.inject({ url: '/v1/platforms/x/steps', headers })).statusCode;
    try {
      await vi.waitFor(() => expect(redis.subscribed()).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 100)); // the clear that follows it
      expect(await status()).toBe(404); // past the guard: the channel type is unknown
      removed = true;
      expect(await status()).toBe(404); // still cached
      redis.publish('alfred:omni:access:invalidate', '{"account_id":1,"user_id":101}');
      await vi.waitFor(async () => expect(await status()).toBe(403), { timeout: 1_000 });
    } finally {
      await app.close();
      redis.close();
    }
  });
});

describe('the collaborator role from omni-core', () => {
  it('is refused like a non-member, not treated as an unavailable service', async () => {
    const { app, headersFor } = await setupApp({
      workspaceFetcher: async () => ({
        status: 200,
        json: async () => ({ account_id: 1, user_id: 101, role: 'collaborator' }),
      }),
    });
    const res = await app.inject({ url: '/v1/platforms/x/steps', headers: await headersFor() });
    expect(res.statusCode).toBe(403);
    // Not merely below this route's role: below Agent too.
    expect(res.json().message).toBe('Access to requested workspace denied');
    await app.close();
  });
});
