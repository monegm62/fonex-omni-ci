/**
 * Design 8.7: the public way to start a flow, `/flows/webhooks/{flow_id}[/{name}]` outside nginx.
 * No user signs in here: an API key of the workspace, sent as a bearer token or used to sign the
 * body. One answer for every refusal, so that nobody learns which flows or keys exist.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import type { Engine } from '../engine/engine.js';
import { HttpError } from '../http/errors.js';
import { assertSafe } from '../http/input.js';
import { decryptString } from '../secret-box.js';
import type { WebhookGuard } from '../webhooks/guard.js';

export interface Webhooks {
  engine: Pick<Engine, 'webhook'>;
  guard: WebhookGuard;
}

const BODY_LIMIT = 256 * 1024;
const PER_SECOND = 60;
const TOLERANCE_SEC = 300;
const REPLAY_SEC = 600;
const SIGNATURE = /^t=([0-9]{1,12}),v1=([0-9a-f]{64})$/i;
const FLOW_ID = /^[1-9][0-9]{0,17}$/;

interface Caller {
  accountId: number;
  keyId: string;
  /** Set for a signed request: what makes a second send of it known. */
  mark?: string;
}

const refused = () => new HttpError(401, 'unauthorized', 'The request could not be verified');
const tooMany = () => new HttpError(429, 'too_many_requests', 'Too many requests. Try again in a second.');

export function webhookRoutes(
  app: FastifyInstance,
  db: Kysely<Database>,
  secretsKey: Buffer,
  { engine, guard }: Webhooks,
): void {
  async function byBearer(token: string): Promise<Caller | undefined> {
    const hash = createHash('sha256').update(token, 'utf8').digest('hex');
    const row = await db
      .selectFrom('omni_flows.api_keys')
      .select(['id', 'account_id'])
      .where('key_hash', '=', hash)
      .executeTakeFirst();
    return row && { accountId: Number(row.account_id), keyId: row.id };
  }

  async function bySignature(header: string, flowId: string, raw: Buffer): Promise<Caller | undefined> {
    const [, t, sent] = SIGNATURE.exec(header) ?? [];
    if (!t || Math.abs(Date.now() / 1_000 - Number(t)) > TOLERANCE_SEC) return undefined;
    // The header names no key: the flow says whose keys to try.
    const flow = await db
      .selectFrom('omni_flows.flows')
      .select('account_id')
      .where('id', '=', flowId)
      .executeTakeFirst();
    // Asked for an unknown flow too (no account is 0), so that both take the same time.
    const keys = await db
      .selectFrom('omni_flows.api_keys')
      .select(['id', 'secret_enc'])
      .where('account_id', '=', Number(flow?.account_id ?? 0))
      .execute();
    const given = Buffer.from(sent!, 'hex');
    const digest = (secret: string) => createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
    // An unknown flow costs one HMAC too.
    if (keys.length === 0) timingSafeEqual(digest('none'), given);
    let found: Caller | undefined;
    for (const key of keys) {
      let secret: string;
      try {
        secret = decryptString(key.secret_enc, secretsKey);
      } catch {
        continue;
      }
      const expected = digest(secret);
      if (timingSafeEqual(expected, given)) {
        // The computed digest: the header's own letters can be written in two cases.
        found = {
          accountId: Number(flow!.account_id),
          keyId: key.id,
          mark: `replay:${key.id}:${t}:${expected.toString('hex')}`,
        };
      }
    }
    return found;
  }

  async function receive(request: FastifyRequest): Promise<{ run_id: string }> {
    const { flowId, name = '' } = request.params as { flowId: string; name?: string };
    const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const signature = request.headers['x-fonex-signature'];
    const bearer = /^Bearer (\S{1,200})$/.exec(request.headers.authorization ?? '')?.[1];
    if (!FLOW_ID.test(flowId)) throw refused();
    const caller = bearer
      ? await byBearer(bearer)
      : typeof signature === 'string'
        ? await bySignature(signature, flowId, raw)
        : undefined;
    if (!caller) throw refused();
    if ((await guard.hit(caller.keyId)) > PER_SECOND) throw tooMany();

    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new HttpError(400, 'bad_request', 'The body must be JSON');
    }
    assertSafe(payload);

    const { accountId, keyId, mark } = caller;
    if (mark && !(await guard.claim(mark, REPLAY_SEC))) {
      throw new HttpError(409, 'replayed', 'This signed request was received already');
    }
    let started: Awaited<ReturnType<Engine['webhook']>> | undefined;
    try {
      started = await engine.webhook({ accountId, flowId: Number(flowId), name, payload });
    } finally {
      if (mark && !started?.runId) await guard.release(mark);
    }
    if (started.tooLarge) throw new HttpError(413, 'payload_too_large', 'A run holds at most 64 KB of data');
    if (!started.runId) throw started.busy ? tooMany() : refused();
    await db
      .updateTable('omni_flows.api_keys')
      .set({ last_used_at: new Date() })
      .where('account_id', '=', accountId)
      .where('id', '=', keyId)
      .execute();
    return { run_id: started.runId };
  }

  // A scope of its own: the signature is over the bytes as they came.
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, payload, done) =>
      done(null, payload),
    );
    for (const url of ['/webhooks/:flowId', '/webhooks/:flowId/:name']) {
      scope.post(url, { bodyLimit: BODY_LIMIT }, async (request, reply) => {
        reply.code(202);
        return receive(request);
      });
    }
  });
}
