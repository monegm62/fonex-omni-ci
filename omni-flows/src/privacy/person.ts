/**
 * Export and erase of what omni-flows keeps about one person (Egyptian law 151/2020). omni-core
 * says which conversations and messages are theirs and calls until nothing is left. An erase
 * empties the runs and keeps their rows, dates and states: the run audit counts them.
 */
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { mask } from '../observe/mask.js';

const PURGE_RUNS = 200;
const PAGE = 50;

/** One part of the erase; true when nothing is left. Safe to repeat. */
export async function purgePerson(
  db: Kysely<Database>,
  accountId: number,
  conversationIds: number[],
  messageIds: number[],
): Promise<boolean> {
  if (messageIds.length > 0) {
    // What the customer wrote and what was answered; the row stays, so a repeated message starts nothing.
    await db
      .updateTable('omni_flows.flow_inbox')
      .set({ body: '{}', response: null, done: true })
      .where('account_id', '=', accountId)
      .where('kind', '=', 'message')
      .where('external_id', 'in', messageIds.map(String))
      .execute();
  }
  if (conversationIds.length === 0) return true;

  await db
    .updateTable('omni_flows.flow_timers')
    .set({ status: 'cancelled' })
    .where('account_id', '=', accountId)
    .where('conversation_id', 'in', conversationIds)
    .where('status', '=', 'pending')
    .execute();
  const runs = await db
    .selectFrom('omni_flows.flow_runs')
    .select('id')
    .where('account_id', '=', accountId)
    .where('conversation_id', 'in', conversationIds)
    .where(
      sql<boolean>`(context <> '{}'::jsonb or state <> '{}'::jsonb or error_message is not null or status in ('running', 'waiting'))`,
    )
    .orderBy('id')
    .limit(PURGE_RUNS)
    .execute();
  const ids = runs.map((run) => run.id);
  if (ids.length > 0) {
    await db
      .updateTable('omni_flows.flow_run_steps')
      .set({ input_excerpt: null, output_excerpt: null })
      .where('account_id', '=', accountId)
      .where('run_id', 'in', ids)
      .execute();
    // The runs last: until then they say that something is left.
    await db
      .updateTable('omni_flows.flow_runs')
      .set({
        context: '{}',
        state: '{}',
        error_message: null,
        status: sql`case when status in ('running', 'waiting') then 'cancelled' else status end`,
        finished_at: sql`coalesce(finished_at, now())`,
        waiting_step_id: null,
        wake_at: null,
        expires_at: null,
      })
      .where('account_id', '=', accountId)
      .where('id', 'in', ids)
      .execute();
  }
  return ids.length < PURGE_RUNS;
}

export interface ExportPage {
  items: Array<{ kind: 'flow_run'; conversation_id: number; at: string; data: unknown }>;
  next: string | null;
}

/** One page of the runs with their variables and steps. Credentials stay masked, as on every screen. */
export async function exportPerson(
  db: Kysely<Database>,
  accountId: number,
  conversationIds: number[],
  after: string | null,
): Promise<ExportPage> {
  if (conversationIds.length === 0) return { items: [], next: null };
  let query = db
    .selectFrom('omni_flows.flow_runs as r')
    .innerJoin('omni_flows.flows as f', (join) =>
      join.onRef('f.id', '=', 'r.flow_id').onRef('f.account_id', '=', 'r.account_id'),
    )
    .select(['r.id', 'f.name', 'r.conversation_id', 'r.status', 'r.context', 'r.started_at'])
    .where('r.account_id', '=', accountId)
    .where('r.conversation_id', 'in', conversationIds);
  if (after) query = query.where('r.id', '>', after);
  const runs = await query.orderBy('r.id').limit(PAGE).execute();
  if (runs.length === 0) return { items: [], next: null };

  const steps = await db
    .selectFrom('omni_flows.flow_run_steps')
    .select(['run_id', 'block_name', 'step_type', 'event', 'input_excerpt', 'output_excerpt'])
    .where('account_id', '=', accountId)
    .where('run_id', 'in', runs.map((run) => run.id))
    .orderBy('ordinal')
    .execute();
  const items = runs.map((run) => ({
    kind: 'flow_run' as const,
    conversation_id: Number(run.conversation_id),
    at: new Date(run.started_at as Date | string).toISOString(),
    data: {
      flow: run.name,
      status: run.status,
      values: mask(run.context),
      steps: steps
        .filter((step) => step.run_id === run.id)
        .map((step) => ({
          block: step.block_name,
          type: step.step_type,
          event: step.event,
          input: mask(step.input_excerpt),
          output: mask(step.output_excerpt),
        })),
    },
  }));
  return { items, next: runs.length === PAGE ? runs.at(-1)!.id : null };
}
