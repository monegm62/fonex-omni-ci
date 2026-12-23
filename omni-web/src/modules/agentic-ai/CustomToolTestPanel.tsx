import { useEffect, useId, useRef, useState } from 'react';
import { Loader2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiToolParameter, type AiToolTestResult } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FIELD_CLASS } from './AgenticAiParts';
import { TEST_UNSAVED } from './serverMessages';
import { sayServerError } from './sourceForm';

const PRE_CLASS =
  'mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--omni-border)] bg-[#0F172A] px-3 py-2 font-mono text-[12px] text-[#E2E8F0]';

/** A form value as the parameter's JSON type; `undefined` when it cannot be read. */
function toArgument(param: AiToolParameter, raw: string | boolean): unknown {
  if (param.type === 'boolean') return Boolean(raw);
  const text = String(raw);
  if (text.trim() === '') return param.required ? undefined : null;
  if (param.type === 'integer' || param.type === 'number') {
    const n = Number(text);
    if (!Number.isFinite(n) || (param.type === 'integer' && !Number.isInteger(n))) return undefined;
    return n;
  }
  if (param.type === 'array' || param.type === 'object') {
    try {
      const parsed: unknown = JSON.parse(text);
      const isArray = Array.isArray(parsed);
      return (param.type === 'array') === isArray && parsed !== null && typeof parsed === 'object' ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return text;
}

export interface CustomToolTestPanelProps {
  toolId: number;
  /** The saved tool's parameters (the test runs the saved tool). */
  parameters: AiToolParameter[];
  /** What the editor holds; the API refuses when it differs from the saved tool. */
  sourceCode: string;
  entryFunction: string;
  /** The page has unsaved changes: the test waits for a save. */
  dirty: boolean;
}

/** "Test": fill the parameters, run the saved tool once, see its value or error and its "Terminal output". */
export function CustomToolTestPanel({ toolId, parameters, sourceCode, entryFunction, dirty }: CustomToolTestPanelProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<AiToolTestResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const runs = useRef<AbortController | null>(null);

  useEffect(() => () => runs.current?.abort(), []);

  async function run(): Promise<void> {
    setProblem(null);
    if (dirty) {
      setUnsaved(true);
      return;
    }
    setUnsaved(false);
    const args: Record<string, unknown> = {};
    for (const param of parameters) {
      const value = toArgument(param, values[param.name] ?? (param.type === 'boolean' ? false : ''));
      if (value === undefined) {
        setProblem(t('agenticAi.customTools.test.invalidArguments'));
        return;
      }
      if (value !== null) args[param.name] = value;
    }
    const controller = new AbortController();
    runs.current = controller;
    setRunning(true);
    setResult(null);
    try {
      const found = await getAiApi().testCustomTool(
        toolId,
        { source_code: sourceCode, entry_function: entryFunction, arguments: args, message: '' },
        controller.signal
      );
      if (!controller.signal.aborted) setResult(found);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof AiApiError && err.message === TEST_UNSAVED) setUnsaved(true);
      else setProblem(sayServerError(t, err, 'agenticAi.common.loadFailed'));
    } finally {
      if (runs.current === controller) {
        runs.current = null;
        setRunning(false);
      }
    }
  }

  const value = result && result.ok ? JSON.stringify(result.value, null, 2) : null;

  return (
    <OmniCard aria-labelledby={headingId} data-testid="custom-tool-test">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id={headingId} className="text-base font-semibold text-[var(--omni-text-primary)]">
          {t('agenticAi.customTools.test.title')}
        </h2>
        <OmniButton variant="secondary" disabled={running} aria-busy={running || undefined} onClick={() => void run()}>
          {running ? (
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Play className="h-4 w-4" aria-hidden="true" />
          )}
          <span>{t('agenticAi.customTools.test.run')}</span>
        </OmniButton>
      </div>

      {parameters.length > 0 && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          {parameters.map((param) => (
            <div key={param.name}>
              <label className="mb-1 block font-mono text-[12.5px] text-[var(--omni-text-primary)]" htmlFor={`${headingId}-${param.name}`} dir="ltr">
                {param.name}
                {param.required && <span aria-hidden="true" className="text-[var(--omni-danger)]"> *</span>}
              </label>
              {param.type === 'boolean' ? (
                <input
                  id={`${headingId}-${param.name}`}
                  type="checkbox"
                  checked={Boolean(values[param.name])}
                  onChange={(e) => setValues((prev) => ({ ...prev, [param.name]: e.target.checked }))}
                  className="h-4 w-4 accent-[var(--omni-primary)]"
                />
              ) : param.type === 'array' || param.type === 'object' ? (
                <textarea
                  id={`${headingId}-${param.name}`}
                  rows={2}
                  value={String(values[param.name] ?? '')}
                  placeholder={param.type === 'array' ? '[]' : '{}'}
                  dir="ltr"
                  onChange={(e) => setValues((prev) => ({ ...prev, [param.name]: e.target.value }))}
                  className={`${FIELD_CLASS} py-2 font-mono border-[var(--omni-border-input)]`}
                />
              ) : (
                <input
                  id={`${headingId}-${param.name}`}
                  type={param.type === 'integer' || param.type === 'number' ? 'number' : 'text'}
                  value={String(values[param.name] ?? '')}
                  dir="auto"
                  onChange={(e) => setValues((prev) => ({ ...prev, [param.name]: e.target.value }))}
                  className={`${FIELD_CLASS} h-10 border-[var(--omni-border-input)]`}
                />
              )}
            </div>
          ))}
        </div>
      )}

      <div role="status" aria-live="polite" aria-atomic="true" className="space-y-3">
        {unsaved && (
          <p data-testid="custom-tool-test-unsaved" className="text-sm text-[#B54708]">
            {t('agenticAi.customTools.test.unsaved')}
          </p>
        )}
        {problem && <p className="text-sm text-[var(--omni-danger-dark)]">{problem}</p>}
        {running && <p className="text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.customTools.test.running')}</p>}
        {!running && !result && !problem && !unsaved && (
          <p className="text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.customTools.test.hint')}</p>
        )}
      </div>

      {result && (
        <div className="mt-3 space-y-3">
          {result.ok ? (
            <div>
              <p className="text-[12px] font-medium text-[var(--omni-text-secondary)]">{t('agenticAi.customTools.test.value')}</p>
              <pre data-testid="custom-tool-test-value" dir="ltr" className={PRE_CLASS}>
                {value}
              </pre>
            </div>
          ) : (
            <div>
              <p className="flex items-center gap-2 text-[12px] font-medium text-[var(--omni-text-secondary)]">
                {t('agenticAi.customTools.test.error')}
                <OmniBadge tone="danger">{result.error_code ?? t('agenticAi.customTools.test.error')}</OmniBadge>
              </p>
              <pre data-testid="custom-tool-test-error" dir="ltr" className={PRE_CLASS}>
                {result.error}
              </pre>
            </div>
          )}
          <div>
            <p className="text-[12px] font-medium text-[var(--omni-text-secondary)]">{t('agenticAi.customTools.test.output')}</p>
            <pre data-testid="custom-tool-test-output" dir="ltr" className={PRE_CLASS}>
              {result.output}
            </pre>
          </div>
        </div>
      )}
    </OmniCard>
  );
}
