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
}

/** One tool on an agent, as the API returns it. */
export interface AiAgentTool {
  kind: 'mcp' | 'builtin' | 'custom';
  mcp_tool_id: number | null;
  builtin_key: string | null;
  /** Set for `kind: 'custom'`. */
  custom_tool_id?: number | null;
  name: string | null;
  /** `'built-in'` for built-in tools. */
  server_id: number | 'built-in' | null;
  server_name: string | null;
  /** The agent pauses and waits for a reviewer before it calls this tool (Terminal is forced on). */
  hitl: boolean;
  /** The tool's raw result ends the turn as the reply. */
  terminal: boolean;
  available: boolean;
}

/** What `POST/PUT /agents` takes for one tool. */
export type AiAgentToolInput = Pick<AiAgentTool, 'kind' | 'mcp_tool_id' | 'builtin_key' | 'custom_tool_id' | 'hitl' | 'terminal'>;

/** One parameter of a custom tool's entry function (detected from its signature). */
export interface AiToolParameter {
  name: string;
  /** JSON type: string, integer, number, boolean, array, object. */
  type: string;
  required: boolean;
  default: unknown;
  /** "This parameter type is not supported." when the type cannot be called with JSON. */
  error?: string;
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
  messages: { functions: string | null; parameters: string | null };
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

export type AiSourceKind = 'file' | 'shopify' | 'magento';

/** Store settings a source shows (`options`); the Magento token is never returned. */
export interface AiStoreOptions {
  url?: string;
  exclude_out_of_stock?: boolean;
  append_utm?: boolean;
  product_type_filter?: boolean;
  variant_price_filter?: boolean;
  base_url?: string;
  sync_interval_minutes?: number;
}

/** A Knowledge Base source (`/v1/knowledge-bases`). */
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
  top_k: number;
}

export interface AiMagentoSourceInput {
  name: string;
  description: string;
  base_url: string;
  access_token: string;
  sync_interval_minutes: number;
  exclude_out_of_stock: boolean;
  periodic_sync: boolean;
  top_k: number;
}

export type AiTaskStatus = 'queued' | 'progress' | 'completed' | 'failed';

/** A background job (a source sync), polled through `/v1/tasks/{id}`. */
export interface AiTask {
  id: number;
  kind: string;
  status: AiTaskStatus;
  /** 0–100. */
  progress: number;
  error: string | null;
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
  | {
      type: 'done';
      status: TestRunStatus;
      reply: string;
      error: string | null;
      inputTokens: number | null;
      outputTokens: number | null;
      /** The workgroup a handover goes to, when the agent named one. */
      workgroup?: string | null;
      /** Cards of a `send_carousel` reply. */
      cards?: AiCarouselCard[] | null;
    };

/** One field-level problem from a FastAPI 422 body (`detail: [{loc, msg, type}]`). */
export interface AiFieldIssue {
  field: string;
  /** Pydantic's issue type (`missing`, `string_too_long`, …): forms word the ones they know. */
  type: string;
  /** The server's English sentence, shown only for types a form does not know. */
  message: string;
}

/** An omni-ai error: `message` is the server's `detail` when it sent a sentence. */
export class AiApiError extends ApiError {
  /** Seconds from a 429's `Retry-After` header (the sync cool-down), else null. */
  retryAfterSeconds: number | null = null;

  constructor(
    status: number,
    message: string,
    body: unknown,
    public readonly fieldIssues: AiFieldIssue[] = []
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
  const detail = (body as { detail?: unknown } | null | undefined)?.detail;
  if (typeof detail === 'string' && detail.trim()) {
    return new AiApiError(status, detail, body);
  }
  if (Array.isArray(detail)) {
    const issues = detail.map((item: { loc?: unknown; msg?: unknown; type?: unknown }) => ({
      field: issueField(item?.loc),
      type: typeof item?.type === 'string' ? item.type : '',
      message: typeof item?.msg === 'string' ? item.msg : '',
    }));
    const message = issues.map((issue) => issue.message).filter(Boolean).join('; ');
    return new AiApiError(status, message || `HTTP ${status}`, body, issues);
  }
  return new AiApiError(status, `HTTP ${status}`, body);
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
      // Only when the run has them (a handover's workgroup, a carousel's cards).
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

function dispatchBlock(block: string, onEvent: (event: TestConsoleEvent) => void): void {
  let type = 'message';
  const data: string[] = [];
  for (const rawLine of block.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') type = value;
    else if (field === 'data') data.push(value);
  }
  if (data.length === 0) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.join('\n'));
  } catch {
    return;
  }
  const event = toConsoleEvent(type, parsed);
  if (event) onEvent(event);
}

/**
 * Reads a `text/event-stream` body and calls `onEvent` for every complete event, in order.
 * Resolves when the stream ends; rejects with the reader's error (an AbortError on Stop).
 */
export async function readEventStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: TestConsoleEvent) => void
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, '');
        dispatchBlock(block, onEvent);
        boundary = buffer.search(/\r?\n\r?\n/);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatchBlock(buffer, onEvent);
  } finally {
    reader.releaseLock();
  }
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

  createAgent(input: AiAgentInput): Promise<AiAgent> {
    return this.json<AiAgent>('/agents', { method: 'POST', body: JSON.stringify(input) });
  }

  updateAgent(id: number, input: Partial<AiAgentInput>): Promise<AiAgent> {
    return this.json<AiAgent>(`/agents/${id}`, { method: 'PUT', body: JSON.stringify(input) });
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

  previewTable(file: File, signal?: AbortSignal): Promise<AiTablePreview> {
    return this.upload<AiTablePreview>('/knowledge-bases/preview', { file }, signal);
  }

  createShopifySource(input: AiShopifySourceInput): Promise<AiSource & { task: AiTask }> {
    return this.json('/knowledge-bases/shopify', { method: 'POST', body: JSON.stringify(input) });
  }

  createMagentoSource(input: AiMagentoSourceInput): Promise<AiSource & { task: AiTask }> {
    return this.json('/knowledge-bases/magento', { method: 'POST', body: JSON.stringify(input) });
  }

  createDocumentSource(input: { file: File; name: string; description: string }): Promise<AiSource & { task: AiTask }> {
    return this.upload('/knowledge-bases', input);
  }

  createTableSource(input: {
    file: File;
    name: string;
    description: string;
    top_k: number;
    column_config: AiColumnConfig;
  }): Promise<AiSource & { task: AiTask }> {
    return this.upload('/knowledge-bases/structured', {
      ...input,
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

  /** "New conversation": forgets the Test Console session's history on the server. */
  resetAgentTest(agentId: number, sessionKey: string): Promise<void> {
    return this.json<void>(`/agents/${agentId}/test/${encodeURIComponent(sessionKey)}`, {
      method: 'DELETE',
    });
  }
}

/** The omni-ai client bound to the signed-in user's token and active workspace. */
export function getAiApi(): OmniAiClient {
  return new OmniAiClient(useAuthStore.getState().api);
}
