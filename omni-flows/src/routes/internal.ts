/** What omni-core calls at run time (docs/phase-8-wire-contract.md). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { jwtVerify } from 'jose';
import type { Engine } from '../engine/engine.js';
import type { Channel, Contact, InboundMessage } from '../engine/types.js';
import { HttpError } from '../http/errors.js';
import { body, pathId } from '../http/input.js';

export type InternalEngine = Pick<Engine, 'dispatch' | 'event' | 'conversationRuns'>;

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

const CONTACT_FIELDS = ['name', 'email', 'phone', 'city', 'gender'] as const;
const contactOf = (raw: DispatchBody['contact']): Contact =>
  Object.fromEntries(CONTACT_FIELDS.flatMap((key) => (raw?.[key] ? [[key, raw[key]]] : [])));

export function internalRoutes(app: FastifyInstance, engine: InternalEngine, secret: string): void {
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
}
