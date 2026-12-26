import { useAuthStore } from '@/stores/auth.store';

export interface ApiKey {
  id: number;
  name: string;
  prefix: string;
  permissions: string[];
  allowed_ranges: string[];
  expires_at: string | null;
  revoked_at: string | null;
  live: boolean;
  last_used_at: string | null;
  last_used_ip: string | null;
  created_at: string;
  created_by: string | null;
}

export interface Webhook {
  id: number;
  url: string;
  events: string[];
  paused: boolean;
  pause_reason: string | null;
  failing: boolean;
  created_at: string;
}

export interface WebhookDelivery {
  id: number;
  event_id: string;
  event: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  response_status: number | null;
  error: string | null;
  created_at: string;
  next_attempt_at: string | null;
}

export interface PublicApiSettings {
  enabled: boolean;
  keys: ApiKey[];
  webhooks: Webhook[];
  permissions: string[];
  events: string[];
}

export interface ApiKeyInput {
  name: string;
  permissions: string[];
  allowed_ranges: string[];
  expires_on: string | null;
}

export type WebhookInput = Pick<Webhook, 'url' | 'events'>;

const request = <T>(path: string, method = 'GET', body?: unknown) =>
  useAuthStore
    .getState()
    .api.request<T>(`/public-api${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const publicApi = {
  load: () => request<PublicApiSettings>(''),
  setEnabled: (enabled: boolean) => request<PublicApiSettings>('/settings', 'PUT', { enabled }),
  contract: () => request<unknown>('/openapi'),
  createKey: (input: ApiKeyInput) => request<{ secret: string }>('/keys', 'POST', input),
  revokeKey: (id: number) => request<void>(`/keys/${id}`, 'DELETE'),
  createWebhook: (input: WebhookInput) => request<{ secret: string }>('/webhooks', 'POST', input),
  updateWebhook: (id: number, input: Partial<WebhookInput> & { paused?: boolean }) =>
    request<unknown>(`/webhooks/${id}`, 'PATCH', input),
  removeWebhook: (id: number) => request<void>(`/webhooks/${id}`, 'DELETE'),
  rotateSecret: (id: number) => request<{ secret: string }>(`/webhooks/${id}/rotate-secret`, 'POST'),
  test: (id: number) => request<unknown>(`/webhooks/${id}/test`, 'POST'),
  deliveries: (id: number, before?: number) =>
    request<{ deliveries: WebhookDelivery[]; more: boolean }>(`/webhooks/${id}/deliveries${before ? `?before=${before}` : ''}`),
};
