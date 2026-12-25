import type { TFunction } from 'i18next';
import { useAuthStore } from '@/stores/auth.store';

export const ACTION_TYPES = [
  'reply',
  'note',
  'add_labels',
  'remove_labels',
  'transfer',
  'priority',
  'snooze',
  'resolve',
] as const;
export type MacroActionType = (typeof ACTION_TYPES)[number];

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

export interface MacroAction {
  type: MacroActionType;
  text?: string;
  canned_response_id?: number;
  labels?: string[];
  target_type?: 'agent' | 'workgroup';
  target_id?: number;
  priority?: (typeof PRIORITIES)[number];
  minutes?: number;
  /** The name of what the action points at, for the preview. */
  detail?: string | null;
}

export interface Macro {
  id: number;
  name: string;
  description: string | null;
  shared: boolean;
  workgroup_ids: number[];
  broken: string[];
  actions: MacroAction[];
}

export interface MacroDraft {
  name: string;
  description: string;
  shared: boolean;
  workgroup_ids: number[];
  actions: MacroAction[];
}

export interface MacroOptions {
  labels: Array<{ slug: string; title: string; color: string }>;
  canned_responses: Array<{ id: number; short_code: string; content: string }>;
  workgroups: Array<{ id: number; name: string }>;
  agents: Array<{ id: number; name: string }>;
}

export interface MacroRunResult {
  status: 'completed' | 'partial';
  steps: Array<{ type: MacroActionType; status: 'done' | 'failed' | 'not_run' }>;
}

export interface MacroBlockReason {
  index: number | null;
  type: MacroActionType | null;
  code: string;
}

const api = () => useAuthStore.getState().api;

export const macrosApi = {
  list: (scope?: 'manage') =>
    api().request<{ macros: Macro[] }>(scope ? `/macros?scope=${scope}` : '/macros'),
  options: () => api().request<MacroOptions>('/macros/options'),
  save: (draft: MacroDraft, id?: number) =>
    api().request<{ macro: Macro }>(id ? `/macros/${id}` : '/macros', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(draft),
    }),
  remove: (id: number) => api().request<void>(`/macros/${id}`, { method: 'DELETE' }),
  run: (conversationId: number, id: number, key: string) =>
    api().request<MacroRunResult>(`/inbox/conversations/${conversationId}/macros/${id}/run`, {
      method: 'POST',
      body: JSON.stringify({ idempotency_key: key }),
    }),
};

export function snoozeText(t: TFunction, minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} ${t('macros.units.days')}`;
  if (minutes % 60 === 0) return `${minutes / 60} ${t('macros.units.hours')}`;
  return `${minutes} ${t('macros.units.minutes')}`;
}

export function actionText(t: TFunction, action: MacroAction): string {
  const name = t(`macros.actions.${action.type}`);
  let detail = action.detail ?? '';
  if (action.type === 'priority') detail = t(`inbox.ticketPriorities.${action.priority}`);
  if (action.type === 'snooze') detail = snoozeText(t, action.minutes ?? 0);
  return detail ? `${name}: ${detail}` : name;
}

/** A key for one click; randomUUID only exists on HTTPS. */
export function newClickKey(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join('-');
}
