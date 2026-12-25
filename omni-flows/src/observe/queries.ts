/**
 * The run audit's reads (design 10, S7). Live runs only: Debug and Test are seen on their own
 * stream. Every read is filtered by account, and steps are masked again on the way out, which
 * covers rows written before masking.
 */
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { notFound } from '../http/errors.js';
import { mask, scrub } from './mask.js';

export const STEPS_PER_PAGE = 200;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^[1-9][0-9]{0,15}$/;
const DAY_MS = 24 * 60 * 60 * 1_000;

export interface RunFilters {
  q?: string;
  flowId?: string;
  status?: string;
  failed?: boolean;
  from?: string;
  /** Excluded. */
  to?: string;
  /** Narrows to one conversation: the Inbox. */
  conversationId?: number;
}

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

/** The flows a search text names: by part of their name, or by id. */
async function namedFlows(db: Kysely<Database>, accountId: number, q: string): Promise<string[]> {
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await db
    .selectFrom('omni_flows.flows')
    .select('id')
    .where('account_id', '=', accountId)
    .where((eb) => eb.or([eb('name', 'ilike', like), ...(DIGITS.test(q) ? [eb('id', '=', q)] : [])]))
    .execute();
  return rows.map((r) => r.id);
}

async function filtered(db: Kysely<Database>, accountId: number, filters: RunFilters) {
  let query = db
    .selectFrom('omni_flows.flow_runs as r')
    .where('r.account_id', '=', accountId)
    .where('r.mode', '=', 'live');
  const { flowId, status, failed, from, to, conversationId } = filters;
  if (flowId) query = query.where('r.flow_id', '=', flowId);
  // `failed` is the screen's checkbox: it wins over the status list.
  if (failed) query = query.where('r.status', '=', 'failed');
  else if (status) query = query.where('r.status', '=', status as never);
  if (from) query = query.where('r.started_at', '>=', new Date(from));
  if (to) query = query.where('r.started_at', '<', new Date(to));
  if (conversationId !== undefined) query = query.where('r.conversation_id', '=', conversationId);

  const q = filters.q?.trim();
  if (!q) return query;
  if (UUID_RE.test(q)) return query.where('r.id', '=', q);
  const flows = await namedFlows(db, accountId, q);
  return query.where((eb) =>
    eb.or([
      ...(flows.length ? [eb('r.flow_id', 'in', flows)] : []),
      ...(DIGITS.test(q) ? [eb('r.conversation_id', '=', q)] : []),
      sql<boolean>`false`,
    ]),
  );
}

const COLUMNS = [
  'r.id', 'r.flow_id', 'f.name as flow_name', 'r.conversation_id', 'r.status', 'r.executed_steps',
  'r.duration_ms', 'r.error_type', 'r.error_message', 'r.started_at', 'r.finished_at',
  sql<string | null>`r.context->'context'->>'platform'`.as('platform'),
] as const;

function withFlow(query: Awaited<ReturnType<typeof filtered>>) {
  return query
    .innerJoin('omni_flows.flows as f', (join) =>
      join.onRef('f.id', '=', 'r.flow_id').onRef('f.account_id', '=', 'r.account_id'),
    )
    .select(COLUMNS);
}

type Row = Awaited<ReturnType<ReturnType<typeof withFlow>['execute']>>[number];

const toRun = (row: Row) => ({
  id: row.id,
  flow_id: Number(row.flow_id),
  flow_name: row.flow_name,
  conversation_id: row.conversation_id === null ? null : Number(row.conversation_id),
  platform: row.platform ?? null,
  status: row.status,
  executed_steps: row.executed_steps,
  duration_ms: row.duration_ms,
  error_type: row.error_type,
  error_message: row.error_message === null ? null : scrub(row.error_message),
  started_at: iso(row.started_at as Date | string)!,
  finished_at: iso(row.finished_at),
});

export async function listRuns(
  db: Kysely<Database>,
  accountId: number,
  filters: RunFilters,
  { page, perPage, offset }: { page: number; perPage: number; offset: number },
) {
  const query = await filtered(db, accountId, filters);
  const [rows, count] = await Promise.all([
    withFlow(query)
      .orderBy('r.started_at', 'desc')
      .orderBy('r.id', 'desc')
      .limit(perPage)
      .offset(offset)
      .execute(),
    query.select((eb) => eb.fn.countAll().as('n')).executeTakeFirst(),
  ]);
  return { items: rows.map(toRun), total: Number(count?.n ?? 0), page, per_page: perPage };
}

/** One run with a page of its steps. With a conversation, only a run of that conversation. */
export async function runDetail(
  db: Kysely<Database>,
  accountId: number,
  runId: string,
  page: number,
  conversationId?: number,
) {
  if (!UUID_RE.test(runId)) throw notFound('Run not found');
  const run = await filtered(db, accountId, { conversationId });
  const row = await withFlow(run).where('r.id', '=', runId).executeTakeFirst();
  if (!row) throw notFound('Run not found');

  const steps = db
    .selectFrom('omni_flows.flow_run_steps')
    .where('account_id', '=', accountId)
    .where('run_id', '=', runId)
    // Only the month partitions since the run began; a day to spare for the two clocks.
    .where('created_at', '>=', new Date(new Date(row.started_at as string).getTime() - DAY_MS));
  const [rows, count] = await Promise.all([
    steps
      .select([
        'ordinal', 'step_id', 'step_type', 'block_name', 'event', 'step_status', 'input_excerpt',
        'output_excerpt', 'duration_ms', 'created_at',
      ])
      .orderBy('ordinal')
      .orderBy('id')
      .limit(STEPS_PER_PAGE)
      .offset((page - 1) * STEPS_PER_PAGE)
      .execute(),
    steps.select((eb) => eb.fn.countAll().as('n')).executeTakeFirst(),
  ]);
  return {
    ...toRun(row),
    steps: rows.map(({ input_excerpt, output_excerpt, created_at, ...step }) => ({
      ...step,
      input: mask(input_excerpt ?? null),
      output: mask(output_excerpt ?? null),
      created_at: iso(created_at as Date | string)!,
    })),
    steps_total: Number(count?.n ?? 0),
    steps_page: page,
    steps_per_page: STEPS_PER_PAGE,
  };
}
