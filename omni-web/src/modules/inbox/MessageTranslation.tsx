import { useState } from 'react';
import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { InboxMessageItem } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { translationTarget, useWritingEnabled, useWritingRequest } from '@/modules/inbox/useWritingAssistant';
import { WritingStatus } from '@/modules/inbox/WritingStatus';

/** Translate under a customer's message; the original stays. */
export function MessageTranslation({ message }: { message: InboxMessageItem }) {
  const { t } = useTranslation();
  const enabled = useWritingEnabled();
  const { busy, error, run, cancel } = useWritingRequest();
  const [translation, setTranslation] = useState<string | null>(null);

  if (!enabled || !message.content.trim()) return null;

  async function translate(): Promise<void> {
    const text = await run('translate', {
      conversation_id: message.conversation_id,
      message_id: message.id,
      language: translationTarget(message.content),
    });
    if (text !== null) setTranslation(text);
  }

  return (
    <div className="mt-1.5">
      {translation === null ? (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid={`translate-message-${message.id}`}
            disabled={busy}
            className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--omni-primary)] hover:underline cursor-pointer disabled:opacity-40"
            onClick={() => void translate()}
          >
            <Languages className="h-3 w-3" aria-hidden="true" />
            {t('writing.translate')}
          </button>
          <WritingStatus busy={busy} error={error} onCancel={cancel} />
        </span>
      ) : (
        <div data-testid={`translation-${message.id}`} className="border-t border-[var(--omni-border)] pt-1.5">
          <p dir="auto" className="text-[13px] whitespace-pre-wrap break-words leading-relaxed">
            {translation}
          </p>
          <InfoTip text={t('writing.disclaimer')} placement="above-end" />
        </div>
      )}
    </div>
  );
}
