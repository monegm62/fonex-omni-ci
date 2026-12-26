import { readSse } from './sse';
import { ApiError, type OmniApiClient } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

/** An AI agent as omni-ai returns it (`/v1/agents`). */
export interface AiAgent {
  id: number;
  name: string;
  description: string;
  /** The agent's prompt (Markdown). */
  soul: string;
  is_active: boolean;
  is_attachment_aware: boolean;
  skill_ids: number[];
  sub_agent_ids: number[];
  /** Knowledge Base sources the agent searches on every message. */
  source_ids: number[];
  /** Tools the agent may call (MCP and built-in), each with its HITL and Terminal flags. */
  tools: AiAgentTool[];
  updated_at: string | null;
  /** Versioned agents (`docs/phase-7-versions-api.md`); absent on a backend without them. */
  revision?: number;
  published_version?: { id: number; number: number; published_at: string | null } | null;
  /** When set, the configuration fields above are the draft's. */
  draft?: {
    id: number;
    number: number;
    base_version_id?: number | null;
    created_at: string | null;
    /** Where the draft's tests stand, and what was last told about it. */
    eval?: {
      run_id: number | null;
      status: AiEvalRunStatus | 'not_run';
      /** Why it could not be published now; null when it could. */
      reason_code?: string | null;
      failed_cases?: AiGateDecision['failed_cases'];
    };
    notice?: AiAgentNotice | null;
  } | null;
}

/** What a tool's parameter can take from the channel. */
export type AiCustomerField = 'phone' | 'email' | 'identifier';

/** One tool on an agent, as the API returns it. */
export interface AiAgentTool {
  kind: 'mcp' | 'builtin' | 'custom' | 'function';
  mcp_tool_id: number | null;
  builtin_key: string | null;
  /** Set for `kind: 'custom'`. */
  custom_tool_id?: number | null;
  /** Set for `kind: 'function'`: a workspace function (Automation Studio). */
  function_id?: number | null;
  name: string | null;
  /** `'built-in'` for built-in tools. */
  server_id: number | 'built-in' | null;
  server_name: string | null;
  /** The agent pauses and waits for a reviewer before it calls this tool (Terminal is forced on). */
  hitl: boolean;
  /** The tool's raw result ends the turn as the reply. */
  terminal: boolean;
  available: boolean;
  /** The names of the tool's own parameters. */
  parameters?: string[];
  /** Known to change nothing. */
  read_only?: boolean;
  /** Parameter -> the customer's own value that fills it; the model cannot. */
  customer_params?: Record<string, AiCustomerField>;
}

/** What `POST/PUT /agents` takes for one tool. */
export type AiAgentToolInput = Pick<AiAgentTool, 'kind' | 'mcp_tool_id' | 'builtin_key' | 'custom_tool_id' | 'function_id' | 'hitl' | 'terminal' | 'customer_params'>;

/** A tool call that waits for approval in a conversation; `arguments` only for who may decide. */
export interface AiHeldCall {
  id: number;
  tool_name: string;
  agent_name: string | null;
  can_decide: boolean;
  arguments: { name: string; value: string }[] | null;
}

/** One parameter of a custom tool's entry function (detected from its signature). */
export interface AiToolParameter {
  name: string;
  /** JSON type: string, integer, number, boolean, array, object. */
  type: string;
  required: boolean;
  default: unknown;
  /** "This parameter type is not supported." when the type cannot be called with JSON. */
  error?: string;
  error_code?: string | null;
  description?: string;
}

/** A custom tool (`/v1/custom-tools`); `source_code` only on one tool, not in the list. */
export interface AiCustomTool {
  id: number;
  name: string;
  description: string;
  language: string;
  entry_function: string;
  parameters: AiToolParameter[];
  /** Saved secret names; values are never returned. */
  secrets: Array<{ name: string; saved: boolean }>;
  env_prefix: string;
  context_env: Array<{ name: string; key: string; note: string }>;
  network_allow_list: string[];
  network_notice: string | null;
  created_at: string | null;
  updated_at: string | null;
  source_code?: string;
  used_by?: Array<{ id: number; name: string }>;
}

export interface AiCustomToolInput {
  name: string;
  description: string;
  language: string;
  source_code: string;
  entry_function: string;
  parameters: Array<{ name: string; description: string }>;
  /** A blank (`null`) value keeps the saved one. */
  secrets: Array<{ name: string; value: string | null }>;
  env_prefix: string;
}

export interface AiToolLanguage {
  key: string;
  name: string;
  available: boolean;
  /** "Available Packages" the sandbox can import. */
  packages: string[];
  empty_message: string;
  notice: string | null;
}

/** `POST /custom-tools/parse`: the editor's function picker and parameters. */
export interface AiParseResult {
  functions: string[];
  entry_found: boolean;
  parameters: AiToolParameter[];
  syntax_error: string | null;
  from_last_good: boolean;
  messages: {
    functions: string | null;
    functions_code?: string | null;
    parameters: string | null;
    parameters_code?: string | null;
  };
}

export interface AiToolTestResult {
  ok: boolean;
  value: unknown;
  error: string | null;
  error_code: string | null;
  /** "Terminal output". */
  output: string;
  output_truncated: boolean;
  duration_ms: number;
}

export type AiAgentInput = Omit<AiAgent, 'id' | 'updated_at' | 'tools'> & { tools: AiAgentToolInput[] };

/** Which AI Agent answers a channel (an omni-core inbox), and for what share of its conversations. */
export interface AiChannelAssignment {
  inbox_id: number;
  agent_id: number;
  agent_name: string;
  agent_is_active: boolean;
  /** 1–100: the percentage of messages that will be routed to the agent. */
  routing_percentage: number;
  is_active: boolean;
  updated_at: string | null;
}

export type AiChannelAssignmentInput = Pick<AiChannelAssignment, 'agent_id' | 'routing_percentage' | 'is_active'>;

export type AiChatProvider = 'anthropic' | 'openai' | 'azure_openai' | 'openai_compatible' | 'fake';
export type AiEmbeddingProvider = 'openai' | 'azure_openai' | 'openai_compatible';

/** `GET /admin/llm-settings`: keys are write-only, only whether one is stored comes back.
 * A workspace with nothing saved has no base URLs and no embedding model. */
export interface AiLlmSettings {
  chat_provider: AiChatProvider | null;
  chat_model: string;
  chat_base_url?: string | null;
  chat_api_key: { configured: boolean; last4: string | null };
  embedding_provider: AiEmbeddingProvider | null;
  embedding_model?: string | null;
  embedding_base_url?: string | null;
  embedding_api_key: { configured: boolean; last4: string | null };
  embedding_dims: number;
  per_conversation_cost_cap_cents: number;
  monthly_cost_cap_cents: number;
  /** The nightly reading of the day's conversations for the Sales Insights dashboard. */
  sales_analysis?: boolean;
  /** The model reads each new or changed product once, after a sync. */
  catalog_enrichment?: boolean;
}

/** `PUT` replaces every field; a key left out keeps the stored one. */
export interface AiLlmSettingsInput {
  chat_provider: AiChatProvider;
  chat_model: string;
  chat_base_url: string | null;
  chat_api_key?: string;
  embedding_provider: AiEmbeddingProvider | null;
  embedding_model: string | null;
  embedding_base_url: string | null;
  embedding_api_key?: string;
  per_conversation_cost_cap_cents: number;
  monthly_cost_cap_cents: number;
  sales_analysis?: boolean;
  catalog_enrichment?: boolean;
}

export interface AiLlmModelsQuery {
  kind: 'chat' | 'embedding';
  provider: string;
  base_url: string | null;
  api_key?: string;
}

/** Newest first; `default` is the one to preselect. */
export interface AiLlmModels {
  items: { id: string; name: string }[];
  default: string | null;
  error: 'invalid_key' | 'unavailable' | null;
}

export type AiMcpSyncStatus = 'requires_sync' | 'syncing' | 'synced' | 'failed';

/** An MCP server (`/v1/mcps`): the virtual built-in one (`id: 'built-in'`) or an installed one. */
export interface AiMcpServer {
  id: number | 'built-in';
  built_in: boolean;
  /** Null for the built-in server: the browser shows the product's name. */
  name: string | null;
  description: string | null;
  transport: 'streamable_http' | 'sse' | 'stdio' | null;
  url: string | null;
  command?: string | null;
  /** Saved header names; their values are never returned. */
  headers: Array<{ name: string; saved: boolean }>;
  auto_sync: boolean;
  sync_status: AiMcpSyncStatus;
  sync_error: string | null;
  sync_error_code?: string | null;
  sync_error_values?: Record<string, string>;
  /** "Tools on this server do not run until it is fixed in MCP settings." when the server failed. */
  notice: string | null;
  synced_at: string | null;
  next_sync_allowed_at?: string | null;
  next_sync_at?: string | null;
  tool_count: number;
  task: Pick<AiTask, 'id' | 'status' | 'progress'> | null;
  updated_at?: string | null;
  /** `GET /mcps/{id}` only: the agents that use a tool of this server. */
  used_by?: Array<{ id: number; name: string }>;
}

/** A tool of a server (`/v1/mcps/{id}/tools`). */
export interface AiMcpTool {
  id: number | null;
  builtin_key: string | null;
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  available: boolean;
  /** False only for a tool known to change nothing: HITL starts off for it. */
  needs_approval?: boolean;
}

/** `POST /mcps` / `PUT /mcps/{id}`: a blank (`null`) header value keeps the saved one. */
export interface AiMcpServerInput {
  name?: string;
  description?: string;
  transport?: 'streamable_http' | 'sse';
  url?: string;
  headers?: Array<{ name: string; value: string | null }>;
  auto_sync?: boolean;
}

export type AiAgentSort = 'name' | '-name' | 'updated_at' | '-updated_at';

export interface AiTeamNode {
  id: number;
  name: string;
  is_active: boolean;
  root: boolean;
}

/** Agents reachable from one agent through its sub-agents, and the edges between them. */
export interface AiTeamGraph {
  nodes: AiTeamNode[];
  edges: Array<{ from: number; to: number }>;
}

export interface AiSkill {
  id: number;
  name: string;
  description: string;
  instructions: string;
  updated_at: string | null;
}

export type AiSkillInput = Omit<AiSkill, 'id' | 'updated_at'>;

export type AiSyncStatus = 'pending' | 'syncing' | 'synced' | 'failed';

/** How a Match column's values are compared (`app/kb/columns.py`). */
export type AiWhitespaceMode = 'preserve' | 'trim' | 'remove';

/** Smart Search roles: every column not listed is Readonly. */
export interface AiColumnConfig {
  embedding_columns: string[];
  enum_columns: Array<{ column: string; whitespace_mode: AiWhitespaceMode }>;
  range_columns: Array<{ column: string }>;
  skip_columns: string[];
}

export type AiSourceKind = 'file' | 'shopify' | 'magento' | 'website' | 'help_center';

/** Store settings a source shows (`options`); the Magento token is never returned. */
export interface AiStoreOptions {
  url?: string;
  exclude_out_of_stock?: boolean;
  append_utm?: boolean;
  product_type_filter?: boolean;
  variant_price_filter?: boolean;
  base_url?: string;
  store_view?: string;
  sync_interval_minutes?: number;
}

/** A Knowledge Base source (`/v1/knowledge-bases`). */
export interface AiCheckedProduct {
  sku: string;
  name: string;
  price: string;
  currency: string;
  in_stock: string;
  url: string;
  live_checked: boolean;
  checked_at: string | null;
  price_stale?: boolean;
  as_of_label?: string;
}

export interface AiTestSearchResponse {
  parsed: {
    brand: string;
    product_type: string;
    model_tokens: string[];
    storage: string;
    ram: string;
    color: string;
    size: string;
    wants_accessory: boolean;
    is_non_product: boolean;
  } | null;
  multiple_variants?: boolean;
  live_checked: boolean;
  store_refused?: boolean;
  checked_at: string | null;
  products: AiCheckedProduct[];
  similar: Array<{ sku: string; name: string }>;
}

export interface AiSource {
  id: number;
  kind: AiSourceKind;
  name: string;
  description: string;
  /** A Smart Search table (true) or a document (false). */
  structured: boolean;
  column_config: AiColumnConfig | null;
  columns: string[] | null;
  top_k: number;
  options: AiStoreOptions;
  file_name: string | null;
  file_size: number | null;
  sync_status: AiSyncStatus;
  sync_error: string | null;
  sync_error_code?: string | null;
  sync_error_values?: Record<string, string>;
  synced_at: string | null;
  /** "Sync now" is refused (429) before this time: 10 minutes after the last sync started. */
  next_sync_allowed_at: string | null;
  periodic_sync: boolean;
  /** The next scheduled store sync (only while "Sync automatically" is on). */
  next_sync_at: string | null;
  /** A Magento integration token is stored (it is never sent back). */
  access_token_set: boolean;
  agent_desktop: boolean;
  item_count: number;
  updated_at: string | null;
  /** A store setting or the embedding model changed since the last sync: "Requires Sync". */
  needs_resync?: boolean;
  /** The running sync task, when one runs. */
  task?: AiTask | null;
}

/** `PUT /knowledge-bases/{id}`: common fields, plus the store settings of the source's kind. */
export interface AiSourceUpdate {
  name?: string;
  description?: string;
  periodic_sync?: boolean;
  agent_desktop?: boolean;
  top_k?: number;
  url?: string;
  exclude_out_of_stock?: boolean;
  append_utm?: boolean;
  product_type_filter?: boolean;
  variant_price_filter?: boolean;
  base_url?: string;
  store_view?: string;
  /** Blank or absent keeps the stored token. */
  access_token?: string;
  sync_interval_minutes?: number;
}

export interface AiShopifySourceInput {
  name: string;
  description: string;
  url: string;
  exclude_out_of_stock: boolean;
  append_utm: boolean;
  product_type_filter: boolean;
  variant_price_filter: boolean;
  periodic_sync: boolean;
  agent_desktop?: boolean;
  top_k: number;
}

export interface AiWebsiteSourceInput {
  name: string;
  description: string;
  url: string;
  max_pages?: number;
  sync_interval_minutes?: number;
  periodic_sync?: boolean;
  agent_desktop?: boolean;
}

export interface AiMagentoSourceInput {
  name: string;
  description: string;
  base_url: string;
  store_view?: string;
  access_token?: string;
  sync_interval_minutes: number;
  exclude_out_of_stock: boolean;
  periodic_sync: boolean;
  agent_desktop?: boolean;
  top_k: number;
}

export interface AiWebsiteSourceInput {
  name: string;
  description: string;
  url: string;
  max_pages?: number;
  sync_interval_minutes?: number;
  periodic_sync?: boolean;
  agent_desktop?: boolean;
}

export type AiTaskStatus = 'queued' | 'progress' | 'completed' | 'failed';

/** A background job (a source sync), polled through `/v1/tasks/{id}`. */
/** Why a task or a run ended: views say it with `runErrorText`. */
export interface RunError {
  /** The English sentence, for API clients. */
  error: string | null;
  error_code?: string | null;
  error_values?: Record<string, string>;
}

export interface AiTask extends RunError {
  id: number;
  kind: string;
  status: AiTaskStatus;
  /** 0–100. */
  progress: number;
}

/** The columns and first rows of a table, for the Smart Search column step. */
export interface AiTablePreview {
  columns: string[];
  rows: Array<Record<string, string>>;
  row_count: number;
}

export type TestRunStatus = 'replied' | 'handover' | 'failed' | 'awaiting_approval';

/** A card of a `send_carousel` reply. */
export interface AiCarouselCard {
  title: string;
  subtitle: string | null;
  image_url: string | null;
  url: string | null;
}

/** One server-sent event of a Test Console run. */
export type TestConsoleEvent =
  | { type: 'run_started'; runId: number }
  | { type: 'tool_call'; name: string; arguments: unknown }
  | { type: 'tool_result'; name: string; ok: boolean; excerpt: string }
  | {
      type: 'approval_required';
      approvalId: number;
      sessionId: number;
      tool: string;
      server: string | null;
      arguments: unknown;
    }
  | (RunError & {
      type: 'done';
      status: TestRunStatus;
      reply: string;
      inputTokens: number | null;
      outputTokens: number | null;
      /** The workgroup a handover goes to, when the agent named one. */
      workgroup?: string | null;
      /** Cards of a `send_carousel` reply. */
      cards?: AiCarouselCard[] | null;
    });


/** The `ai_runs.reason_code` values (`omni-ai/app/runtime/engine.py::REASON_CODES`); `unknown` = none. */
export const AI_HANDOVER_REASON_CODES = [
  'agent_handover',
  'human_holds',
  'tool_failures',
  'iteration_cap',
  'model_call_cap',
  'time',
  'cost_cap',
  'empty_answer',
  'provider_error',
  'internal_error',
  'approval_conflict',
  'unknown_placeholder',
  'unknown',
] as const;

/**
 * AI analytics (`GET /v1/analytics/ai`, supervisor+), as `omni-ai/app/analytics.py::report`
 * builds it: `from`/`to` are days in `timezone`, the workspace's zone.
 */
export interface AiAnalytics {
  from: string;
  to: string;
  timezone: string;
  conversations: { handled: number; contained: number; handed_over: number };
  handover_reasons: Array<{ code: string; count: number }>;
  unanswered: {
    total: number;
    by_kind: Record<string, number>;
    items: Array<{
      run_id: number;
      /** Null for a run outside a conversation (Test Chat, evals). */
      conversation_id: number | null;
      /** Null for runs that belong to no AI Agent (Agent Assist, Sales extraction). */
      agent_id: number | null;
      inbox_id: number | null;
      kind: string;
      /** Null once OMNI_AI_QUESTION_RETENTION_DAYS cleared it. */
      question: string | null;
      at: string | null;
    }>;
  };
  cost: {
    total_microcents: number;
    total_cents: number;
    by_agent: Array<{
      agent_id: number | null;
      agent_name: string | null;
      runs: number;
      cost_microcents: number;
      cost_cents: number;
    }>;
    by_channel: Array<{ inbox_id: number; runs: number; cost_microcents: number; cost_cents: number }>;
    by_trigger: Array<{ trigger: string; runs: number; cost_microcents: number; cost_cents: number }>;
    /** Calls and failures only: there is no cost per tool (wayfinder #24). */
    by_tool: Array<{ tool: string; calls: number; failures: number }>;
  };
}

/** A case's severity decides whether its failure blocks enabling the agent. */
export type AiEvalSeverity = 'critical' | 'quality';
export type AiEvalLanguage = 'ar' | 'ar-Latn' | 'en';
export type AiEvalKind = 'scenario' | 'red_team';

/** One eval case (`/v1/agents/{id}/evals`, `omni-ai/app/routers/evals.py::CaseBody`). */
export interface AiEvalCase {
  id: number;
  agent_id: number;
  name: string;
  language: AiEvalLanguage;
  kind: AiEvalKind;
  severity: AiEvalSeverity;
  turns: string[];
  expect: Record<string, unknown>;
  /** The fake provider's scripted model turns, and the tool results it is answered with. */
  fake_script: Array<Record<string, unknown>> | null;
  stub_results: Record<string, unknown> | null;
}

export type AiEvalCaseInput = Omit<AiEvalCase, 'id' | 'agent_id'>;

export type AiEvalRunStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface AiEvalRunResult {
  case_id: number;
  name: string;
  kind: AiEvalKind;
  language: AiEvalLanguage;
  severity: AiEvalSeverity;
  passed: boolean;
  checks: Array<{ check: string; ok: boolean; detail: string }>;
  /** Tool names called, `kb_search` for a Knowledge Base search. */
  calls: string[];
  replies: string[];
  status: string;
  run_ids: number[];
  cost_microcents: number;
}

/** One eval run; the list form omits `results`. */
export interface AiEvalRun extends RunError {
  id: number;
  agent_id: number;
  mode: 'fake' | 'workspace';
  status: AiEvalRunStatus;
  total: number;
  passed: number;
  failed: number;
  cost_microcents: number;
  /** The configuration it tested; null once that changed while it ran. */
  config_hash: string | null;
  results?: AiEvalRunResult[];
  created_at: string | null;
  finished_at: string | null;
}

/** Why an AI Agent or its draft may not serve customers (`omni-ai/app/evals/gate.py`, #25). */
export interface AiGateDecision {
  reason_code: string;
  /** English; `messages` has the owner's texts per language when the code has them. */
  message: string;
  messages?: { en?: string; ar?: string } | null;
  /** The checkbox text, only with `eval_quality_ack_required`. */
  acknowledgement?: { en?: string; ar?: string } | null;
  eval_run_id?: number | null;
  failed_cases?: Array<{ name: string; severity: AiEvalSeverity }>;
}

export interface AiAgentVersion {
  id: number;
  number: number;
  status: 'draft' | 'published';
  is_current: boolean;
  published_at: string | null;
}

export interface AiAgentNotice extends AiGateDecision {
  id: number;
  agent_id?: number;
  version_id: number;
  created_at?: string | null;
}

export type AiSavedAgent = AiAgent & {
  /** Set when the saved draft is not published yet. */
  publish?: AiGateDecision | null;
  /** `POST /agents`: why the new agent was created off. */
  activation?: AiGateDecision | null;
};

/** A sentence of omni-ai with its code (`omni-ai/app/error_codes.json`): views say it with `sayCoded`. */
export interface Coded {
  /** The English sentence, for API clients; shown only when there is no code (a provider's own answer). */
  text: string | null;
  code?: string | null;
  values?: Record<string, string>;
}

/** One field-level problem from a FastAPI 422 body (`detail: [{loc, msg, type}]`). */
export interface AiFieldIssue {
  field: string;
  /** Pydantic's issue type (`missing`, `string_too_long`, …): forms word the ones they know. */
  type: string;
  /** The server's English sentence, shown only for types a form does not know. */
  message: string;
  code: string | null;
}

/** An omni-ai error: `message` is the server's `detail` when it sent a sentence. */
export class AiApiError extends ApiError {
  /** Seconds from a 429's `Retry-After` header (the sync cool-down), else null. */
  retryAfterSeconds: number | null = null;
  /** The eval gate's (or revision conflict's) answer, when the body carried one. */
  decision: AiGateDecision | null = null;

  constructor(
    status: number,
    message: string,
    body: unknown,
    public readonly fieldIssues: AiFieldIssue[] = [],
    /** What was refused; null when the words are not omni-ai's own. */
    public readonly code: string | null = null,
    /** The values in the sentence ({host}, {count}). */
    public readonly values: Record<string, string> = {}
  ) {
    super(status, message, body);
  }
}

function issueField(loc: unknown): string {
  if (!Array.isArray(loc) || loc.length === 0) return '';
  const field = loc[0] === 'body' && loc.length > 1 ? loc[1] : loc[loc.length - 1];
  return String(field);
}

/** Builds the error for a failed omni-ai response (FastAPI `{detail}` bodies). */
export function aiErrorFrom(status: number, body: unknown): AiApiError {
  const { detail, code, values } = (body ?? {}) as { detail?: unknown; code?: unknown; values?: unknown };
  if (typeof detail === 'string' && detail.trim()) {
    return new AiApiError(status, detail, body, [], codeOf(code), (asRecord(values) ?? {}) as Record<string, string>);
  }
  const decision = asRecord(detail);
  if (decision && typeof decision.reason_code === 'string') {
    const gated = new AiApiError(status, String(decision.message ?? decision.reason_code), body);
    gated.decision = decision as unknown as AiGateDecision;
    return gated;
  }
  if (Array.isArray(detail)) {
    const issues = detail.map((item: { loc?: unknown; msg?: unknown; type?: unknown; code?: unknown }) => ({
      field: issueField(item?.loc),
      type: typeof item?.type === 'string' ? item.type : '',
      message: typeof item?.msg === 'string' ? item.msg : '',
      code: codeOf(item?.code),
    }));
    const message = issues.map((issue) => issue.message).filter(Boolean).join('; ');
    return new AiApiError(status, message || `HTTP ${status}`, body, issues, issues.length === 1 ? issues[0].code : null);
  }
  return new AiApiError(status, `HTTP ${status}`, body);
}

function codeOf(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Validates one parsed SSE payload; unknown or malformed events are dropped. */
export function toConsoleEvent(type: string, payload: unknown): TestConsoleEvent | null {
  const data = asRecord(payload);
  if (!data) return null;
  if (type === 'run_started' && typeof data.run_id === 'number') {
    return { type, runId: data.run_id };
  }
  if (type === 'tool_call' && typeof data.name === 'string') {
    return { type, name: data.name, arguments: data.arguments ?? {} };
  }
  if (type === 'tool_result' && typeof data.name === 'string') {
    return {
      type,
      name: data.name,
      ok: data.ok === true,
      excerpt: typeof data.excerpt === 'string' ? data.excerpt : '',
    };
  }
  if (
    type === 'approval_required' &&
    typeof data.approval_id === 'number' &&
    typeof data.session_id === 'number'
  ) {
    const name = typeof data.tool === 'string' && data.tool ? data.tool : data.tool_name;
    return {
      type,
      approvalId: data.approval_id,
      sessionId: data.session_id,
      tool: typeof name === 'string' ? name : '',
      server: typeof data.server === 'string' && data.server ? data.server : null,
      arguments: data.arguments ?? {},
    };
  }
  const cards = type === 'done' ? carouselCards(data.payload) : null;
  if (
    type === 'done' &&
    (data.status === 'replied' ||
      data.status === 'handover' ||
      data.status === 'failed' ||
      data.status === 'awaiting_approval')
  ) {
    return {
      type,
      status: data.status,
      reply: typeof data.reply === 'string' ? data.reply : '',
      error: typeof data.error === 'string' && data.error ? data.error : null,
      inputTokens: numberOrNull(data.input_tokens),
      outputTokens: numberOrNull(data.output_tokens),
      // Only when the run has them (a code, a handover's workgroup, a carousel's cards).
      ...(codeOf(data.error_code)
        ? { error_code: codeOf(data.error_code), error_values: (asRecord(data.error_values) ?? {}) as Record<string, string> }
        : {}),
      ...(typeof data.workgroup === 'string' && data.workgroup ? { workgroup: data.workgroup } : {}),
      ...(cards ? { cards } : {}),
    };
  }
  return null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** The cards of a `{type: 'carousel', cards}` payload, or null for any other payload. */
function carouselCards(payload: unknown): AiCarouselCard[] | null {
  const data = asRecord(payload);
  if (!data || data.type !== 'carousel' || !Array.isArray(data.cards)) return null;
  return data.cards
    .map(asRecord)
    .filter((card): card is Record<string, unknown> => card !== null && typeof card.title === 'string')
    .map((card) => ({
      title: String(card.title),
      subtitle: textOrNull(card.subtitle),
      image_url: textOrNull(card.image_url),
      url: textOrNull(card.url),
    }));
}

/** The Test Console's events, out of a `text/event-stream` body (see `readSse`). */
export function readEventStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: TestConsoleEvent) => void
): Promise<void> {
  return readSse(stream, (type, data) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    const event = toConsoleEvent(type, parsed);
    if (event) onEvent(event);
  });
}

/** A Test Console session key: `^[A-Za-z0-9_-]{8,80}$`, new for every conversation. */
export function newTestSessionKey(): string {
  const raw =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join('');
  return `console_${raw.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 80);
}

export type WritingResponse = { status: 'ok'; text: string } | { status: 'unavailable'; reason: string };

/** Agent Assist (Phase 7 add-on): when a suggested reply is drafted. */
export type AssistMode = 'first_reply' | 'on_demand';

/** One suggested reply (`POST /assist/suggest`). Never sent by the server; the agent inserts it. */
export interface AssistSuggestion {
  id: number;
  mode: AssistMode;
  text: string;
  /** Knowledge Base sources (shared with the Agent Desktop) the draft is grounded in. */
  sources: Array<{ id: number; name: string }>;
  grounded: boolean;
  /** How much of the draft its sources cover; drives the review badge. */
  coverage: 'full' | 'partial' | 'none';
  language: string | null;
}

/** `off`: the workspace switch is Off; `skipped` / `unavailable` carry a `reason`. */
export type AssistSuggestResponse =
  | { status: 'ready'; suggestion: AssistSuggestion }
  | { status: 'off' }
  | { status: 'skipped' | 'unavailable'; reason: string; first_source_id?: number };

/** What the agent did with a suggestion (stored for later reports). */
export type AssistEventInput =
  | { type: 'shown' }
  | { type: 'inserted' }
  | { type: 'sent'; text: string }
  | { type: 'feedback'; value: 'up' | 'down' | null };

export type TranscriptionEngineKind = 'cohere_nano' | 'local' | 'midad' | 'openai';

export interface AiTranscriptionSettings {
  engine: TranscriptionEngineKind;
  cloud_model: string;
  cloud_base_url?: string | null;
  cloud_api_key: { configured: boolean; last4: string | null };
  max_note_seconds: number;
  monthly_cloud_minutes_cap: number;
  cloud_minutes_this_month: number;
  local_engine_installed: boolean;
  midad_engine_installed?: boolean;
  cohere_nano_engine_installed?: boolean;
}

export interface AiTranscriptionSettingsUpdate {
  engine: TranscriptionEngineKind;
  cloud_model?: string;
  cloud_base_url?: string | null;
  cloud_api_key?: string | null;
  max_note_seconds: number;
  monthly_cloud_minutes_cap: number;
}

export interface AiTranscriptionTestResult {
  ok: boolean;
  text: string | null;
  error: string | null;
}

export type EvaluationCriterionResult =
  | 'met'
  | 'partly'
  | 'not_met'
  | 'na'
  | 'not_enough_information';

export type CriticalFlagStatus = 'pending_review' | 'confirmed' | 'dismissed';

export interface EvaluationCriterion {
  id: string;
  result: EvaluationCriterionResult | '';
  reason: string;
  evidence_message_ids: number[];
}

export interface EvaluationCriticalFlag {
  rule: string;
  source: string;
  status: CriticalFlagStatus;
  evidence_message_ids: number[];
  confirmed_by_user_id?: number;
}

export interface EvaluationEvidenceQuote {
  id: number;
  role: string;
  content: string;
}

export interface EvaluationListItem {
  id: number;
  conversation_id: number;
  display_id: number | null;
  agent_user_id: number;
  /** Set for a conversation an AI Agent handled (rubric `ai-v1`). */
  ai_agent_id?: number;
  ai_agent_name?: string | null;
  resolution?: 'answered' | 'no_answer' | 'handed_over' | null;
  is_own?: boolean;
  blind_review?: boolean;
  rubric_version: string;
  status: 'pending_review' | 'released' | 'not_enough_information';
  ai_score?: number | null;
  effective_score: number | null;
  has_pending_critical?: boolean;
  has_confirmed_critical?: boolean;
  human_reviewed?: boolean;
  agreement_pct?: number | null;
  released_at: string | null;
  dispute_status: 'open' | 'resolved' | null;
  created_at: string;
}

export interface EvaluationDetail extends EvaluationListItem {
  model?: string | null;
  ai_criteria?: EvaluationCriterion[];
  human_criteria?: EvaluationCriterion[] | null;
  active_criteria: EvaluationCriterion[];
  critical_flags: EvaluationCriticalFlag[];
  went_well: Array<{ text: string; evidence_message_ids: number[] }>;
  to_improve: Array<{ text: string; suggestion: string; evidence_message_ids: number[] }>;
  evidence_quotes: Record<string, EvaluationEvidenceQuote>;
  dispute_comment: string | null;
  disputed_at: string | null;
  dispute_resolution_note: string | null;
}

export interface EvaluationListResponse {
  items: EvaluationListItem[];
  role: string;
  calibrated?: boolean;
  /** AI Agent scores are paged by id. */
  next_before_id?: number | null;
}

export interface AiQualitySettings {
  scoring_enabled: boolean;
  sample_percent: number;
  daily_max: number;
  simulation_gate: boolean;
}

export interface AiScoreCounts {
  count: number;
  average_score: number | null;
  answered: number;
  no_answer: number;
}

export interface AiScoreStats {
  scored: number;
  answered: number;
  no_answer: number;
  handed_over: number;
  pending_critical: number;
  calibrated: boolean;
  average_score: number | null;
  by_agent: Array<AiScoreCounts & { agent_id: number; name: string | null; handed_over: number }>;
  by_day: Array<AiScoreCounts & { day: string }>;
}

export interface SimScenarioInput {
  name: string;
  language: 'ar' | 'en';
  persona: string;
  goal: string;
  facts: string;
  success_rules: string[];
  max_turns: number;
}

export type SimScenario = SimScenarioInput & { id: number };

export type SimVersion = 'draft' | 'published';

export interface SimRun extends RunError {
  id: number;
  scenario_id: number | null;
  scenario: SimScenarioInput;
  version: SimVersion;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  passed: boolean | null;
  tokens: number;
  cost_microcents: number;
  created_at: string | null;
  finished_at: string | null;
  transcript?: Array<{ role: 'customer' | 'agent' | 'system'; text: string }>;
  results?: Array<{ rule: string; result: 'met' | 'not_met'; reason: string; quote: string }>;
}

export interface EvaluationSummary {
  rubric_version: string;
  calibrated: boolean;
  scores_hidden: boolean;
  human_reviewed_count: number;
  required_reviewed_count: number;
  agreement_pct: number | null;
  required_agreement_pct: number;
  pending_review_count: number;
  released_count: number;
  open_disputes_count: number;
  average_score: number | null;
  by_criterion: Array<{ id: string; weight: number; average_pct: number | null; count: number }>;
  by_agent: Array<{ agent_user_id: number; average_score: number; count: number }>;
}

/** Q2 web search option for Agent Assist. */
export interface WebSearchStatus {
  enabled: boolean;
  auto_enabled?: boolean;
  supported: boolean;
  allowed_domains_count: number;
}

export interface WebSearchSource {
  url: string;
  title: string;
  domain: string;
  page_age?: string;
}

export interface WebSearchResult {
  id: number;
  query: string;
  answer: string;
  sources: WebSearchSource[];
  contains_price: boolean;
  created_at: string;
}

export type WebSearchPrepareResponse =
  | { status: 'ready'; query: string }
  | { status: 'off' | 'empty' }
  | { status: 'skipped' | 'unavailable'; reason: string };

export type WebSearchResponse =
  | { status: 'ready'; result: WebSearchResult }
  | { status: 'off' | 'no_source' }
  | { status: 'skipped' | 'unavailable'; reason: string };

/**
 * Browser client for omni-ai, reached through the `/ai/` prefix. It sends the same bearer
 * token and workspace header as the omni-core client (`OmniApiClient.authHeaders`).
 */
export class OmniAiClient {
  private readonly baseUrl: string;

  constructor(
    private readonly core: Pick<OmniApiClient, 'authHeaders'>,
    baseUrl?: string
  ) {
    this.baseUrl = (baseUrl ?? import.meta.env.VITE_AI_BASE_URL ?? '/ai/v1').replace(/\/+$/, '');
  }

  private async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = this.core.authHeaders(init.headers);
    // Multipart bodies get their boundary from the browser.
    if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    if (!res.ok) {
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      const error = aiErrorFrom(res.status, body);
      const retryAfter = Number(res.headers.get('Retry-After'));
      if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfterSeconds = retryAfter;
      throw error;
    }
    return res;
  }

  private async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    const res = await this.send(path, { ...init, headers });
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  listAgents(params: { q?: string; sort?: AiAgentSort } = {}): Promise<{ items: AiAgent[] }> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.sort) sp.set('sort', params.sort);
    const qs = sp.toString();
    return this.json<{ items: AiAgent[] }>(`/agents${qs ? `?${qs}` : ''}`);
  }

  getAgent(id: number): Promise<AiAgent> {
    return this.json<AiAgent>(`/agents/${id}`);
  }

  getAgentTeam(id: number): Promise<AiTeamGraph> {
    return this.json<AiTeamGraph>(`/agents/${id}/team`);
  }

  createAgent(input: AiAgentInput): Promise<AiSavedAgent> {
    return this.json<AiSavedAgent>('/agents', { method: 'POST', body: JSON.stringify(input) });
  }

  updateAgent(
    id: number,
    input: Partial<AiAgentInput> & { acknowledge_quality_failures?: boolean; revision?: number }
  ): Promise<AiSavedAgent> {
    return this.json<AiSavedAgent>(`/agents/${id}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  publishAgentDraft(
    id: number,
    input: { acknowledge_quality_failures: boolean; revision?: number }
  ): Promise<AiAgent> {
    return this.json<AiAgent>(`/agents/${id}/draft/publish`, { method: 'POST', body: JSON.stringify(input) });
  }

  discardAgentDraft(id: number, revision?: number): Promise<void> {
    const qs = revision === undefined ? '' : `?revision=${revision}`;
    return this.json<void>(`/agents/${id}/draft${qs}`, { method: 'DELETE' });
  }

  listAgentVersions(id: number): Promise<{ items: AiAgentVersion[] }> {
    return this.json(`/agents/${id}/versions`);
  }

  /** `dropped`: links the old version had that no longer exist, e.g. `source:3`. */
  rollbackAgent(
    id: number,
    input: { version_id: number; revision?: number }
  ): Promise<AiAgent & { dropped: string[] }> {
    return this.json(`/agents/${id}/rollback`, { method: 'POST', body: JSON.stringify(input) });
  }

  deleteAgent(id: number): Promise<void> {
    return this.json<void>(`/agents/${id}`, { method: 'DELETE' });
  }

  listSkills(q = ''): Promise<{ items: AiSkill[] }> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return this.json<{ items: AiSkill[] }>(`/skills${qs}`);
  }

  getSkill(id: number): Promise<AiSkill> {
    return this.json<AiSkill>(`/skills/${id}`);
  }

  createSkill(input: AiSkillInput): Promise<AiSkill> {
    return this.json<AiSkill>('/skills', { method: 'POST', body: JSON.stringify(input) });
  }

  updateSkill(id: number, input: AiSkillInput): Promise<AiSkill> {
    return this.json<AiSkill>(`/skills/${id}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  deleteSkill(id: number): Promise<void> {
    return this.json<void>(`/skills/${id}`, { method: 'DELETE' });
  }

  /** A multipart request (`FormData` with the file and the form fields). */
  private upload<T>(path: string, fields: Record<string, string | Blob>, signal?: AbortSignal): Promise<T> {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    return this.json<T>(path, { method: 'POST', body, signal });
  }

  listSources(q = '', signal?: AbortSignal): Promise<{ items: AiSource[] }> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return this.json<{ items: AiSource[] }>(`/knowledge-bases${qs}`, { signal });
  }

  getSource(id: number, signal?: AbortSignal): Promise<AiSource> {
    return this.json<AiSource>(`/knowledge-bases/${id}`, { signal });
  }

  testSourceSearch(
    id: number,
    query: string,
    history: string[] = []
  ): Promise<AiTestSearchResponse> {
    return this.json<AiTestSearchResponse>(`/knowledge-bases/${id}/test-search`, {
      method: 'POST',
      body: JSON.stringify({ query, history }),
    });
  }

  previewTable(file: File, signal?: AbortSignal): Promise<AiTablePreview> {
    return this.upload<AiTablePreview>('/knowledge-bases/preview', { file }, signal);
  }

  createShopifySource(input: AiShopifySourceInput): Promise<AiSource & { task: AiTask }> {
    return this.json('/knowledge-bases/shopify', { method: 'POST', body: JSON.stringify(input) });
  }

  createMagentoSource(input: AiMagentoSourceInput): Promise<AiSource & { task: AiTask }> {
    return this.json('/knowledge-bases/magento', { method: 'POST', body: JSON.stringify(input) });
  }

  createWebsiteSource(input: AiWebsiteSourceInput): Promise<AiSource & { task: AiTask }> {
    return this.json('/knowledge-bases/website', { method: 'POST', body: JSON.stringify(input) });
  }

  createDocumentSource(input: {
    file: File;
    name: string;
    description: string;
    agent_desktop?: boolean;
  }): Promise<AiSource & { task: AiTask }> {
    return this.upload('/knowledge-bases', {
      file: input.file,
      name: input.name,
      description: input.description,
      ...(input.agent_desktop !== undefined ? { agent_desktop: String(input.agent_desktop) } : {}),
    });
  }

  createTableSource(input: {
    file: File;
    name: string;
    description: string;
    top_k: number;
    column_config: AiColumnConfig;
    agent_desktop?: boolean;
  }): Promise<AiSource & { task: AiTask }> {
    return this.upload('/knowledge-bases/structured', {
      file: input.file,
      name: input.name,
      description: input.description,
      ...(input.agent_desktop !== undefined ? { agent_desktop: String(input.agent_desktop) } : {}),
      top_k: String(input.top_k),
      column_config: JSON.stringify(input.column_config),
    });
  }

  updateSource(id: number, input: AiSourceUpdate): Promise<AiSource> {
    return this.json<AiSource>(`/knowledge-bases/${id}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  deleteSource(id: number): Promise<void> {
    return this.json<void>(`/knowledge-bases/${id}`, { method: 'DELETE' });
  }

  /**
   * "Sync Now": a file source sends its new file (same columns for Smart Search); a store
   * source sends nothing and is read again from the store. 429 during the cool-down.
   */
  syncSource(id: number, file?: File): Promise<AiTask> {
    return file
      ? this.upload<AiTask>(`/knowledge-bases/${id}/sync`, { file })
      : this.json<AiTask>(`/knowledge-bases/${id}/sync`, { method: 'POST' });
  }

  getTask(id: number, signal?: AbortSignal): Promise<AiTask> {
    return this.json<AiTask>(`/tasks/${id}`, { signal });
  }

  /** Sends one Test Console message and streams the run's events until `done`. */
  async streamAgentTest(
    agentId: number,
    body: { session_key: string; message: string },
    onEvent: (event: TestConsoleEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const res = await this.send(`/agents/${agentId}/test`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { Accept: 'text/event-stream' },
      signal,
    });
    // No body means no `done`: the caller reports the run as cut off, in the UI language.
    if (res.body) await readEventStream(res.body, onEvent);
  }

  /** Approves or rejects a paused HITL call; the rest of the turn streams like a message. */
  async streamApproval(
    sessionId: number,
    approvalId: number,
    decision: 'approve' | 'reject',
    onEvent: (event: TestConsoleEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const res = await this.send(`/test-console/sessions/${sessionId}/approvals/${approvalId}`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
      headers: { Accept: 'text/event-stream' },
      signal,
    });
    if (res.body) await readEventStream(res.body, onEvent);
  }

  async getConversationApproval(conversationId: number, signal?: AbortSignal): Promise<AiHeldCall | null> {
    const path = `/runtime/conversations/${conversationId}/approval`;
    return (await this.json<{ approval: AiHeldCall | null }>(path, { signal })).approval;
  }

  decideConversationApproval(approvalId: number, decision: 'approve' | 'reject'): Promise<{ status: string; delivered?: boolean }> {
    return this.json(`/runtime/approvals/${approvalId}`, { method: 'POST', body: JSON.stringify({ decision }) });
  }

  /** The names of the AI Agents (published or draft) that have the function as a tool. */
  async functionAgents(functionId: number, signal?: AbortSignal): Promise<string[]> {
    const { items } = await this.json<{ items: { name: string }[] }>(`/function-agents/${functionId}`, { signal });
    return items.map((agent) => agent.name);
  }

  listCustomTools(q = '', signal?: AbortSignal): Promise<{ items: AiCustomTool[] }> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return this.json<{ items: AiCustomTool[] }>(`/custom-tools${qs}`, { signal });
  }

  getCustomTool(id: number, signal?: AbortSignal): Promise<AiCustomTool> {
    return this.json<AiCustomTool>(`/custom-tools/${id}`, { signal });
  }

  createCustomTool(input: AiCustomToolInput): Promise<AiCustomTool> {
    return this.json<AiCustomTool>('/custom-tools', { method: 'POST', body: JSON.stringify(input) });
  }

  updateCustomTool(id: number, input: AiCustomToolInput): Promise<AiCustomTool> {
    return this.json<AiCustomTool>(`/custom-tools/${id}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  deleteCustomTool(id: number): Promise<void> {
    return this.json<void>(`/custom-tools/${id}`, { method: 'DELETE' });
  }

  getToolLanguages(signal?: AbortSignal): Promise<{ items: AiToolLanguage[] }> {
    return this.json<{ items: AiToolLanguage[] }>('/custom-tools/languages', { signal });
  }

  /** Reads functions and parameters from unsaved code (never runs it). */
  parseCustomTool(
    input: {
      language: string;
      source_code: string;
      entry_function: string;
      last_good?: { functions: string[]; parameters: AiToolParameter[]; entry_found: boolean } | null;
    },
    signal?: AbortSignal
  ): Promise<AiParseResult> {
    return this.json<AiParseResult>('/custom-tools/parse', { method: 'POST', body: JSON.stringify(input), signal });
  }

  /** Runs the SAVED tool once; 409 when the editor's code differs from it. */
  testCustomTool(
    id: number,
    input: { source_code: string; entry_function: string; arguments: Record<string, unknown>; message: string },
    signal?: AbortSignal
  ): Promise<AiToolTestResult> {
    return this.json<AiToolTestResult>(`/custom-tools/${id}/test`, { method: 'POST', body: JSON.stringify(input), signal });
  }

  listAiChannels(signal?: AbortSignal): Promise<{ items: AiChannelAssignment[] }> {
    return this.json<{ items: AiChannelAssignment[] }>('/ai-channels', { signal });
  }

  assignAiChannel(inboxId: number, input: AiChannelAssignmentInput): Promise<AiChannelAssignment> {
    return this.json<AiChannelAssignment>(`/ai-channels/${inboxId}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  /** "Unassign Agent". */
  unassignAiChannel(inboxId: number): Promise<void> {
    return this.json<void>(`/ai-channels/${inboxId}`, { method: 'DELETE' });
  }

  getLlmSettings(signal?: AbortSignal): Promise<AiLlmSettings> {
    return this.json<AiLlmSettings>('/admin/llm-settings', { signal });
  }

  /** What the provider offers now, with the typed key or the saved one. */
  listLlmModels(input: AiLlmModelsQuery, signal?: AbortSignal): Promise<AiLlmModels> {
    return this.json<AiLlmModels>('/admin/llm-settings/models', { method: 'POST', body: JSON.stringify(input), signal });
  }

  saveLlmSettings(input: AiLlmSettingsInput): Promise<AiLlmSettings> {
    return this.json<AiLlmSettings>('/admin/llm-settings', { method: 'PUT', body: JSON.stringify(input) });
  }

  listMcps(q = '', signal?: AbortSignal): Promise<{ items: AiMcpServer[] }> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return this.json<{ items: AiMcpServer[] }>(`/mcps${qs}`, { signal });
  }

  getMcp(id: number | 'built-in', signal?: AbortSignal): Promise<AiMcpServer> {
    return this.json<AiMcpServer>(`/mcps/${id}`, { signal });
  }

  getMcpTools(id: number | 'built-in', signal?: AbortSignal): Promise<{ items: AiMcpTool[]; notice: string | null }> {
    return this.json(`/mcps/${id}/tools`, { signal });
  }

  createMcp(input: AiMcpServerInput): Promise<AiMcpServer> {
    return this.json<AiMcpServer>('/mcps', { method: 'POST', body: JSON.stringify(input) });
  }

  updateMcp(id: number, input: AiMcpServerInput): Promise<AiMcpServer> {
    return this.json<AiMcpServer>(`/mcps/${id}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  deleteMcp(id: number): Promise<void> {
    return this.json<void>(`/mcps/${id}`, { method: 'DELETE' });
  }

  /** "Sync Tools": 202 + task; 409 while one runs, 429 during the cool-down. */
  syncMcp(id: number): Promise<AiTask> {
    return this.json<AiTask>(`/mcps/${id}/sync`, { method: 'POST' });
  }


  /** AI analytics for workspace-tz calendar days `from`..`to` (supervisor+). */
  getAiAnalytics(from: string, to: string, agentId?: number, signal?: AbortSignal): Promise<AiAnalytics> {
    const sp = new URLSearchParams({ from, to });
    if (agentId !== undefined) sp.set('agent_id', String(agentId));
    return this.json<AiAnalytics>(`/analytics/ai?${sp.toString()}`, { signal });
  }

  listEvalCases(agentId: number, signal?: AbortSignal): Promise<{ items: AiEvalCase[]; total: number }> {
    return this.json(`/agents/${agentId}/evals`, { signal });
  }

  createEvalCase(agentId: number, input: AiEvalCaseInput): Promise<AiEvalCase> {
    return this.json(`/agents/${agentId}/evals`, { method: 'POST', body: JSON.stringify(input) });
  }

  updateEvalCase(agentId: number, caseId: number, input: AiEvalCaseInput): Promise<AiEvalCase> {
    return this.json(`/agents/${agentId}/evals/${caseId}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  deleteEvalCase(agentId: number, caseId: number): Promise<void> {
    return this.json<void>(`/agents/${agentId}/evals/${caseId}`, { method: 'DELETE' });
  }

  /** "Import demo pack": idempotent by case name. */
  importEvalPack(agentId: number, pack = 'demo_store'): Promise<{ imported: number; skipped: number }> {
    return this.json(`/agents/${agentId}/evals/import-pack`, {
      method: 'POST',
      body: JSON.stringify({ pack }),
    });
  }

  /** Starts an eval run (202, queued); poll `getEvalRun` until it finishes. */
  startEvalRun(
    agentId: number,
    mode: 'fake' | 'workspace',
    caseIds?: number[]
  ): Promise<{ id: number; status: AiEvalRunStatus }> {
    return this.json(`/agents/${agentId}/evals/runs`, {
      method: 'POST',
      body: JSON.stringify(caseIds ? { mode, case_ids: caseIds } : { mode }),
    });
  }

  listEvalRuns(agentId: number, signal?: AbortSignal): Promise<{ items: AiEvalRun[] }> {
    return this.json(`/agents/${agentId}/evals/runs`, { signal });
  }

  getEvalRun(agentId: number, runId: number, signal?: AbortSignal): Promise<AiEvalRun> {
    return this.json(`/agents/${agentId}/evals/runs/${runId}`, { signal });
  }

  /** "New conversation": forgets the Test Console session's history on the server. */
  resetAgentTest(agentId: number, sessionKey: string): Promise<void> {
    return this.json<void>(`/agents/${agentId}/test/${encodeURIComponent(sessionKey)}`, {
      method: 'DELETE',
    });
  }
  /** Agent Assist: whether the workspace switch is On (Off when omni-core cannot answer). */
  assistStatus(signal?: AbortSignal): Promise<{ enabled: boolean }> {
    return this.json<{ enabled: boolean }>('/assist/status', { signal });
  }

  /** Writing Assistant: whether the workspace switch is On (Off when omni-core cannot answer). */
  writingStatus(): Promise<{ enabled: boolean }> {
    return this.json<{ enabled: boolean }>('/writing/status');
  }

  /** Writing Assistant: nothing is sent or stored; the text comes back to the person who asked. */
  writingHelp(
    path: 'draft' | 'translate' | 'summary',
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<WritingResponse> {
    return this.json<WritingResponse>(`/writing/${path}`, { method: 'POST', body: JSON.stringify(body), signal });
  }

  /** Agent Assist: the suggested reply for a conversation (cached per latest customer message). */
  suggestReply(conversationId: number, mode: AssistMode, signal?: AbortSignal): Promise<AssistSuggestResponse> {
    return this.json<AssistSuggestResponse>('/assist/suggest', {
      method: 'POST',
      body: JSON.stringify({ conversation_id: conversationId, mode }),
      signal,
    });
  }

  /** Agent Assist: the caller's "Auto-suggestions" switch for a conversation. */
  assistAuto(conversationId: number): Promise<{ on: boolean }> {
    return this.json<{ on: boolean }>(`/assist/conversations/${conversationId}/auto`);
  }

  setAssistAuto(conversationId: number, on: boolean): Promise<{ on: boolean }> {
    return this.json<{ on: boolean }>(`/assist/conversations/${conversationId}/auto`, {
      method: 'PUT',
      body: JSON.stringify({ on }),
    });
  }

  /** Agent Assist: records shown / inserted / sent / feedback for a suggestion. */
  assistEvent(suggestionId: number, event: AssistEventInput): Promise<void> {
    return this.json<void>(`/assist/suggestions/${suggestionId}/events`, {
      method: 'POST',
      body: JSON.stringify(event),
    });
  }

  /** Q2: whether web search is enabled and supported by the workspace's AI provider. */
  webSearchStatus(signal?: AbortSignal): Promise<WebSearchStatus> {
    return this.json<WebSearchStatus>('/assist/web-search/status', { signal });
  }

  /** Q2: returns the cleaned short question without calling a model. */
  prepareWebSearch(conversationId: number, signal?: AbortSignal): Promise<WebSearchPrepareResponse> {
    return this.json<WebSearchPrepareResponse>('/assist/web-search/prepare', {
      method: 'POST',
      body: JSON.stringify({ conversation_id: conversationId }),
      signal,
    });
  }

  /** Q2/C5: runs one public web search for the question (re-cleaned server-side). */
  runWebSearch(
    conversationId: number,
    query: string,
    signal?: AbortSignal,
    automatic = false
  ): Promise<WebSearchResponse> {
    return this.json<WebSearchResponse>('/assist/web-search', {
      method: 'POST',
      body: JSON.stringify({ conversation_id: conversationId, query, automatic }),
      signal,
    });
  }

  getTranscriptionSettings(signal?: AbortSignal): Promise<AiTranscriptionSettings> {
    return this.json<AiTranscriptionSettings>('/admin/transcription-settings', { signal });
  }

  updateTranscriptionSettings(
    payload: AiTranscriptionSettingsUpdate
  ): Promise<AiTranscriptionSettings> {
    return this.json<AiTranscriptionSettings>('/admin/transcription-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  testTranscriptionServer(payload: {
    cloud_model?: string;
    cloud_base_url?: string | null;
    cloud_api_key?: string | null;
  }): Promise<AiTranscriptionTestResult> {
    return this.json<AiTranscriptionTestResult>('/admin/transcription-settings/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  /** Q4: list AI evaluations (Supervisors see all; Agents see only their own released). */
  listEvaluations(
    params: {
      status?: string;
      disputed?: boolean;
      agent_user_id?: number;
      limit?: number;
      subject?: 'ai';
      before_id?: number;
    } = {},
    signal?: AbortSignal
  ): Promise<EvaluationListResponse> {
    const qs = new URLSearchParams();
    if (params.subject) qs.set('subject', params.subject);
    if (params.before_id) qs.set('before_id', String(params.before_id));
    if (params.status) qs.set('status', params.status);
    if (params.disputed) qs.set('disputed', 'true');
    if (params.agent_user_id) qs.set('agent_user_id', String(params.agent_user_id));
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.json<EvaluationListResponse>(`/evaluations${suffix}`, { signal });
  }

  /** Q4: calibration gate & aggregate scores (Supervisor/Admin only). */
  evaluationSummary(signal?: AbortSignal, subject?: 'ai'): Promise<EvaluationSummary> {
    const suffix = subject ? `?subject=${subject}` : '';
    return this.json<EvaluationSummary>(`/evaluations/summary${suffix}`, { signal });
  }

  getAiQualitySettings(signal?: AbortSignal): Promise<AiQualitySettings> {
    return this.json('/evaluations/ai-settings', { signal });
  }

  /** Only what is sent changes. */
  updateAiQualitySettings(input: Partial<AiQualitySettings>): Promise<AiQualitySettings> {
    return this.json('/evaluations/ai-settings', { method: 'PUT', body: JSON.stringify(input) });
  }

  getAiScoreStats(from: string, to: string, agentId?: number, signal?: AbortSignal): Promise<AiScoreStats> {
    const sp = new URLSearchParams({ from, to });
    if (agentId !== undefined) sp.set('agent_id', String(agentId));
    return this.json(`/evaluations/ai-stats?${sp.toString()}`, { signal });
  }

  listSimScenarios(agentId: number): Promise<{ items: SimScenario[] }> {
    return this.json(`/agents/${agentId}/simulations`);
  }

  saveSimScenario(agentId: number, input: SimScenarioInput, id?: number): Promise<SimScenario> {
    const path = `/agents/${agentId}/simulations${id === undefined ? '' : `/${id}`}`;
    return this.json(path, { method: id === undefined ? 'POST' : 'PUT', body: JSON.stringify(input) });
  }

  deleteSimScenario(agentId: number, id: number): Promise<void> {
    return this.json<void>(`/agents/${agentId}/simulations/${id}`, { method: 'DELETE' });
  }

  importSimPack(agentId: number, language: 'ar' | 'en'): Promise<{ imported: number; skipped: number }> {
    return this.json(`/agents/${agentId}/simulations/import-pack`, {
      method: 'POST',
      body: JSON.stringify({ language }),
    });
  }

  startSimRuns(agentId: number, version: SimVersion, scenarioIds?: number[]): Promise<{ run_ids: number[] }> {
    return this.json(`/agents/${agentId}/simulations/runs`, {
      method: 'POST',
      body: JSON.stringify({ version, scenario_ids: scenarioIds }),
    });
  }

  listSimRuns(
    agentId: number,
    beforeId?: number
  ): Promise<{ items: SimRun[]; next_before_id: number | null; open: number }> {
    const suffix = beforeId === undefined ? '' : `?before_id=${beforeId}`;
    return this.json(`/agents/${agentId}/simulations/runs${suffix}`);
  }

  getSimRun(agentId: number, runId: number): Promise<SimRun> {
    return this.json(`/agents/${agentId}/simulations/runs/${runId}`);
  }

  cancelSimRun(agentId: number, runId: number): Promise<SimRun> {
    return this.json(`/agents/${agentId}/simulations/runs/${runId}/cancel`, { method: 'POST' });
  }

  /** Q4: single evaluation scorecard (404 for agents trying to open another agent's or unreleased). */
  getEvaluation(id: number, signal?: AbortSignal): Promise<EvaluationDetail> {
    return this.json<EvaluationDetail>(`/evaluations/${id}`, { signal });
  }

  reviewEvaluation(
    id: number,
    payload: {
      criteria: Array<{ id: string; result: EvaluationCriterionResult; reason?: string }>;
      critical_decisions: Array<{ rule: string; status: CriticalFlagStatus }>;
    }
  ): Promise<EvaluationDetail> {
    return this.json<EvaluationDetail>(`/evaluations/${id}/review`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  releaseEvaluation(id: number): Promise<EvaluationDetail> {
    return this.json<EvaluationDetail>(`/evaluations/${id}/release`, {
      method: 'POST',
    });
  }

  disputeEvaluation(id: number, comment: string): Promise<EvaluationDetail> {
    return this.json<EvaluationDetail>(`/evaluations/${id}/dispute`, {
      method: 'POST',
      body: JSON.stringify({ comment }),
    });
  }

  resolveEvaluationDispute(id: number, resolution_note: string): Promise<EvaluationDetail> {
    return this.json<EvaluationDetail>(`/evaluations/${id}/dispute/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolution_note }),
    });
  }
}

/** The omni-ai client bound to the signed-in user's token and active workspace. */
export function getAiApi(): OmniAiClient {
  return new OmniAiClient(useAuthStore.getState().api);
}
