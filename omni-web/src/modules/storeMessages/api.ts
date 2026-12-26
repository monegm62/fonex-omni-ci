import { useAuthStore } from '@/stores/auth.store';

// Zid is not offered: its webhooks can only be created through its API with an app's token.
export const PLATFORMS = ['shopify', 'woocommerce', 'salla', 'generic'] as const;
export type Platform = (typeof PLATFORMS)[number] | 'zid';
// These show their own signing key; the others get one made here.
export const OWN_SECRET: Platform[] = ['shopify', 'salla'];
export const ORDER_EVENTS = ['order_placed', 'order_shipped', 'order_delivered', 'order_cancelled'] as const;

export interface StoreConnection {
  id: number;
  name: string;
  platform: Platform;
  enabled: boolean;
  status_map: Record<string, string>;
  path: string;
  user: string | null;
}

export interface ChannelTemplate {
  name: string;
  language: string;
  category: 'MARKETING' | 'UTILITY';
  body: string;
  variables: string[];
  button: boolean;
  media_header: boolean;
}

export interface StoreChannel {
  id: number;
  name: string;
  templates: ChannelTemplate[];
}

export interface StoreRule {
  event_type: string;
  category: 'MARKETING' | 'UTILITY';
  enabled: boolean;
  channel_config_id: number | null;
  template_name: string | null;
  template_language: string | null;
  variables: string[];
  button_value: string | null;
  header_media_url: string | null;
  wait_minutes: number;
  max_age_minutes: number;
  /** Only sent, with the first order rule that is turned on. */
  consent_statement?: string;
}

export interface StoreLogEntry {
  id: number;
  event_type: string;
  order_number: string | null;
  store: string | null;
  status: string;
  reason: string | null;
  received_at: string;
}

export interface StoreSettings {
  enabled: boolean;
  connections: StoreConnection[];
  rules: StoreRule[];
  channels: StoreChannel[];
  values: string[];
  queued: number;
  /** Where customers agree to order messages; null until an admin says it. */
  consent_statement: string | null;
}

export type ConnectionInput = {
  name?: string;
  platform?: Platform;
  secret?: string;
  enabled?: boolean;
  status_map?: Record<string, string>;
};

const request = <T>(path: string, method = 'GET', body?: unknown) =>
  useAuthStore
    .getState()
    .api.request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const storeMessagesApi = {
  settings: () => request<StoreSettings>('/store-events'),
  log: () => request<{ events: StoreLogEntry[] }>('/store-events/log'),
  addStore: (input: ConnectionInput) =>
    request<{ connection: StoreConnection; secret: string | null }>('/store-events/connections', 'POST', input),
  updateStore: (id: number, input: ConnectionInput) =>
    request<{ connection: StoreConnection }>(`/store-events/connections/${id}`, 'PATCH', input),
  renewSecret: (id: number) => request<{ secret: string }>(`/store-events/connections/${id}/secret`, 'POST'),
  cancelQueued: () => request<{ ok: boolean }>('/store-events/cancel-queued', 'POST'),
  removeStore: (id: number) => request<{ deleted: boolean }>(`/store-events/connections/${id}`, 'DELETE'),
  // The server ignores `category`: it follows from the event.
  saveRule: (rule: StoreRule) => request<{ rule: StoreRule }>(`/store-events/rules/${rule.event_type}`, 'PUT', rule),
  test: (connectionId: number, eventType: string) =>
    request<{ event: StoreLogEntry }>('/store-events/test', 'POST', { connection_id: connectionId, event_type: eventType }),
};
