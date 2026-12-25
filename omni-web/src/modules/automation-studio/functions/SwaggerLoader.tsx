import { useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { inputClass, labelClass } from '../automationUi';
import { CheckField } from '../editor/fields';
import { kv, type Kv } from '../editor/graph';
import { MAX_SPEC_CHARS, operationsOf, parseSpec, requestFor, type SpecRequest } from './swagger';

const rows = (pairs: [string, string][]) => pairs.map(([key, value]) => ({ ...kv(), key, value }));

interface Current {
  url?: string;
  body?: string;
  query?: Kv[];
  headers?: Kv[];
}

/** "Load From Swagger": pick or paste a document, choose an operation, and the step is filled. */
export function SwaggerLoader({ current, set }: { current: Current; set: (patch: Record<string, unknown>) => void }) {
  const { t } = useTranslation();
  const ids = { file: useId(), text: useId(), operation: useId(), error: useId() };
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState('');
  const [fileError, setFileError] = useState('');
  const [chosen, setChosen] = useState('');
  const [asking, setAsking] = useState<{ key: string; request: SpecRequest } | null>(null);
  /** What the loader itself last put in the step. */
  const loaded = useRef<Required<Current> | null>(null);
  const spec = useMemo(() => parseSpec(source), [source]);
  const operations = useMemo(() => (spec ? operationsOf(spec) : []), [spec]);
  const error = fileError || (source && !spec ? t('functions.invalidSpec') : '');

  function load(next: string) {
    const tooLarge = next.length > MAX_SPEC_CHARS;
    setFileError(tooLarge ? t('functions.specTooLarge') : '');
    setSource(tooLarge ? '' : next);
    setChosen('');
  }

  async function readFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // Checked before reading; bytes are never fewer than characters.
    if (file.size > MAX_SPEC_CHARS) {
      load('');
      setFileError(t('functions.specTooLarge'));
      return;
    }
    try {
      load(await file.text());
    } catch {
      setFileError(t('functions.readError'));
    }
  }

  function choose(key: string) {
    const operation = operations.find((o) => o.key === key);
    if (!spec || !operation) return setChosen(key);
    const request = requestFor(spec, operation);
    const typed = (field: 'url' | 'body') => {
      const value = current[field] ?? '';
      return value !== '' && value !== loaded.current?.[field] && value !== request[field];
    };
    const typedRow = (field: 'query' | 'headers', pairs: [string, string][], fold: (name: string) => string) =>
      pairs.some(([name, value]) =>
        (current[field] ?? []).some(
          (row) =>
            fold(row.key) === fold(name) &&
            row.value !== '' &&
            value !== '' &&
            row.value !== value &&
            !loaded.current?.[field].some((b) => b.id === row.id && b.key === row.key && b.value === row.value),
        ),
      );
    if (typed('url') || typed('body') || typedRow('query', request.query, (n) => n) || typedRow('headers', request.headers, (n) => n.toLowerCase())) {
      return setAsking({ key, request });
    }
    fill(key, request);
  }

  /** Rows the person added or changed stay, unless the document supplies one of the same name. */
  function fill(key: string, request: SpecRequest) {
    const merge = (pairs: [string, string][], now: Kv[] = [], before: Kv[] = [], fold: (name: string) => string) => {
      const supplied = new Set(pairs.map(([name]) => fold(name)));
      const typed = now.filter((row) => !before.some((b) => b.id === row.id && b.key === row.key && b.value === row.value));
      const added = rows(pairs);
      // A value the person typed stands where the document supplies none.
      const shown = added.map((row) => (row.value ? row : { ...row, value: typed.find((r) => fold(r.key) === fold(row.key) && r.value)?.value ?? '' }));
      return { added, shown, own: typed.filter((row) => !supplied.has(fold(row.key))) };
    };
    const query = merge(request.query, current.query, loaded.current?.query, (name) => name);
    const headers = merge(request.headers, current.headers, loaded.current?.headers, (name) => name.toLowerCase());
    loaded.current = { url: request.url, body: request.body, query: query.added, headers: headers.added };
    setChosen(key);
    set({ ...request, query: [...query.shown, ...query.own], headers: [...headers.shown, ...headers.own] });
  }

  return (
    <div className="space-y-3">
      <CheckField label={t('functions.loadSwagger')} checked={open} onChange={setOpen} />
      {open && (
        <div className="space-y-3 rounded-lg bg-[#F9FAFB] p-3">
          {/* Our own button: the browser's file control is in the browser's language. */}
          <div>
            <input id={ids.file} type="file" accept=".json,application/json" onChange={(e) => void readFile(e)} className="peer sr-only" />
            <label htmlFor={ids.file} className="omni-btn inline-flex cursor-pointer items-center justify-center border border-[#D0D5DD] bg-white px-4 text-[var(--omni-primary)] hover:bg-[#F9FAFB] peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--omni-primary)]">
              {t('functions.browse')}
            </label>
          </div>
          <div>
            <label htmlFor={ids.text} className={labelClass}>
              {t('functions.specText')}
            </label>
            <textarea
              id={ids.text}
              dir="ltr"
              rows={3}
              spellCheck={false}
              value={source}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? ids.error : undefined}
              onChange={(e) => load(e.target.value)}
              className={`${inputClass} !h-auto py-2 font-mono text-xs`}
            />
            <FieldError id={ids.error} message={error} />
          </div>
          {operations.length > 0 && (
            <div>
              <label htmlFor={ids.operation} className={labelClass}>
                {t('functions.operation')}
              </label>
              <select id={ids.operation} dir="ltr" value={chosen} onChange={(e) => choose(e.target.value)} className={inputClass}>
                <option value="">{t('functions.selectOption')}</option>
                {operations.map((o) => (
                  <option key={o.key} value={o.key}>
                    {`${o.method} ${o.path}${o.summary ? ` — ${o.summary}` : ''}`}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}
      {asking && (
        <ConfirmDialog
          title={t('functions.loadSwagger')}
          confirmLabel={t('functions.replace')}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            fill(asking.key, asking.request);
            setAsking(null);
          }}
        >
          <p>{t('functions.replaceQuestion')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
