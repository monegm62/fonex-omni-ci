import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date | string, Date | string | undefined, Date | string | undefined>;

export interface CategoriesTable {
  id: Generated<string>;
  account_id: string | number;
  name: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface FlowsTable {
  id: Generated<string>;
  account_id: string | number;
  category_id: string | null;
  name: string;
  description: string;
  type: 'web_chat' | 'facebook' | 'whatsapp' | 'general';
  version_label: string;
  source: 'studio' | 'import';
  draft: unknown;
  draft_configurations: unknown;
  draft_configuration_schema: unknown;
  draft_translations: unknown;
  draft_revision: Generated<number>;
  live_version_id: string | null;
  active: Generated<boolean>;
  last_run_at: Date | string | null;
  created_by: string | number | null;
  updated_by: string | number | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface FlowVersionsTable {
  id: Generated<string>;
  flow_id: string;
  account_id: string | number;
  number: number;
  version_label: string;
  graph: unknown;
  configuration_schema: unknown;
  configurations: unknown;
  translations: unknown;
  triggers: unknown;
  checksum: string;
  published_by: string | number | null;
  published_at: Timestamp;
}

export interface FlowTriggersTable {
  id: Generated<string>;
  account_id: string | number;
  flow_id: string;
  trigger_key:
    | 'INTENT'
    | 'NEW_MESSAGE'
    | 'SYSTEM_EVENT'
    | 'REMINDER_EXPIRATION'
    | 'RUN_FLOW'
    | 'WEBHOOK'
    | 'EXECUTE_FLOW'
    | 'RESUME_FLOWS';
  trigger_value: string;
  priority: Generated<number>;
}

export interface FlowTableRowsTable {
  id: Generated<string>;
  account_id: string | number;
  flow_id: string;
  table_key: string;
  data: unknown;
  position: Generated<number>;
  active: Generated<boolean>;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  updated_by: string | number | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface FunctionsTable {
  id: Generated<string>;
  account_id: string | number;
  name: string;
  description: string;
  params_schema: unknown;
  call_function: string;
  language: Generated<'javascript'>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ApiKeysTable {
  id: Generated<string>;
  account_id: string | number;
  key_hash: string;
  key_prefix: string;
  secret_enc: string;
  created_by: string | number | null;
  created_at: Timestamp;
  last_used_at: Date | string | null;
}

export interface AutomationSettingsTable {
  account_id: string | number;
  intent_confidence_threshold: number;
  handover_timeout_sec: number;
  language_detection: boolean;
  updated_at: Timestamp;
}

export interface FlowRunsTable {
  id: string;
  account_id: string | number;
  flow_id: string;
  flow_version_id: string | null;
  conversation_id: string | number | null;
  contact_id: string | number | null;
  inbox_id: string | number | null;
  trigger_key: string;
  trigger_value: string;
  status:
    | 'running'
    | 'waiting'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'expired'
    | 'handed_over';
  waiting_step_id: string | null;
  context: unknown;
  parent_run_id: string | null;
  depth: Generated<number>;
  mode: Generated<'live' | 'debug' | 'test'>;
  executed_steps: Generated<number>;
  error_type: 'STEP_EXECUTION_ERROR' | 'API_ERROR' | 'FLOW_FORMAT_ERROR' | null;
  error_message: string | null;
  started_at: Timestamp;
  finished_at: Date | string | null;
  duration_ms: number | null;
  state: unknown;
  fence: ColumnType<string | number, string | number | undefined, string | number>;
  wake_at: Date | string | null;
  expires_at: Date | string | null;
  updated_at: Timestamp;
}

export interface FlowInboxTable {
  id: Generated<string>;
  account_id: string | number;
  kind: 'message' | 'event';
  external_id: string;
  conversation_id: string | number | null;
  body: unknown;
  response: unknown;
  done: Generated<boolean>;
  created_at: Timestamp;
}

export interface FlowReleasesTable {
  id: Generated<string>;
  account_id: string | number;
  conversation_id: string | number;
  run_id: string;
  message_id: string;
  reason: string;
  created_at: Generated<Date | string>;
  done_at: ColumnType<Date | string | null, never, Date | null>;
}

export interface FlowRunStepsTable {
  id: Generated<string>;
  run_id: string;
  account_id: string | number;
  ordinal: number;
  step_id: string;
  step_type: string;
  block_name: string;
  event: 'start' | 'execution' | 'end' | 'error' | 'reply' | 'log';
  step_status: 'NEW' | 'PENDING' | 'EXCUTED';
  input_excerpt: unknown;
  output_excerpt: unknown;
  duration_ms: number | null;
  created_at: Timestamp;
}

export interface FlowTimersTable {
  id: Generated<string>;
  account_id: string | number;
  conversation_id: string | number | null;
  run_id: string | null;
  identifier: string;
  event_name: string;
  fires_at: Date | string;
  status: Generated<'pending' | 'fired' | 'cancelled'>;
  bullmq_job_id: string | null;
  created_at: Timestamp;
}

export interface Database {
  'omni_flows.categories': CategoriesTable;
  'omni_flows.flows': FlowsTable;
  'omni_flows.flow_versions': FlowVersionsTable;
  'omni_flows.flow_triggers': FlowTriggersTable;
  'omni_flows.flow_table_rows': FlowTableRowsTable;
  'omni_flows.functions': FunctionsTable;
  'omni_flows.api_keys': ApiKeysTable;
  'omni_flows.automation_settings': AutomationSettingsTable;
  'omni_flows.flow_runs': FlowRunsTable;
  'omni_flows.flow_run_steps': FlowRunStepsTable;
  'omni_flows.flow_timers': FlowTimersTable;
  'omni_flows.flow_inbox': FlowInboxTable;
  'omni_flows.flow_releases': FlowReleasesTable;
}
