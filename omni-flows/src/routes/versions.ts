import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db/schema.js';
import type { Audit } from '../audit.js';
import type { FlowType } from '../flows/catalogue.js';
import { publishProblems, reachesPerson, referencedFlows, type Compile, type FlowReference, type Problem } from '../flows/graph.js';
import { findFlow, flowExists, toFlow } from '../flows/queries.js';
import { checkGraph, type ConfigurationEntry } from '../flows/schemas.js';
import { keepTablesWithRows } from '../flows/tables.js';
import { withoutSecrets } from '../flows/transfer.js';
import { conflict, FlowFormatError, notFound } from '../http/errors.js';
import type { Guards } from '../http/guards.js';
import { body, paging, pathId, querySchema } from '../http/input.js';

const STALE = 'The flow was changed by someone else. Reload it and try again.';
/** `number` is a Postgres integer. */
const MAX_NUMBER = 2_147_483_647;
const revision = { type: 'integer', minimum: 1, maximum: 2_147_483_646 } as const;

const LIST_COLUMNS = ['id', 'number', 'version_label', 'published_by', 'published_at'] as const;
const CONTENT_COLUMNS = ['graph', 'configuration_schema', 'configurations', 'translations', 'triggers'] as const;

const toVersion = <T extends { id: string; published_by?: string | number | null }>(row: T) => ({
  ...row,
  id: Number(row.id),
  published_by: row.published_by == null ? null : Number(row.published_by),
});

function versionNumber(request: FastifyRequest): number {
  const value = (request.params as { number: string }).number;
  const number = Number(value);
  if (!/^[1-9][0-9]{0,9}$/.test(value) || number > MAX_NUMBER) throw notFound('Version not found');
  return number;
}

/** The flow row, locked until the caller commits, at the revision the caller saw. */
async function lockFlow(trx: Transaction<Database>, accountId: number, id: string, seen: number) {
  const flow = await trx
    .selectFrom('omni_flows.flows')
    .select([
      'draft_revision', 'type', 'version_label', 'draft', 'draft_configurations',
      'draft_configuration_schema', 'draft_translations',
    ])
    .where('account_id', '=', accountId)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!flow) throw notFound('Flow not found');
  if (flow.draft_revision !== seen) throw conflict(STALE);
  return flow;
}

/** A grouped flow must exist in the workspace and must not lead back here through live versions. */
async function referenceProblems(
  trx: Transaction<Database>,
  accountId: number,
  flowId: number,
  references: FlowReference[],
): Promise<Problem[]> {
  if (references.length === 0) return [];
  // Two flows publishing references to each other take turns, so the second sees the first.
  await sql`select pg_advisory_xact_lock(hashtextextended('omni_flows.publish', ${accountId}))`.execute(trx);

  const read = async (id: number) => {
    const row = await trx
      .selectFrom('omni_flows.flows as f')
      .leftJoin('omni_flows.flow_versions as v', (join) =>
        join.onRef('v.id', '=', 'f.live_version_id').onRef('v.account_id', '=', 'f.account_id'),
      )
      .select('v.graph')
      .where('f.account_id', '=', accountId)
      .where('f.id', '=', String(id))
      .executeTakeFirst();
    return row && referencedFlows(row.graph);
  };
  // What each flow hands over to, read once: the workspace lock is held meanwhile.
  // shortcut: one query per distinct flow; batch by level if flows come to reference hundreds.
  const found = new Map<number, ReturnType<typeof read>>();
  const live = (id: number) => found.get(id) ?? found.set(id, read(id)).get(id)!;

  const check = async (target: number): Promise<Problem['code'] | undefined> => {
    const next = await live(target);
    if (!next) return 'not_found';
    const queue = target === flowId ? [flowId] : [...next];
    const seen = new Set([target]);
    for (const id of queue) {
      if (id === flowId) return 'cycle';
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...((await live(id)) ?? []));
    }
    return undefined;
  };

  const verdicts = new Map<number, Problem['code'] | undefined>();
  const problems: Problem[] = [];
  for (const { step_id, flow_id } of references) {
    if (!verdicts.has(flow_id)) verdicts.set(flow_id, await check(flow_id));
    const code = verdicts.get(flow_id);
    if (code) problems.push({ step_id, field: 'flow_id', code });
  }
  return problems;
}

/** Publish, the versions of a flow, and putting one back into the draft. */
export function versionRoutes(app: FastifyInstance, guards: Guards, audit: Audit, db: Kysely<Database>): void {
  const read = guards.requireWorkspaceRole('supervisor');
  const write = guards.requireWorkspaceRole('admin');

  const publishBody = body(['draft_revision'], { draft_revision: revision, activate: { type: 'boolean' } });

  app.post('/v1/flows/:id/publish', { onRequest: write, schema: { body: publishBody } }, async (request, reply) => {
    const actor = request.workspaceActor!;
    const { accountId } = actor;
    const id = pathId(request);
    const { draft_revision: seen, activate = false } = request.body as {
      draft_revision: number;
      activate?: boolean;
    };
    const compile: Compile = (schema) => request.compileValidationSchema(schema);

    const published = await db.transaction().execute(async (trx) => {
      const flow = await lockFlow(trx, accountId, id, seen);
      checkGraph(flow.draft);
      const { problems, references } = publishProblems(flow.draft, flow.type as FlowType, compile);
      problems.push(...(await referenceProblems(trx, accountId, Number(id), references)));
      if (problems.length > 0) throw new FlowFormatError(problems);

      const triggers = await trx
        .selectFrom('omni_flows.flow_triggers')
        .select(['trigger_key', 'trigger_value', 'priority'])
        .where('account_id', '=', accountId)
        .where('flow_id', '=', id)
        .orderBy('id')
        .execute();
      // Under the row lock: the next number is free and nobody else can take it.
      const { last } = (await trx
        .selectFrom('omni_flows.flow_versions')
        .select((eb) => eb.fn.max('number').as('last'))
        .where('account_id', '=', accountId)
        .where('flow_id', '=', id)
        .executeTakeFirst()) ?? { last: null };
      // Text, not objects: pg would turn a JavaScript array into a Postgres array.
      const content = {
        graph: JSON.stringify(flow.draft),
        configuration_schema: JSON.stringify(flow.draft_configuration_schema),
        configurations: JSON.stringify(flow.draft_configurations),
        translations: JSON.stringify(flow.draft_translations),
        triggers: JSON.stringify(triggers),
      };
      const version = await trx
        .insertInto('omni_flows.flow_versions')
        .values({
          account_id: accountId,
          flow_id: id,
          number: (last ?? 0) + 1,
          version_label: flow.version_label,
          ...content,
          checksum: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
          published_by: actor.userId,
        })
        .returning(['id', 'number', 'version_label', 'published_at'])
        .executeTakeFirstOrThrow();
      const updated = await trx
        .updateTable('omni_flows.flows')
        .set({
          live_version_id: version.id,
          ...(activate ? { active: true } : {}),
          updated_by: actor.userId,
          updated_at: new Date(),
        })
        .where('account_id', '=', accountId)
        .where('id', '=', id)
        .where('draft_revision', '=', seen)
        .returning('id')
        .executeTakeFirst();
      if (!updated) throw conflict(STALE);
      // Meta wants a clear way to a person wherever a machine answers first. A warning, not a refusal.
      const warnings =
        triggers.some((t) => t.trigger_key === 'NEW_MESSAGE') && !reachesPerson(flow.draft) ? ['no_way_to_person'] : [];
      return { ...version, id: Number(version.id), warnings, flow: toFlow(await findFlow(trx, accountId, id)) };
    });
    await audit(request, 'flows.flow.published', 'flows.flow', id, {
      number: published.number,
      activated: activate ? 1 : 0,
    });
    return reply.code(201).send(published);
  });

  app.get('/v1/flows/:id/versions', { onRequest: read, schema: { querystring: querySchema() } }, async (request) => {
    const { accountId } = request.workspaceActor!;
    const id = pathId(request);
    const { page, perPage, offset } = paging(request, 25);
    if (!(await flowExists(db, accountId, id))) throw notFound('Flow not found');
    const matching = db
      .selectFrom('omni_flows.flow_versions')
      .where('account_id', '=', accountId)
      .where('flow_id', '=', id);
    const rows = await matching.select(LIST_COLUMNS).orderBy('number', 'desc').limit(perPage).offset(offset).execute();
    const { total } = await matching.select(sql<string>`count(*)`.as('total')).executeTakeFirstOrThrow();
    return { items: rows.map(toVersion), total: Number(total), page, per_page: perPage };
  });

  const findVersion = async (from: Kysely<Database>, accountId: number, id: string, number: number) => {
    const version = await from
      .selectFrom('omni_flows.flow_versions')
      .select([...LIST_COLUMNS, ...CONTENT_COLUMNS])
      .where('account_id', '=', accountId)
      .where('flow_id', '=', id)
      .where('number', '=', number)
      .executeTakeFirst();
    if (!version) throw notFound('Version not found');
    return version;
  };

  app.get('/v1/flows/:id/versions/:number', { onRequest: read }, async (request) => {
    const { accountId, role } = request.workspaceActor!;
    const version = toVersion(await findVersion(db, accountId, pathId(request), versionNumber(request)));
    if (role === 'admin') return version;
    const masked = withoutSecrets({
      draft: version.graph,
      draft_configurations: version.configurations,
      draft_configuration_schema: version.configuration_schema,
    });
    return { ...version, graph: masked.draft, configurations: masked.draft_configurations };
  });

  app.post(
    '/v1/flows/:id/versions/:number/restore',
    { onRequest: write, schema: { body: body(['draft_revision'], { draft_revision: revision }) } },
    async (request) => {
      const actor = request.workspaceActor!;
      const { accountId } = actor;
      const id = pathId(request);
      const number = versionNumber(request);
      const { draft_revision: seen } = request.body as { draft_revision: number };

      const flow = await db.transaction().execute(async (trx) => {
        await lockFlow(trx, accountId, id, seen);
        const version = await findVersion(trx, accountId, id, number);
        await keepTablesWithRows(trx, accountId, id, seen, version.configuration_schema as ConfigurationEntry[]);
        // Triggers are live settings of the flow, not part of the draft: they stay.
        const updated = await trx
          .updateTable('omni_flows.flows')
          .set((eb) => ({
            draft: JSON.stringify(version.graph),
            draft_configurations: JSON.stringify(version.configurations),
            draft_configuration_schema: JSON.stringify(version.configuration_schema),
            draft_translations: JSON.stringify(version.translations),
            draft_revision: eb('draft_revision', '+', 1),
            updated_by: actor.userId,
            updated_at: new Date(),
          }))
          .where('account_id', '=', accountId)
          .where('id', '=', id)
          .where('draft_revision', '=', seen)
          .returning('id')
          .executeTakeFirst();
        if (!updated) throw conflict(STALE);
        return findFlow(trx, accountId, id);
      });
      await audit(request, 'flows.flow.version_restored', 'flows.flow', id, { number, revision: seen + 1 });
      return toFlow(flow);
    },
  );
}
