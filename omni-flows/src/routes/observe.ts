/** Design 10, S7: the Flows Audit dashboard, the Debug Console and Test. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import type { FlowType } from '../flows/catalogue.js';
import { publishProblems, type Compile } from '../flows/graph.js';
import { findFlow } from '../flows/queries.js';
import { checkGraph } from '../flows/schemas.js';
import { FlowFormatError, HttpError, notFound } from '../http/errors.js';
import type { Guards } from '../http/guards.js';
import { body, paging, pathId, querySchema } from '../http/input.js';
import { listRuns, runDetail, UUID_RE } from '../observe/queries.js';
import type { DebugSessions } from '../observe/sessions.js';

/** Inside nginx's read timeout of 60 s. */
const PING_MS = 15_000;

const id = { type: 'string', pattern: '^[1-9][0-9]{0,17}$' };
const instant = { type: 'string', format: 'date-time' };
const runsQuery = querySchema({
  q: { type: 'string', maxLength: 120 },
  flow_id: id,
  status: {
    enum: ['running', 'waiting', 'completed', 'failed', 'cancelled', 'expired', 'handed_over'],
  },
  failed: { enum: ['true', 'false'] },
  from: instant,
  to: instant,
});
export const stepsQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { steps_page: { type: 'string', pattern: '^[1-9][0-9]{0,3}$' } },
};

const debugBody = body(['mode'], {
  mode: { enum: ['debug', 'test'] },
  event: { anyOf: [{ type: 'object' }, { type: 'null' }] },
});
const messageBody = body(['text'], {
  text: { type: 'string', maxLength: 4_000 },
  payload: { anyOf: [{ type: 'string', maxLength: 4_000 }, { type: 'null' }] },
});

export function observeRoutes(
  app: FastifyInstance,
  guards: Guards,
  db: Kysely<Database>,
  sessions: DebugSessions | undefined,
): void {
  const read = guards.requireWorkspaceRole('supervisor');
  const run = guards.requireWorkspaceRole('admin');

  app.get('/v1/flow-runs', { onRequest: read, schema: { querystring: runsQuery } }, async (request) => {
    const query = request.query as Record<string, string | undefined>;
    return listRuns(
      db,
      request.workspaceActor!.accountId,
      {
        q: query['q'],
        flowId: query['flow_id'],
        status: query['status'],
        failed: query['failed'] === 'true',
        from: query['from'],
        to: query['to'],
      },
      paging(request, 20),
    );
  });

  app.get('/v1/flow-runs/:id', { onRequest: read, schema: { querystring: stepsQuery } }, async (request) =>
    runDetail(
      db,
      request.workspaceActor!.accountId,
      (request.params as { id: string }).id,
      Number((request.query as { steps_page?: string }).steps_page ?? 1),
    ),
  );

  if (!sessions) return;
  // An open stream would otherwise keep the server from closing.
  app.addHook('preClose', () => sessions.closeAll());

  app.post('/v1/flows/:id/debug', { onRequest: run, schema: { body: debugBody } }, async (request, reply) => {
    const { accountId, userId } = request.workspaceActor!;
    const flowId = pathId(request);
    const { mode, event = null } = request.body as { mode: 'debug' | 'test'; event?: object | null };
    const flow = await findFlow(db, accountId, flowId);
    const compile: Compile = (schema) => request.compileValidationSchema(schema);
    checkGraph(flow.draft);
    const { problems } = publishProblems(flow.draft, flow.type as FlowType, compile);
    if (problems.length > 0) throw new FlowFormatError(problems);

    const stream = eventStream(reply);
    const runId = await sessions.start({
      accountId,
      userId,
      mode,
      version: {
        id: 0,
        flowId: Number(flowId),
        flowType: flow.type as FlowType,
        graph: flow.draft,
        configurations: (flow.draft_configurations ?? {}) as Record<string, unknown>,
        configurationSchema: (flow.draft_configuration_schema ?? []) as Array<{ key: string; type: string }>,
        translations: (flow.draft_translations ?? {}) as Record<string, Record<string, string>>,
      },
      event,
      emit: stream.send,
      closed: stream.end,
    });
    if (runId === null) throw new HttpError(429, 'too_many_sessions', 'Too many debug sessions are open');
    // The browser closing the stream stops the run.
    if (reply.raw.destroyed) await sessions.abort(runId);
    else reply.raw.once('close', () => void sessions.abort(runId).catch(() => {}));
    return reply;
  });

  app.post('/v1/flow-runs/:id/messages', { onRequest: run, schema: { body: messageBody } }, async (request, reply) => {
    const { accountId, userId } = request.workspaceActor!;
    const runId = (request.params as { id: string }).id;
    const { text, payload = null } = request.body as { text: string; payload?: string | null };
    // Another person's session and another workspace's look the same as none.
    if (!UUID_RE.test(runId) || !(await sessions.send(runId, accountId, userId, { text, payload }))) {
      throw notFound('No debug or test session of yours has this run');
    }
    return reply.code(204).send();
  });
}

/** Server-sent events on the reply, taken over from Fastify at the first event. */
function eventStream(reply: FastifyReply) {
  let ping: NodeJS.Timeout | undefined;
  return {
    send(name: string, data: unknown) {
      const raw = reply.raw;
      if (raw.destroyed || raw.writableEnded) return;
      if (!raw.headersSent) {
        reply.hijack();
        raw.writeHead(200, {
          ...(reply.getHeaders() as Record<string, string>),
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          'x-accel-buffering': 'no',
        });
        ping = setInterval(() => raw.write(': ping\n\n'), PING_MS);
        ping.unref();
        raw.once('close', () => clearInterval(ping));
      }
      raw.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() {
      clearInterval(ping);
      reply.raw.end();
    },
  };
}
