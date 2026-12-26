import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { loadCodeEditor, type CodeEditorComponent, type CodeEditorProps } from '@/modules/agentic-ai/codeEditorLoader';

type CodeFieldProps = Omit<CodeEditorProps, 'language'> & { language?: string };

/** The code editor in its own chunk, with a plain area while it cannot be loaded. */
export function CodeField({ language = 'javascript', ...props }: CodeFieldProps) {
  const { t } = useTranslation();
  const [Editor, setEditor] = useState<CodeEditorComponent | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadCodeEditor().then(
      (component) => {
        if (!cancelled) setEditor(() => component);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (Editor) return <Editor language={language} {...props} />;
  if (!failed) {
    return (
      <p role="status" className="min-h-[260px] text-sm text-[var(--omni-text-secondary)]">
        {t('common.loading')}
      </p>
    );
  }
  return (
    <textarea
      dir="ltr"
      rows={12}
      spellCheck={false}
      aria-label={props.label}
      aria-describedby={props.describedBy}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      className="w-full rounded-[8px] border border-[var(--omni-border-input)] bg-white px-3 py-2 font-mono text-xs focus:border-[var(--omni-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/25"
    />
  );
}
