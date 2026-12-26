import type { TFunction } from 'i18next';
import { ApiError, type InboxMessageItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

export interface CatalogueSettings {
  connected: boolean;
  enabled: boolean;
  catalog_id: string | null;
  catalog_name: string | null;
  cart_enabled: boolean | null;
  header_text: string;
}

export interface CatalogueProduct {
  retailer_id: string;
  name: string;
  price: string | null;
  currency: string | null;
  availability: string | null;
}

export interface SendProductsPayload {
  kind: 'products' | 'catalogue';
  body: string;
  header?: string;
  sections?: { title: string; retailer_ids: string[] }[];
}

const call = <T>(path: string, method?: string, body?: unknown): Promise<T> => {
  const api = useAuthStore.getState().api;
  return method
    ? api.request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
    : api.request<T>(path);
};

type Settings = { catalogue: CatalogueSettings };
const settingsPath = (channelId: number) => `/channels/${channelId}/catalogue`;
const productsPath = (conversationId: number) => `/inbox/conversations/${conversationId}/products`;

export const catalogueApi = {
  show: (channelId: number) => call<Settings>(settingsPath(channelId)),
  connect: (channelId: number, catalogId: string) =>
    call<Settings>(settingsPath(channelId), 'PUT', { catalog_id: catalogId }),
  update: (channelId: number, changes: Partial<Pick<CatalogueSettings, 'enabled' | 'cart_enabled' | 'header_text'>>) =>
    call<Settings>(settingsPath(channelId), 'PATCH', changes),
  disconnect: (channelId: number) => call<Settings>(settingsPath(channelId), 'DELETE'),
  search: (conversationId: number, query: string) =>
    call<{ products: CatalogueProduct[] }>(
      `${productsPath(conversationId)}${query ? `?q=${encodeURIComponent(query)}` : ''}`,
    ),
  byIds: (conversationId: number, ids: string[]) =>
    call<{ products: CatalogueProduct[] }>(
      `${productsPath(conversationId)}?ids=${ids.map(encodeURIComponent).join(',')}`,
    ),
  send: (conversationId: number, payload: SendProductsPayload) =>
    call<{ message: InboxMessageItem }>(productsPath(conversationId), 'POST', payload),
};

const CODES = [
  'invalid_id', 'not_cloud', 'incomplete_channel', 'not_found', 'not_linked', 'no_permission', 'meta_error',
  'unreachable', 'not_connected', 'disabled', 'not_in_catalog', 'too_many_products', 'too_many_sections',
  'header_required', 'too_long',
];

/** The server's reason in the person's language; its own words for anything else. */
export function catalogueError(err: unknown, t: TFunction): string {
  if (!(err instanceof ApiError)) return t('catalogue.errors.unreachable');
  const body = err.body as { code?: string; error?: string } | undefined;
  if (body?.error === 'window_expired') return t('inbox.windowExpiredNotice');
  return body?.code && CODES.includes(body.code) ? t(`catalogue.errors.${body.code}`) : err.message;
}

/** Meta's price as it came; the currency is added only to a bare number. */
export function priceText(price?: string | null, currency?: string | null): string {
  if (!price) return '';
  return /^\d+(\.\d+)?$/.test(price) && currency ? `${price} ${currency}` : price;
}
