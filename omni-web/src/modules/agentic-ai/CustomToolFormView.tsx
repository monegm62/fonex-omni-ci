import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AlertCircle, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiCustomTool, type AiCustomToolInput, type AiToolLanguage, type AiToolParameter } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog, FIELD_CLASS, FieldError, InfoTip, LABEL_CLASS } from './AgenticAiParts';
import { ADD_BUTTON_CLASS } from './AgentCapabilities';
import { loadCodeEditor, type CodeEditorComponent } from './codeEditorLoader';
import { CustomToolDeleteDialog } from './CustomToolDeleteDialog';
import { CustomToolTestPanel } from './CustomToolTestPanel';
import { LIMITS, routeId, serverMessage } from './format';
import { PageStateCard } from './PageStateCard';
import { DUPLICATE_NAME } from './serverMessages';
import { sayServerError } from './sourceForm';
import { useToolParse } from './useToolParse';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_PREFIX = 'OMNI';
/** The context values omni-ai injects (`CONTEXT_KEYS`), before a tool is saved. */
const CONTEXT_KEYS = ['JWT', 'MESSAGE'];

interface SecretRow {
  key: number;
  name: string;
  value: string;
  /** The saved name: blank keeps the saved value only under the same name. */
  original: string | null;
}

interface ToolForm {
  name: string;
  description: string;
  language: string;
  source: string;
  entry: string;
  descriptions: Record<string, string>;
  secrets: SecretRow[];
}

type ErrorField = 'name' | 'description' | 'language' | 'code' | 'entry' | 'secrets';
type FormErrors = Partial<Record<ErrorField, string>>;

/** `/agentic-ai/custom-tools/new` and `/agentic-ai/custom-tools/:id`: a new id mounts a fresh page. */
export function CustomToolFormView() {
  const { id } = useParams();
  return <CustomToolForm key={id ?? 'new'} />;
}

function CustomToolForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const pushToast = useUiStore((s) => s.pushToast);
  const isNew = params.id === undefined;
  const toolId = isNew ? null : routeId(params.id);
  const ids = { name: useId(), description: useId(), language: useId(), code: useId(), entry: useId(), section: useId() };
  const nameRef = useRef<HTMLInputElement | null>(null);
  const languageRef = useRef<HTMLSelectElement | null>(null);
  const entryRef = useRef<HTMLSelectElement | null>(null);
  const nextKey = useRef(1);

  const empty: ToolForm = { name: '', description: '', language: '', source: '', entry: '', descriptions: {}, secrets: [] };
  const [saved, setSaved] = useState<AiCustomTool | null>(null);
  const [form, setForm] = useState<ToolForm>(empty);
  const [baseline, setBaseline] = useState(JSON.stringify(empty));
  const [languages, setLanguages] = useState<AiToolLanguage[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'notFound' | 'failed'>(
    isNew ? 'ready' : toolId === null ? 'notFound' : 'loading'
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [Editor, setEditor] = useState<CodeEditorComponent | null>(null);
  const [editorFailed, setEditorFailed] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);

  const dirty = loadState === 'ready' && JSON.stringify(form) !== baseline;
  const blocker = useUnsavedChangesGuard(dirty && !saving && leaving === null);
  const parsed = useToolParse(form.language, form.source, form.entry);

  useEffect(() => {
    if (leaving !== null) void navigate(leaving);
  }, [leaving, navigate]);

  useEffect(() => {
    const controller = new AbortController();
    getAiApi()
      .getToolLanguages(controller.signal)
      .then((res) => setLanguages(res.items), () => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (toolId === null) return undefined;
    const controller = new AbortController();
    getAiApi()
      .getCustomTool(toolId, controller.signal)
      .then(
        (found) => {
          const loaded: ToolForm = {
            name: found.name,
            description: found.description ?? '',
            language: found.language,
            source: found.source_code ?? '',
            entry: found.entry_function,
            descriptions: Object.fromEntries(found.parameters.map((p) => [p.name, p.description ?? ''])),
            secrets: found.secrets.map((s) => ({ key: nextKey.current++, name: s.name, value: '', original: s.name })),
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
  }, [toolId, reloadKey]);

  // The editor is its own chunk: loaded once a language is chosen, never before.
  const wantsEditor = form.language !== '';
  useEffect(() => {
    if (!wantsEditor || Editor || editorFailed) return undefined;
    let cancelled = false;
    loadCodeEditor().then(
      (component) => {
        if (!cancelled) setEditor(() => component);
      },
      () => {
        if (!cancelled) setEditorFailed(true);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [wantsEditor, Editor, editorFailed]);

  const say = (text: string | null | undefined): string | null => {
    if (!text) return null;
    const known = serverMessage(text);
    return known ? t(known.key, known.values) : text;
  };

  /** Parameters: the latest read of the code, else the saved ones. */
  const parameters: AiToolParameter[] = parsed?.parameters ?? saved?.parameters ?? [];
  const functions = parsed?.functions ?? (saved ? [saved.entry_function] : []);
  const language = languages.find((l) => l.key === form.language) ?? null;
  const prefix = saved?.env_prefix ?? DEFAULT_PREFIX;
  const contextEnv = saved?.context_env ?? CONTEXT_KEYS.map((key) => ({ name: `${prefix}_${key}`, key, note: 'Auto injected' }));

  function keepsSavedValue(row: SecretRow): boolean {
    return row.original !== null && row.name.trim() === row.original;
  }

  function validate(next: ToolForm): FormErrors {
    const found: FormErrors = {};
    const name = next.name.trim();
    if (!name) found.name = t('agenticAi.customTools.form.errors.nameRequired');
    else if (!TOOL_NAME.test(name)) found.name = t('agenticAi.customTools.form.nameRule');
    if (next.description.trim().length > LIMITS.description) {
      found.description = t('agenticAi.customTools.form.errors.descriptionTooLong');
    }
    if (!next.language) found.language = t('agenticAi.customTools.form.errors.languageRequired');
    if (!next.source.trim()) found.code = t('agenticAi.customTools.form.errors.sourceRequired');
    if (!next.entry.trim()) found.entry = t('agenticAi.customTools.form.errors.entryRequired');
    const names = next.secrets.map((s) => s.name.trim());
    if (names.some((n) => !n)) found.secrets = t('agenticAi.customTools.form.errors.nameRequired');
    else if (new Set(names).size !== names.length) found.secrets = t('agenticAi.customTools.form.errors.secretsUnique');
    else if (next.secrets.some((s) => !keepsSavedValue(s) && !s.value.trim())) {
      found.secrets = t('agenticAi.customTools.form.errors.valueRequired');
    }
    return found;
  }

  function update(patch: Partial<ToolForm>): void {
    const next = { ...form, ...patch };
    setForm(next);
    if (Object.values(errors).some(Boolean)) setErrors(validate(next));
  }

  function updateSecret(key: number, patch: Partial<SecretRow>): void {
    update({ secrets: form.secrets.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  }

  function showServerError(err: unknown): void {
    const message = sayServerError(t, err, 'agenticAi.common.saveFailed');
    if (err instanceof AiApiError && err.status === 409 && err.message === DUPLICATE_NAME) {
      setErrors({ name: message });
      nameRef.current?.focus();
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
    if (found.language) return languageRef.current?.focus();
    if (found.entry && !found.code) return entryRef.current?.focus();
    if (Object.values(found).some(Boolean)) return undefined;
    const body: AiCustomToolInput = {
      name: form.name.trim(),
      description: form.description.trim(),
      language: form.language,
      source_code: form.source,
      entry_function: form.entry.trim(),
      parameters: parameters.map((p) => ({ name: p.name, description: (form.descriptions[p.name] ?? '').trim() })),
      secrets: form.secrets.map((s) => ({
        name: s.name.trim(),
        value: keepsSavedValue(s) && !s.value.trim() ? null : s.value,
      })),
      env_prefix: prefix,
      // No network allow-list until the egress proxy ships (owner decision, issue #15):
      // nothing is sent, so a saved list is kept as it is.
    };
    setSaving(true);
    try {
      const api = getAiApi();
      if (toolId === null) {
        const created = await api.createCustomTool(body);
        pushToast({ type: 'success', title: t('agenticAi.customTools.created') });
        setLeaving(`/agentic-ai/custom-tools/${created.id}`);
        return;
      }
      const updated = await api.updateCustomTool(toolId, body);
      const next: ToolForm = {
        ...form,
        name: updated.name,
        description: updated.description ?? '',
        secrets: (updated.secrets ?? []).map((s) => ({ key: nextKey.current++, name: s.name, value: '', original: s.name })),
      };
      setSaved((prev) => ({ ...updated, source_code: form.source, used_by: prev?.used_by }));
      setForm(next);
      setBaseline(JSON.stringify(next));
      pushToast({ type: 'success', title: t('agenticAi.customTools.updated') });
    } catch (err) {
      showServerError(err);
    } finally {
      setSaving(false);
    }
  }

  const breadcrumbs = [
    { label: t('agenticAi.customTools.title'), to: '/agentic-ai/custom-tools' },
    { label: isNew ? t('agenticAi.customTools.create') : (saved?.name ?? '…') },
  ];

  if (loadState !== 'ready') {
    return (
      <PageStateCard
        breadcrumbs={breadcrumbs}
        state={loadState}
        testIdPrefix="custom-tool"
        onRetry={() => {
          setLoadState('loading');
          setReloadKey((k) => k + 1);
        }}
      />
    );
  }

  const fieldBorder = (field: ErrorField) => (errors[field] ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]');
  const paramMessage = say(parsed?.messages.parameters ?? null);
  const functionsMessage = say(parsed?.messages.functions ?? null);

  return (
    <div data-testid="custom-tool-form-view" className="space-y-4">
      <OmniBreadcrumbCard items={breadcrumbs} badge={<InfoTip text={t('agenticAi.customTools.info')} />} />

      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4" data-testid="custom-tool-form">
        {formError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        <OmniCard aria-labelledby={`${ids.section}-details`}>
          <h2 id={`${ids.section}-details`} className="mb-5 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.customTools.form.details')}
          </h2>
          <div className="space-y-5">
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <label htmlFor={ids.name} className={`${LABEL_CLASS} mb-0`}>
                  <span>{t('agenticAi.customTools.form.name')}</span>{' '}
                  <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
                </label>
                <InfoTip text={t('agenticAi.customTools.form.nameRule')} />
              </div>
              <input
                ref={nameRef}
                id={ids.name}
                type="text"
                value={form.name}
                aria-required="true"
                aria-invalid={Boolean(errors.name)}
                aria-describedby={errors.name ? `${ids.name}-error` : undefined}
                data-testid="custom-tool-name"
                placeholder={t('agenticAi.customTools.form.namePlaceholder')}
                dir="ltr"
                onChange={(e) => update({ name: e.target.value })}
                className={`${FIELD_CLASS} h-11 ${fieldBorder('name')}`}
              />
              <FieldError id={`${ids.name}-error`} message={errors.name} testId="custom-tool-name-error" />
            </div>
            <div>
              <label htmlFor={ids.description} className={LABEL_CLASS}>
                {t('agenticAi.customTools.form.description')}
              </label>
              <textarea
                id={ids.description}
                rows={3}
                value={form.description}
                aria-invalid={Boolean(errors.description)}
                aria-describedby={errors.description ? `${ids.description}-error` : undefined}
                placeholder={t('agenticAi.customTools.form.descriptionPlaceholder')}
                dir="auto"
                onChange={(e) => update({ description: e.target.value })}
                className={`${FIELD_CLASS} py-2.5 ${fieldBorder('description')}`}
              />
              <FieldError id={`${ids.description}-error`} message={errors.description} />
            </div>
          </div>
        </OmniCard>

        <OmniCard aria-labelledby={`${ids.section}-secrets`} data-testid="custom-tool-secrets">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 id={`${ids.section}-secrets`} className="text-base font-semibold text-[var(--omni-text-primary)]">
                {t('agenticAi.customTools.form.secrets')}
              </h2>
              <InfoTip text={t('agenticAi.customTools.form.secretsInfo')} />
            </div>
            <button
              type="button"
              className={ADD_BUTTON_CLASS}
              onClick={() => update({ secrets: [...form.secrets, { key: nextKey.current++, name: '', value: '', original: null }] })}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('common.add')}</span>
            </button>
          </div>
          <div className="mb-4 rounded-[8px] border border-[#ABEFC6] bg-[#ECFDF3] px-4 py-3">
            <p className="text-[13px] text-[var(--omni-text-primary)]">
              {t('agenticAi.customTools.form.envNote')}
              <code className="rounded bg-[#F2F4F7] px-1 font-mono text-[12.5px] text-[var(--omni-text-primary)]" dir="ltr">
                {`${prefix}_`}
              </code>
            </p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {contextEnv.map((env) => (
                <li key={env.name} data-testid={`custom-tool-env-${env.name}`} className="inline-flex items-center gap-1.5 rounded-md border border-[var(--omni-border)] px-2 py-1">
                  <span className="font-mono text-[12.5px]" dir="ltr">
                    {env.name}
                  </span>
                  <OmniBadge tone="neutral">{say(env.note)}</OmniBadge>
                </li>
              ))}
            </ul>
          </div>
          {form.secrets.length > 0 && (
            <div className="space-y-2">
              {form.secrets.map((secret) => (
                <div key={secret.key} data-testid={`custom-tool-secret-${secret.key}`} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_2.75rem]">
                  <input
                    type="text"
                    value={secret.name}
                    aria-label={t('agenticAi.customTools.form.secretName')}
                    dir="ltr"
                    onChange={(e) => updateSecret(secret.key, { name: e.target.value })}
                    className={`${FIELD_CLASS} h-11 font-mono border-[var(--omni-border-input)]`}
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={secret.value}
                    aria-label={t('agenticAi.customTools.form.secretValue')}
                    placeholder={keepsSavedValue(secret) ? t('agenticAi.customTools.form.saved') : undefined}
                    dir="ltr"
                    onChange={(e) => updateSecret(secret.key, { value: e.target.value })}
                    className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
                  />
                  <button
                    type="button"
                    aria-label={t('agenticAi.customTools.form.deleteSecret')}
                    onClick={() => update({ secrets: form.secrets.filter((s) => s.key !== secret.key) })}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-[#F3F4F6] hover:text-[var(--omni-danger-dark)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <FieldError id={`${ids.section}-secrets-error`} message={errors.secrets} testId="custom-tool-secrets-error" />
        </OmniCard>

        <OmniCard aria-labelledby={`${ids.section}-code`}>
          <div className="mb-3 flex items-center gap-2">
            <h2 id={`${ids.section}-code`} className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('agenticAi.customTools.form.code')}
            </h2>
            <InfoTip text={t('agenticAi.customTools.form.codeInfo')} />
          </div>
          <div className="mb-5 max-w-xs">
            <label htmlFor={ids.language} className={LABEL_CLASS}>
              {t('agenticAi.customTools.form.language')}
            </label>
            <select
              ref={languageRef}
              id={ids.language}
              value={form.language}
              aria-invalid={Boolean(errors.language)}
              aria-describedby={errors.language ? `${ids.language}-error` : undefined}
              onChange={(e) => update({ language: e.target.value })}
              className={`${FIELD_CLASS} h-11 cursor-pointer ${fieldBorder('language')}`}
            >
              <option value="">{t('agenticAi.customTools.form.selectLanguage')}</option>
              {languages.map((l) => (
                <option key={l.key} value={l.key} disabled={!l.available} title={say(l.notice) ?? undefined}>
                  {l.name}
                </option>
              ))}
            </select>
            <FieldError id={`${ids.language}-error`} message={errors.language} testId="custom-tool-language-error" />
          </div>
          {!form.language ? (
            <p className="rounded-[8px] border border-dashed border-[var(--omni-border-input)] bg-[#F9FAFB] px-4 py-8 text-center text-sm text-[var(--omni-text-secondary)]">
              {t('agenticAi.customTools.form.languageHint')}
            </p>
          ) : editorFailed ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
                {t('agenticAi.customTools.form.editorFailed')}
              </p>
              <p className="text-[12.5px] text-[var(--omni-text-secondary)]">{t('agenticAi.customTools.form.editorFallback')}</p>
              <textarea
                id={ids.code}
                rows={14}
                value={form.source}
                spellCheck={false}
                aria-label={t('agenticAi.customTools.form.code')}
                aria-invalid={Boolean(errors.code)}
                aria-describedby={errors.code ? `${ids.code}-error` : undefined}
                data-testid="custom-tool-code-fallback"
                dir="ltr"
                onChange={(e) => update({ source: e.target.value })}
                className={`${FIELD_CLASS} py-3 font-mono text-[13px] ${fieldBorder('code')}`}
              />
            </div>
          ) : Editor ? (
            <Editor
              value={form.source}
              language={form.language}
              label={t('agenticAi.customTools.form.code')}
              describedBy={errors.code ? `${ids.code}-error` : undefined}
              onChange={(source) => update({ source })}
            />
          ) : (
            <p role="status" className="py-8 text-center text-sm text-[var(--omni-text-secondary)]">
              {t('common.loading')}
            </p>
          )}
          <FieldError id={`${ids.code}-error`} message={errors.code} testId="custom-tool-code-error" />

          <div className="mt-5 max-w-sm">
            <div className="mb-1.5 flex items-center gap-1.5">
              <label htmlFor={ids.entry} className={`${LABEL_CLASS} mb-0`}>
                {t('agenticAi.customTools.form.entry')}
              </label>
              <InfoTip text={t('agenticAi.customTools.form.entryInfo')} />
            </div>
            <select
              ref={entryRef}
              id={ids.entry}
              value={form.entry}
              aria-required="true"
              aria-invalid={Boolean(errors.entry)}
              aria-describedby={errors.entry ? `${ids.entry}-error` : undefined}
              onChange={(e) => update({ entry: e.target.value })}
              className={`${FIELD_CLASS} h-11 cursor-pointer font-mono ${fieldBorder('entry')}`}
            >
              <option value="">{t('agenticAi.customTools.form.selectFunction')}</option>
              {functions
                .filter((name) => name)
                .map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
            </select>
            <FieldError id={`${ids.entry}-error`} message={errors.entry} testId="custom-tool-entry-error" />
            {functionsMessage && <p className="mt-1.5 text-[12.5px] text-[#B54708]">{functionsMessage}</p>}
          </div>
        </OmniCard>

        <OmniCard aria-labelledby={`${ids.section}-params`}>
          <div className="mb-3 flex items-center gap-2">
            <h2 id={`${ids.section}-params`} className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('agenticAi.customTools.form.parameters')}
            </h2>
            <InfoTip text={t('agenticAi.customTools.form.parametersInfo')} />
          </div>
          {paramMessage && (
            <p role="status" className="mb-3 text-[13px] text-[var(--omni-text-secondary)]">
              {paramMessage}
            </p>
          )}
          {parameters.length > 0 && (
            <ul className="space-y-3">
              {parameters.map((param) => (
                <li key={param.name} data-testid={`custom-tool-param-${param.name}`} className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_1fr]">
                  <div className="flex flex-wrap items-center gap-1.5 pt-2">
                    <span className="font-mono text-[13px] text-[var(--omni-text-primary)]" dir="ltr">
                      {param.name}
                    </span>
                    <OmniBadge tone="neutral">{param.type}</OmniBadge>
                  </div>
                  <div>
                    <input
                      type="text"
                      value={form.descriptions[param.name] ?? ''}
                      disabled={Boolean(param.error)}
                      aria-label={param.name}
                      placeholder={
                        param.error ? t('agenticAi.customTools.form.paramFix') : t('agenticAi.customTools.form.paramPlaceholder')
                      }
                      dir="auto"
                      onChange={(e) => update({ descriptions: { ...form.descriptions, [param.name]: e.target.value } })}
                      className={`${FIELD_CLASS} h-10 border-[var(--omni-border-input)] disabled:bg-[#F9FAFB]`}
                    />
                    {param.error && <p className="mt-1 text-[12.5px] text-[var(--omni-danger-dark)]">{say(param.error)}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </OmniCard>

        <OmniCard aria-labelledby={`${ids.section}-packages`}>
          <h2 id={`${ids.section}-packages`} className="mb-3 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.customTools.form.packages')}
          </h2>
          {language && language.packages.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5">
              {language.packages.map((name) => (
                <li key={name} className="rounded-md bg-[#F2F4F7] px-2 py-0.5 font-mono text-[12.5px]" dir="ltr">
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-[var(--omni-text-secondary)]">{t('agenticAi.customTools.form.noPackages')}</p>
          )}
        </OmniCard>

        <div className="flex flex-wrap items-center gap-2.5">
          <OmniButton type="submit" disabled={saving} aria-busy={saving || undefined} data-testid="custom-tool-save">
            {saving
              ? t('agenticAi.common.saving')
              : isNew
                ? t('agenticAi.customTools.create')
                : t('agenticAi.customTools.form.update')}
          </OmniButton>
          <OmniButton variant="secondary" onClick={() => void navigate('/agentic-ai/custom-tools')}>
            {t('common.cancel')}
          </OmniButton>
          {saved && (
            <OmniButton variant="danger" className="ms-auto" onClick={() => setDeleteOpen(true)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>{t('agenticAi.customTools.delete')}</span>
            </OmniButton>
          )}
        </div>
      </form>

      {saved && (
        <CustomToolTestPanel
          toolId={saved.id}
          parameters={saved.parameters}
          sourceCode={form.source}
          entryFunction={form.entry}
          dirty={dirty}
        />
      )}

      {deleteOpen && saved && (
        <CustomToolDeleteDialog
          tool={saved}
          onCancel={() => setDeleteOpen(false)}
          onDeleted={() => {
            pushToast({ type: 'success', title: t('agenticAi.customTools.deleted') });
            setDeleteOpen(false);
            setLeaving('/agentic-ai/custom-tools');
          }}
        />
      )}

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          testId="custom-tool-discard-dialog"
          onCancel={() => blocker.reset()}
          onConfirm={() => blocker.proceed()}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
