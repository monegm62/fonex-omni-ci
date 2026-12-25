import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { conflict, invalid, notFound } from '../http/errors.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';
import { body, paging, pathId, querySchema } from '../http/input.js';
import type { ConfigurationEntry } from '../flows/schemas.js';

const ROW_COLUMNS = [
  'id', 'table_key', 'data', 'position', 'active', 'starts_at', 'ends_at', 'updated_at',
] as const;

interface RowBody {
  data?: Record<string, unknown>;
  position?: number;
  active?: boolean;
  starts_at?: string | null;
  ends_at?: string | null;
}

const instant = { type: 'string', format: 'date-time', nullable: true } as const;
const rowProperties = {
  data: { type: 'object' },
  position: { type: 'integer', minimum: 0, maximum: 1_000_000 },
  active: { type: 'boolean' },
  starts_at: instant,
  ends_at: instant,
};

/** Table Data (B1-B3): live rows of a flow's Table configuration, edited by supervisors. */
export function tableRowRoutes(app: FastifyInstance, guards: Guards, audit: Audit, db: Kysely<Database>): void {
  const supervisor = guards.requireWorkspaceRole('supervisor');
  const base = '/v1/flows/:id/tables/:key/rows';

  /** The flow must be the workspace's and the key one of its Table configurations. */
  /** `lock` holds the schema still until the row is written. */
  async function table(request: FastifyRequest, from: Kysely<Database> = db, lock = false) {
    const { accountId, userId } = request.workspaceActor!;
    const flowId = pathId(request);
    const { key } = request.params as { key: string };
    const query = from
      .selectFrom('omni_flows.flows')
      .select('draft_configuration_schema')
      .where('account_id', '=', accountId)
      .where('id', '=', flowId);
    const flow = await (lock ? query.forShare() : query).executeTakeFirst();
    if (!flow) throw notFound('Flow not found');
    const entry = (flow.draft_configuration_schema as ConfigurationEntry[]).find(
      (e) => e.key === key && e.type === 'table',
    );
    if (!entry) throw notFound('Table not found');
    return { accountId, userId, flowId, key, columns: (entry.columns ?? []).map((c) => c.key) };
  }

  function values(input: RowBody, columns: string[]) {
    const unknown = Object.keys(input.data ?? {}).filter((k) => !columns.includes(k));
    if (unknown.length > 0) throw invalid(`Unknown column: ${unknown[0].slice(0, 64)}`);
    if (input.starts_at && input.ends_at && Date.parse(input.ends_at) <= Date.parse(input.starts_at)) {
      throw invalid('The end must be after the start');
    }
    return { ...input, data: input.data === undefined ? undefined : JSON.stringify(input.data) };
  }

  const toRow = <T extends { id: string }>(row: T) => ({ ...row, id: Number(row.id) });

  app.get(base, { onRequest: supervisor, schema: { querystring: querySchema() } }, async (request) => {
    const { accountId, flowId, key } = await table(request);
    const { page, perPage, offset } = paging(request, 50);
    const rows = db
      .selectFrom('omni_flows.flow_table_rows')
      .where('account_id', '=', accountId)
      .where('flow_id', '=', flowId)
      .where('table_key', '=', key);
    const { total } = await rows
      .select((eb) => eb.fn.countAll().as('total'))
      .executeTakeFirstOrThrow();
    const items = await rows
      .select(ROW_COLUMNS)
      .orderBy('position')
      .orderBy('id')
      .limit(perPage)
      .offset(offset)
      .execute();
    return { items: items.map(toRow), total: Number(total), page, per_page: perPage };
  });

  app.post(
    base,
    { onRequest: supervisor, schema: { body: body(['data'], rowProperties) } },
    async (request, reply) => {
      const { row, flowId, key } = await db.transaction().execute(async (trx) => {
        const { accountId, userId, flowId, key, columns } = await table(request, trx, true);
        const row = await trx
          .insertInto('omni_flows.flow_table_rows')
          .values({
            ...values(request.body as RowBody, columns),
            account_id: accountId,
            flow_id: flowId,
            table_key: key,
            updated_by: userId,
          } as never) // columns with database defaults are left out
          .returning(ROW_COLUMNS)
          .executeTakeFirstOrThrow();
        return { row, flowId, key };
      });
      const target = { flow_id: Number(flowId), table_key: key };
      await audit(request, 'flows.table_row.created', 'flows.table_row', row.id, target);
      return reply.code(201).send(toRow(row));
    },
  );

  app.patch(
    `${base}/:row`,
    { onRequest: supervisor, schema: { body: body([], { ...rowProperties, updated_at: instant }, { minProperties: 1 }) } },
    async (request) => {
      const rowId = pathId(request, 'row');
      const { row, flowId, key } = await db.transaction().execute(async (trx) => {
        const { accountId, userId, flowId, key, columns } = await table(request, trx, true);
        // `updated_at` is the entry as the editor read it: a newer one is not written over.
        const { updated_at: seen, ...change } = request.body as RowBody & { updated_at?: string | null };
        let update = trx
          .updateTable('omni_flows.flow_table_rows')
          .set({ ...values(change, columns), updated_by: userId, updated_at: new Date() })
          .where('account_id', '=', accountId)
          .where('flow_id', '=', flowId)
          .where('table_key', '=', key)
          .where('id', '=', rowId);
        // PostgreSQL keeps microseconds, the answer the editor read only milliseconds.
        if (seen) update = update.where(sql`date_trunc('milliseconds', updated_at)`, '=', new Date(seen));
        const row = await update.returning(ROW_COLUMNS).executeTakeFirst();
        if (!row && seen) {
          const there = await trx
            .selectFrom('omni_flows.flow_table_rows')
            .select('id')
            .where('account_id', '=', accountId)
            .where('flow_id', '=', flowId)
            .where('table_key', '=', key)
            .where('id', '=', rowId)
            .executeTakeFirst();
          if (there) throw conflict('This entry was changed by someone else');
        }
        return { row, flowId, key };
      });
      if (!row) throw notFound('Entry not found');
      const target = { flow_id: Number(flowId), table_key: key };
      await audit(request, 'flows.table_row.updated', 'flows.table_row', rowId, target);
      return toRow(row);
    },
  );

  app.delete(`${base}/:row`, { onRequest: supervisor }, async (request, reply) => {
    const rowId = pathId(request, 'row');
    const { accountId, flowId, key } = await table(request);
    const deleted = await db
      .deleteFrom('omni_flows.flow_table_rows')
      .where('account_id', '=', accountId)
      .where('flow_id', '=', flowId)
      .where('table_key', '=', key)
      .where('id', '=', rowId)
      .returning('id')
      .executeTakeFirst();
    if (!deleted) throw notFound('Entry not found');
    const target = { flow_id: Number(flowId), table_key: key };
    await audit(request, 'flows.table_row.deleted', 'flows.table_row', rowId, target);
    return reply.code(204).send();
  });
}
