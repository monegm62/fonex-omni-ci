/** A debug session answers whichever process of the service gets the preview chat's message. */
import { EventEmitter } from 'node:events';
import { connect as openSocket, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { createDebugBus, type DebugBus } from '../src/observe/debug-bus.js';
import { createDebugSessions, type DebugSessions } from '../src/observe/sessions.js';
import type { FlowVersion } from '../src/engine/types.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

/** The few commands the bus uses, shared by all connections to it. */
function memoryRedis() {
  const values = new Map<string, string>();
  const channels = new Map<string, Set<EventEmitter>>();
  const connection = () => {
    const self = new EventEmitter();
    setImmediate(() => self.emit('ready'));
    return Object.assign(self, {
      duplicate: connection,
      set: async (key: string, value: string) => void values.set(key, value),
      get: async (key: string) => values.get(key) ?? null,
      del: async (key: string) => Number(values.delete(key)),
      subscribe: async (name: string) => void channels.set(name, (channels.get(name) ?? new Set()).add(self)),
      publish: async (name: string, text: string) => {
        const receivers = [...(channels.get(name) ?? [])];
        setImmediate(() => receivers.forEach((r) => r.emit('message', name, text)));
        return receivers.length;
      },
      disconnect: () => channels.forEach((receivers) => receivers.delete(self)),
    });
  };
  return connection;
}

const url = process.env.REDIS_URL;
const real: Redis[] = [];
const connections = [
  ['in memory', () => memoryRedis()],
  ...(url
    ? [['Redis', () => () => {
        const redis = new Redis(url);
        real.push(redis);
        return redis;
      }] as const]
    : []),
] as const;

const draft: FlowVersion = {
  id: 0, flowId: 1, flowType: 'web_chat', configurations: {}, configurationSchema: [], translations: {},
  graph: graph(
    [
      step('s', 'start'),
      step('q', 'user_input', { question: 'Name?', parameter: 'name' }),
      step('t', 'text', { responses: [{ id: 't', text: 'Hi {{params.name}}', delay: 0 }] }),
    ],
    [edge('s', 'q'), edge('q', 't')],
  ) as unknown as FlowVersion['graph'],
};

describe.each(connections)('two processes, one debug session (%s)', (_name, connect) => {
  const buses: DebugBus[] = [];
  const all: DebugSessions[] = [];
  afterEach(async () => {
    await Promise.all(all.splice(0).map((s) => s.closeAll()));
    buses.splice(0).forEach((b) => b.close());
    real.splice(0).forEach((r) => r.disconnect());
  });

  async function twoProcesses() {
    const connection = connect();
    const world = createWorld({ flows: [] });
    const process = () => {
      const bus = createDebugBus(connection() as unknown as Redis, { answerMs: 300 });
      const sessions = createDebugSessions(world.deps, { bus });
      buses.push(bus);
      all.push(sessions);
      return sessions;
    };
    const [holder, other] = [process(), process()];
    const said: string[] = [];
    const runId = (await holder.start({
      accountId: 1, userId: 101, mode: 'debug', version: draft, event: null, closed: () => {},
      emit: (name, data) => {
        if (name === 'message') said.push(...(data as { items: Array<{ text: string }> }).items.map((i) => i.text));
      },
    }))!;
    await holder.idle();
    return { holder, other, runId, said };
  }

  it('takes the next message through the other process', async () => {
    const { holder, other, runId, said } = await twoProcesses();
    expect(await other.send(runId, 1, 101, { text: 'Sam', payload: null })).toBe(true);
    await holder.idle();
    expect(said).toEqual(['Name?', 'Hi Sam']);
    // The session is over: nobody holds it any more.
    expect(await other.send(runId, 1, 101, { text: 'again', payload: null })).toBe(false);
  });

  it('refuses another person and another workspace there too', async () => {
    const { other, runId, said } = await twoProcesses();
    expect(await other.send(runId, 1, 999, { text: 'x', payload: null })).toBe(false);
    expect(await other.send(runId, 2, 101, { text: 'x', payload: null })).toBe(false);
    expect(said).toEqual(['Name?']);
  });

  it('knows no session of a process that has ended', async () => {
    const { other, runId } = await twoProcesses();
    buses[0]!.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await other.send(runId, 1, 101, { text: 'Sam', payload: null })).toBe(false);
  });
});

describe.skipIf(!url)('a Redis that comes late or goes away for a moment', () => {
  let proxy: Server;
  const sockets = new Set<Socket>();
  const open = (port: number) =>
    new Promise<number>((resolve) => {
      const { hostname, port: to } = new URL(url!);
      proxy = createServer((client) => {
        const redis = openSocket(Number(to || 6379), hostname);
        for (const [from, into] of [[client, redis], [redis, client]] as const) {
          sockets.add(from);
          from.on('error', () => {}).on('close', () => into.destroy());
          from.pipe(into);
        }
      }).listen(port, '127.0.0.1', () => resolve((proxy.address() as AddressInfo).port));
    });
  const shut = () =>
    new Promise<void>((resolve) => {
      proxy.close(() => resolve());
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    });

  it('has the sessions work again, without a restart', async () => {
    // A port that nothing listens on yet.
    const port = await open(0);
    await shut();
    const connection = () => new Redis({ host: '127.0.0.1', port, maxRetriesPerRequest: 2, retryStrategy: () => 50 }).on('error', () => {});
    const [mine, theirs] = [connection(), connection()];
    const [holder, other] = [createDebugBus(mine), createDebugBus(theirs)];
    const got: string[] = [];
    holder.listen(async ({ message }) => got.push(message.text) > 0);
    const say = (text: string) => other.pass({ runId: 'r', accountId: 1, userId: 1, message: { text, payload: null } });
    // Long enough for ioredis to give up on what was asked meanwhile.
    await new Promise((resolve) => setTimeout(resolve, 600));

    await open(port);
    await expect.poll(() => holder.hold('r', 60_000).then(() => true, () => false), { timeout: 5_000 }).toBe(true);
    expect(await say('late')).toBe(true);

    await shut();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await open(port);
    await expect.poll(() => say('again').catch(() => false), { timeout: 8_000 }).toBe(true);
    expect(got[0]).toBe('late');
    expect(got.at(-1)).toBe('again');

    holder.close();
    other.close();
    mine.disconnect();
    theirs.disconnect();
    await shut();
  }, 20_000);
});
