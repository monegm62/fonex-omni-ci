import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { InboxMessageItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

export interface MissingAttachmentInfo {
  type: string;
  reason?: string;
  expired?: boolean;
  created_at?: string;
}

export function getMissingAttachment(message: InboxMessageItem): MissingAttachmentInfo | null {
  const raw = message.content_attributes?.omni_missing_attachment;
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  return {
    type: typeof rec.type === 'string' && rec.type ? rec.type : 'file',
    reason: typeof rec.reason === 'string' ? rec.reason : undefined,
    expired: Boolean(rec.expired) || rec.reason === 'expired',
    created_at: typeof rec.created_at === 'string' ? rec.created_at : undefined,
  };
}

export function missingAttachmentFailedKey(type: string): string {
  switch (type) {
    case 'audio':
      return 'inbox.attachments.failedToLoad.audio';
    case 'image':
      return 'inbox.attachments.failedToLoad.image';
    case 'video':
      return 'inbox.attachments.failedToLoad.video';
    default:
      return 'inbox.attachments.failedToLoad.file';
  }
}

export function missingAttachmentExpiredKey(type: string): string {
  switch (type) {
    case 'audio':
      return 'inbox.attachments.expiredByType.audio';
    case 'image':
      return 'inbox.attachments.expiredByType.image';
    case 'video':
      return 'inbox.attachments.expiredByType.video';
    default:
      return 'inbox.attachments.expiredByType.file';
  }
}

export function MissingAttachmentNotice({
  message,
  onRetried,
}: {
  message: InboxMessageItem;
  onRetried?: (updated: InboxMessageItem) => void;
}) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<MissingAttachmentInfo | null>(() => getMissingAttachment(message));
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  if (!info || message.attachments.length > 0) return null;

  async function handleRetry() {
    setRetrying(true);
    setRetryError(null);
    try {
      const res = await useAuthStore
        .getState()
        .api.retryMessageAttachment(message.conversation_id, message.id);
      const next = getMissingAttachment(res.message);
      setInfo(next);
      if (res.result === 'attached' || res.result === 'already_attached') {
        onRetried?.(res.message);
      } else if (res.result === 'expired') {
        setInfo({ ...(next ?? info!), expired: true, reason: 'expired' });
      } else {
        setRetryError(t('inbox.attachments.retryFailed'));
      }
    } catch {
      setRetryError(t('inbox.attachments.retryFailed'));
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div
      data-testid={`missing-attachment-${message.id}`}
      className="flex flex-col gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-[var(--omni-text-primary)]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            {info.expired
              ? t(missingAttachmentExpiredKey(info.type))
              : t(missingAttachmentFailedKey(info.type))}
          </span>
        </span>
        {!info.expired && (
          <button
            type="button"
            data-testid={`retry-attachment-${message.id}`}
            disabled={retrying}
            onClick={() => void handleRetry()}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium bg-[var(--omni-surface)] border border-[var(--omni-border)] hover:bg-[var(--omni-surface-hover)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${retrying ? 'animate-spin' : ''}`} />
            {t('inbox.attachments.retry')}
          </button>
        )}
      </div>
      {retryError && (
        <span className="text-[11px] text-red-600 dark:text-red-400">{retryError}</span>
      )}
    </div>
  );
}
