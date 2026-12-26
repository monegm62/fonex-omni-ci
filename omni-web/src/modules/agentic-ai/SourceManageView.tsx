import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AlertCircle, Info, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiSource, type AiSourceUpdate, type AiTask } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useUiStore } from '@/stores/ui.store';
import { ActionsMenu, ConfirmDialog, SwitchField } from './AgenticAiParts';
import { ColumnRolesTable } from './ColumnRolesTable';
import { setupFromConfig } from './columnRoles';
import { FileDropZone } from './FileDropZone';
import { DOCUMENT_EXTENSIONS, isSyncInProgress, routeId, TABLE_EXTENSIONS } from './format';
import { SourceBadges, SyncAnnouncer, TaskProgressBar } from './KnowledgeBaseParts';
import { PageStateCard } from './PageStateCard';
import { SourceDeleteDialog } from './SourceDeleteDialog';
import { SourceDetailsFields } from './SourceDetailsFields';
import { SourceTestSearchCard } from './SourceTestSearchCard';
import {
  validateSourceText,
  validateStore,
  type SourceText,
  type SourceTextErrors,
  type StoreErrors,
  type StoreForm,
} from './sourceForm';
import { StoreSettingsFields } from './StoreSettingsFields';
import { TopKField } from './TopKField';
import { isTaskRunning, useTaskProgress } from './useTaskProgress';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import { runErrorText, sayCoded, sayServerError } from './serverMessages';
import { InfoTip } from '@/design-system/InfoTip';

/** The API's cool-down when a 429 carries no Retry-After. */
const COOLDOWN_MS = 10 * 60_000;
/** While a sync started elsewhere runs, the source is read again this often. */
const SYNC_REFRESH_MS = 2000;

interface DetailsForm extends SourceText {
  agent_desktop: boolean;
  top_k: number;
}

interface PageForm {
  details: DetailsForm;
  store: StoreForm;
}

function toForm(source: AiSource): PageForm {
  const options = source.options ?? {};
  return {
    details: {
      name: source.name,
      description: source.description ?? '',
      agent_desktop: source.agent_desktop,
      top_k: source.top_k,
    },
    store: {
      url: options.url ?? '',
      exclude_out_of_stock: options.exclude_out_of_stock ?? true,
      append_utm: options.append_utm ?? false,
      product_type_filter: options.product_type_filter ?? true,
      variant_price_filter: options.variant_price_filter ?? true,
      base_url: options.base_url ?? '',
      store_view: options.store_view ?? '',
      access_token: '',
      sync_interval_minutes: options.sync_interval_minutes ?? 60,
      periodic_sync: source.periodic_sync,
    },
  };
}

/** The PUT body: common fields, top k for Smart Search, and the store settings of its kind. */
function toUpdate(source: AiSource, form: PageForm): AiSourceUpdate {
  const { details, store } = form;
  const body: AiSourceUpdate = {
    name: details.name.trim(),
    description: details.description.trim(),
    agent_desktop: details.agent_desktop,
    ...(source.structured ? { top_k: details.top_k } : {}),
  };
  if (source.kind === 'shopify') {
    return {
      ...body,
      periodic_sync: store.periodic_sync,
      url: store.url.trim(),
      exclude_out_of_stock: store.exclude_out_of_stock,
      append_utm: store.append_utm,
      product_type_filter: store.product_type_filter,
      variant_price_filter: store.variant_price_filter,
    };
  }
  if (source.kind === 'magento') {
    const token = store.access_token.trim();
    const view = store.store_view.trim();
    const previousView = (source.options?.store_view ?? '').trim();
    return {
      ...body,
      periodic_sync: store.periodic_sync,
      base_url: store.base_url.trim(),
      sync_interval_minutes: store.sync_interval_minutes,
      exclude_out_of_stock: store.exclude_out_of_stock,
      ...(view !== previousView ? { store_view: view } : {}),
      ...(token ? { access_token: token } : {}),
    };
  }
  return body;
}

function remaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/** `/agentic-ai/knowledge-base/:id`: a new id mounts a fresh page (no state carried over). */
export function SourceManageView() {
  const params = useParams();
  return <SourceManagePage key={params.id ?? ''} />;
}

/**
 * The source page, laid out like the reference: the header (breadcrumb, badges, Sync Now,
 * Actions), "Source Main Details" (name, description, Agent Desktop and, for Smart Search,
 * Results per search), "Source settings" for a store, Update, then the fixed Smart Search
 * column roles of a file. "Sync Now" replaces a file (or reads a store again) and waits 10
 * minutes after the last sync.
 */
function SourceManagePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const sourceId = routeId(params.id);
  const pushToast = useUiStore((s) => s.pushToast);

  const sectionId = useId();
  const cooldownId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const urlRef = useRef<HTMLInputElement | null>(null);
  const storeViewRef = useRef<HTMLInputElement | null>(null);
  const tokenRef = useRef<HTMLInputElement | null>(null);
  /** Reads started outside effects (after a sync), aborted when the page goes away. */
  const refreshes = useRef(new AbortController());

  const [source, setSource] = useState<AiSource | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [form, setForm] = useState<PageForm | null>(null);
  const [baseline, setBaseline] = useState<PageForm | null>(null);
  const [errors, setErrors] = useState<SourceTextErrors & StoreErrors>({});
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncFile, setSyncFile] = useState<File | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  /** A cool-down learnt from a 429 (`Retry-After`), on top of `next_sync_allowed_at`. */
  const [refusedUntil, setRefusedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const dirty = form !== null && baseline !== null && JSON.stringify(form) !== JSON.stringify(baseline);
  const blocker = useUnsavedChangesGuard(dirty && !saving && !leaving);

  useEffect(() => {
    if (leaving) void navigate('/agentic-ai/knowledge-base');
  }, [leaving, navigate]);

  useEffect(() => {
    const controller = refreshes.current;
    return () => controller.abort();
  }, []);

  /** Reads the source again after a sync (status, cool-down); the edited fields stay. */
  function refreshSource(): void {
    if (sourceId === null) return;
    getAiApi()
      .getSource(sourceId, refreshes.current.signal)
      .then(
        (loaded) => {
          setSource(loaded);
          setNow(Date.now());
        },
        () => undefined
      );
  }

  const { task, follow } = useTaskProgress((settled: AiTask) => {
    const ok = settled.status === 'completed';
    const message = ok ? t('agenticAi.knowledgeBase.synced') : t('agenticAi.knowledgeBase.syncFailed');
    setAnnouncement(message);
    pushToast({ type: ok ? 'success' : 'error', title: message, message: ok ? undefined : runErrorText(t, settled) });
    refreshSource();
  });
  const syncRunning = isTaskRunning(task);

  useEffect(() => {
    if (sourceId === null) return undefined;
    const controller = new AbortController();
    async function load(id: number): Promise<void> {
      setLoadFailed(false);
      setNotFound(false);
      try {
        const loaded = await getAiApi().getSource(id, controller.signal);
        if (controller.signal.aborted) return;
        setSource(loaded);
        setForm(toForm(loaded));
        setBaseline(toForm(loaded));
        // A sync that runs already (started elsewhere): follow its task.
        if (loaded.task && isTaskRunning(loaded.task)) follow(loaded.task);
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof AiApiError && err.status === 404) setNotFound(true);
        else setLoadFailed(true);
      }
    }
    void load(sourceId);
    return () => controller.abort();
  }, [sourceId, reloadKey, follow]);

  // A sync runs without a task we follow (started elsewhere): read the source again until it ends.
  const syncingElsewhere = source !== null && isSyncInProgress(source) && !syncRunning;
  useEffect(() => {
    if (!syncingElsewhere || sourceId === null) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getAiApi()
        .getSource(sourceId, controller.signal)
        .then(
          (loaded) => {
            if (controller.signal.aborted) return;
            setSource(loaded);
            setNow(Date.now());
            if (loaded.task && isTaskRunning(loaded.task)) follow(loaded.task);
          },
          // A failed read is retried: a new object schedules the next one.
          () => {
            if (!controller.signal.aborted) setSource((prev) => (prev ? { ...prev } : prev));
          }
        );
    }, SYNC_REFRESH_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [source, syncingElsewhere, sourceId, follow]);

  const serverUntil = source?.next_sync_allowed_at ? Date.parse(source.next_sync_allowed_at) : 0;
  const cooldownUntil = Math.max(Number.isNaN(serverUntil) ? 0 : serverUntil, refusedUntil);
  const coolingDown = cooldownUntil > now;

  useEffect(() => {
    if (!coolingDown) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [coolingDown]);

  const store = source && source.kind !== 'file' ? source.kind : null;

  function validate(next: PageForm): SourceTextErrors & StoreErrors {
    return {
      ...validateSourceText(t, next.details),
      ...(store && store !== 'help_center' ? validateStore(t, store, next.store) : {}),
    };
  }

  function updateDetails(patch: Partial<DetailsForm>): void {
    if (!form) return;
    const next = { ...form, details: { ...form.details, ...patch } };
    setForm(next);
    if (Object.values(errors).some(Boolean)) setErrors(validate(next));
  }

  function updateStore(patch: Partial<StoreForm>): void {
    if (!form) return;
    const next = { ...form, store: { ...form.store, ...patch } };
    setForm(next);
    if (Object.values(errors).some(Boolean)) setErrors(validate(next));
  }

  async function saveDetails(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (sourceId === null || !form || !source || !dirty) return;
    const found = validate(form);
    setErrors(found);
    if (found.name) return nameRef.current?.focus();
    if (found.description) return undefined;
    if (found.url) return urlRef.current?.focus();
    if (found.store_view) return storeViewRef.current?.focus();
    if (found.token) return tokenRef.current?.focus();
    setSaving(true);
    try {
      const updated = await getAiApi().updateSource(sourceId, toUpdate(source, form));
      setSource(updated);
      setForm(toForm(updated));
      setBaseline(toForm(updated));
      pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.updated') });
    } catch (err) {
      const message = sayServerError(t, err, 'agenticAi.common.saveFailed');
      if (store && err instanceof AiApiError && err.status === 422 && err.fieldIssues.length === 0) {
        setErrors(err.code === 'token_required' ? { token: message } : { url: message });
      } else {
        pushToast({ type: 'error', title: t('agenticAi.common.saveFailed'), message });
      }
    } finally {
      setSaving(false);
    }
  }

  function closeSync(): void {
    setSyncOpen(false);
    setSyncFile(null);
    setSyncError(null);
  }

  /** A file source sends its new file; a store source sends nothing (no dialog). */
  async function syncNow(file?: File): Promise<void> {
    if (sourceId === null) return;
    setUploading(true);
    setSyncError(null);
    try {
      const started = await getAiApi().syncSource(sourceId, file);
      closeSync();
      setAnnouncement('');
      if (file) pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.fileReplaced') });
      setSource((prev) => (prev ? { ...prev, sync_status: 'syncing', sync_error: null } : prev));
      follow(started);
    } catch (err) {
      if (err instanceof AiApiError && err.status === 429) {
        closeSync();
        const at = Date.now();
        setNow(at);
        setRefusedUntil(at + (err.retryAfterSeconds !== null ? err.retryAfterSeconds * 1000 : COOLDOWN_MS));
        return;
      }
      const message = sayServerError(t, err, 'agenticAi.knowledgeBase.form.errors.uploadFailed');
      if (file) setSyncError(message);
      else pushToast({ type: 'error', title: t('agenticAi.knowledgeBase.syncFailed'), message });
    } finally {
      setUploading(false);
    }
  }

  const breadcrumbs = [
    { label: t('agenticAi.knowledgeBase.title'), to: '/agentic-ai/knowledge-base' },
    { label: source?.name ?? '…' },
  ];

  if (sourceId === null || notFound || loadFailed || !source || !form) {
    const state = sourceId === null || notFound ? 'notFound' : loadFailed ? 'failed' : 'loading';
    return (
      <PageStateCard
        breadcrumbs={breadcrumbs}
        state={state}
        testIdPrefix="source"
        onRetry={() => setReloadKey((k) => k + 1)}
      />
    );
  }

  const columns = source.columns ?? [];
  const syncBusy = syncRunning || isSyncInProgress(source) || uploading;

  return (
    <div data-testid="source-manage-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={breadcrumbs}
        badge={<SourceBadges source={source} />}
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {coolingDown && (
              <p
                id={cooldownId}
                data-testid="source-cooldown"
                className="max-w-xs text-[12.5px] text-[var(--omni-text-secondary)]"
              >
                {t('agenticAi.knowledgeBase.manage.cooldown')}{' '}
                <span className="tabular-nums" dir="ltr">
                  ({remaining(cooldownUntil - now)})
                </span>
              </p>
            )}
            <OmniButton
              data-testid="source-sync-now"
              disabled={coolingDown || syncBusy}
              aria-describedby={coolingDown ? cooldownId : undefined}
              onClick={() => (store ? void syncNow() : setSyncOpen(true))}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{t('agenticAi.knowledgeBase.manage.syncNow')}</span>
            </OmniButton>
            <ActionsMenu
              label={t('agenticAi.knowledgeBase.manage.actions')}
              buttonLabel={t('agenticAi.knowledgeBase.manage.actions')}
              testId="source-actions"
              items={[
                {
                  id: 'delete',
                  label: t('agenticAi.knowledgeBase.deleteTitle'),
                  danger: true,
                  icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
                  onSelect: () => setDeleteOpen(true),
                },
              ]}
            />
          </div>
        }
      />

      {task && syncRunning && (
        <OmniCard>
          <TaskProgressBar task={task} label={source.name} testId="source-task-progress" />
        </OmniCard>
      )}

      {!syncRunning && source.sync_status === 'failed' && (
        <div
          role="alert"
          data-testid="source-sync-error"
          className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
        >
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {t('agenticAi.knowledgeBase.syncFailed')}
            {source.sync_error && (
              <>
                {' '}
                <span dir="auto">{sayCoded(t, { text: source.sync_error, code: source.sync_error_code, values: source.sync_error_values })}</span>
              </>
            )}
          </span>
        </div>
      )}

      <form noValidate onSubmit={(e) => void saveDetails(e)} className="space-y-4" data-testid="source-details-form">
        <OmniCard aria-labelledby={`${sectionId}-details`}>
          <h2 id={`${sectionId}-details`} className="mb-5 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.knowledgeBase.manage.detailsTitle')}
          </h2>
          <div className="space-y-5">
            <SourceDetailsFields
              values={form.details}
              errors={errors}
              onChange={(field, value) => updateDetails({ [field]: value })}
              nameRef={nameRef}
            />
            <SwitchField
              label={t('agenticAi.knowledgeBase.manage.agentDesktop')}
              checked={form.details.agent_desktop}
              testId="source-agent-desktop"
              onChange={(next) => updateDetails({ agent_desktop: next })}
            />
            {source.structured && (
              <TopKField value={form.details.top_k} onChange={(next) => updateDetails({ top_k: next })} />
            )}
          </div>
        </OmniCard>

        {store && store !== 'help_center' && (
          <OmniCard aria-labelledby={`${sectionId}-store`} data-testid="store-settings">
            <div className="mb-5 flex items-center gap-1">
              <h2 id={`${sectionId}-store`} className="text-base font-semibold text-[var(--omni-text-primary)]">
                {t('agenticAi.knowledgeBase.store.settingsTitle')}
              </h2>
              <InfoTip text={t('agenticAi.knowledgeBase.store.settingsInfo')} />
            </div>
            <StoreSettingsFields
              kind={store === 'shopify' ? 'shopify' : 'magento'}
              form={form.store}
              onChange={updateStore}
              errors={errors}
              tokenSaved={source.access_token_set}
              urlRef={urlRef}
              storeViewRef={storeViewRef}
              tokenRef={tokenRef}
            />
          </OmniCard>
        )}

        <OmniButton
          type="submit"
          disabled={!dirty || saving}
          aria-busy={saving || undefined}
          data-testid="source-update"
        >
          {saving ? t('agenticAi.common.saving') : t('agenticAi.knowledgeBase.manage.update')}
        </OmniButton>
      </form>

      {source.structured && (
        <OmniCard aria-labelledby={`${sectionId}-columns`} data-testid="source-columns">
          <h2 id={`${sectionId}-columns`} className="text-base font-semibold text-[var(--omni-text-primary)] break-all">
            {store
              ? t('agenticAi.knowledgeBase.smartSearch')
              : t('agenticAi.knowledgeBase.columns.title', { file: source.file_name ?? '' })}
          </h2>
          <p className="mt-1 mb-4 text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.knowledgeBase.columns.info')}</p>
          {/* A store's columns come from the store: no file to replace. */}
          {!store && (
            <p
              role="note"
              className="mb-4 flex items-start gap-2 rounded-[8px] border border-[#B9E6FE] bg-[var(--omni-badge-info-bg)] px-3 py-2.5 text-[13px] text-[var(--omni-text-primary)]"
            >
              <Info className="h-4 w-4 mt-0.5 shrink-0 text-[#026AA2]" aria-hidden="true" />
              <span>{t('agenticAi.knowledgeBase.columns.fixedOnManage')}</span>
            </p>
          )}
          <ColumnRolesTable columns={columns} setup={setupFromConfig(columns, source.column_config)} />
        </OmniCard>
      )}

      {source.structured && source.synced_at && <SourceTestSearchCard sourceId={source.id} />}

      <SyncAnnouncer message={announcement} />

      {syncOpen && (
        <ConfirmDialog
          title={t('agenticAi.knowledgeBase.manage.replaceTitle')}
          confirmLabel={t('agenticAi.knowledgeBase.form.replace')}
          danger={false}
          busy={uploading || !syncFile}
          cancelDisabled={uploading}
          testId="source-sync-dialog"
          onCancel={closeSync}
          onConfirm={() => void syncNow(syncFile ?? undefined)}
        >
          <p>{t('agenticAi.knowledgeBase.manage.replaceBody')}</p>
          {source.structured && <p>{t('agenticAi.knowledgeBase.manage.replaceSmartBody')}</p>}
          <FileDropZone
            label={t('agenticAi.knowledgeBase.form.file')}
            accept={source.structured ? TABLE_EXTENSIONS : DOCUMENT_EXTENSIONS}
            file={syncFile}
            onSelect={(next) => {
              setSyncFile(next);
              setSyncError(null);
            }}
            onReject={setSyncError}
            error={syncError}
            disabled={uploading}
            testId="sync-file"
          />
        </ConfirmDialog>
      )}

      {deleteOpen && (
        <SourceDeleteDialog
          source={source}
          onCancel={() => setDeleteOpen(false)}
          onDeleted={() => {
            pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.deleted') });
            setDeleteOpen(false);
            // Navigates in an effect, after the unsaved-changes guard has stood down.
            setLeaving(true);
          }}
        />
      )}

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
