import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { conflict, notFound } from '../http/errors.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';
import { body, LARGE_BODY_LIMIT, pathId } from '../http/input.js';
import { checkDraft, type Compile } from '../flows/graph.js';
import { findFlow, flowExists, toFlow } from '../flows/queries.js';
import {
  checkConfigurationSchema,
  configurationSchema,
  translations,
  type ConfigurationEntry,
} from '../flows/schemas.js';
import { keepTablesWithRows } from '../flows/tables.js';

interface DraftBody {
  draft_revision: number;
  draft?: unknown;
  draft_configurations?: object;
  draft_configuration_schema?: ConfigurationEntry[];
  draft_translations?: object;
}

/** Draft save and activation: the two writes that have their own rules. */
export function flowContentRoutes(app: FastifyInstance, guards: Guards, audit: Audit, db: Kysely<Database>): void {
  const write = guards.requireWorkspaceRole('admin');

  const draftBody = body(
    ['draft_revision'],
    {
      draft_revision: { type: 'integer', minimum: 1, maximum: 2_147_483_646 },
      draft: { type: 'object' },
      draft_configurations: { type: 'object' },
      draft_configuration_schema: configurationSchema,
      draft_translations: translations,
    },
    { minProperties: 2 },
  );

  const draftOptions = { onRequest: write, schema: { body: draftBody }, bodyLimit: LARGE_BODY_LIMIT };

  app.put('/v1/flows/:id/draft', draftOptions, async (request) => {
    const actor = request.workspaceActor!;
    const id = pathId(request);
    const { draft_revision: revision, ...content } = request.body as DraftBody;
    const compile: Compile = (schema) => request.compileValidationSchema(schema);
    if (content.draft !== undefined) checkDraft(content.draft, compile);
    if (content.draft_configuration_schema) {
      checkConfigurationSchema(content.draft_configuration_schema);
    }
    // Text, not objects: pg would turn a JavaScript array into a Postgres array.
    const columns = Object.fromEntries(
      Object.entries(content).map(([column, value]) => [column, JSON.stringify(value)]),
    );
    const saved = await db.transaction().execute(async (trx) => {
      const schema = content.draft_configuration_schema;
      if (schema) await keepTablesWithRows(trx, actor.accountId, id, revision, schema);
      const updated = await trx
        .updateTable('omni_flows.flows')
        .set((eb) => ({
          ...columns,
          draft_revision: eb('draft_revision', '+', 1),
          updated_by: actor.userId,
          updated_at: new Date(),
        }))
        .where('account_id', '=', actor.accountId)
        .where('id', '=', id)
        .where('draft_revision', '=', revision)
        .returning('id')
        .executeTakeFirst();
      // Read under the update's row lock: the response can only carry our own revision.
      return updated && findFlow(trx, actor.accountId, id);
    });
    if (!saved) {
      if (!(await flowExists(db, actor.accountId, id))) throw notFound('Flow not found');
      throw conflict('The flow was changed by someone else. Reload it and save again.');
    }
    await audit(request, 'flows.flow.draft_saved', 'flows.flow', id, {
      revision: revision + 1,
      parts: Object.keys(content).join(','),
    });
    return toFlow(saved);
  });

  const activationBody = body(['active'], { active: { type: 'boolean' } });

  app.patch(
    '/v1/flows/:id/activation',
    { onRequest: write, schema: { body: activationBody } },
    async (request) => {
      const actor = request.workspaceActor!;
      const id = pathId(request);
      const { active } = request.body as { active: boolean };
      const flow = await db.transaction().execute(async (trx) => {
        let update = trx
          .updateTable('omni_flows.flows')
          .set({ active, updated_by: actor.userId, updated_at: new Date() })
          .where('account_id', '=', actor.accountId)
          .where('id', '=', id);
        if (active) update = update.where('live_version_id', 'is not', null);
        const updated = await update.returning('id').executeTakeFirst();
        return updated && findFlow(trx, actor.accountId, id);
      });
      if (!flow) {
        if (!(await flowExists(db, actor.accountId, id))) throw notFound('Flow not found');
        throw conflict('This flow has no published version yet');
      }
      const state = active ? 'activated' : 'deactivated';
      await audit(request, `flows.flow.${state}`, 'flows.flow', id);
      return toFlow(flow);
    },
  );
}
