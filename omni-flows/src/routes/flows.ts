import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { conflict, invalid, notFound } from '../http/errors.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';
import { body, paging, pathId, querySchema, trimmedName } from '../http/input.js';
import {
  findFlow,
  flowExists,
  flowsWithCategory,
  SUMMARY_COLUMNS,
  toFlow,
} from '../flows/queries.js';
import { withoutSecrets } from '../flows/transfer.js';
import { description, FLOW_TYPES, name, versionLabel } from '../flows/schemas.js';

export const FLOW_NAME_TAKEN = 'Please enter a different descriptive name';
const categoryId = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;

interface FlowFields {
  name?: string;
  category_id?: number;
  description?: string;
  version_label?: string;
}

export function flowRoutes(app: FastifyInstance, guards: Guards, audit: Audit, db: Kysely<Database>): void {
  const read = guards.requireWorkspaceRole('supervisor');
  const write = guards.requireWorkspaceRole('admin');

  const asNameClash = (err: unknown): never => {
    throw (err as { code?: string }).code === '23505' ? conflict(FLOW_NAME_TAKEN) : err;
  };

  async function ownCategory(accountId: number, id: number) {
    const category = await db
      .selectFrom('omni_flows.categories')
      .select(['id', 'name'])
      .where('account_id', '=', accountId)
      .where('id', '=', String(id))
      .executeTakeFirst();
    if (!category) throw invalid('Category not found');
    return category;
  }

  const listQuery = querySchema({
    status: { enum: ['active', 'inactive'] },
    category_id: { type: 'string', pattern: '^[1-9][0-9]{0,17}$' },
    type: { enum: FLOW_TYPES },
    q: { type: 'string', maxLength: 120 },
  });

  app.get('/v1/flows', { onRequest: read, schema: { querystring: listQuery } }, async (request) => {
    const query = request.query as {
      status?: 'active' | 'inactive';
      category_id?: string;
      type?: (typeof FLOW_TYPES)[number];
      q?: string;
    };
    const { page, perPage, offset } = paging(request, 25);
    let matching = flowsWithCategory(db, request.workspaceActor!.accountId);
    if (query.status) matching = matching.where('f.active', '=', query.status === 'active');
    if (query.category_id) matching = matching.where('f.category_id', '=', query.category_id);
    if (query.type) matching = matching.where('f.type', '=', query.type);
    const search = query.q?.trim();
    if (search) matching = matching.where('f.name', 'ilike', `%${search.replace(/[\\%_]/g, '\\$&')}%`);

    const rows = await matching
      .select(SUMMARY_COLUMNS)
      .orderBy('f.created_at', 'desc')
      .orderBy('f.id', 'desc')
      .limit(perPage)
      .offset(offset)
      .execute();
    const { total } = await matching
      .select(sql<string>`count(*)`.as('total'))
      .executeTakeFirstOrThrow();
    return { items: rows.map(toFlow), total: Number(total), page, per_page: perPage };
  });

  app.get('/v1/flows/:id', { onRequest: read }, async (request) => {
    const { accountId, role } = request.workspaceActor!;
    const flow = toFlow(await findFlow(db, accountId, pathId(request)));
    // Only the admin, who edits them, sees the secret headers of a draft.
    return role === 'admin' ? flow : { ...flow, ...withoutSecrets(flow) };
  });

  const createBody = body(['name', 'category_id', 'type', 'version_label'], {
    name,
    category_id: categoryId,
    type: { enum: FLOW_TYPES },
    version_label: versionLabel,
    description,
  });

  app.post('/v1/flows', { onRequest: write, schema: { body: createBody } }, async (request, reply) => {
    const actor = request.workspaceActor!;
    const input = request.body as Required<FlowFields> & { type: (typeof FLOW_TYPES)[number] };
    const category = await ownCategory(actor.accountId, input.category_id);
    const flow = await db
      .transaction()
      .execute(async (trx) => {
        const { id } = await trx
          .insertInto('omni_flows.flows')
          .values({
            account_id: actor.accountId,
            category_id: category.id,
            name: trimmedName(input.name),
            description: input.description ?? '',
            type: input.type,
            version_label: input.version_label,
            created_by: actor.userId,
            updated_by: actor.userId,
          } as never) // columns with database defaults are left out
          .returning('id')
          .executeTakeFirstOrThrow();
        return findFlow(trx, actor.accountId, String(id));
      })
      .catch(asNameClash);
    await audit(request, 'flows.flow.created', 'flows.flow', flow.id, { name: flow.name });
    return reply.code(201).send(toFlow(flow));
  });

  const patchBody = body(
    [],
    { name, category_id: categoryId, description, version_label: versionLabel },
    { minProperties: 1 },
  );

  app.patch('/v1/flows/:id', { onRequest: write, schema: { body: patchBody } }, async (request) => {
    const actor = request.workspaceActor!;
    const id = pathId(request);
    const input = request.body as FlowFields;
    if (input.category_id !== undefined) await ownCategory(actor.accountId, input.category_id);
    const flow = await db
      .transaction()
      .execute(async (trx) => {
        const updated = await trx
          .updateTable('omni_flows.flows')
          .set({
            ...input,
            ...(input.name === undefined ? {} : { name: trimmedName(input.name) }),
            category_id: input.category_id === undefined ? undefined : String(input.category_id),
            updated_by: actor.userId,
            updated_at: new Date(),
          })
          .where('account_id', '=', actor.accountId)
          .where('id', '=', id)
          .returning('id')
          .executeTakeFirst();
        if (!updated) throw notFound('Flow not found');
        return findFlow(trx, actor.accountId, id);
      })
      .catch(asNameClash);
    await audit(request, 'flows.flow.updated', 'flows.flow', id, { name: flow.name });
    return toFlow(flow);
  });

  app.delete('/v1/flows/:id', { onRequest: write }, async (request, reply) => {
    const { accountId } = request.workspaceActor!;
    const id = pathId(request);
    // One statement: deleting a flow cascades to its runs, so a waiting run must block it.
    const deleted = await db
      .deleteFrom('omni_flows.flows')
      .where('account_id', '=', accountId)
      .where('id', '=', id)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('omni_flows.flow_runs')
              .select('id')
              .where('account_id', '=', accountId)
              .where('flow_id', '=', id)
              .where('status', '=', 'waiting')
              // A debug session's run is nobody's customer.
              .where('mode', '=', 'live'),
          ),
        ),
      )
      .returning(['id', 'name'])
      .executeTakeFirst();
    if (!deleted) {
      if (!(await flowExists(db, accountId, id))) throw notFound('Flow not found');
      throw conflict('Runs are waiting on this flow. Deactivate it instead.');
    }
    await audit(request, 'flows.flow.deleted', 'flows.flow', id, { name: deleted.name });
    return reply.code(204).send();
  });
}
