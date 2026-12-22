import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { conflict, notFound } from '../http/errors.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';
import { body, pathId } from '../http/input.js';
import { checkTriggers, triggers, type Trigger } from '../flows/schemas.js';

export function triggerRoutes(app: FastifyInstance, guards: Guards, audit: Audit, db: Kysely<Database>): void {
  const admin = guards.requireWorkspaceRole('admin');

  async function list(accountId: number, flowId: string, from: Kysely<Database> = db) {
    const rows = await from
      .selectFrom('omni_flows.flow_triggers')
      .select(['id', 'trigger_key', 'trigger_value', 'priority'])
      .where('account_id', '=', accountId)
      .where('flow_id', '=', flowId)
      .orderBy('id')
      .execute();
    const items = rows.map((row) => ({ ...row, id: Number(row.id) }));
    return { items, total: items.length, page: 1, per_page: triggers.maxItems };
  }

  app.get('/v1/flows/:id/triggers', { onRequest: admin }, async (request) => {
    const { accountId } = request.workspaceActor!;
    const id = pathId(request);
    const flow = await db
      .selectFrom('omni_flows.flows')
      .select('draft_revision')
      .where('account_id', '=', accountId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!flow) throw notFound('Flow not found');
    return { ...(await list(accountId, id)), draft_revision: flow.draft_revision };
  });

  const putBody = body(['triggers'], {
    triggers,
    draft_revision: { type: 'integer', minimum: 1 },
  });

  app.put('/v1/flows/:id/triggers', { onRequest: admin, schema: { body: putBody } }, async (request) => {
    const { accountId, userId } = request.workspaceActor!;
    const id = pathId(request);
    const { triggers: input, draft_revision: revision } = request.body as {
      triggers: Trigger[];
      draft_revision?: number;
    };
    checkTriggers(input);
    const saved = await db.transaction().execute(async (trx) => {
      // Two replaces of one flow take turns; unlocked, both sets would survive or clash.
      const locked = await trx
        .selectFrom('omni_flows.flows')
        .select(['id', 'draft_revision'])
        .where('account_id', '=', accountId)
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!locked) throw notFound('Flow not found');
      if (revision !== undefined && locked.draft_revision !== revision) {
        throw conflict('The flow was changed by someone else. Reload it and save again.');
      }
      await trx
        .deleteFrom('omni_flows.flow_triggers')
        .where('account_id', '=', accountId)
        .where('flow_id', '=', id)
        .execute();
      if (input.length > 0) {
        await trx.insertInto('omni_flows.flow_triggers').values(triggerRows(accountId, id, input)).execute();
      }
      const flow = await trx
        .updateTable('omni_flows.flows')
        .set((eb) => ({
          draft_revision: eb('draft_revision', '+', 1),
          updated_by: userId,
          updated_at: new Date(),
        }))
        .where('account_id', '=', accountId)
        .where('id', '=', id)
        .returning('draft_revision')
        .executeTakeFirstOrThrow();
      return { ...(await list(accountId, id, trx)), draft_revision: flow.draft_revision };
    });
    await audit(request, 'flows.flow.triggers_updated', 'flows.flow', id, { count: input.length });
    return saved;
  });
}

export const triggerRows = (accountId: number, flowId: string, list: Trigger[]) =>
  list.map((t) => ({
    account_id: accountId,
    flow_id: flowId,
    trigger_key: t.trigger_key,
    trigger_value: t.trigger_value ?? '',
    priority: t.priority ?? 0,
  }));
