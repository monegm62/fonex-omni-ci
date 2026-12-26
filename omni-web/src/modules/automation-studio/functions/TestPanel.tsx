import { useId, useState, type FormEvent } from 'react';
import { Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { inputClass, labelClass } from '../automationUi';
import { argsFrom, errorBody, fieldsOf } from './functionModel';

type Outcome = { ok: boolean; text: string; logs: string[] };

const block = 'max-h-64 overflow-auto rounded-lg bg-[#F9FAFB] p-3 text-xs font-mono whitespace-pre-wrap break-words';

/** Runs the saved function: `id` is null before the first save, `stale` while the form differs from it. */
export function TestPanel({ id: functionId, schema, stale }: { id: number | null; schema: unknown; stale: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const fields = fieldsOf(schema);

  async function run(e: FormEvent) {
    e.preventDefault();
    if (functionId === null || stale || running) return;
    const built = argsFrom(fields, values);
    const found = Object.fromEntries([
      ...built.invalid.map((name) => [name, 'flowEditor.problem.invalid']),
      ...built.missing.map((name) => [name, 'flowEditor.problem.required']),
    ]) as Record<string, string>;
    setProblems(found);
    if (Object.keys(found).length) return;
    setRunning(true);
    setOutcome(null);
    try {
      const res = await useAuthStore.getState().api.runAutomationFunction(functionId, built.args);
      setOutcome({ ok: true, text: JSON.stringify(res.result ?? null, null, 2), logs: res.logs });
    } catch (err) {
      const body = errorBody(err);
      // What the user's code threw and what is wrong with the arguments are told as the server says it.
      const said = ['code_thrown', 'code_syntax', 'unprocessable_entity', 'invalid_schema'].includes(body.error ?? '');
      const key =
        body.error === 'code_unavailable'
          ? 'functions.unavailable'
          : body.error === 'code_timeout' || body.error === 'code_memory'
            ? `functions.${body.error}`
            : 'functions.testError';
      const text = said ? (err as Error).message : t(key);
      setOutcome({ ok: false, text, logs: body.logs ?? [] });
    } finally {
      setRunning(false);
    }
  }

  return (
    <OmniCard aria-labelledby={`${id}-title`} data-testid="function-test">
      <form noValidate onSubmit={(e) => void run(e)} className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 id={`${id}-title`} className="text-base font-semibold text-[var(--omni-text-primary)]">
            {t('functions.test')}
          </h2>
          <InfoTip text={t('functions.testInfo')} />
        </div>
        {fields.length === 0 && <p className="text-sm text-[var(--omni-text-secondary)]">{t('functions.noParams')}</p>}
        {fields.map((field, index) => {
          const inputId = `${id}-${index}`;
          const bad = Object.hasOwn(problems, field.name);
          const props = {
            id: inputId,
            dir: 'ltr' as const,
            value: Object.hasOwn(values, field.name) ? values[field.name] : '',
            className: `${inputClass} font-mono`,
            'aria-invalid': bad || undefined,
            'aria-describedby': bad ? `${inputId}-error` : undefined,
            'aria-required': field.required || undefined,
            onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [field.name]: e.target.value })),
          };
          return (
            <div key={field.name}>
              <label htmlFor={inputId} className={labelClass}>
                <bdi dir="ltr">{field.name}</bdi>
                {field.required && <span aria-hidden="true" className="text-[var(--omni-danger)]"> *</span>}
              </label>
              {field.type === 'boolean' ? (
                <select {...props}>
                  <option value="" />
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : (
                <input {...props} />
              )}
              <FieldError id={`${inputId}-error`} message={bad ? t(problems[field.name]) : null} />
            </div>
          );
        })}
        <OmniButton type="submit" variant="secondary" disabled={functionId === null || stale || running} aria-busy={running || undefined}>
          <Play className="h-4 w-4" aria-hidden="true" />
          {t('functions.test')}
        </OmniButton>
      </form>

      <div aria-live="polite" className="mt-4 space-y-3">
        {outcome &&
          (outcome.ok ? (
            <div>
              <h3 className={labelClass}>{t('functions.result')}</h3>
              <pre dir="ltr" className={block}>{outcome.text}</pre>
            </div>
          ) : (
            <div>
              <h3 className={labelClass}>{t('functions.errors')}</h3>
              <p role="alert" dir="auto" className={`${block} text-[var(--omni-danger-dark)]`}>{outcome.text}</p>
            </div>
          ))}
        {outcome && outcome.logs.length > 0 && (
          <div>
            <h3 className={labelClass}>{t('functions.log')}</h3>
            <ul dir="ltr" className={block}>
              {outcome.logs.map((line, index) => (
                // Log lines have no identity and are replaced as a whole.
                <li key={index}>{line}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </OmniCard>
  );
}
