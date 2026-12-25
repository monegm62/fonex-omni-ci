/** Releases omni-core has still to hear of (contract, Release): written with what caused them. */
import { sql, type Kysely } from 'kysely';
import type { Database } from '../schema.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    CREATE TABLE omni_flows.flow_releases (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      conversation_id bigint NOT NULL,
      run_id uuid NOT NULL,
      message_id text NOT NULL,
      reason text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      done_at timestamptz NULL,
      CONSTRAINT uq_omni_flows_flow_releases UNIQUE (account_id, run_id, message_id)
    )
  `.execute(db);
  await sql`
    CREATE INDEX idx_omni_flows_flow_releases_pending
      ON omni_flows.flow_releases (created_at) WHERE done_at IS NULL
  `.execute(db);
  // Retention purges by age.
  await sql`CREATE INDEX idx_omni_flows_flow_inbox_age ON omni_flows.flow_inbox (created_at)`.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.withSchema('omni_flows').dropIndex('idx_omni_flows_flow_inbox_age').ifExists().execute();
  await db.schema.withSchema('omni_flows').dropTable('flow_releases').ifExists().execute();
}
