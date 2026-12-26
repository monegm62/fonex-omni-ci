/** "08/12/2026 05:37 PM": the reference's "Last updated at" format, Latin digits in both languages. */
export function formatLastUpdated(iso: string | null, locale: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  const period = locale === 'ar' ? part('dayPeriod') : part('dayPeriod').toUpperCase();
  // The 12-hour value is computed here: some ICU builds (e.g. Linux en-GB) print midnight as "00".
  const hour = String(date.getHours() % 12 || 12).padStart(2, '0');
  return `${part('day')}/${part('month')}/${part('year')} ${hour}:${part('minute')} ${period}`;
}

/** A file size in megabytes with two decimals ("Size (MB)"). */
export function formatMegabytes(bytes: number | null): string {
  return bytes === null ? '' : (bytes / (1024 * 1024)).toFixed(2);
}

/** "A, B and C" / "أ وب وج" in the UI language. */
export function formatList(items: string[], locale: string): string {
  return new Intl.ListFormat(locale === 'ar' ? 'ar' : 'en', {
    style: 'long',
    type: 'conjunction',
  }).format(items);
}

/** A route's `:id` as a positive integer, or null when the URL holds something else (`/agents/abc`). */
export function routeId(raw: string | undefined): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** The message keys a form has for one field: empty (`required`) and over its limit (`tooLong`). */
export type IssueKeys = Partial<Record<'required' | 'tooLong', string>>;

/** Pydantic 422 types the forms word themselves; any other type keeps the server's text. */
const ISSUE_KINDS = new Map<string, keyof IssueKeys>([
  ['missing', 'required'],
  ['string_too_short', 'required'],
  ['string_too_long', 'tooLong'],
]);

/** The i18n key for a 422 issue of a field, or null when the form has no message for its type. */
export function issueKey(keys: IssueKeys | undefined, type: string): string | null {
  const kind = ISSUE_KINDS.get(type);
  return (kind && keys?.[kind]) || null;
}

/** Field lengths the omni-ai API enforces (`app/routers/agents.py`). */
export const LIMITS = {
  name: 255,
  description: 1000,
  soul: 20_000,
  instructions: 20_000,
  message: 4000,
} as const;

/** Files a Knowledge Base source accepts (`omni-ai/app/kb/parsing.py`). */
export const DOCUMENT_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md'] as const;
export const TABLE_EXTENSIONS = ['.csv', '.xlsx', '.xls'] as const;
/** "New File Source" takes both kinds: the chosen file decides the flow. */
export const SOURCE_EXTENSIONS = [...DOCUMENT_EXTENSIONS, ...TABLE_EXTENSIONS] as const;

/** Spreadsheets (CSV, XLSX, XLS — first sheet) become Smart Search sources. */
export function isTableFile(fileName: string): boolean {
  return /\.(csv|xlsx|xls)$/i.test(fileName);
}

/** The largest upload the API reads (`MAX_FILE_BYTES` in `omni-ai/app/kb/parsing.py`). */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** A file named like a spreadsheet, supported or not (".xls", ".ods" …). */
export function looksLikeSpreadsheet(fileName: string): boolean {
  return /\.(csv|tsv|xlsx|xlsm|xls|ods|numbers)$/i.test(fileName);
}

/** The lower-case extension of a file name (".pdf"), or "". */
export function fileExtension(fileName: string): string {
  const match = /\.[^.]+$/.exec(fileName);
  return match ? match[0].toLowerCase() : '';
}

/** ".pdf", ".csv" → "PDF, CSV": the accepted types, shown as they are named. */
export function extensionList(extensions: readonly string[]): string {
  return extensions.map((e) => e.replace(/^\./, '').toUpperCase()).join(', ');
}

/** The i18n key of a source kind's badge: "File", "Shopify" or "Magento". */
export function sourceKindKey(kind: string): string {
  if (kind === 'shopify') return 'agenticAi.knowledgeBase.typeShopify';
  if (kind === 'magento') return 'agenticAi.knowledgeBase.typeMagento';
  if (kind === 'website') return 'agenticAi.knowledgeBase.typeWebsite';
  if (kind === 'help_center') return 'helpCenter.title';
  return 'agenticAi.knowledgeBase.typeFile';
}

/** Magento sync intervals in minutes (the API takes 15–1440). */
export const SYNC_INTERVALS = [15, 30, 60, 120, 360, 720, 1440] as const;

/** "15 minutes", "2 hours" in the UI language, worded by the browser (no strings of ours). */
export function formatInterval(minutes: number, locale: string): string {
  const hours = minutes >= 60 && minutes % 60 === 0;
  return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en', {
    style: 'unit',
    unit: hours ? 'hour' : 'minute',
    unitDisplay: 'long',
  }).format(hours ? minutes / 60 : minutes);
}

/** A sync runs or waits to start (started here or elsewhere). */
export function isSyncInProgress(source: { sync_status: string }): boolean {
  return source.sync_status === 'syncing' || source.sync_status === 'pending';
}

/** The reference's three source states. */
export type SourceStatusWord = 'synced' | 'requiresSync' | 'failed';

/**
 * "Sync Failed" after a failed sync; "Requires Sync" until a first sync finished or when a
 * setting or the embedding model changed since (`needs_resync`); otherwise
 * "Synced" — also while a re-sync runs, because the last good content stays searchable.
 */
export function sourceStatus(source: {
  sync_status: string;
  synced_at: string | null;
  needs_resync?: boolean;
}): SourceStatusWord {
  if (source.sync_status === 'failed') return 'failed';
  return source.synced_at && !source.needs_resync ? 'synced' : 'requiresSync';
}

/** An MCP server's state in the reference's words: Ready, Requires Sync or Sync Failed. */
export type McpStatusWord = 'ready' | 'requiresSync' | 'failed';

export function mcpStatus(server: { sync_status: string; synced_at: string | null; built_in?: boolean }): McpStatusWord {
  if (server.built_in) return 'ready';
  if (server.sync_status === 'failed') return 'failed';
  if (server.sync_status === 'synced' || (server.sync_status === 'syncing' && server.synced_at)) return 'ready';
  return 'requiresSync';
}

/** A stable key for one agent tool: `b-handover` (built-in), `m-31` (MCP tool id). */
export function toolKey(tool: {
  kind: string;
  builtin_key: string | null;
  mcp_tool_id: number | null;
  custom_tool_id?: number | null;
  function_id?: number | null;
}): string {
  if (tool.kind === 'function') return `f-${tool.function_id}`;
  if (tool.kind === 'custom') return `c-${tool.custom_tool_id}`;
  return tool.kind === 'builtin' ? `b-${tool.builtin_key}` : `m-${tool.mcp_tool_id}`;
}

/** The owner's wording in the UI language; `message` for codes that have English only. */
export function gateText(language: string, texts: { en?: string; ar?: string } | null | undefined, fallback = ''): string {
  return (language === 'ar' ? texts?.ar : texts?.en) ?? texts?.en ?? fallback;
}

/** `some_code` → "Some code", for a code the UI has no words for yet. */
export function humanize(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}
