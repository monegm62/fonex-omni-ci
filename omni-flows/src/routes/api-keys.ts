import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ApiKeysRepository } from '../db/repositories.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';
import { paging, querySchema } from '../http/input.js';
import { encryptString } from '../secret-box.js';

const POSITIVE_ID_RE = /^[1-9][0-9]{0,17}$/;

export function apiKeyRoutes(
  app: FastifyInstance,
  guards: Guards,
  audit: Audit,
  secretsKey: Buffer,
  apiKeysRepo: ApiKeysRepository,
): void {
  const listOptions = {
    onRequest: guards.requireWorkspaceRole('admin'),
    schema: { querystring: querySchema() },
  };

  app.get('/v1/api-keys', listOptions, async (request) => {
    const { page, perPage, offset } = paging(request, 200);
    // A workspace has a handful of keys, so the page is cut here.
    const records = await apiKeysRepo.listByAccount(request.workspaceActor!.accountId);
    return {
      items: records.slice(offset, offset + perPage).map((row) => ({
        id: row.id,
        key_prefix: row.keyPrefix,
        created_by: row.createdBy,
        created_at: row.createdAt,
        last_used_at: row.lastUsedAt,
      })),
      total: records.length,
      page,
      per_page: perPage,
    };
  });

  app.post('/v1/api-keys', { onRequest: guards.requireWorkspaceRole('admin') }, async (request, reply) => {
    const actor = request.workspaceActor!;
    const rawKey = `fxk_${randomBytes(32).toString('base64url')}`;
    const keyHash = createHash('sha256').update(rawKey, 'utf8').digest('hex');
    const keyPrefix = rawKey.slice(0, 8);
    const secretEnc = encryptString(rawKey, secretsKey);

    const created = await apiKeysRepo.create({
      accountId: actor.accountId,
      keyHash,
      keyPrefix,
      secretEnc,
      createdBy: actor.userId,
    });
    await audit(request, 'flows.api_key.created', 'flows.api_key', created.id);

    return reply.code(201).send({
      id: created.id,
      key: rawKey,
      key_prefix: created.keyPrefix,
      created_by: created.createdBy,
      created_at: created.createdAt,
    });
  });

  app.delete<{ Params: { id: string } }>(
    '/v1/api-keys/:id',
    { onRequest: guards.requireWorkspaceRole('admin') },
    async (request, reply) => {
      if (!POSITIVE_ID_RE.test(request.params.id)) {
        return reply.code(400).send({ error: 'bad_request', message: 'Invalid API key id' });
      }
      const id = Number(request.params.id);
      const deleted = await apiKeysRepo.deleteByIdAndAccount(
        id,
        request.workspaceActor!.accountId,
      );
      if (!deleted) {
        return reply.code(404).send({ error: 'not_found', message: 'API key not found' });
      }
      await audit(request, 'flows.api_key.deleted', 'flows.api_key', id);
      return reply.code(204).send();
    },
  );
}
