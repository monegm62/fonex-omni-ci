/** New Function and Function Details. */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiError, type AutomationFunction, type AutomationFunctionInput } from '@/app/api';
import { CodeField } from '@/components/shared/CodeField';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { inputClass, labelClass, LeaveGuard } from '../automationUi';
import {
  errorBody,
  flowsInUse,
  MAX_CODE,
  MAX_DESCRIPTION,
  parseSchema,
  SCHEMA_ERROR_KEY,
  validName,
  type FlowRef,
} from './functionModel';
import { InUseDialog } from './InUseDialog';
import { TestPanel } from './TestPanel';

const LIST = '/setup/automation/functions';
const EMPTY_SCHEMA = { type: 'object', properties: {} };

interface Form {
  name: string;
  description: string;
  schema: string;
  code: string;
}

const formOf = (fn?: AutomationFunction): Form => ({
  name: fn?.name ?? '',
  description: fn?.description ?? '',
  schema: JSON.stringify(fn?.params_schema ?? EMPTY_SCHEMA, null, 2),
  code: fn?.call_function ?? '',
});

type Field = 'name' | 'schema' | 'code';
type Errors = Partial<Record<Field, string>>;

/** A new id mounts a fresh page. */
export function FunctionFormView() {
  const { id } = useParams();
  return <FunctionForm key={id ?? 'new'} id={id === undefined ? null : Number(id)} />;
}

function FunctionForm({ id }: { id: number | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const ids = { name: useId(), description: useId(), schema: useId(), code: useId() };
  const nameRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState<AutomationFunction | null>(null);
  const [form, setForm] = useState<Form>(() => formOf());
  const [baseline, setBaseline] = useState<Form>(form);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>(id === null ? 'ready' : 'loading');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [usedBy, setUsedBy] = useState<FlowRef[] | null>(null);

  const dirty = JSON.stringify(form) !== JSON.stringify(baseline);

  // After a render, so the leave guard no longer holds it.
  useEffect(() => {
    if (leaving !== null) void navigate(leaving);
  }, [leaving, navigate]);

  const show = useCallback((fn: AutomationFunction) => {
    const next = formOf(fn);
    setSaved(fn);
    setForm(next);
    setBaseline(next);
    setState('ready');
  }, []);

  const load = useCallback(() => {
    if (id === null) return;
    setState('loading');
    useAuthStore
      .getState()
      .api.getAutomationFunction(id)
      .then(show, () => setState('failed'));
  }, [id, show]);

  useEffect(load, [load]);

  function check(next: Form): Errors {
    const found: Errors = {};
    if (!next.name) found.name = t('functions.nameRequired');
    else if (!validName(next.name)) found.name = t('functions.nameRule');
    if (!parseSchema(next.schema)) found.schema = t(SCHEMA_ERROR_KEY);
    if (!next.code.trim()) found.code = t('functions.codeRequired');
    else if (next.code.length > MAX_CODE) found.code = t('flowEditor.problem.too_long');
    return found;
  }

  function update(patch: Partial<Form>) {
    setForm((current) => ({ ...current, ...patch }));
    if (Object.keys(errors).length) setErrors(check({ ...form, ...patch }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found = check(form);
    setErrors(found);
    if (found.name) nameRef.current?.focus();
    if (Object.keys(found).length) return;
    const input: AutomationFunctionInput = {
      name: form.name,
      description: form.description,
      params_schema: parseSchema(form.schema)!,
      call_function: form.code,
    };
    const { api } = useAuthStore.getState();
    const pushToast = useUiStore.getState().pushToast;
    setSaving(true);
    try {
      if (id === null) {
        const created = await api.createAutomationFunction(input);
        setBaseline(form);
        setLeaving(`${LIST}/${created.id}`);
      } else {
        // The fields stay as they are: the person may have typed on while this was on its way.
        setSaved(await api.updateAutomationFunction(id, input));
        setBaseline(form);
      }
      pushToast({ type: 'success', title: t('functions.saved') });
    } catch (err) {
      const flows = flowsInUse(err);
      if (flows) setUsedBy(flows);
      else if (err instanceof ApiError && err.status === 409) setErrors({ name: t('automation.nameTaken') });
      // The server's schema rules are wider than the ones checked here; its message names the cause.
      else if (err instanceof ApiError && errorBody(err).error === 'invalid_schema')
        setErrors({ schema: t('observe.serverMessage.invalidSchema', { value: err.message.replace(/^Invalid schema: /, '') }) });
      else pushToast({ type: 'error', title: t('functions.saveError') });
    } finally {
      setSaving(false);
    }
  }

  const title = id === null ? t('functions.newTitle') : t('functions.detailsTitle');
  const crumbs = (
    <OmniBreadcrumbCard
      items={[
        { label: t('automation.dashboard'), to: '/setup/automation' },
        { label: t('functions.title'), to: LIST },
        { label: title },
      ]}
    />
  );

  if (state !== 'ready') {
    return (
      <div className="p-6">
        {crumbs}
        {state === 'loading' ? (
          <p role="status">{t('automation.loading')}</p>
        ) : (
          <div className="text-center">
            <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">
              {t('functions.loadError')}
            </p>
            <OmniButton variant="secondary" onClick={load}>
              {t('automation.tryAgain')}
            </OmniButton>
          </div>
        )}
      </div>
    );
  }

  const invalid = (field: Field) => ({
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `${ids[field]}-error` : undefined,
  });

  return (
    <div className="p-6" data-testid="function-form">
      {crumbs}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* A create ends on another page: what is typed meanwhile would be lost. */}
        <form noValidate inert={id === null && saving} onSubmit={(e) => void submit(e)} className="space-y-4">
          <OmniCard>
            <div className="space-y-4">
              <div>
                <div className="mb-1 flex items-center gap-1.5">
                  <label htmlFor={ids.name} className={`${labelClass} !mb-0`}>
                    {t('functions.name')}
                  </label>
                  <InfoTip text={t('functions.nameRule')} />
                </div>
                <input
                  ref={nameRef}
                  id={ids.name}
                  dir="ltr"
                  maxLength={64}
                  aria-required="true"
                  {...invalid('name')}
                  className={`${inputClass} font-mono`}
                  value={form.name}
                  onChange={(e) => update({ name: e.target.value })}
                />
                <FieldError id={`${ids.name}-error`} message={errors.name} />
              </div>
              <div>
                <label htmlFor={ids.description} className={labelClass}>
                  {t('functions.description')}
                </label>
                <textarea
                  id={ids.description}
                  dir="auto"
                  rows={2}
                  maxLength={MAX_DESCRIPTION}
                  className={`${inputClass} !h-auto py-2`}
                  value={form.description}
                  onChange={(e) => update({ description: e.target.value })}
                />
              </div>
            </div>
          </OmniCard>
          {(['schema', 'code'] as const).map((field) => {
            const label = t(field === 'schema' ? 'functions.parameters' : 'functions.callFunction');
            return (
              <OmniCard key={field}>
                <div className="mb-2 flex items-center gap-1.5">
                  <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">{label}</h2>
                  <InfoTip text={t(field === 'schema' ? 'functions.parametersInfo' : 'functions.codeInfo')} />
                </div>
                <CodeField
                  label={label}
                  value={form[field]}
                  onChange={(value) => update({ [field]: value })}
                  // Constant: a changing id would rebuild the editor and drop the focus.
                  describedBy={`${ids[field]}-error`}
                />
                <FieldError id={`${ids[field]}-error`} message={errors[field]} />
              </OmniCard>
            );
          })}
          <div className="flex justify-end gap-2">
            <OmniButton variant="secondary" disabled={saving} onClick={() => setLeaving(LIST)}>
              {t('functions.discard')}
            </OmniButton>
            <OmniButton type="submit" disabled={saving} aria-busy={saving || undefined}>
              {t('functions.save')}
            </OmniButton>
          </div>
        </form>
        <div>
          <TestPanel id={saved?.id ?? null} schema={parseSchema(form.schema)} stale={dirty} />
        </div>
      </div>
      {/* A save that is still running can fail. */}
      <LeaveGuard dirty={(dirty || saving) && leaving === null} />
      <InUseDialog flows={usedBy} onClose={() => setUsedBy(null)} />
    </div>
  );
}
