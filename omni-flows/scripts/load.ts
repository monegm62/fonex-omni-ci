/**
 * Load run of the real engine on PostgreSQL (design 14). About a minute; not part of CI.
 *
 * Two processes: this one plays the customers, a child runs the engine, so that the figures do not
 * include the load script's own work on the engine's thread.
 *
 *   OMNI_FLOWS_TEST_DATABASE_URL=postgres://.../omni_flows_test [REDIS_URL=...] npx tsx scripts/load.ts
 *
 * LOAD_SERVER=1 runs the whole service instead (src/server.ts, needs REDIS_URL): omni-core's requests, tokens and
 * answers go over HTTP, and OMNI_FLOWS_PROCESSES counts. Its queries and its thread are not measured.
 *
 * Every conversation sends two messages: one starts a flow that shows a menu read from a table,
 * one presses it. omni-core is a stub that tells the client when the bot's message reaches it, so the
 * figures hold no network time (the hop between the two processes is in them). Without REDIS_URL the conversation lock is held in this process.
 */
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { performance } from 'node:perf_hooks';
import { SignJWT } from 'jose';
import { sql } from 'kysely';
import { Redis } from 'ioredis';
import { createDb } from '../src/db/client.js';
import { migrateToLatest } from '../src/db/migrate.js';
import { ensureRunStepPartitions } from '../src/db/partitions.js';
import { Engine, type DispatchInput } from '../src/engine/engine.js';
import { KyselyStore } from '../src/engine/kysely-store.js';
import { createRedisLocks } from '../src/engine/locks.js';
import type { CoreClient, Locks } from '../src/engine/ports.js';

const url = process.env.OMNI_FLOWS_TEST_DATABASE_URL ?? '';
if (!/(^|_)test($|_)/.test(new URL(url || 'postgres://x/unset').pathname.slice(1))) {
  throw new Error('Set OMNI_FLOWS_TEST_DATABASE_URL to a database with "test" in its name');
}
const IS_ENGINE = process.argv[2] === 'engine';
const SERVER = process.env.LOAD_SERVER === '1';
const SERVER_PORT = 18_002;
const CORE_PORT = 18_003;
const SECRET = 'load-run-flows-service-token-secret-0123456789';
const ACCOUNT = IS_ENGINE ? Number(process.argv[3]) : 970_000 + Math.floor(Math.random() * 9_999);
/** name, conversations started per second (two messages each), seconds. */
const PACED = [
  ['sustained 50 msg/s', 25, 30],
  ['burst 200 msg/s', 100, 10],
] as const;
const CLOSED = { workers: 50, seconds: 15 };

const handle = createDb(url);
const { db } = handle;

function memoryLocks(): Locks {
  const held = new Set<string>();
  return {
    ping: async () => {},
    async acquire(name) {
      if (held.has(name)) return null;
      held.add(name);
      return { release: async () => void held.delete(name) };
    },
  };
}

async function seed(): Promise<number> {
  const step = (id: string, type: string, settings: object) => ({ id, type, name: id, position: { x: 0, y: 0 }, settings });
  const graph = {
    steps: [
      step('s', 'start', {}),
      step('m', 'dynamic_quick_reply', {
        path: 'config.offers', message: 'Offers', button: { title: '{{item.name}}', description: '', payload: [] },
        item_keys: [{ id: 'k', key: 'reply', value: '{{item.reply}}' }], retry_count: 0, failure_messages: [], intents: [],
      }),
      step('t', 'text', { responses: [{ id: 'r', text: '{{params.reply}}', delay: 0 }] }),
    ],
    edges: [
      { id: '1', source: 's', target: 'm', source_port: 'out' },
      { id: '2', source: 'm', target: 't', source_port: 'out' },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  const flow = await sql<{ id: string }>`
    insert into omni_flows.flows (account_id, name, type, active) values (${ACCOUNT}, 'Load', 'web_chat', true)
    returning id`.execute(db);
  const flowId = flow.rows[0]!.id;
  const version = await sql<{ id: string }>`
    insert into omni_flows.flow_versions (flow_id, account_id, number, graph, configuration_schema, checksum)
    values (${flowId}, ${ACCOUNT}, 1, ${JSON.stringify(graph)}::jsonb,
            ${JSON.stringify([{ key: 'offers', type: 'table' }])}::jsonb, 'load')
    returning id`.execute(db);
  await sql`update omni_flows.flows set live_version_id = ${version.rows[0]!.id} where id = ${flowId}`.execute(db);
  await sql`insert into omni_flows.flow_triggers (account_id, flow_id, trigger_key)
            values (${ACCOUNT}, ${flowId}, 'NEW_MESSAGE')`.execute(db);
  for (const name of ['Gold', 'Silver', 'Bronze']) {
    await sql`insert into omni_flows.flow_table_rows (account_id, flow_id, table_key, data)
              values (${ACCOUNT}, ${flowId}, 'offers', ${JSON.stringify({ name, reply: `${name} offer` })}::jsonb)`.execute(db);
  }
  return Number(flowId);
}

async function cleanUp(): Promise<void> {
  for (const table of ['flow_run_steps', 'flow_runs', 'flow_inbox', 'flow_releases', 'flow_table_rows', 'flow_triggers']) {
    await sql`delete from ${sql.table(`omni_flows.${table}`)} where account_id = ${ACCOUNT}`.execute(db).catch(() => {});
  }
  await sql`delete from omni_flows.flows where account_id = ${ACCOUNT}`.execute(db);
}

type ToClient = { answered: number } | { dispatched: number; ms: number } | { ready: true } | { done: Summary };
interface Summary {
  queries: number;
  /** Of the busiest 5 seconds: the engine thread's share of a core, and what a query cost it to wait for. */
  busiest: { loop: number; queryMs: number };
  errors: string[];
}

/** The child: the engine alone on its thread. */
async function engineProcess(): Promise<void> {
  const tell = (message: ToClient) => process.send!(message);
  let queries = 0;
  let queryMs = 0;
  const busiest = { loop: 0, queryMs: 0 };
  let seen = { queries: 0, queryMs: 0, loop: performance.eventLoopUtilization() };
  setInterval(() => {
    const loop = performance.eventLoopUtilization();
    const used = performance.eventLoopUtilization(loop, seen.loop).utilization;
    if (used > busiest.loop) {
      Object.assign(busiest, { loop: used, queryMs: (queryMs - seen.queryMs) / Math.max(1, queries - seen.queries) });
    }
    seen = { queries, queryMs, loop };
  }, 5_000).unref();
  handle.pool.on('connect', (client) => {
    const query = client.query.bind(client) as (...args: unknown[]) => unknown;
    client.query = ((...args: unknown[]) => {
      queries++;
      const start = performance.now();
      const answer = query(...args);
      const done = () => void (queryMs += performance.now() - start);
      if (answer instanceof Promise) answer.then(done, done);
      return answer;
    }) as typeof client.query;
  });
  const core: CoreClient = {
    async messages({ conversationId }) {
      tell({ answered: conversationId });
    },
    conversation: async () => Promise.reject(new Error('not used')),
    action: async () => ({}),
    lookups: async () => [],
    release: async () => {},
  };
  const redis = process.env.REDIS_URL ? new Redis(process.env.REDIS_URL) : undefined;
  const errors: string[] = [];
  const engine = new Engine({
    store: new KyselyStore(db),
    locks: redis ? createRedisLocks(redis) : memoryLocks(),
    core,
    scheduler: { wake: async () => {}, timer: async () => {}, release: async () => {} },
    http: { request: async () => ({ status: 200, headers: {}, body: '' }) },
    log: (line) => errors.push(line),
  });
  process.on('message', (message: DispatchInput | 'stop') => {
    if (message === 'stop') {
      void engine.idle().then(async () => {
        tell({ done: { queries, errors, busiest } });
        redis?.disconnect();
        await handle.close();
        process.disconnect();
      });
      return;
    }
    const start = performance.now();
    engine.dispatch(message).then(
      () => tell({ dispatched: message.conversationId, ms: performance.now() - start }),
      (err: Error) => errors.push(err.message),
    );
  });
  tell({ ready: true });
}

/** Who waits for the next bot message of a conversation. */
const waiting = new Map<number, () => void>();
const decisions: number[] = [];
let nextConversation = 0;
let lost = 0;
let child: ChildProcess | undefined;
let stub: Server | undefined;
let refused = 0;
let doubled = 0;
const batches = new Set<string>();
let token = '';

/** What omni-core asks, over HTTP. */
async function post(input: DispatchInput): Promise<void> {
  const began = performance.now();
  const response = await fetch(`http://127.0.0.1:${SERVER_PORT}/internal/v1/dispatch`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      account_id: input.accountId, conversation_id: input.conversationId, contact_id: input.contactId,
      inbox_id: input.inboxId, channel: input.channel, inbox_channel_id: input.inboxChannelId, language: input.language,
      message_id: input.message.id, message: { text: input.message.text }, may_start: input.mayStart,
    }),
  });
  const body = (await response.json()) as { status?: string };
  decisions.push(performance.now() - began);
  if (response.status !== 200 || body.status !== 'handled') refused++;
}

/** omni-core's side: takes a bot's messages and says that every company is active. */
async function startService(): Promise<void> {
  token = await new SignJWT({ account_id: ACCOUNT })
    .setProtectedHeader({ alg: 'HS256' }).setIssuer('omni-core').setAudience('omni-flows')
    .setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode(SECRET));
  stub = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk)).on('end', () => {
      if (request.url!.endsWith('/messages')) {
        const sent = JSON.parse(text) as { conversation_id: number; batch_id: string };
        if (batches.has(sent.batch_id)) doubled++;
        batches.add(sent.batch_id);
        waiting.get(sent.conversation_id)?.();
      }
      response.setHeader('content-type', 'application/json').end('{"active":true}');
    });
  }).listen(CORE_PORT);
  child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env, PORT: String(SERVER_PORT), DATABASE_URL: url, NODE_ENV: 'development',
      OMNI_CORE_URL: `http://127.0.0.1:${CORE_PORT}`, OMNI_FLOWS_SERVICE_TOKEN_SECRET: SECRET,
    },
  });
  for (let tries = 0; ; tries++) {
    if (await fetch(`http://127.0.0.1:${SERVER_PORT}/v1/info`).then(() => true, () => false)) break;
    if (tries > 100) throw new Error('the service did not start');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Milliseconds from sending a message to the engine to the bot's message at omni-core. */
async function send(conversationId: number, id: string, text: string): Promise<number> {
  const answered = new Promise<boolean>((resolve) => {
    const giveUp = setTimeout(() => resolve(false), 30_000);
    waiting.set(conversationId, () => {
      clearTimeout(giveUp);
      resolve(true);
    });
  });
  const start = performance.now();
  const input: DispatchInput = {
    accountId: ACCOUNT, conversationId, contactId: 1, inboxId: 1, channel: 'web_chat', inboxChannelId: '1',
    language: 'en', message: { id, text, payload: null, attachments: [] }, contact: {}, mayStart: true,
  };
  if (SERVER) await post(input);
  else child!.send(input);
  if (!(await answered)) lost++;
  return performance.now() - start;
}

async function conversation(starts: number[], resumes: number[]): Promise<void> {
  const id = ++nextConversation;
  starts.push(await send(id, `a${id}`, 'hi'));
  resumes.push(await send(id, `b${id}`, 'Silver'));
}

const p95 = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]!) : NaN;
};

function report(name: string, starts: number[], resumes: number[], seconds: number): void {
  const messages = starts.length + resumes.length;
  console.log(
    `${name}: ${messages} messages in ${seconds.toFixed(1)} s = ${(messages / seconds).toFixed(0)}/s; ` +
      `p95 dispatch ${p95(decisions.splice(0))} ms; p95 message to first step's reply ${p95(starts)} ms (new flow), ${p95(resumes)} ms (resumed)`,
  );
}

async function paced(name: string, perSecond: number, seconds: number): Promise<void> {
  const starts: number[] = [];
  const resumes: number[] = [];
  const running: Array<Promise<void>> = [];
  const began = performance.now();
  for (let i = 0; i < perSecond * seconds; i++) {
    const due = began + (i * 1_000) / perSecond;
    const early = due - performance.now();
    if (early > 1) await new Promise((resolve) => setTimeout(resolve, early));
    running.push(conversation(starts, resumes));
  }
  await Promise.all(running);
  report(name, starts, resumes, (performance.now() - began) / 1_000);
}

async function closed(): Promise<void> {
  const starts: number[] = [];
  const resumes: number[] = [];
  const began = performance.now();
  const end = began + CLOSED.seconds * 1_000;
  await Promise.all(
    Array.from({ length: CLOSED.workers }, async () => {
      while (performance.now() < end) await conversation(starts, resumes);
    }),
  );
  report(`as fast as ${CLOSED.workers} conversations at once allow`, starts, resumes, (performance.now() - began) / 1_000);
}

async function clientProcess(): Promise<void> {
  await migrateToLatest(db);
  await ensureRunStepPartitions(db, new Date());
  await seed();
  if (SERVER) {
    await startService();
    console.log(`the whole service over HTTP, processes: ${process.env.OMNI_FLOWS_PROCESSES ?? 1}`);
    for (const [name, perSecond, seconds] of PACED) await paced(name, perSecond, seconds);
    await closed();
    console.log(`unanswered: ${lost}; refused: ${refused}; sent twice: ${doubled}; conversations: ${nextConversation}, bot messages: ${batches.size}`);
    return;
  }
  const engine = (child = fork(process.argv[1]!, ['engine', String(ACCOUNT)]));
  let ready: () => void;
  let done: (summary: Summary) => void;
  const started = new Promise<void>((resolve) => (ready = resolve));
  const finished = new Promise<Summary>((resolve) => (done = resolve));
  engine.on('message', (message: ToClient) => {
    if ('answered' in message) waiting.get(message.answered)?.();
    else if ('dispatched' in message) decisions.push(message.ms);
    else if ('ready' in message) ready();
    else done(message.done);
  });
  await started;
  console.log(`lock: ${process.env.REDIS_URL ? 'Redis' : 'in the engine process (no REDIS_URL)'}; omni-core: stub`);
  for (const [name, perSecond, seconds] of PACED) await paced(name, perSecond, seconds);
  await closed();
  engine.send('stop');
  const { queries, errors, busiest } = await finished;
  console.log(`queries per message: ${(queries / (nextConversation * 2)).toFixed(1)}`);
  console.log(`busiest 5 s: engine thread ${(busiest.loop * 100).toFixed(0)}%, a query ${busiest.queryMs.toFixed(1)} ms`);
  console.log(`unanswered: ${lost}; errors: ${errors.length}${errors.length ? ` (first: ${errors[0]})` : ''}`);
}

if (IS_ENGINE) {
  await engineProcess();
} else {
  try {
    await clientProcess();
  } finally {
    child?.kill();
    stub?.close();
    stub?.closeAllConnections();
    await cleanUp();
    await handle.close();
  }
}
