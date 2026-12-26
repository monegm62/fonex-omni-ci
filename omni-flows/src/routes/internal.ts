/** What omni-core and omni-ai call at run time (docs/phase-8-wire-contract.md). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { jwtVerify } from 'jose';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { serviceAccountId } from '../code/service-auth.js';
import type { Engine } from '../engine/engine.js';
import type { Channel, Contact, InboundMessage } from '../engine/types.js';
import { HttpError } from '../http/errors.js';
import { body, pathId } from '../http/input.js';
import { runDetail } from '../observe/queries.js';
import { exportPerson, purgePerson } from '../privacy/person.js';
import { stepsQuery } from './observe.js';

export type InternalEngine = Pick<Engine, 'dispatch' | 'event' | 'conversationRuns' | 'agentDecided' | 'agentWaiting'>;

declare module 'fastify' {
  interface FastifyRequest {
    coreAccountId?: number;
  }
}

const int = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const optionalInt = { anyOf: [int, { type: 'null' }] };
const id = { anyOf: [{ type: 'string', minLength: 1, maxLength: 200 }, int] };
/** Chatwoot's own limit on a message. */
const text = { type: 'string', maxLength: 150_000 };
const optionalText = { anyOf: [text, { type: 'null' }] };
/** omni-core may add fields to these; only the named ones are read. */
const open = (properties: object, required: string[] = []) => ({ type: 'object', required, properties });

const message = open(
  {
    text,
    payload: optionalText,
    attachments: { type: 'array', maxItems: 100, items: open({ type: text, url: text }, ['type', 'url']) },
  },
  ['text'],
);
const contact = open({ name: optionalText, email: optionalText, phone: optionalText, city: optionalText, gender: optionalText });

const dispatchSchema = body(
  ['account_id', 'message_id', 'conversation_id', 'channel', 'message', 'may_start'],
  {
    account_id: int,
    message_id: id,
    conversation_id: int,
    contact_id: optionalInt,
    inbox_id: optionalInt,
    channel: { enum: ['web_chat', 'facebook', 'instagram', 'whatsapp'] },
    inbox_channel_id: { anyOf: [text, int, { type: 'null' }] },
    language: optionalText,
    message,
    contact: { anyOf: [contact, { type: 'null' }] },
    may_start: { type: 'boolean' },
  },
);

const eventSchema = body(['account_id', 'event_id', 'event'], {
  account_id: int,
  event_id: id,
  event: { type: 'string', minLength: 1, maxLength: 100 },
  conversation_id: optionalInt,
  contact_id: optionalInt,
  inbox_id: optionalInt,
  data: { type: 'object' },
  /** When it happened in omni-core; optional until it sends it. */
  occurred_at: { type: 'string', format: 'date-time' },
});

interface DispatchBody {
  account_id: number;
  message_id: string | number;
  conversation_id: number;
  contact_id?: number | null;
  inbox_id?: number | null;
  channel: Channel;
  inbox_channel_id?: string | number | null;
  language?: string | null;
  message: { text: string; payload?: string | null; attachments?: InboundMessage['attachments'] };
  contact?: Record<string, string | null> | null;
  may_start: boolean;
}

interface EventBody {
  account_id: number;
  event_id: string | number;
  event: string;
  conversation_id?: number | null;
  contact_id?: number | null;
  inbox_id?: number | null;
  data?: Record<string, unknown>;
  occurred_at?: string;
}

// ad_*: the ad the conversation came from, so a flow can branch on it.
const CONTACT_FIELDS = ['name', 'email', 'phone', 'city', 'gender', 'ad_id', 'ad_title', 'ad_source'] as const;
const contactOf = (raw: DispatchBody['contact']): Contact =>
  Object.fromEntries(CONTACT_FIELDS.flatMap((key) => (raw?.[key] ? [[key, raw[key]]] : [])));

export function internalRoutes(
  app: FastifyInstance,
  engine: InternalEngine,
  secret: string,
  db?: Kysely<Database>,
): void {
  const key = new TextEncoder().encode(secret);

  /** A short-lived HS256 token issued by omni-core. Our own tokens do not open these. */
  async function onRequest(request: FastifyRequest): Promise<void> {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    try {
      const { payload } = await jwtVerify(token ?? '', key, {
        algorithms: ['HS256'],
        issuer: 'omni-core',
        audience: 'omni-flows',
        requiredClaims: ['exp', 'iat'],
        clockTolerance: 10,
        maxTokenAge: '5m',
      });
      request.coreAccountId = Number(payload['account_id']);
    } catch {
      throw new HttpError(401, 'unauthorized', 'A valid omni-core service token is required');
    }
  }

  const ownAccount = (request: FastifyRequest, accountId: number) => {
    if (request.coreAccountId !== accountId) {
      throw new HttpError(403, 'forbidden', 'The token belongs to another account');
    }
    return accountId;
  };

  app.post('/internal/v1/dispatch', { onRequest, schema: { body: dispatchSchema } }, async (request) => {
    const input = request.body as DispatchBody;
    return engine.dispatch({
      accountId: ownAccount(request, input.account_id),
      conversationId: input.conversation_id,
      contactId: input.contact_id ?? null,
      inboxId: input.inbox_id ?? null,
      channel: input.channel,
      inboxChannelId: String(input.inbox_channel_id ?? ''),
      language: input.language ?? '',
      message: {
        id: String(input.message_id),
        text: input.message.text,
        payload: input.message.payload ?? null,
        attachments: input.message.attachments ?? [],
      },
      contact: contactOf(input.contact),
      mayStart: input.may_start,
    });
  });

  app.post('/internal/v1/events', { onRequest, schema: { body: eventSchema } }, async (request, reply) => {
    const input = request.body as EventBody;
    await engine.event({
      accountId: ownAccount(request, input.account_id),
      eventId: String(input.event_id),
      event: input.event,
      conversationId: input.conversation_id ?? null,
      contactId: input.contact_id ?? null,
      inboxId: input.inbox_id ?? null,
      data: input.data ?? {},
      occurredAt: input.occurred_at ? new Date(input.occurred_at) : undefined,
    });
    return reply.code(202).send();
  });

  /** omni-ai's token: it may only say that an approval is over, and ask whether a run still waits. */
  async function fromOmniAi(request: FastifyRequest): Promise<void> {
    const account = await serviceAccountId(request.headers.authorization, secret, 'omni-ai');
    if (account === null) throw new HttpError(401, 'unauthorized', 'A valid omni-ai service token is required');
    request.coreAccountId = account;
  }

  const decidedSchema = body(['account_id', 'conversation_id'], { account_id: int, conversation_id: int });
  app.post(
    '/internal/v1/agent-approvals/decided',
    { onRequest: fromOmniAi, schema: { body: decidedSchema } },
    async (request) => {
      const input = request.body as { account_id: number; conversation_id: number };
      return { resumed: await engine.agentDecided(ownAccount(request, input.account_id), input.conversation_id) };
    },
  );

  const waitQuery = {
    type: 'object',
    required: ['account_id', 'step'],
    additionalProperties: false,
    properties: {
      account_id: { type: 'string', pattern: '^[1-9][0-9]{0,15}$' },
      step: { type: 'string', pattern: '^[1-9][0-9]{0,8}$' },
    },
  };
  /** Before omni-ai runs a held call of a flow: a run that ended must not have it run. */
  app.get(
    '/internal/v1/runs/:runId/agent-wait',
    { onRequest: fromOmniAi, schema: { querystring: waitQuery } },
    async (request) => {
      const query = request.query as { account_id: string; step: string };
      const accountId = ownAccount(request, Number(query.account_id));
      const { runId } = request.params as { runId: string };
      return { waiting: await engine.agentWaiting(accountId, runId, Number(query.step)) };
    },
  );

  const runsQuery = {
    type: 'object',
    required: ['account_id'],
    additionalProperties: false,
    properties: { account_id: { type: 'string', pattern: '^[1-9][0-9]{0,15}$' } },
  };
  app.get('/internal/v1/conversations/:id/runs', { onRequest, schema: { querystring: runsQuery } }, async (request) => {
    const accountId = ownAccount(request, Number((request.query as { account_id: string }).account_id));
    return { items: await engine.conversationRuns(accountId, Number(pathId(request))) };
  });

  if (!db) return;
  const runQuery = {
    ...runsQuery,
    properties: { ...runsQuery.properties, ...stepsQuery.properties },
  };
  /** For omni-core's Inbox, which has already checked that the person may see the conversation. */
  app.get('/internal/v1/conversations/:id/runs/:runId', { onRequest, schema: { querystring: runQuery } }, async (request) => {
    const query = request.query as { account_id: string; steps_page?: string };
    const accountId = ownAccount(request, Number(query.account_id));
    const runId = (request.params as { runId: string }).runId;
    return runDetail(db, accountId, runId, Number(query.steps_page ?? 1), Number(pathId(request)));
  });

  // Export and erase of one person: omni-core calls each until it says that nothing is left.
  const ids = (maxItems: number) => ({ type: 'array', maxItems, items: int });
  const personSchema = body(['account_id', 'conversation_ids'], {
    account_id: int,
    conversation_ids: ids(1_000),
    message_ids: ids(10_000),
    after: { type: 'string', pattern: '^[0-9a-f-]{36}$' },
  });
  interface PersonBody {
    account_id: number;
    conversation_ids: number[];
    message_ids?: number[];
    after?: string;
  }
  app.post('/internal/v1/privacy/export', { onRequest, schema: { body: personSchema } }, async (request) => {
    const input = request.body as PersonBody;
    return exportPerson(db, ownAccount(request, input.account_id), input.conversation_ids, input.after ?? null);
  });
  app.post('/internal/v1/privacy/purge', { onRequest, schema: { body: personSchema } }, async (request) => {
    const input = request.body as PersonBody;
    const accountId = ownAccount(request, input.account_id);
    return { done: await purgePerson(db, accountId, input.conversation_ids, input.message_ids ?? []) };
  });
}
