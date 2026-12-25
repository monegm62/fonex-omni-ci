import { useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { AlertCircle, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiTask } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog } from './AgenticAiParts';
import { SyncAnnouncer, TaskProgressBar } from './KnowledgeBaseParts';
import { SourceDetailsFields } from './SourceDetailsFields';
import {
  NEW_STORE_FORM,
  sayServerError,
  validateSourceText,
  validateStore,
  type SourceText,
  type SourceTextErrors,
  type StoreErrors,
  type StoreForm,
} from './sourceForm';
import { TOKEN_REFUSED } from './serverMessages';
import { StoreSettingsFields } from './StoreSettingsFields';
import { TopKField } from './TopKField';
import { isTaskRunning, useTaskProgress } from './useTaskProgress';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';

const DEFAULT_TOP_K = 5;

export interface NewStoreSourceViewProps {
  kind: 'shopify' | 'magento';
}

/**
 * `/agentic-ai/knowledge-base/new/shopify` ("New Shopify Source", reference fields) and
 * `/new/magento` (ours): a Smart Search source read from a store. After "Create source" the
 * page follows the first sync, then returns to the list.
 */
export function NewStoreSourceView({ kind }: NewStoreSourceViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const sectionId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const descriptionRef = useRef<HTMLTextAreaElement | null>(null);
  const urlRef = useRef<HTMLInputElement | null>(null);
  const storeViewRef = useRef<HTMLInputElement | null>(null);
  const tokenRef = useRef<HTMLInputElement | null>(null);
  const createdId = useRef<number | null>(null);

  const [text, setText] = useState<SourceText>({ name: '', description: '' });
  const [store, setStore] = useState<StoreForm>(NEW_STORE_FORM);
  const [topK, setTopK] = useState(DEFAULT_TOP_K);
  const [agentDesktop, setAgentDesktop] = useState(false);
  const [errors, setErrors] = useState<SourceTextErrors & StoreErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const { task, follow } = useTaskProgress((settled: AiTask) => {
    const ok = settled.status === 'completed';
    const message = ok ? t('agenticAi.knowledgeBase.synced') : t('agenticAi.knowledgeBase.syncFailed');
    setAnnouncement(message);
    pushToast({ type: ok ? 'success' : 'error', title: message, message: ok ? undefined : (settled.error ?? undefined) });
    void navigate(ok ? '/agentic-ai/knowledge-base' : `/agentic-ai/knowledge-base/${createdId.current}`);
  });

  const title =
    kind === 'shopify' ? t('agenticAi.knowledgeBase.store.newShopifyTitle') : t('agenticAi.knowledgeBase.store.newMagentoTitle');
  const dirty = Boolean(
    text.name.trim() ||
      text.description.trim() ||
      store.url.trim() ||
      store.base_url.trim() ||
      store.store_view.trim() ||
      store.access_token
  );
  const blocker = useUnsavedChangesGuard(dirty && !saving && !created);
  const busy = saving || created;

  function changeText(field: keyof SourceText, value: string): void {
    const next = { ...text, [field]: value };
    setText(next);
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: validateSourceText(t, next)[field] }));
  }

  function changeStore(patch: Partial<StoreForm>): void {
    const next = { ...store, ...patch };
    setStore(next);
    if (errors.url || errors.token || errors.store_view) {
      setErrors((prev) => ({ ...prev, ...validateStore(t, kind, next) }));
    }
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (busy) return;
    const found = { ...validateSourceText(t, text), ...validateStore(t, kind, store) };
    setErrors(found);
    setFormError(null);
    if (found.name) return nameRef.current?.focus();
    if (found.description) return descriptionRef.current?.focus();
    if (found.url) return urlRef.current?.focus();
    if (found.store_view) return storeViewRef.current?.focus();
    if (found.token) return tokenRef.current?.focus();

    setSaving(true);
    const api = getAiApi();
    const name = text.name.trim();
    const description = text.description.trim();
    try {
      const res =
        kind === 'shopify'
          ? await api.createShopifySource({
              name,
              description,
              url: store.url.trim(),
              exclude_out_of_stock: store.exclude_out_of_stock,
              append_utm: store.append_utm,
              product_type_filter: store.product_type_filter,
              variant_price_filter: store.variant_price_filter,
              periodic_sync: store.periodic_sync,
              agent_desktop: agentDesktop,
              top_k: topK,
            })
          : await api.createMagentoSource({
              name,
              description,
              base_url: store.base_url.trim(),
              ...(store.store_view.trim() ? { store_view: store.store_view.trim() } : {}),
              ...(store.access_token.trim() ? { access_token: store.access_token.trim() } : {}),
              sync_interval_minutes: store.sync_interval_minutes,
              exclude_out_of_stock: store.exclude_out_of_stock,
              periodic_sync: store.periodic_sync,
              agent_desktop: agentDesktop,
              top_k: topK,
            });
      createdId.current = res.id;
      setCreated(true);
      pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.created') });
      follow(res.task);
    } catch (err) {
      const message = sayServerError(t, err, 'agenticAi.common.saveFailed');
      // Store refusals (an address the API will not read, a bad token) are about the store fields.
      if (err instanceof AiApiError && err.status === 422 && err.fieldIssues.length === 0) {
        setErrors(err.message === TOKEN_REFUSED ? { token: message } : { url: message });
        return;
      }
      setFormError(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="new-store-source-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('agenticAi.knowledgeBase.title'), to: '/agentic-ai/knowledge-base' }, { label: title }]}
      />

      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4" data-testid="store-source-form">
        {formError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        {kind === 'shopify' && (
          <p
            role="note"
            className="flex items-start gap-2 rounded-[8px] border border-[#B9E6FE] bg-[var(--omni-badge-info-bg)] px-3 py-2.5 text-[13px] text-[var(--omni-text-primary)]"
          >
            <Info className="h-4 w-4 mt-0.5 shrink-0 text-[#026AA2]" aria-hidden="true" />
            <span>{t('agenticAi.knowledgeBase.store.shopifyInfo')}</span>
          </p>
        )}

        <OmniCard aria-labelledby={`${sectionId}-details`}>
          <h2 id={`${sectionId}-details`} className="mb-5 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.knowledgeBase.manage.detailsTitle')}
          </h2>
          <div className="space-y-5">
            <SourceDetailsFields
              values={text}
              errors={errors}
              onChange={changeText}
              nameRef={nameRef}
              descriptionRef={descriptionRef}
              disabled={busy}
            />
            <StoreSettingsFields
              kind={kind}
              form={store}
              onChange={changeStore}
              errors={errors}
              urlRef={urlRef}
              storeViewRef={storeViewRef}
              tokenRef={tokenRef}
              disabled={busy}
            />
            <TopKField value={topK} onChange={setTopK} disabled={busy} />
            <SwitchField
              checked={agentDesktop}
              onChange={setAgentDesktop}
              disabled={busy}
              label={t('agenticAi.knowledgeBase.manage.agentDesktop')}
              info={t('agenticAi.knowledgeBase.manage.agentDesktopInfo')}
              testId="new-store-agent-desktop"
            />
          </div>
        </OmniCard>

        {task && isTaskRunning(task) && (
          <OmniCard>
            <TaskProgressBar task={task} label={text.name} testId="source-task-progress" />
          </OmniCard>
        )}

        <div className="flex items-center gap-2.5">
          <OmniButton type="submit" disabled={busy} aria-busy={saving || undefined} data-testid="source-create">
            {saving ? t('agenticAi.common.saving') : t('agenticAi.knowledgeBase.form.create')}
          </OmniButton>
          <OmniButton variant="secondary" onClick={() => void navigate('/agentic-ai/knowledge-base')}>
            {t('common.cancel')}
          </OmniButton>
        </div>
      </form>

      <SyncAnnouncer message={announcement} />

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          testId="source-discard-dialog"
          onCancel={() => blocker.reset()}
          onConfirm={() => blocker.proceed()}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
