import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AlertCircle, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiMcpServer, type AiMcpServerInput } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog, FIELD_CLASS, FieldError, LABEL_CLASS, SwitchField } from './AgenticAiParts';
import { ADD_BUTTON_CLASS } from './AgentCapabilities';
import { LIMITS, routeId } from './format';
import { McpDeleteDialog } from './McpDeleteDialog';
import { PageStateCard } from './PageStateCard';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import { sayServerError } from './serverMessages';
import { InfoTip } from '@/design-system/InfoTip';

interface HeaderRow {
  /** A stable key for the row (rows are added and removed). */
  key: number;
  name: string;
  value: string;
  /** The server has a value for this name: blank keeps it. */
  saved: boolean;
  /** The saved name: a renamed saved header needs its value again. */
  original: string | null;
}

interface ServerForm {
  name: string;
  url: string;
  description: string;
  headers: HeaderRow[];
  auto_sync: boolean;
}

type ErrorField = 'name' | 'url' | 'description' | 'headers';
type FormErrors = Partial<Record<ErrorField, string>>;

/** The API's refusals of a URL, shown on the URL field. */
const URL_CODES = new Set(['url_required', 'url_invalid', 'url_with_key', 'address_not_https', 'address_not_public', 'address_unresolved']);

/** `/agentic-ai/mcps/new` and `/agentic-ai/mcps/:id/edit`: an external (HTTP) MCP server. */
export function McpServerFormView() {
  const { id } = useParams();
  return <McpServerForm key={id ?? 'new'} />;
}

function McpServerForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const pushToast = useUiStore((s) => s.pushToast);
  const isNew = params.id === undefined;
  const serverId = isNew ? null : routeId(params.id);
  const nameId = useId();
  const urlId = useId();
  const descriptionId = useId();
  const headersErrorId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const urlRef = useRef<HTMLInputElement | null>(null);
  const nextKey = useRef(1);

  const empty: ServerForm = { name: '', url: '', description: '', headers: [], auto_sync: true };
  const [saved, setSaved] = useState<AiMcpServer | null>(null);
  const [form, setForm] = useState<ServerForm>(empty);
  const [baseline, setBaseline] = useState(JSON.stringify(empty));
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'notFound' | 'failed'>(
    isNew ? 'ready' : serverId === null ? 'notFound' : 'loading'
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  function retry(): void {
    setLoadState('loading');
    setReloadKey((k) => k + 1);
  }

  const dirty = loadState === 'ready' && JSON.stringify(form) !== baseline;
  const blocker = useUnsavedChangesGuard(dirty && !saving && leaving === null);

  useEffect(() => {
    if (leaving !== null) void navigate(leaving);
  }, [leaving, navigate]);

  useEffect(() => {
    if (serverId === null) return undefined;
    const controller = new AbortController();
    getAiApi()
      .getMcp(serverId, controller.signal)
      .then(
        (found) => {
          const loaded: ServerForm = {
            name: found.name ?? '',
            url: found.url ?? '',
            description: found.description ?? '',
            headers: found.headers.map((h) => ({ key: nextKey.current++, name: h.name, value: '', saved: h.saved, original: h.name })),
            auto_sync: found.auto_sync,
          };
          setSaved(found);
          setForm(loaded);
          setBaseline(JSON.stringify(loaded));
          setLoadState('ready');
        },
        (err: unknown) => {
          if (controller.signal.aborted) return;
          setLoadState(err instanceof AiApiError && err.status === 404 ? 'notFound' : 'failed');
        }
      );
    return () => controller.abort();
  }, [serverId, reloadKey]);

  function validate(next: ServerForm): FormErrors {
    const found: FormErrors = {};
    if (!next.name.trim()) found.name = t('agenticAi.mcps.form.errors.nameRequired');
    else if (next.name.trim().length > LIMITS.name) found.name = t('agenticAi.mcps.form.errors.nameTooLong');
    const url = next.url.trim();
    if (!url) found.url = t('agenticAi.mcps.form.errors.urlRequired');
    else if (!/^https?:\/\/[^\s/?#]+/i.test(url)) found.url = t('agenticAi.mcps.form.errors.invalidUrl');
    if (next.description.trim().length > LIMITS.description) {
      found.description = t('agenticAi.mcps.form.errors.descriptionTooLong');
    }
    const names = next.headers.map((h) => h.name.trim().toLowerCase());
    if (names.some((n) => !n)) found.headers = t('agenticAi.mcps.form.errors.nameRequired');
    else if (new Set(names).size !== names.length) found.headers = t('agenticAi.mcps.form.errors.unique');
    else if (next.headers.some((h) => !keepsSavedValue(h, next) && !h.value.trim())) {
      found.headers = t('agenticAi.mcps.form.errors.valueRequired');
    }
    return found;
  }

  /**
   * A blank value keeps the saved one only for the same header name and the same URL: a value
   * only goes to the address it was entered for (the API refuses otherwise).
   */
  function keepsSavedValue(header: HeaderRow, next: ServerForm): boolean {
    const sameUrl = saved === null || next.url.trim() === (saved.url ?? '');
    return header.saved && header.name.trim() === header.original && sameUrl;
  }

  function update(patch: Partial<ServerForm>): void {
    const next = { ...form, ...patch };
    setForm(next);
    if (Object.values(errors).some(Boolean)) setErrors(validate(next));
  }

  function updateHeader(key: number, patch: Partial<HeaderRow>): void {
    update({ headers: form.headers.map((h) => (h.key === key ? { ...h, ...patch } : h)) });
  }

  function showServerError(err: unknown): void {
    if (!(err instanceof AiApiError)) {
      setFormError(t('agenticAi.common.saveFailed'));
      return;
    }
    const message = sayServerError(t, err, 'agenticAi.common.saveFailed');
    if (err.status === 409 && err.code === 'duplicate_name') {
      setErrors({ name: message });
      nameRef.current?.focus();
      return;
    }
    if (err.code && URL_CODES.has(err.code)) {
      setErrors({ url: message });
      urlRef.current?.focus();
      return;
    }
    if (err.status === 422 && err.fieldIssues.length === 0 && form.headers.length > 0) {
      setErrors({ headers: message });
      return;
    }
    setFormError(message);
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (saving) return;
    const found = validate(form);
    setErrors(found);
    setFormError(null);
    if (found.name) return nameRef.current?.focus();
    if (found.url) return urlRef.current?.focus();
    if (found.description || found.headers) return undefined;
    const body: AiMcpServerInput = {
      name: form.name.trim(),
      description: form.description.trim(),
      ...(isNew ? { transport: 'streamable_http' as const } : {}),
      url: form.url.trim(),
      headers: form.headers.map((h) => ({
        name: h.name.trim(),
        value: keepsSavedValue(h, form) && !h.value.trim() ? null : h.value.trim(),
      })),
      auto_sync: form.auto_sync,
    };
    setSaving(true);
    try {
      const api = getAiApi();
      if (serverId === null) {
        const created = await api.createMcp(body);
        pushToast({ type: 'success', title: t('agenticAi.mcps.created') });
        // Next step on a new server: Sync Tools on its page.
        setLeaving(`/agentic-ai/mcps/${created.id}`);
        return;
      }
      const updated = await api.updateMcp(serverId, body);
      const next: ServerForm = {
        ...form,
        name: updated.name ?? form.name.trim(),
        description: updated.description ?? form.description.trim(),
        url: updated.url ?? form.url.trim(),
        // Every header is saved now: blank keeps it.
        headers: (updated.headers ?? []).map((h) => ({ key: nextKey.current++, name: h.name, value: '', saved: true, original: h.name })),
        auto_sync: updated.auto_sync,
      };
      setSaved(updated);
      setForm(next);
      setBaseline(JSON.stringify(next));
      pushToast({ type: 'success', title: t('agenticAi.mcps.updated') });
    } catch (err) {
      showServerError(err);
    } finally {
      setSaving(false);
    }
  }

  const title = isNew ? t('agenticAi.mcps.form.newTitle') : (saved?.name ?? '…');
  const breadcrumbs = [{ label: t('agenticAi.mcps.title'), to: '/agentic-ai/mcps' }, { label: title }];

  if (loadState !== 'ready') {
    return (
      <PageStateCard breadcrumbs={breadcrumbs} state={loadState} testIdPrefix="mcp" onRetry={retry} />
    );
  }

  return (
    <div data-testid="mcp-form-view" className="space-y-4">
      <OmniBreadcrumbCard items={breadcrumbs} />
      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4" data-testid="mcp-form">
        {formError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        <OmniCard aria-labelledby={`${nameId}-details`}>
          <h2 id={`${nameId}-details`} className="mb-5 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.mcps.form.details')}
          </h2>
          <div className="space-y-5">
            <div>
              <label htmlFor={nameId} className={LABEL_CLASS}>
                <span>{t('agenticAi.mcps.form.name')}</span>{' '}
                <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
              </label>
              <input
                ref={nameRef}
                id={nameId}
                type="text"
                value={form.name}
                aria-required="true"
                aria-invalid={Boolean(errors.name)}
                aria-describedby={errors.name ? `${nameId}-error` : undefined}
                data-testid="mcp-name"
                dir="auto"
                onChange={(e) => update({ name: e.target.value })}
                className={`${FIELD_CLASS} h-11 ${errors.name ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
              />
              <FieldError id={`${nameId}-error`} message={errors.name} testId="mcp-name-error" />
            </div>
            <div>
              <label htmlFor={urlId} className={LABEL_CLASS}>
                <span>{t('agenticAi.mcps.form.url')}</span>{' '}
                <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
              </label>
              <input
                ref={urlRef}
                id={urlId}
                type="url"
                inputMode="url"
                value={form.url}
                aria-required="true"
                aria-invalid={Boolean(errors.url)}
                aria-describedby={errors.url ? `${urlId}-error` : undefined}
                data-testid="mcp-url"
                dir="ltr"
                onChange={(e) => update({ url: e.target.value })}
                className={`${FIELD_CLASS} h-11 ${errors.url ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
              />
              <FieldError id={`${urlId}-error`} message={errors.url} testId="mcp-url-error" />
            </div>
            <div>
              <label htmlFor={descriptionId} className={LABEL_CLASS}>
                {t('agenticAi.mcps.form.description')}
              </label>
              <textarea
                id={descriptionId}
                rows={3}
                value={form.description}
                aria-invalid={Boolean(errors.description)}
                aria-describedby={errors.description ? `${descriptionId}-error` : undefined}
                placeholder={t('agenticAi.mcps.form.descriptionPlaceholder')}
                data-testid="mcp-description"
                dir="auto"
                onChange={(e) => update({ description: e.target.value })}
                className={`${FIELD_CLASS} py-2.5 ${errors.description ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
              />
              <FieldError id={`${descriptionId}-error`} message={errors.description} />
            </div>
            <SwitchField
              label={t('agenticAi.mcps.form.autoSync')}
              checked={form.auto_sync}
              testId="mcp-auto-sync"
              onChange={(next) => update({ auto_sync: next })}
            />
          </div>
        </OmniCard>

        <OmniCard aria-labelledby={`${nameId}-headers`} aria-describedby={errors.headers ? headersErrorId : undefined}>
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-1">
              <h2 id={`${nameId}-headers`} className="text-base font-semibold text-[var(--omni-text-primary)]">
                {t('agenticAi.mcps.form.headers')}
              </h2>
              <InfoTip text={t('agenticAi.mcps.form.headersInfo')} />
            </div>
            <button
              type="button"
              className={ADD_BUTTON_CLASS}
              onClick={() =>
                update({ headers: [...form.headers, { key: nextKey.current++, name: '', value: '', saved: false, original: null }] })
              }
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('common.add')}</span>
            </button>
          </div>

          {form.headers.length > 0 && (
            <div className="space-y-2">
              <div className="hidden grid-cols-[1fr_1fr_2.75rem] gap-2 text-[12px] font-medium text-[var(--omni-text-secondary)] sm:grid" aria-hidden="true">
                <span>{t('agenticAi.mcps.form.headerName')}</span>
                <span>{t('agenticAi.mcps.form.headerValue')}</span>
              </div>
              {form.headers.map((header) => (
                <div
                  key={header.key}
                  data-testid={`mcp-header-row-${header.key}`}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_2.75rem]"
                >
                  <input
                    type="text"
                    value={header.name}
                    aria-label={t('agenticAi.mcps.form.headerName')}
                    dir="ltr"
                    onChange={(e) => updateHeader(header.key, { name: e.target.value })}
                    className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)] font-mono`}
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={header.value}
                    aria-label={t('agenticAi.mcps.form.headerValue')}
                    placeholder={keepsSavedValue(header, form) ? t('agenticAi.mcps.form.saved') : undefined}
                    dir="ltr"
                    onChange={(e) => updateHeader(header.key, { value: e.target.value })}
                    className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
                  />
                  <button
                    type="button"
                    aria-label={t('agenticAi.mcps.form.deleteHeader')}
                    onClick={() => update({ headers: form.headers.filter((h) => h.key !== header.key) })}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-[#F3F4F6] hover:text-[var(--omni-danger-dark)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <FieldError id={headersErrorId} message={errors.headers} testId="mcp-headers-error" />
        </OmniCard>

        <div className="flex flex-wrap items-center gap-2.5">
          <OmniButton type="submit" disabled={saving} aria-busy={saving || undefined} data-testid="mcp-save">
            {saving ? t('agenticAi.common.saving') : t('agenticAi.mcps.form.save')}
          </OmniButton>
          <OmniButton variant="secondary" onClick={() => void navigate(isNew ? '/agentic-ai/mcps' : `/agentic-ai/mcps/${serverId}`)}>
            {t('common.cancel')}
          </OmniButton>
          {!isNew && saved && (
            <OmniButton variant="danger" className="ms-auto" data-testid="mcp-delete" onClick={() => setDeleteOpen(true)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>{t('agenticAi.mcps.delete')}</span>
            </OmniButton>
          )}
        </div>
      </form>

      {deleteOpen && serverId !== null && (
        <McpDeleteDialog
          server={{ id: serverId, name: saved?.name ?? '' }}
          onCancel={() => setDeleteOpen(false)}
          onDeleted={() => {
            pushToast({ type: 'success', title: t('agenticAi.mcps.deleted') });
            setDeleteOpen(false);
            setLeaving('/agentic-ai/mcps');
          }}
        />
      )}

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          testId="mcp-discard-dialog"
          onCancel={() => blocker.reset()}
          onConfirm={() => blocker.proceed()}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
