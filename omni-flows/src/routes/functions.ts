/** Functions (design 8.6): the user's JavaScript, called from flows and by AI Agents. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql, type Kysely } from 'kysely';
import type { Audit } from '../audit.js';
import { CodeError, type CodeSandbox, type RunContext } from '../code/index.js';
import { argumentsError, schemaError } from '../code/schema.js';
import { serviceAccountId } from '../code/service-auth.js';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/schema.js';
import { isObject, list } from '../flows/catalogue.js';
import { description } from '../flows/schemas.js';
import { conflict, invalid, notFound } from '../http/errors.js';
import type { Guards } from '../http/guards.js';
import { body, paging, pathId, querySchema } from '../http/input.js';

/** The name is written as `functions.<name>`, so it has to be a JavaScript identifier. */
const NAME_PATTERN = '^[A-Za-z_][A-Za-z0-9_]{0,63}$';
const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'then']);
const NAME_TAKEN = 'A function with this name already exists';
const MAX_CODE_CHARS = 20_000;

interface FunctionInput {
  name: string;
  description?: string;
  params_schema?: object;
  call_function: string;
}

const inputBody = body(['name', 'call_function'], {
  name: { type: 'string', pattern: NAME_PATTERN },
  description,
  params_schema: { type: 'object' },
  call_function: { type: 'string', maxLength: MAX_CODE_CHARS },
});

function values(input: FunctionInput) {
  if (RESERVED.has(input.name)) throw invalid('This name is reserved');
  if (!input.call_function.trim()) throw invalid('Call function is required');
  const schema = input.params_schema ?? { type: 'object', properties: {} };
  const problem = schemaError(schema);
  if (problem) throw invalid(problem, 'invalid_schema');
  return {
    name: input.name,
    description: input.description ?? '',
    params_schema: JSON.stringify(schema),
    call_function: input.call_function,
  };
}

/**
 * Whether a graph's code calls the function by name: `functions.f` or `functions['f']`.
 * A computed name (`functions[variable]`) cannot be found this way.
 */
export function usesFunction(graph: unknown, name: string): boolean {
  // Names match NAME_PATTERN, so they need no escaping.
  const call = new RegExp(
    `(?<![\\w$.])functions\\s*(?:(?:\\?\\.|\\.)\\s*${name}(?![\\w$])|(?:\\?\\.)?\\[\\s*(['"\`])${name}\\1\\s*\\])`,
  );
  return list(isObject(graph) ? graph.steps : undefined).some((step) => {
    if (!isObject(step)) return false;
    const settings = isObject(step.settings) ? step.settings : {};
    const code = step.type === 'action' || (step.type === 'condition' && settings.mode === 'code') ? settings.code : '';
    return (typeof code === 'string' && call.test(code)) || usesFunction(step, name);
  });
}

export function functionRoutes(
  app: FastifyInstance,
  guards: Guards,
  audit: Audit,
  db: Kysely<Database>,
  config: AppConfig,
  sandbox: CodeSandbox,
): void {
  const admin = guards.requireWorkspaceRole('admin');
  async function find(accountId: number, id: string) {
    const row = await db
      .selectFrom('omni_flows.functions')
      .selectAll()
      .where('account_id', '=', accountId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Function not found');
    return row;
  }

  // The workspace id stays out of the answer: an undefined key is not sent.
  const toFunction = <T extends { id: string }>(row: T) => ({ ...row, id: Number(row.id), account_id: undefined });

  /** Flows of the workspace whose draft or live version calls the function. */
  async function flowsUsing(accountId: number, name: string) {
    const like = `%${name}%`;
    const rows = await db
      .selectFrom('omni_flows.flows as f')
      .leftJoin('omni_flows.flow_versions as v', (join) =>
        join.onRef('v.id', '=', 'f.live_version_id').onRef('v.account_id', '=', 'f.account_id'),
      )
      .select(['f.id', 'f.name', 'f.draft', 'v.graph'])
      .where('f.account_id', '=', accountId)
      .where(sql<boolean>`(f.draft::text like ${like} or v.graph::text like ${like})`)
      .orderBy('f.name')
      .execute();
    return rows
      .filter((row) => usesFunction(row.draft, name) || usesFunction(row.graph, name))
      .map((row) => ({ id: Number(row.id), name: row.name }));
  }

  const inUse = (reply: FastifyReply, flows: { id: number; name: string }[]) =>
    reply.code(409).send({ error: 'function_in_use', message: 'Flows use this function', flows });

  const asNameClash = (err: unknown): never => {
    throw (err as { code?: string }).code === '23505' ? conflict(NAME_TAKEN) : err;
  };

  app.get(
    '/v1/functions',
    { onRequest: admin, schema: { querystring: querySchema({ q: { type: 'string', maxLength: 64 } }) } },
    async (request) => {
      const { accountId } = request.workspaceActor!;
      const { page, perPage, offset } = paging(request, 50);
      const { q } = request.query as { q?: string };
      let query = db.selectFrom('omni_flows.functions').where('account_id', '=', accountId);
      if (q) query = query.where('name', 'ilike', `%${q.replace(/[\\%_]/g, '\\$&')}%`);
      const rows = await query
        .select(['id', 'name', 'description', 'params_schema', 'updated_at'])
        .orderBy('name')
        .limit(perPage)
        .offset(offset)
        .execute();
      const count = await query.select((eb) => eb.fn.countAll().as('total')).executeTakeFirstOrThrow();
      return { items: rows.map(toFunction), total: Number(count.total), page, per_page: perPage };
    },
  );

  app.post('/v1/functions', { onRequest: admin, schema: { body: inputBody } }, async (request, reply) => {
    const { accountId } = request.workspaceActor!;
    const row = await db
      .insertInto('omni_flows.functions')
      .values({ account_id: accountId, ...values(request.body as FunctionInput) })
      .returningAll()
      .executeTakeFirstOrThrow()
      .catch(asNameClash);
    await audit(request, 'flows.function.created', 'flows.function', row.id, { name: row.name });
    return reply.code(201).send(toFunction(row));
  });

  app.get('/v1/functions/:id', { onRequest: admin }, async (request) =>
    toFunction(await find(request.workspaceActor!.accountId, pathId(request))),
  );

  app.put('/v1/functions/:id', { onRequest: admin, schema: { body: inputBody } }, async (request, reply) => {
    const { accountId } = request.workspaceActor!;
    const id = pathId(request);
    const next = values(request.body as FunctionInput);
    const { name } = await find(accountId, id);
    // A new name breaks the same flows a delete would.
    if (next.name !== name) {
      const flows = await flowsUsing(accountId, name);
      if (flows.length) return inUse(reply, flows);
    }
    const row = await db
      .updateTable('omni_flows.functions')
      .set({ ...next, updated_at: new Date() })
      .where('account_id', '=', accountId)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst()
      .catch(asNameClash);
    if (!row) throw notFound('Function not found');
    await audit(request, 'flows.function.updated', 'flows.function', row.id, { name: row.name });
    return toFunction(row);
  });

  app.delete('/v1/functions/:id', { onRequest: admin }, async (request, reply) => {
    const { accountId } = request.workspaceActor!;
    const id = pathId(request);
    const { name } = await find(accountId, id);
    const flows = await flowsUsing(accountId, name);
    if (flows.length) return inUse(reply, flows);
    await db.deleteFrom('omni_flows.functions').where('account_id', '=', accountId).where('id', '=', id).execute();
    await audit(request, 'flows.function.deleted', 'flows.function', id, { name });
    return reply.code(204).send();
  });

  async function run(
    accountId: number,
    request: FastifyRequest,
    reply: FastifyReply,
    args: unknown,
    context?: RunContext,
    starting?: (name: string) => Promise<void>,
  ) {
    const fn = await find(accountId, pathId(request));
    const problem = argumentsError(fn.params_schema, args);
    if (problem) throw invalid(problem);
    await starting?.(fn.name);
    try {
      const { result, logs } = await sandbox.invoke(accountId, fn.call_function, args, context);
      return { result, logs };
    } catch (err) {
      if (!(err instanceof CodeError)) throw err;
      return reply
        .code(err.code === 'code_unavailable' ? 503 : 422)
        .send({ error: err.code, message: err.message, logs: err.logs });
    }
  }

  const args = { type: 'object' };

  app.post(
    '/v1/functions/:id/run',
    { onRequest: admin, schema: { body: body([], { args, context: { type: 'object' } }) } },
    async (request, reply) => {
      const input = request.body as { args?: object; context?: RunContext };
      // Audited before it runs: the code can call out, whatever happens to it afterwards.
      return run(request.workspaceActor!.accountId, request, reply, input.args ?? {}, input.context, (name) =>
        audit(request, 'flows.function.tested', 'flows.function', pathId(request), { name }),
      );
    },
  );

  const serviceAccounts = new WeakMap<FastifyRequest, number>();
  // Before the body is read, so an unknown caller sends nothing into the parser.
  const fromOmniAi = async (request: FastifyRequest, reply: FastifyReply) => {
    const account = await serviceAccountId(request.headers.authorization, config.omniFlowsServiceTokenSecret, 'omni-ai');
    if (account === null) return reply.code(401).send({ error: 'unauthorized', message: 'Invalid service token' });
    serviceAccounts.set(request, account);
  };
  const otherWorkspace = (reply: FastifyReply) =>
    reply.code(403).send({ error: 'forbidden', message: 'The token is for another workspace' });

  /** What an AI Agent is told about a function; its code stays here. */
  app.get(
    '/internal/v1/functions/:id',
    {
      onRequest: fromOmniAi,
      schema: { querystring: querySchema({ account_id: { type: 'string', pattern: '^[1-9][0-9]{0,15}$' } }) },
    },
    async (request, reply) => {
      const account = serviceAccounts.get(request)!;
      if (Number((request.query as { account_id?: string }).account_id) !== account) return otherWorkspace(reply);
      const { name, description: about, params_schema, id } = await find(account, pathId(request));
      return { id: Number(id), name, description: about, params_schema };
    },
  );

  app.post(
    '/internal/v1/functions/:id/invoke',
    {
      onRequest: fromOmniAi,
      // `context` says who the customer is; the model never writes it.
      schema: { body: body(['account_id', 'args'], { account_id: { type: 'integer' }, args, context: { type: 'object' } }) },
    },
    async (request, reply) => {
      const input = request.body as { account_id: number; args: object; context?: RunContext };
      const account = serviceAccounts.get(request)!;
      if (input.account_id !== account) return otherWorkspace(reply);
      return run(account, request, reply, input.args, input.context);
    },
  );
}
