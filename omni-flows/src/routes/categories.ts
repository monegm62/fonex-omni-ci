import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { conflict, notFound } from '../http/errors.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';
import { body, paging, pathId, querySchema, trimmedName } from '../http/input.js';
import { name } from '../flows/schemas.js';

const NAME_TAKEN = 'A category with this name already exists';

export function categoryRoutes(app: FastifyInstance, guards: Guards, audit: Audit, db: Kysely<Database>): void {
  const read = guards.requireWorkspaceRole('supervisor');
  const write = guards.requireWorkspaceRole('admin');
  const nameBody = body(['name'], { name });

  const withCounts = (accountId: number) =>
    db
      .selectFrom('omni_flows.categories as c')
      .leftJoin('omni_flows.flows as f', (join) =>
        join.onRef('f.category_id', '=', 'c.id').onRef('f.account_id', '=', 'c.account_id'),
      )
      .select((eb) => [
        'c.id',
        'c.name',
        'c.created_at',
        'c.updated_at',
        eb.fn.count('f.id').as('flow_count'),
      ])
      .where('c.account_id', '=', accountId)
      .groupBy('c.id');

  const toCategory = <T extends { id: string; flow_count: unknown }>(row: T) => ({
    ...row,
    id: Number(row.id),
    flow_count: Number(row.flow_count),
  });

  /** The unique index is the only judge of "taken", so two writers cannot both win. */
  const asNameClash = (err: unknown): never => {
    throw (err as { code?: string }).code === '23505' ? conflict(NAME_TAKEN) : err;
  };

  app.get(
    '/v1/categories',
    { onRequest: read, schema: { querystring: querySchema() } },
    async (request) => {
      const { accountId } = request.workspaceActor!;
      const { page, perPage, offset } = paging(request, 200);
      const rows = await withCounts(accountId)
        .orderBy('c.name')
        .orderBy('c.id')
        .limit(perPage)
        .offset(offset)
        .execute();
      const { total } = await db
        .selectFrom('omni_flows.categories')
        .select((eb) => eb.fn.countAll().as('total'))
        .where('account_id', '=', accountId)
        .executeTakeFirstOrThrow();
      return { items: rows.map(toCategory), total: Number(total), page, per_page: perPage };
    },
  );

  app.post('/v1/categories', { onRequest: write, schema: { body: nameBody } }, async (request, reply) => {
    const row = await db
      .insertInto('omni_flows.categories')
      .values({
        account_id: request.workspaceActor!.accountId,
        name: trimmedName((request.body as { name: string }).name),
      })
      .returning(['id', 'name', 'created_at', 'updated_at'])
      .executeTakeFirstOrThrow()
      .catch(asNameClash);
    await audit(request, 'flows.category.created', 'flows.category', row.id, { name: row.name });
    return reply.code(201).send(toCategory({ ...row, flow_count: 0 }));
  });

  app.patch('/v1/categories/:id', { onRequest: write, schema: { body: nameBody } }, async (request) => {
    const { accountId } = request.workspaceActor!;
    const id = pathId(request);
    const updated = await db
      .updateTable('omni_flows.categories')
      .set({ name: trimmedName((request.body as { name: string }).name), updated_at: new Date() })
      .where('account_id', '=', accountId)
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst()
      .catch(asNameClash);
    if (!updated) throw notFound('Category not found');
    const category = await withCounts(accountId).where('c.id', '=', id).executeTakeFirstOrThrow();
    await audit(request, 'flows.category.updated', 'flows.category', id, { name: category.name });
    return toCategory(category);
  });

  app.delete('/v1/categories/:id', { onRequest: write }, async (request, reply) => {
    const deleted = await db
      .deleteFrom('omni_flows.categories')
      .where('account_id', '=', request.workspaceActor!.accountId)
      .where('id', '=', pathId(request))
      .returning(['id', 'name'])
      .executeTakeFirst()
      .catch((err: { code?: string }) => {
        // The flows' foreign key restricts the delete.
        throw err.code === '23503' ? conflict('Only an empty category can be deleted') : err;
      });
    if (!deleted) throw notFound('Category not found');
    await audit(request, 'flows.category.deleted', 'flows.category', deleted.id, { name: deleted.name });
    return reply.code(204).send();
  });
}
