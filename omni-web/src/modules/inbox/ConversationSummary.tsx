import { useEffect, useRef, useState } from 'react';
import { ListCollapse, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { useWritingEnabled, useWritingRequest } from '@/modules/inbox/useWritingAssistant';
import { WritingStatus } from '@/modules/inbox/WritingStatus';

/** A summary for the person reading: kept on screen only, never a message. */
export function ConversationSummary({ conversationId }: { conversationId: number }) {
  const { t, i18n } = useTranslation();
  const enabled = useWritingEnabled();
  const { busy, error, run, cancel } = useWritingRequest();
  const [summary, setSummary] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (summary !== null) panel.current?.focus();
  }, [summary]);

  if (!enabled) return null;

  async function summarize(): Promise<void> {
    setSummary(null);
    const text = await run('summary', {
      conversation_id: conversationId,
      language: i18n.language.startsWith('ar') ? 'ar' : 'en',
    });
    if (text !== null) setSummary(text);
  }

  function close(): void {
    setSummary(null);
    button.current?.focus();
  }

  return (
    <div className="shrink-0 px-5 py-1.5 bg-white border-b border-[var(--omni-border)]">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <WritingStatus busy={busy} error={error} onCancel={cancel} />
        <button
          ref={button}
          type="button"
          data-testid="writing-summarize"
          disabled={busy}
          className="h-7 px-2 rounded-lg hover:bg-gray-100 text-xs font-medium text-[var(--omni-text-secondary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          onClick={() => void summarize()}
        >
          <ListCollapse className="h-3.5 w-3.5 text-[var(--omni-primary)]" aria-hidden="true" />
          {t('writing.summarize')}
        </button>
      </div>
      {summary !== null && (
        <section
          ref={panel}
          tabIndex={-1}
          aria-label={t('writing.summary')}
          className="mt-1 mb-1 rounded-lg border border-[var(--omni-border)] bg-[#F8FAFC] p-2.5"
          onKeyDown={(e) => e.key === 'Escape' && close()}
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold inline-flex items-center gap-1">
              {t('writing.summary')}
              <InfoTip text={t('writing.disclaimer')} testId="writing-summary-disclaimer" />
            </h4>
            <button type="button" aria-label={t('common.close')} className="cursor-pointer p-1" onClick={close}>
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <p dir="auto" className="max-h-40 overflow-y-auto text-[13px] whitespace-pre-wrap break-words leading-relaxed">
            {summary}
          </p>
        </section>
      )}
    </div>
  );
}
