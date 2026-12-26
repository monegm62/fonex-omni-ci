/**
 * Two indexes of the runs are replaced.
 *
 * A run is saved several times for every message. While `updated_at` stood in an index, each save wrote to all
 * the indexes of the table; without it Postgres rewrites the row in place, as long as its page has room.
 *
 * The runs of one conversation get an index that starts with the conversation (see `activeOf` in kysely-store.ts).
 *
 * A step points to its run by the run's id alone. The check of the old key (company and run) let PostgreSQL walk an
 * index of the company, so every saved step read all the runs of a company without statistics.
 *
 * Runs outside a transaction (see migrate.ts): the table can be large and is written all the time.
 */
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { Database } from '../schema.js';

const NEW: Record<string, RawBuilder<unknown>> = {
  idx_omni_flows_flow_runs_running_account: sql`(account_id) WHERE status = 'running'`,
  idx_omni_flows_flow_runs_conversation_started: sql`(conversation_id, started_at)`,
};
const OLD: Record<string, RawBuilder<unknown>> = {
  idx_omni_flows_flow_runs_running: sql`(updated_at) WHERE status = 'running'`,
  idx_omni_flows_flow_runs_conversation: sql`(account_id, conversation_id, started_at)`,
};

const COMPOSITE = 'fk_omni_flows_flow_run_steps_run';
const SINGLE = 'fk_omni_flows_flow_run_steps_run_id';

async function replace(db: Kysely<Database>, made: typeof NEW, dropped: typeof NEW) {
  await sql`SET statement_timeout = 0`.execute(db);
  try {
    for (const [name, columns] of Object.entries(made)) {
      // An attempt that was stopped leaves an index that is not valid, and IF NOT EXISTS would keep it.
      const { rows } = await sql`
        SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(${`omni_flows.${name}`}) AND NOT indisvalid
      `.execute(db);
      if (rows.length) await sql`DROP INDEX CONCURRENTLY omni_flows.${sql.ref(name)}`.execute(db);
      await sql`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${sql.ref(name)} ON omni_flows.flow_runs ${columns}`.execute(db);
    }
    for (const name of Object.keys(dropped)) {
      await sql`DROP INDEX CONCURRENTLY IF EXISTS omni_flows.${sql.ref(name)}`.execute(db);
    }
  } finally {
    await sql`RESET statement_timeout`.execute(db);
  }
}

/** One statement, so that the steps are never without their run. The apps are stopped while this runs. */
const stepsBelongTo = (db: Kysely<Database>, columns: 'run' | 'company and run') => {
  const composite = columns === 'company and run';
  const name = sql.ref(composite ? COMPOSITE : SINGLE);
  return sql`
    ALTER TABLE omni_flows.flow_run_steps
      DROP CONSTRAINT IF EXISTS ${sql.ref(COMPOSITE)}, DROP CONSTRAINT IF EXISTS ${sql.ref(SINGLE)},
      ADD CONSTRAINT ${name} FOREIGN KEY ${composite ? sql`(account_id, run_id)` : sql`(run_id)`}
        REFERENCES omni_flows.flow_runs ${composite ? sql`(account_id, id)` : sql`(id)`} ON DELETE CASCADE
  `.execute(db);
};

export async function up(db: Kysely<Database>): Promise<void> {
  await replace(db, NEW, OLD);
  await stepsBelongTo(db, 'run');
  await sql`ALTER TABLE omni_flows.flow_runs SET (fillfactor = 80)`.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await replace(db, OLD, NEW);
  await stepsBelongTo(db, 'company and run');
  await sql`ALTER TABLE omni_flows.flow_runs RESET (fillfactor)`.execute(db);
}
