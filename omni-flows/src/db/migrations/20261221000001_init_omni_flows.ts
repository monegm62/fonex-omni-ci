import { sql, type Kysely } from 'kysely';
import { ensureRunStepPartitions } from '../partitions.js';
import type { Database } from '../schema.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`CREATE SCHEMA IF NOT EXISTS omni_flows`.execute(db);

  await sql`
    CREATE TABLE omni_flows.categories (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_omni_flows_categories_tenant UNIQUE (account_id, id)
    )
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX idx_omni_flows_categories_account_lower_name
      ON omni_flows.categories (account_id, lower(name))
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flows (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      category_id bigint NULL,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      type text NOT NULL CHECK (type IN ('web_chat', 'facebook', 'whatsapp', 'general')),
      version_label text NOT NULL DEFAULT '1.0',
      source text NOT NULL DEFAULT 'studio' CHECK (source IN ('studio', 'import')),
      draft jsonb NOT NULL DEFAULT '{"steps":[],"edges":[],"viewport":{"x":0,"y":0,"zoom":1}}'::jsonb,
      draft_configurations jsonb NOT NULL DEFAULT '{}'::jsonb,
      draft_configuration_schema jsonb NOT NULL DEFAULT '[]'::jsonb,
      draft_translations jsonb NOT NULL DEFAULT '{}'::jsonb,
      draft_revision integer NOT NULL DEFAULT 1,
      live_version_id bigint NULL,
      active boolean NOT NULL DEFAULT false,
      last_run_at timestamptz NULL,
      created_by bigint NULL,
      updated_by bigint NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_omni_flows_flows_account_name UNIQUE (account_id, name),
      CONSTRAINT uq_omni_flows_flows_tenant UNIQUE (account_id, id),
      CONSTRAINT fk_omni_flows_flows_category FOREIGN KEY (account_id, category_id)
        REFERENCES omni_flows.categories(account_id, id) ON DELETE RESTRICT
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flows_account_category
      ON omni_flows.flows (account_id, category_id)
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flows_account_type_active
      ON omni_flows.flows (account_id, type, active)
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_versions (
      id bigserial PRIMARY KEY,
      flow_id bigint NOT NULL,
      account_id bigint NOT NULL,
      number integer NOT NULL,
      version_label text NOT NULL DEFAULT '1.0',
      graph jsonb NOT NULL,
      configuration_schema jsonb NOT NULL DEFAULT '[]'::jsonb,
      configurations jsonb NOT NULL DEFAULT '{}'::jsonb,
      translations jsonb NOT NULL DEFAULT '{}'::jsonb,
      triggers jsonb NOT NULL DEFAULT '[]'::jsonb,
      checksum text NOT NULL,
      published_by bigint NULL,
      published_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_omni_flows_flow_versions_flow_number UNIQUE (flow_id, number),
      CONSTRAINT uq_omni_flows_flow_versions_tenant UNIQUE (account_id, id),
      CONSTRAINT fk_omni_flows_flow_versions_flow FOREIGN KEY (account_id, flow_id)
        REFERENCES omni_flows.flows(account_id, id) ON DELETE CASCADE
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_versions_account_flow
      ON omni_flows.flow_versions (account_id, flow_id)
  `.execute(db);

  await sql`
    ALTER TABLE omni_flows.flows
      ADD CONSTRAINT fk_omni_flows_flows_live_version
      FOREIGN KEY (account_id, live_version_id) REFERENCES omni_flows.flow_versions(account_id, id)
      ON DELETE SET NULL (live_version_id)
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_triggers (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      flow_id bigint NOT NULL,
      trigger_key text NOT NULL CHECK (
        trigger_key IN (
          'INTENT',
          'NEW_MESSAGE',
          'SYSTEM_EVENT',
          'REMINDER_EXPIRATION',
          'RUN_FLOW',
          'WEBHOOK',
          'EXECUTE_FLOW',
          'RESUME_FLOWS'
        )
      ),
      trigger_value text NOT NULL DEFAULT '',
      priority integer NOT NULL DEFAULT 0,
      CONSTRAINT uq_omni_flows_flow_triggers UNIQUE (account_id, trigger_key, trigger_value, flow_id),
      CONSTRAINT fk_omni_flows_flow_triggers_flow FOREIGN KEY (account_id, flow_id)
        REFERENCES omni_flows.flows(account_id, id) ON DELETE CASCADE
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_triggers_lookup
      ON omni_flows.flow_triggers (account_id, trigger_key, trigger_value)
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_table_rows (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      flow_id bigint NOT NULL,
      table_key text NOT NULL,
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      position integer NOT NULL DEFAULT 0,
      active boolean NOT NULL DEFAULT true,
      starts_at timestamptz NULL,
      ends_at timestamptz NULL,
      updated_by bigint NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ck_omni_flows_flow_table_rows_window CHECK (ends_at > starts_at),
      CONSTRAINT fk_omni_flows_flow_table_rows_flow FOREIGN KEY (account_id, flow_id)
        REFERENCES omni_flows.flows(account_id, id) ON DELETE CASCADE
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_table_rows_lookup
      ON omni_flows.flow_table_rows (account_id, flow_id, table_key, position)
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.functions (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      params_schema jsonb NOT NULL DEFAULT '{"type":"object","properties":{}}'::jsonb,
      call_function text NOT NULL DEFAULT '',
      language text NOT NULL DEFAULT 'javascript' CHECK (language IN ('javascript')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_omni_flows_functions_account_name UNIQUE (account_id, name)
    )
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.api_keys (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      key_hash text NOT NULL UNIQUE,
      key_prefix text NOT NULL,
      secret_enc text NOT NULL,
      created_by bigint NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz NULL
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_api_keys_account
      ON omni_flows.api_keys (account_id)
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.automation_settings (
      account_id bigint PRIMARY KEY,
      intent_confidence_threshold smallint NOT NULL DEFAULT 40 CHECK (
        intent_confidence_threshold >= 0 AND intent_confidence_threshold <= 100
      ),
      handover_timeout_sec integer NOT NULL DEFAULT 0 CHECK (handover_timeout_sec >= 0),
      language_detection boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_runs (
      id uuid PRIMARY KEY,
      account_id bigint NOT NULL,
      flow_id bigint NOT NULL,
      flow_version_id bigint NULL,
      conversation_id bigint NULL,
      contact_id bigint NULL,
      inbox_id bigint NULL,
      trigger_key text NOT NULL,
      trigger_value text NOT NULL DEFAULT '',
      status text NOT NULL CHECK (
        status IN ('running', 'waiting', 'completed', 'failed', 'cancelled', 'expired', 'handed_over')
      ),
      waiting_step_id text NULL,
      context jsonb NOT NULL DEFAULT '{}'::jsonb,
      parent_run_id uuid NULL,
      depth smallint NOT NULL DEFAULT 0,
      mode text NOT NULL DEFAULT 'live' CHECK (mode IN ('live', 'debug', 'test')),
      executed_steps integer NOT NULL DEFAULT 0,
      error_type text NULL CHECK (
        error_type IS NULL OR error_type IN ('STEP_EXECUTION_ERROR', 'API_ERROR', 'FLOW_FORMAT_ERROR')
      ),
      error_message text NULL,
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz NULL,
      duration_ms integer NULL,
      CONSTRAINT uq_omni_flows_flow_runs_tenant UNIQUE (account_id, id),
      CONSTRAINT fk_omni_flows_flow_runs_flow FOREIGN KEY (account_id, flow_id)
        REFERENCES omni_flows.flows(account_id, id) ON DELETE CASCADE,
      CONSTRAINT fk_omni_flows_flow_runs_version FOREIGN KEY (account_id, flow_version_id)
        REFERENCES omni_flows.flow_versions(account_id, id) ON DELETE SET NULL (flow_version_id),
      CONSTRAINT fk_omni_flows_flow_runs_parent FOREIGN KEY (account_id, parent_run_id)
        REFERENCES omni_flows.flow_runs(account_id, id) ON DELETE SET NULL (parent_run_id)
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_parent
      ON omni_flows.flow_runs (account_id, parent_run_id)
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_account_started
      ON omni_flows.flow_runs (account_id, started_at DESC)
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_waiting
      ON omni_flows.flow_runs (account_id, conversation_id, status)
      WHERE status = 'waiting'
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_account_flow_started
      ON omni_flows.flow_runs (account_id, flow_id, started_at)
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_runs_failed
      ON omni_flows.flow_runs (account_id, status)
      WHERE status = 'failed'
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_run_steps (
      id bigserial NOT NULL,
      run_id uuid NOT NULL,
      account_id bigint NOT NULL,
      ordinal integer NOT NULL,
      step_id text NOT NULL,
      step_type text NOT NULL,
      block_name text NOT NULL DEFAULT '',
      event text NOT NULL CHECK (event IN ('start', 'execution', 'end', 'error', 'reply', 'log')),
      step_status text NOT NULL CHECK (step_status IN ('NEW', 'PENDING', 'EXCUTED')),
      input_excerpt jsonb NULL,
      output_excerpt jsonb NULL,
      duration_ms integer NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (id, created_at),
      CONSTRAINT fk_omni_flows_flow_run_steps_run FOREIGN KEY (account_id, run_id)
        REFERENCES omni_flows.flow_runs(account_id, id) ON DELETE CASCADE
    ) PARTITION BY RANGE (created_at)
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_run_steps_default
      PARTITION OF omni_flows.flow_run_steps DEFAULT
  `.execute(db);

  await ensureRunStepPartitions(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_run_steps_run_ordinal
      ON omni_flows.flow_run_steps (run_id, ordinal)
  `.execute(db);

  await sql`
    CREATE TABLE omni_flows.flow_timers (
      id bigserial PRIMARY KEY,
      account_id bigint NOT NULL,
      conversation_id bigint NULL,
      run_id uuid NULL,
      identifier text NOT NULL,
      event_name text NOT NULL,
      fires_at timestamptz NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fired', 'cancelled')),
      bullmq_job_id text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT fk_omni_flows_flow_timers_run FOREIGN KEY (account_id, run_id)
        REFERENCES omni_flows.flow_runs(account_id, id) ON DELETE SET NULL (run_id)
    )
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_timers_run
      ON omni_flows.flow_timers (account_id, run_id)
  `.execute(db);

  await sql`
    CREATE INDEX idx_omni_flows_flow_timers_status_fires
      ON omni_flows.flow_timers (status, fires_at)
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX uq_omni_flows_flow_timers_pending
      ON omni_flows.flow_timers (account_id, conversation_id, identifier)
      WHERE status = 'pending' AND conversation_id IS NOT NULL
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE IF EXISTS omni_flows.flows DROP CONSTRAINT IF EXISTS fk_omni_flows_flows_live_version`.execute(
    db,
  );
  await sql`DROP TABLE IF EXISTS omni_flows.flow_timers`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.flow_run_steps`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.flow_runs`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.automation_settings`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.api_keys`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.functions`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.flow_table_rows`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.flow_triggers`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.flow_versions`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.flows`.execute(db);
  await sql`DROP TABLE IF EXISTS omni_flows.categories`.execute(db);
}
