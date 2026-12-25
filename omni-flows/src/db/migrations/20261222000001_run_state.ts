/**
 * What the engine needs on top of S1: where a run stands, who may write it, and the inbox that
 * answers each omni-core message and event once and keeps them in arrival order.
 */
import { sql, type Kysely } from 'kysely';
import type { Database } from '../schema.js';

export async function up(db: Kysely<Database>): Promise<void> {
  // From Postgres, not Redis: a lost Redis must not restart the fencing tokens.
  await sql`CREATE SEQUENCE omni_flows.run_fence`.execute(db);

  await sql`
    ALTER TABLE omni_flows.flow_runs
      ADD COLUMN state jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN fence bigint NOT NULL DEFAULT 0,
      ADD COLUMN wake_at timestamptz NULL,
      ADD COLUMN expires_at timestamptz NULL,
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now()
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_conversation
      ON omni_flows.flow_runs (account_id, conversation_id, started_at)
  `.execute(db);
  // The sweeper's looks: stale running runs and expired waiting ones.
  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_running
      ON omni_flows.flow_runs (updated_at) WHERE status = 'running'
  `.execute(db);
  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_expiry
      ON omni_flows.flow_runs (expires_at) WHERE status = 'waiting'
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_inbox (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      kind text NOT NULL CHECK (kind IN ('message', 'event')),
      external_id text NOT NULL,
      conversation_id bigint NULL,
      body jsonb NOT NULL,
      response jsonb NULL,
      done boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_omni_flows_flow_inbox UNIQUE (account_id, kind, external_id)
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_inbox_queue
      ON omni_flows.flow_inbox (account_id, conversation_id, id) WHERE NOT done
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`DROP TABLE IF EXISTS omni_flows.flow_inbox`.execute(db);
  await sql`DROP INDEX IF EXISTS omni_flows.idx_omni_flows_flow_runs_conversation`.execute(db);
  await sql`DROP INDEX IF EXISTS omni_flows.idx_omni_flows_flow_runs_running`.execute(db);
  await sql`DROP INDEX IF EXISTS omni_flows.idx_omni_flows_flow_runs_expiry`.execute(db);
  await sql`
    ALTER TABLE IF EXISTS omni_flows.flow_runs
      DROP COLUMN IF EXISTS state,
      DROP COLUMN IF EXISTS fence,
      DROP COLUMN IF EXISTS wake_at,
      DROP COLUMN IF EXISTS expires_at,
      DROP COLUMN IF EXISTS updated_at
  `.execute(db);
  await sql`DROP SEQUENCE IF EXISTS omni_flows.run_fence`.execute(db);
}
