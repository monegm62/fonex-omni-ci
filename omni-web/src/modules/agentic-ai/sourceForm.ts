import type { TFunction } from 'i18next';
import { AiApiError, type AiSourceKind } from '@/app/aiApi';
import { LIMITS, serverMessage } from './format';

/** Name and description: every source form has them. */
export interface SourceText {
  name: string;
  description: string;
}

export type SourceTextErrors = Partial<Record<keyof SourceText, string>>;

/** The checks before saving a source's name and description (same limits as the API). */
export function validateSourceText(t: TFunction, values: SourceText): SourceTextErrors {
  const found: SourceTextErrors = {};
  if (!values.name.trim()) found.name = t('agenticAi.knowledgeBase.form.errors.nameRequired');
  else if (values.name.trim().length > LIMITS.name) found.name = t('agenticAi.knowledgeBase.form.errors.nameTooLong');
  if (values.description.trim().length > LIMITS.description) {
    found.description = t('agenticAi.knowledgeBase.form.errors.descriptionTooLong');
  }
  return found;
}

/** The store settings a store source's forms edit (Shopify or Magento fields). */
export interface StoreForm {
  url: string;
  exclude_out_of_stock: boolean;
  append_utm: boolean;
  product_type_filter: boolean;
  variant_price_filter: boolean;
  base_url: string;
  store_view: string;
  /** Typed only; blank keeps the saved token on edit or uses public GraphQL on create. */
  access_token: string;
  sync_interval_minutes: number;
  periodic_sync: boolean;
}

export type StoreErrors = Partial<Record<'url' | 'token' | 'store_view', string>>;

/** The API's defaults for a new store source. */
export const NEW_STORE_FORM: StoreForm = {
  url: '',
  exclude_out_of_stock: true,
  append_utm: false,
  product_type_filter: true,
  variant_price_filter: true,
  base_url: '',
  store_view: '',
  access_token: '',
  sync_interval_minutes: 60,
  periodic_sync: true,
};

const STORE_VIEW_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function validateStore(
  t: TFunction,
  kind: Exclude<AiSourceKind, 'file'>,
  form: StoreForm
): StoreErrors {
  const found: StoreErrors = {};
  if (kind === 'shopify') {
    const url = form.url.trim();
    if (!url) found.url = t('agenticAi.knowledgeBase.store.errors.urlRequired');
    else if (!/^https?:\/\/[^\s/]+\/(.+\/)?products\.json$/i.test(url)) {
      found.url = t('agenticAi.knowledgeBase.store.errors.productsJson');
    }
    return found;
  }
  const url = form.base_url.trim();
  if (!url) found.url = t('agenticAi.knowledgeBase.store.errors.urlRequired');
  else if (!/^https?:\/\/[^\s/]+/i.test(url)) found.url = t('agenticAi.knowledgeBase.store.errors.invalidUrl');
  const storeView = form.store_view.trim();
  if (storeView && !STORE_VIEW_PATTERN.test(storeView)) {
    found.store_view = t('agenticAi.knowledgeBase.store.errors.invalidStoreView');
  }
  return found;
}

/** A server refusal in the UI language when the sentence is known, else as the server sent it. */
export function sayServerError(t: TFunction, err: unknown, fallbackKey: string): string {
  if (!(err instanceof AiApiError)) return t(fallbackKey);
  const known = serverMessage(err.message);
  return known ? t(known.key, known.values) : err.message || t(fallbackKey);
}
