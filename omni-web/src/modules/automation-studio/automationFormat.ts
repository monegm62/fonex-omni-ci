import { ApiError, type AutomationConfiguration, type AutomationFlow } from '@/app/api';

export type FlowChannel = AutomationFlow['type'];

export const FLOW_CHANNELS: { value: FlowChannel; labelKey: string }[] = [
  { value: 'web_chat', labelKey: 'automation.webChat' },
  { value: 'facebook', labelKey: 'automation.facebook' },
  { value: 'whatsapp', labelKey: 'automation.whatsapp' },
  { value: 'general', labelKey: 'automation.general' },
];

export function channelLabelKey(type: string): string {
  return FLOW_CHANNELS.find((c) => c.value === type)?.labelKey ?? 'automation.general';
}

/** Reference type names (automation.txt); stored values are provisional (Q8-20). */
export const CONFIG_TYPES: { value: string; labelKey: string }[] = [
  { value: 'text', labelKey: 'automation.typeText' },
  { value: 'integer', labelKey: 'automation.typeInteger' },
  { value: 'number', labelKey: 'automation.typeNumber' },
  { value: 'boolean', labelKey: 'automation.typeBoolean' },
  { value: 'array', labelKey: 'automation.typeArray' },
  { value: 'object', labelKey: 'automation.typeObject' },
  { value: 'table', labelKey: 'automation.typeTable' },
  { value: 'single_select', labelKey: 'automation.typeSingleSelect' },
  { value: 'multi_select', labelKey: 'automation.typeMultiSelect' },
];

export function configTypeLabelKey(type: string): string {
  return CONFIG_TYPES.find((c) => c.value === type)?.labelKey ?? 'automation.typeText';
}

/** Reference dynamic source names; stored values are provisional (Q8-20). */
export const DYNAMIC_SOURCES: { value: string; labelKey: string }[] = [
  { value: 'workgroup', labelKey: 'automation.dynamicWorkgroup' },
  { value: 'agent', labelKey: 'automation.dynamicAgent' },
  { value: 'channel', labelKey: 'automation.dynamicChannel' },
];

/** Design §8.3. The reference shows the enum values themselves, so they are not translated. */
export const TRIGGER_KEYS = [
  'INTENT',
  'NEW_MESSAGE',
  'SYSTEM_EVENT',
  'REMINDER_EXPIRATION',
  'RUN_FLOW',
  'WEBHOOK',
  'EXECUTE_FLOW',
  'RESUME_FLOWS',
];

export const COLUMN_TYPES = CONFIG_TYPES.filter((c) => !['array', 'object', 'table'].includes(c.value));

export const isSelectType = (type: string) => type === 'single_select' || type === 'multi_select';

/** The keys omni-flows accepts for configurations and table columns. */
export const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export const SYSTEM_EVENTS = [
  'conversation_created',
  'conversation_resolved',
  'handover_timeout',
  'bot_handover',
  'out_of_working_hours',
  'conversation_inactive',
  'conversation_auto_closed',
];

export function keyError(key: string): string {
  if (key === '') return 'automation.keyRequired';
  if (/\s/.test(key)) return 'automation.keyNoSpaces';
  return KEY_PATTERN.test(key) ? '' : 'automation.keyPattern';
}

/** Local row ids for editable lists (crypto.randomUUID needs a secure context). */
let lastId = 0;
export const newId = () => ++lastId;

/** A 409 on a create / rename is a taken name; server text is never shown. */
export function writeErrorKey(err: unknown, fallback: string): string {
  return err instanceof ApiError && err.status === 409 ? 'automation.nameTaken' : fallback;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString();
}

export type Parsed = { ok: true; value: unknown } | { ok: false };

/** Read a typed input. Empty is `null` for every type but text. */
export function parseTyped(type: string, raw: string): Parsed {
  if (type === 'text' || type === 'single_select') return { ok: true, value: raw };
  const text = raw.trim();
  if (text === '') return { ok: true, value: null };
  const invalid: Parsed = { ok: false };
  if (type === 'integer') {
    return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? { ok: true, value: Number(text) } : invalid;
  }
  if (type === 'number') return Number.isFinite(Number(text)) ? { ok: true, value: Number(text) } : invalid;
  if (type === 'boolean') return text === 'true' || text === 'false' ? { ok: true, value: text === 'true' } : invalid;
  try {
    const value = JSON.parse(text) as unknown;
    const isArray = Array.isArray(value);
    const fits = type === 'array' ? isArray : typeof value === 'object' && value !== null && !isArray;
    return fits ? { ok: true, value } : invalid;
  } catch {
    return invalid;
  }
}

export function configValuePreview(config: AutomationConfiguration, value: unknown): string {
  if (config.type === 'table') return (config.columns ?? []).map((c) => c.name).join(', ');
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function configValueToRaw(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Download an export API response (unknown JSON) as a .json file. */
export function downloadJson(fileName: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
