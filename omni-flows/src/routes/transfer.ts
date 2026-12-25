import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db/schema.js';
import { conflict, HttpError, invalid, notFound } from '../http/errors.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';
import {
  assertSafe,
  body,
  LARGE_BODY_LIMIT,
  MAX_BULK_FLOWS,
  MAX_FILE_BYTES,
  pathId,
  trimmedName,
} from '../http/input.js';
import { checkDraft, type Compile } from '../flows/graph.js';
import { DRAFT_COLUMNS, findFlow, flowsWithCategory, SUMMARY_COLUMNS, toFlow } from '../flows/queries.js';
import {
  checkConfigurationSchema,
  checkTriggers,
  configurationSchema,
  description,
  FLOW_TYPES,
  name,
  translations,
  triggers,
  versionLabel,
  type ConfigurationEntry,
  type Trigger,
} from '../flows/schemas.js';
import {
  clearReferences,
  MASK,
  regenerateIds,
  withoutSecrets,
  workspaceMarker,
} from '../flows/transfer.js';
import { FLOW_NAME_TAKEN } from './flows.js';
import { triggerRows } from './triggers.js';

const flowFile = body(['name', 'type', 'category', 'draft'], {
  name,
  description,
  type: { enum: FLOW_TYPES },
  version_label: versionLabel,
  category: name,
  draft: { type: 'object' },
  draft_configurations: { type: 'object' },
  draft_configuration_schema: configurationSchema,
  draft_translations: translations,
  triggers,
});
const envelope = (format: string, key: string, value: object) =>
  body(['format', 'format_version', key], {
    format: { const: format },
    format_version: { const: 1 },
    workspace: { type: 'string', maxLength: 64 },
    category: name,
    [key]: value,
  });
const singleFile = envelope('fonex-flow', 'flow', flowFile);
const bulkFile = envelope('fonex-flows', 'flows', {
  type: 'array',
  minItems: 1,
  maxItems: MAX_BULK_FLOWS,
  items: flowFile,
});

interface FlowFile {
  name: string;
  description?: string;
  type: (typeof FLOW_TYPES)[number];
  version_label?: string;
  category: string;
  draft: unknown;
  draft_configurations?: object;
  draft_configuration_schema?: ConfigurationEntry[];
  draft_translations?: object;
  triggers?: Trigger[];
}

type StoredFlow = Awaited<ReturnType<typeof findFlow>>;

/** The uploaded file, from multipart field `file` or a JSON body. Untrusted. */
async function readFile(request: FastifyRequest, schema: object): Promise<unknown> {
  let content = request.body;
  if (Buffer.isBuffer(content)) {
    let file: unknown;
    try {
      const headers = { 'content-type': request.headers['content-type']! };
      file = (await new Response(new Uint8Array(content), { headers }).formData()).get('file');
    } catch {
      throw invalid('The upload could not be read');
    }
    if (!(file instanceof Blob)) throw invalid('A JSON file is required in the field "file"');
    if (file.size > MAX_FILE_BYTES) {
      throw new HttpError(413, 'payload_too_large', 'The file is larger than 5 MB');
    }
    try {
      content = JSON.parse(await file.text()) as unknown;
    } catch {
      throw invalid('The file is not valid JSON');
    }
    assertSafe(content);
  }
  const validate = request.compileValidationSchema(schema);
  if (!validate(content)) {
    const [first] = validate.errors ?? [];
    throw invalid(`Invalid flow file: ${first?.instancePath ?? ''} ${first?.message ?? ''}`.trim());
  }
  return content;
}

function checkFlow(flow: FlowFile, compile: Compile): void {
  checkDraft(flow.draft, compile);
  checkConfigurationSchema(flow.draft_configuration_schema ?? []);
  checkTriggers(flow.triggers ?? []);
}

async function categoryId(trx: Transaction<Database>, accountId: number, category: string) {
  const wanted = trimmedName(category);
  const found = await trx
    .selectFrom('omni_flows.categories')
    .select('id')
    .where('account_id', '=', accountId)
    .where(sql<string>`lower(name)`, '=', sql<string>`lower(${wanted})`)
    .executeTakeFirst();
  if (found) return found.id;
  const created = await trx
    .insertInto('omni_flows.categories')
    .values({ account_id: accountId, name: wanted })
    .returning('id')
    .executeTakeFirstOrThrow()
    .catch((err: { code?: string }) => {
      // Another import created it between our look and our insert.
      throw err.code === '23505'
        ? conflict(`The category "${wanted}" was just created by someone else. Import again.`)
        : err;
    });
  return created.id;
}

/** As many whole ids as fit in one metadata value. */
function wholeIds(ids: number[]): string {
  const all = ids.join(',');
  return all.length <= 200 ? all : all.slice(0, all.lastIndexOf(',', 200));
}

export function transferRoutes(
  app: FastifyInstance,
  guards: Guards,
  audit: Audit,
  db: Kysely<Database>,
  secretsKey: Buffer,
): void {
  const admin = guards.requireWorkspaceRole('admin');

  async function exportFlows(accountId: number, flows: StoredFlow[]) {
    const rows = flows.length
      ? await db
          .selectFrom('omni_flows.flow_triggers')
          .select(['flow_id', 'trigger_key', 'trigger_value', 'priority'])
          .where('account_id', '=', accountId)
          .where('flow_id', 'in', flows.map((f) => f.id))
          .orderBy('id')
          .execute()
      : [];
    return flows.map((flow) => ({
      name: flow.name,
      description: flow.description,
      type: flow.type,
      version_label: flow.version_label,
      category: flow.category_name ?? '',
      ...withoutSecrets(flow),
      draft_translations: flow.draft_translations,
      triggers: rows
        .filter((row) => row.flow_id === flow.id)
        .map(({ trigger_key, trigger_value, priority }) => ({ trigger_key, trigger_value, priority })),
    }));
  }

  app.get('/v1/flows/:id/export', { onRequest: admin }, async (request) => {
    const { accountId } = request.workspaceActor!;
    const flow = await findFlow(db, accountId, pathId(request));
    const [exported] = await exportFlows(accountId, [flow]);
    await audit(request, 'flows.flow.exported', 'flows.flow', flow.id, { name: flow.name });
    const workspace = workspaceMarker(secretsKey, accountId);
    return { format: 'fonex-flow', format_version: 1, workspace, flow: exported };
  });

  app.get('/v1/categories/:id/export', { onRequest: admin }, async (request) => {
    const { accountId } = request.workspaceActor!;
    const id = pathId(request);
    const category = await db
      .selectFrom('omni_flows.categories')
      .select('name')
      .where('account_id', '=', accountId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!category) throw notFound('Category not found');
    const flows = await flowsWithCategory(db, accountId)
      .select([...SUMMARY_COLUMNS, ...DRAFT_COLUMNS])
      .where('f.category_id', '=', id)
      .orderBy('f.id')
      .limit(MAX_BULK_FLOWS + 1)
      .execute();
    if (flows.length > MAX_BULK_FLOWS) {
      throw invalid(
        `This category has more than ${MAX_BULK_FLOWS} flows, the most one import takes. Split it first.`,
      );
    }
    const exported = await exportFlows(accountId, flows);
    await audit(request, 'flows.category.exported', 'flows.category', id, {
      name: category.name,
      count: exported.length,
    });
    return {
      format: 'fonex-flows',
      format_version: 1,
      workspace: workspaceMarker(secretsKey, accountId),
      category: category.name,
      flows: exported,
    };
  });

  /** All or nothing; every import is an inactive draft. */
  async function importFlows(request: FastifyRequest, files: FlowFile[], workspace?: string) {
    const { accountId, userId } = request.workspaceActor!;
    const compile: Compile = (schema) => request.compileValidationSchema(schema);
    for (const file of files) checkFlow(file, compile);
    const foreign = workspace !== workspaceMarker(secretsKey, accountId);
    const cleared = foreign ? files.filter((file) => clearReferences(file.draft as never)) : [];
    const ids = await db
      .transaction()
      .execute(async (trx) => {
        const created: string[] = [];
        for (const file of files) {
          const { id } = await trx
            .insertInto('omni_flows.flows')
            .values({
              account_id: accountId,
              category_id: await categoryId(trx, accountId, file.category),
              name: trimmedName(file.name),
              description: file.description ?? '',
              type: file.type,
              version_label: file.version_label ?? '1.0',
              source: 'import',
              draft: JSON.stringify(regenerateIds(file.draft as never)),
              draft_configurations: JSON.stringify(file.draft_configurations ?? {}),
              draft_configuration_schema: JSON.stringify(file.draft_configuration_schema ?? []),
              draft_translations: JSON.stringify(file.draft_translations ?? {}),
              created_by: userId,
              updated_by: userId,
            } as never) // columns with database defaults are left out
            .returning('id')
            .executeTakeFirstOrThrow();
          if (file.triggers?.length) {
            await trx
              .insertInto('omni_flows.flow_triggers')
              .values(triggerRows(accountId, id, file.triggers))
              .execute();
          }
          created.push(id);
        }
        return created;
      })
      .catch((err: { code?: string }) => {
        throw err.code === '23505' ? conflict(FLOW_NAME_TAKEN) : err;
      });

    const flows = [];
    for (const id of ids) {
      flows.push(toFlow(await findFlow(db, accountId, String(id))));
    }
    const warn = (list: FlowFile[], message: string) => list.map((file) => ({ flow: file.name, message }));
    const problems = [
      ...warn(
        files.filter((file) => JSON.stringify(file).includes(MASK)),
        `Secrets are not exported; set the masked (${MASK}) values again`,
      ),
      ...warn(cleared, 'Flows and agents chosen in another workspace were cleared; choose them again'),
    ];
    return { flows, problems };
  }

  app.register(async (scope) => {
    scope.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (_req, payload, done) =>
      done(null, payload),
    );
    // The file itself is checked against 5 MB.
    const options = { onRequest: admin, bodyLimit: LARGE_BODY_LIMIT };

    scope.post('/v1/flows/import', options, async (request, reply) => {
      const file = (await readFile(request, singleFile)) as { workspace?: string; flow: FlowFile };
      const { flows, problems } = await importFlows(request, [file.flow], file.workspace);
      await audit(request, 'flows.flow.imported', 'flows.flow', flows[0].id, {
        name: flows[0].name,
        count: 1,
      });
      return reply.code(201).send({ flow: flows[0], problems });
    });

    scope.post('/v1/flows/import/bulk', options, async (request, reply) => {
      const file = (await readFile(request, bulkFile)) as { workspace?: string; flows: FlowFile[] };
      const { flows, problems } = await importFlows(request, file.flows, file.workspace);
      await audit(request, 'flows.flow.imported', 'flows.flow', null, {
        count: flows.length,
        flow_ids: wholeIds(flows.map((flow) => flow.id)),
      });
      return reply.code(201).send({ items: flows, total: flows.length, problems });
    });
  });
}
