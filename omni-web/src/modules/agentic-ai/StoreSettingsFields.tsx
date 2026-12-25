import { useId, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { FIELD_CLASS, FieldError, InfoTip, LABEL_CLASS, SwitchField } from './AgenticAiParts';
import { formatInterval, SYNC_INTERVALS } from './format';
import type { StoreErrors, StoreForm } from './sourceForm';

export interface StoreSettingsFieldsProps {
  kind: 'shopify' | 'magento';
  form: StoreForm;
  onChange: (patch: Partial<StoreForm>) => void;
  errors: StoreErrors;
  /** Editing a Magento source whose token is stored: blank keeps it. */
  tokenSaved?: boolean;
  urlRef?: Ref<HTMLInputElement>;
  storeViewRef?: Ref<HTMLInputElement>;
  tokenRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
}

/**
 * A store source's settings. Shopify: the reference fields (products.json URL and the four
 * catalog toggles). Magento: URL, optional store view code, optional integration token (blank
 * uses the public catalogue), and how often it syncs. Both: "Sync automatically".
 */
export function StoreSettingsFields({
  kind,
  form,
  onChange,
  errors,
  tokenSaved = false,
  urlRef,
  storeViewRef,
  tokenRef,
  disabled = false,
}: StoreSettingsFieldsProps) {
  const { t, i18n } = useTranslation();
  const urlId = useId();
  const storeViewId = useId();
  const tokenId = useId();
  const intervalId = useId();
  const shopify = kind === 'shopify';
  const urlValue = shopify ? form.url : form.base_url;

  return (
    <div className="space-y-5">
      <div>
        <div className="mb-1.5 flex items-center gap-1.5">
          <label htmlFor={urlId} className={`${LABEL_CLASS} mb-0`}>
            <span>{shopify ? t('agenticAi.knowledgeBase.store.shopifyUrl') : t('agenticAi.knowledgeBase.store.magentoUrl')}</span>{' '}
            <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
          </label>
          {shopify && <InfoTip text={t('agenticAi.knowledgeBase.store.shopifyUrlInfo')} />}
        </div>
        <input
          ref={urlRef}
          id={urlId}
          type="url"
          inputMode="url"
          value={urlValue}
          required
          aria-required="true"
          aria-invalid={Boolean(errors.url)}
          aria-describedby={errors.url ? `${urlId}-error` : undefined}
          data-testid="store-url"
          dir="ltr"
          disabled={disabled}
          onChange={(e) => onChange(shopify ? { url: e.target.value } : { base_url: e.target.value })}
          className={`${FIELD_CLASS} h-11 ${errors.url ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
        />
        <FieldError id={`${urlId}-error`} message={errors.url} testId="store-url-error" />
      </div>

      {!shopify && (
        <>
          <div>
            <div className="mb-1.5 flex items-center gap-1.5">
              <label htmlFor={storeViewId} className={`${LABEL_CLASS} mb-0`}>
                <span>{t('agenticAi.knowledgeBase.store.storeView')}</span>
              </label>
              <InfoTip text={t('agenticAi.knowledgeBase.store.storeViewInfo')} testId="store-view-info" />
            </div>
            <input
              ref={storeViewRef}
              id={storeViewId}
              type="text"
              value={form.store_view}
              aria-invalid={Boolean(errors.store_view)}
              aria-describedby={errors.store_view ? `${storeViewId}-error` : undefined}
              placeholder="default"
              data-testid="store-view"
              dir="ltr"
              disabled={disabled}
              onChange={(e) => onChange({ store_view: e.target.value })}
              className={`${FIELD_CLASS} h-11 ${errors.store_view ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
            />
            <FieldError id={`${storeViewId}-error`} message={errors.store_view} testId="store-view-error" />
          </div>

          <div>
            <div className="mb-1.5 flex items-center gap-1.5">
              <label htmlFor={tokenId} className={`${LABEL_CLASS} mb-0`}>
                <span>{t('agenticAi.knowledgeBase.store.token')}</span>
              </label>
              <InfoTip text={t('agenticAi.knowledgeBase.store.tokenOptionalInfo')} testId="store-token-info" />
            </div>
            <input
              ref={tokenRef}
              id={tokenId}
              type="password"
              autoComplete="new-password"
              value={form.access_token}
              aria-invalid={Boolean(errors.token)}
              aria-describedby={errors.token ? `${tokenId}-error` : undefined}
              placeholder={tokenSaved ? t('agenticAi.knowledgeBase.store.tokenSaved') : undefined}
              data-testid="store-token"
              dir="ltr"
              disabled={disabled}
              onChange={(e) => onChange({ access_token: e.target.value })}
              className={`${FIELD_CLASS} h-11 ${errors.token ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
            />
            <FieldError id={`${tokenId}-error`} message={errors.token} testId="store-token-error" />
          </div>
        </>
      )}

      <div className="flex flex-col">
        <SwitchField
          label={t('agenticAi.knowledgeBase.store.excludeOutOfStock')}
          info={t('agenticAi.knowledgeBase.store.excludeOutOfStockInfo')}
          checked={form.exclude_out_of_stock}
          testId="store-exclude-out-of-stock"
          onChange={(next) => onChange({ exclude_out_of_stock: next })}
        />
        {shopify && (
          <>
            <SwitchField
              label={t('agenticAi.knowledgeBase.store.appendUtm')}
              info={t('agenticAi.knowledgeBase.store.appendUtmInfo')}
              checked={form.append_utm}
              testId="store-append-utm"
              onChange={(next) => onChange({ append_utm: next })}
            />
            <SwitchField
              label={t('agenticAi.knowledgeBase.store.productTypeFilter')}
              info={t('agenticAi.knowledgeBase.store.productTypeFilterInfo')}
              checked={form.product_type_filter}
              testId="store-product-type-filter"
              onChange={(next) => onChange({ product_type_filter: next })}
            />
            <SwitchField
              label={t('agenticAi.knowledgeBase.store.variantPriceFilter')}
              info={t('agenticAi.knowledgeBase.store.variantPriceFilterInfo')}
              checked={form.variant_price_filter}
              testId="store-variant-price-filter"
              onChange={(next) => onChange({ variant_price_filter: next })}
            />
          </>
        )}
        <div className="flex flex-wrap items-center gap-x-4">
          <SwitchField
            label={t('agenticAi.knowledgeBase.store.periodicSync')}
            info={shopify ? t('agenticAi.knowledgeBase.store.periodicSyncInfo') : undefined}
            checked={form.periodic_sync}
            testId="store-periodic-sync"
            onChange={(next) => onChange({ periodic_sync: next })}
          />
          {!shopify && (
            <select
              id={intervalId}
              value={form.sync_interval_minutes}
              aria-label={t('agenticAi.knowledgeBase.store.periodicSync')}
              data-testid="store-interval"
              disabled={disabled || !form.periodic_sync}
              onChange={(e) => onChange({ sync_interval_minutes: Number(e.target.value) })}
              className={`${FIELD_CLASS} h-11 w-44 cursor-pointer border-[var(--omni-border-input)] disabled:opacity-50`}
            >
              {SYNC_INTERVALS.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {formatInterval(minutes, i18n.language)}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
    </div>
  );
}
