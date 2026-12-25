/** Design 10, S7: what the run audit filters and purges by, at 500,000 runs and more. */
import { sql, type Kysely } from 'kysely';
import type { Database } from '../schema.js';

export async function up(db: Kysely<Database>): Promise<void> {
  // The audit shows live runs only, newest first. Each filter has its own index in that order.
  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_audit
      ON omni_flows.flow_runs (account_id, started_at DESC, id DESC) WHERE mode = 'live'
  `.execute(db);
  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_audit_flow
      ON omni_flows.flow_runs (account_id, flow_id, started_at DESC, id DESC) WHERE mode = 'live'
  `.execute(db);
  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_audit_status
      ON omni_flows.flow_runs (account_id, status, started_at DESC, id DESC) WHERE mode = 'live'
  `.execute(db);
  // Retention purges by age.
  await sql`CREATE INDEX idx_omni_flows_flow_runs_age ON omni_flows.flow_runs (started_at)`.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  for (const name of ['audit', 'audit_flow', 'audit_status', 'age']) {
    await db.schema.withSchema('omni_flows').dropIndex(`idx_omni_flows_flow_runs_${name}`).ifExists().execute();
  }
}
