import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiChatProvider, type AiEmbeddingProvider, type AiLlmModels, type AiLlmSettings } from '@/app/aiApi';
import { sayServerError } from '@/modules/agentic-ai/serverMessages';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FIELD_CLASS, FieldError, LABEL_CLASS } from '@/modules/agentic-ai/AgenticAiParts';
import { SwitchField } from '@/design-system/SwitchField';
import { useUiStore } from '@/stores/ui.store';

const CHAT_PROVIDERS: AiChatProvider[] = ['anthropic', 'openai', 'azure_openai', 'openai_compatible'];
const EMBEDDING_PROVIDERS: AiEmbeddingProvider[] = ['openai', 'azure_openai', 'openai_compatible'];
/** Product names, the same in every language. */
const PROVIDER_NAMES: Record<AiEmbeddingProvider | 'anthropic', string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  azure_openai: 'Azure OpenAI',
  openai_compatible: 'OpenAI-compatible',
};
/** omni-ai's limits (`LlmSettingsUpdate`), in dollars. */
const MAX_CONVERSATION_CAP = 1_000;
const MAX_MONTHLY_CAP = 1_000_000;

const MODELS_DELAY_MS = 500;

interface Form {
  provider: AiChatProvider | '';
  model: string;
  baseUrl: string;
  apiKey: string;
  embeddingProvider: AiEmbeddingProvider | '';
  embeddingModel: string;
  embeddingBaseUrl: string;
  embeddingApiKey: string;
  conversationCap: string;
  monthlyCap: string;
}

type Errors = Partial<Record<keyof Form, string>>;

/** The API counts in cents; people read and type dollars. */
const dollars = (cents: number) => (cents / 100).toFixed(2);
const cents = (value: string) => Math.round(Number(value) * 100);

function toForm(s: AiLlmSettings): Form {
  return {
    provider: s.chat_provider ?? '',
    model: s.chat_model,
    baseUrl: s.chat_base_url ?? '',
    apiKey: '',
    embeddingProvider: s.embedding_provider ?? '',
    embeddingModel: s.embedding_model ?? '',
    embeddingBaseUrl: s.embedding_base_url ?? '',
    embeddingApiKey: '',
    conversationCap: dollars(s.per_conversation_cost_cap_cents),
    monthlyCap: dollars(s.monthly_cost_cap_cents),
  };
}

/** Azure is one resource per customer, and a local server has no public default (an empty
 * address would send the key and the text to OpenAI). */
const needsBaseUrl = (p: Form['provider']) => p === 'azure_openai' || p === 'openai_compatible';
/** Others have their own address: the field is there only to see or clear one saved earlier. */
const showsBaseUrl = (p: Form['provider'], savedFor: string | null, saved?: string | null) =>
  needsBaseUrl(p) || (Boolean(saved) && p === savedFor);

/** The stored key still belongs to this provider and address. */
function chatKeyKept(form: Form, stored: AiLlmSettings): boolean {
  return (
    stored.chat_api_key.configured &&
    form.provider === stored.chat_provider &&
    form.baseUrl.trim() === (stored.chat_base_url ?? '')
  );
}

function embeddingKeyKept(form: Form, stored: AiLlmSettings): boolean {
  return (
    stored.embedding_api_key.configured &&
    form.embeddingProvider === stored.embedding_provider &&
    form.embeddingBaseUrl.trim() === (stored.embedding_base_url ?? '')
  );
}

function Field({
  id,
  label,
  info,
  error,
  children,
}: {
  id: string;
  label: string;
  info?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5">
        <label htmlFor={id} className={`${LABEL_CLASS} mb-0`}>
          {label}
        </label>
        {info && <InfoTip text={info} />}
      </div>
      {children}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

interface ModelList {
  /** Null: no list to choose from (Azure deployment names, a failed read), so the name is typed. */
  items: AiLlmModels['items'] | null;
  error?: string;
}

/** Asks the provider itself which models it has, so a new model shows up without an update of
 * this product. Waits for a pause in typing, and for the key and address it needs: a key is
 * never sent to an address that is still being typed. */
function useModels(
  kind: 'chat' | 'embedding',
  source: { provider: Form['provider']; baseUrl: string; apiKey: string; keyKept: boolean; addressOpen: boolean } | null,
  onDefault: (model: string) => void
): ModelList {
  const { t } = useTranslation();
  const provider = source?.provider ?? '';
  const baseUrl = source?.baseUrl.trim() ?? '';
  const apiKey = source?.apiKey.trim() ?? '';
  const listed = provider === 'anthropic' || provider === 'openai' || provider === 'openai_compatible';
  const ready =
    listed &&
    !source?.addressOpen &&
    (!needsBaseUrl(provider) || /^https?:\/\/./.test(baseUrl)) &&
    (Boolean(apiKey) || Boolean(source?.keyKept) || provider === 'openai_compatible');
  const [result, setResult] = useState<AiLlmModels | null>(null);
  const preselect = useRef(onDefault);
  preselect.current = onDefault;

  useEffect(() => {
    setResult(null);
    if (!ready) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getAiApi()
        .listLlmModels(
          { kind, provider, base_url: baseUrl || null, ...(apiKey ? { api_key: apiKey } : {}) },
          controller.signal
        )
        .then((res) => (Array.isArray(res?.items) ? res : Promise.reject(new Error('not a list'))))
        .catch((): AiLlmModels => ({ items: [], default: null, error: 'unavailable' }))
        .then((res) => {
          if (controller.signal.aborted) return;
          setResult(res);
          if (res.default) preselect.current(res.default);
        });
    }, MODELS_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [kind, provider, baseUrl, apiKey, ready]);

  if (!listed) return { items: null };
  if (result?.error === 'invalid_key') return { items: null, error: t('accountSettings.llm.invalidKey') };
  if (result && (result.error || !result.items.length)) {
    return { items: null, error: t('accountSettings.llm.modelsUnavailable') };
  }
  return { items: result?.items ?? [] };
}

/** What `control()` gives every input and select of the form. */
interface ControlProps {
  id: string;
  className: string;
  onFocus: () => void;
  onBlur: () => void;
  onChange: (e: { target: { value: string } }) => void;
  'aria-invalid': boolean;
  'aria-describedby'?: string;
}

/** The saved model stays a choice even when the provider no longer lists it. */
function ModelControl({ models, ...control }: { models: ModelList; value: string } & ControlProps) {
  const { t } = useTranslation();
  if (!models.items) return <input {...control} type="text" maxLength={120} dir="ltr" />;
  const known = !control.value || models.items.some((m) => m.id === control.value);
  return (
    <select {...control} dir="ltr">
      <option value="">{t('accountSettings.llm.selectProvider')}</option>
      {!known && <option value={control.value}>{control.value}</option>}
      {models.items.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  );
}

/** Account Settings (admin): the workspace's LLM and embedding providers. API keys are
 * write-only. Keyed by workspace by the parent, so a form never outlives its workspace. */
export function LlmSettingsCard() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const id = useId();
  const [stored, setStored] = useState<AiLlmSettings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [salesAnalysis, setSalesAnalysis] = useState(false);
  const [catalogEnrichment, setCatalogEnrichment] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState<keyof Form | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoadFailed(false);
    getAiApi()
      .getLlmSettings(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        // Anything else (a proxy page, an older server) is a failed read, not a form.
        if (!res?.chat_api_key || !res.embedding_api_key) return setLoadFailed(true);
        setStored(res);
        setForm(toForm(res));
        setSalesAnalysis(Boolean(res.sales_analysis));
        setCatalogEnrichment(Boolean(res.catalog_enrichment));
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [reloadKey]);

  const chatModels = useModels(
    'chat',
    form &&
      stored && {
        provider: form.provider,
        baseUrl: form.baseUrl,
        apiKey: form.apiKey,
        keyKept: chatKeyKept(form, stored),
        addressOpen: focused === 'baseUrl',
      },
    (model) => setForm((prev) => (prev && !prev.model ? { ...prev, model } : prev))
  );
  const embeddingModels = useModels(
    'embedding',
    form &&
      stored && {
        provider: form.embeddingProvider,
        baseUrl: form.embeddingBaseUrl,
        apiKey: form.embeddingApiKey,
        keyKept: embeddingKeyKept(form, stored),
        addressOpen: focused === 'embeddingBaseUrl',
      },
    (model) => setForm((prev) => (prev && !prev.embeddingModel ? { ...prev, embeddingModel: model } : prev))
  );

  function validate(next: Form, current: AiLlmSettings): Errors {
    const found: Errors = {};
    const required = (field: string) => t('accountSettings.llm.required', { field });
    const url = (value: string) =>
      value.trim() && !/^https?:\/\//.test(value.trim()) ? t('accountSettings.llm.invalidUrl') : undefined;
    const cap = (value: string, max: number) => {
      if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) return t('accountSettings.llm.invalidNumber');
      return Number(value) <= max ? undefined : t('accountSettings.llm.numberTooLarge', { max });
    };
    // A hosted provider cannot run without a key, and a saved key is never carried to another
    // provider or address (only a local server may work without one).
    const needsKey = (p: Form['provider'], key: string, configured: boolean, kept: boolean) =>
      !kept && !key.trim() && (configured || p !== 'openai_compatible')
        ? required(t('accountSettings.llm.apiKey'))
        : undefined;
    const address = (p: Form['provider'], value: string) =>
      needsBaseUrl(p) && !value.trim() ? required(t('accountSettings.llm.baseUrl')) : url(value);

    if (!next.provider) found.provider = required(t('accountSettings.llm.provider'));
    else if (next.provider !== 'fake') {
      found.apiKey = needsKey(next.provider, next.apiKey, current.chat_api_key.configured, chatKeyKept(next, current));
      found.baseUrl = address(next.provider, next.baseUrl);
      if (!next.model.trim()) found.model = required(t('accountSettings.llm.model'));
    }
    if (next.embeddingProvider) {
      found.embeddingApiKey = needsKey(
        next.embeddingProvider,
        next.embeddingApiKey,
        current.embedding_api_key.configured,
        embeddingKeyKept(next, current)
      );
      found.embeddingBaseUrl = address(next.embeddingProvider, next.embeddingBaseUrl);
      if (!next.embeddingModel.trim()) found.embeddingModel = required(t('accountSettings.llm.model'));
    }
    found.conversationCap = cap(next.conversationCap, MAX_CONVERSATION_CAP);
    found.monthlyCap = cap(next.monthlyCap, MAX_MONTHLY_CAP);
    return found;
  }

  async function save(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!form || !stored || saving) return;
    const found = validate(form, stored);
    setErrors(found);
    setServerError(null);
    // The first invalid field takes focus (the form's order is the order errors are found in).
    const invalid = (Object.keys(found) as (keyof Form)[]).find((name) => found[name]);
    if (invalid || !form.provider) {
      document.getElementById(`${id}-${invalid ?? 'provider'}`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const res = await getAiApi().saveLlmSettings({
        chat_provider: form.provider,
        chat_model: form.model.trim(),
        chat_base_url: form.baseUrl.trim() || null,
        ...(form.apiKey.trim() ? { chat_api_key: form.apiKey.trim() } : {}),
        embedding_provider: form.embeddingProvider || null,
        embedding_model: form.embeddingProvider ? form.embeddingModel.trim() || null : null,
        embedding_base_url: form.embeddingProvider ? form.embeddingBaseUrl.trim() || null : null,
        ...(form.embeddingProvider && form.embeddingApiKey.trim() ? { embedding_api_key: form.embeddingApiKey.trim() } : {}),
        per_conversation_cost_cap_cents: cents(form.conversationCap),
        monthly_cost_cap_cents: cents(form.monthlyCap),
        ...(stored.sales_analysis === undefined ? {} : { sales_analysis: salesAnalysis }),
        ...(stored.catalog_enrichment === undefined ? {} : { catalog_enrichment: catalogEnrichment }),
      });
      setStored(res);
      setForm(toForm(res));
      setSalesAnalysis(Boolean(res.sales_analysis));
      setCatalogEnrichment(Boolean(res.catalog_enrichment));
      pushToast({ type: 'success', title: t('accountSettings.llm.savedToast') });
    } catch (err) {
      setServerError(sayServerError(t, err, 'accountSettings.saveFailedToast'));
    } finally {
      setSaving(false);
    }
  }

  function control(name: keyof Form, notice?: string) {
    const controlId = `${id}-${name}`;
    return {
      id: controlId,
      value: form?.[name] ?? '',
      'aria-invalid': Boolean(errors[name]),
      'aria-describedby': errors[name] || notice ? `${controlId}-error` : undefined,
      onFocus: () => setFocused(name),
      onBlur: () => setFocused(null),
      onChange: (e: { target: { value: string } }) =>
        setForm((prev) => {
          if (!prev) return prev;
          const next = { ...prev, [name]: e.target.value };
          // Another provider never inherits the previous one's key, address or model; coming back
          // to the saved provider brings back what is saved for it.
          const saved = stored && toForm(stored);
          if (name === 'provider') {
            const back = saved?.provider === next.provider ? saved : null;
            Object.assign(next, { apiKey: '', baseUrl: back?.baseUrl ?? '', model: back?.model ?? '' });
          }
          if (name === 'embeddingProvider') {
            const back = saved?.embeddingProvider === next.embeddingProvider ? saved : null;
            Object.assign(next, {
              embeddingApiKey: '',
              embeddingBaseUrl: back?.embeddingBaseUrl ?? '',
              embeddingModel: back?.embeddingModel ?? '',
            });
          }
          return next;
        }),
      className: `${FIELD_CLASS} h-10 ${errors[name] ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`,
    };
  }
  const field = (name: keyof Form) => ({ id: `${id}-${name}`, error: errors[name] });

  return (
    <OmniCard className="mt-5" data-testid="llm-settings-card" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="mb-4 text-base font-semibold text-[var(--omni-text-primary)]">
        {t('accountSettings.llm.title')}
      </h2>
      {loadFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span>{t('agenticAi.common.loadFailed')}</span>
          <OmniButton variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            {t('agenticAi.common.retry')}
          </OmniButton>
        </div>
      ) : !form || !stored ? (
        <p role="status" className="text-sm text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      ) : (
        <form noValidate onSubmit={(e) => void save(e)} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field {...field('provider')} label={t('accountSettings.llm.provider')}>
              <select {...control('provider')}>
                <option value="">{t('accountSettings.llm.selectProvider')}</option>
                {CHAT_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {PROVIDER_NAMES[p as keyof typeof PROVIDER_NAMES]}
                  </option>
                ))}
                {/* Only where the server offers it (never in production). */}
                {stored.chat_provider === 'fake' && (
                  <option value="fake">{t('accountSettings.llm.testProvider')}</option>
                )}
              </select>
            </Field>
            <Field {...field('apiKey')} label={t('accountSettings.llm.apiKey')} info={t('accountSettings.llm.keyInfo')}>
              <input
                {...control('apiKey')}
                type="password"
                autoComplete="new-password"
                maxLength={500}
                dir="ltr"
                placeholder={chatKeyKept(form, stored) ? t('accountSettings.llm.saved') : undefined}
              />
            </Field>
            {showsBaseUrl(form.provider, stored.chat_provider, stored.chat_base_url) && (
              <Field {...field('baseUrl')} label={t('accountSettings.llm.baseUrl')}>
                <input {...control('baseUrl')} type="url" maxLength={500} dir="ltr" />
              </Field>
            )}
            <Field {...field('model')} label={t('accountSettings.llm.model')} error={errors.model ?? chatModels.error}>
              <ModelControl {...control('model', chatModels.error)} models={chatModels} />
            </Field>
          </div>

          <fieldset className="border-t border-[var(--omni-border)] pt-4">
            <legend className="sr-only">{t('accountSettings.llm.embeddings')}</legend>
            <div className="mb-3 flex items-center gap-1.5">
              <span aria-hidden="true" className="text-sm font-semibold text-[var(--omni-text-primary)]">
                {t('accountSettings.llm.embeddings')}
              </span>
              <InfoTip text={t('accountSettings.llm.embeddingsInfo')} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field {...field('embeddingProvider')} label={t('accountSettings.llm.embeddingProvider')}>
                <select {...control('embeddingProvider')}>
                  <option value="">{t('accountSettings.llm.none')}</option>
                  {EMBEDDING_PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      {PROVIDER_NAMES[p]}
                    </option>
                  ))}
                </select>
              </Field>
              {form.embeddingProvider && (
                <>
                  <Field {...field('embeddingApiKey')} label={`${t('accountSettings.llm.embeddings')}: ${t('accountSettings.llm.apiKey')}`}>
                    <input
                      {...control('embeddingApiKey')}
                      type="password"
                      autoComplete="new-password"
                      maxLength={500}
                      dir="ltr"
                      placeholder={embeddingKeyKept(form, stored) ? t('accountSettings.llm.saved') : undefined}
                    />
                  </Field>
                  {showsBaseUrl(form.embeddingProvider, stored.embedding_provider, stored.embedding_base_url) && (
                    <Field {...field('embeddingBaseUrl')} label={`${t('accountSettings.llm.embeddings')}: ${t('accountSettings.llm.baseUrl')}`}>
                      <input {...control('embeddingBaseUrl')} type="url" maxLength={500} dir="ltr" />
                    </Field>
                  )}
                  <Field
                    {...field('embeddingModel')}
                    label={`${t('accountSettings.llm.embeddings')}: ${t('accountSettings.llm.model')}`}
                    error={errors.embeddingModel ?? embeddingModels.error}
                  >
                    <ModelControl {...control('embeddingModel', embeddingModels.error)} models={embeddingModels} />
                  </Field>
                </>
              )}
            </div>
          </fieldset>

          <div className="grid gap-4 border-t border-[var(--omni-border)] pt-4 sm:grid-cols-2">
            <Field {...field('conversationCap')} label={t('accountSettings.llm.conversationCap')} info={t('accountSettings.llm.capInfo')}>
              <input {...control('conversationCap')} type="number" inputMode="decimal" min={0} max={MAX_CONVERSATION_CAP} step={0.01} />
            </Field>
            <Field {...field('monthlyCap')} label={t('accountSettings.llm.monthlyCap')} info={t('accountSettings.llm.capInfo')}>
              <input {...control('monthlyCap')} type="number" inputMode="decimal" min={0} max={MAX_MONTHLY_CAP} step={0.01} />
            </Field>
          </div>

          {stored.sales_analysis !== undefined && (
            <SwitchField
              label={t('accountSettings.llm.salesAnalysis')}
              info={t('accountSettings.llm.salesAnalysisInfo')}
              checked={salesAnalysis}
              onChange={setSalesAnalysis}
            />
          )}
          {stored.catalog_enrichment !== undefined && (
            <SwitchField
              label={t('accountSettings.llm.catalogEnrichment')}
              info={t('accountSettings.llm.catalogEnrichmentInfo')}
              checked={catalogEnrichment}
              onChange={setCatalogEnrichment}
            />
          )}

          {serverError && (
            <p role="alert" className="text-sm font-medium text-[#B91C1C]">
              {serverError}
            </p>
          )}
          <div className="flex justify-end">
            <OmniButton type="submit" disabled={saving} aria-busy={saving || undefined} data-testid="llm-save">
              {t('app.save')}
            </OmniButton>
          </div>
        </form>
      )}
    </OmniCard>
  );
}
