import { AlertCircle, CheckCircle2, Clock, FileText, Globe, Store, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiSource, AiTask } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { sourceKindKey, sourceStatus, type SourceStatusWord } from './format';

const STATUS_TONE: Record<SourceStatusWord, 'success' | 'warning' | 'danger'> = {
  synced: 'success',
  requiresSync: 'warning',
  failed: 'danger',
};

/** "Synced" / "Requires Sync" / "Sync Failed": text and icon, never colour alone. */
export function SourceStatusBadge({ source }: { source: Pick<AiSource, 'sync_status' | 'synced_at' | 'needs_resync'> }) {
  const { t } = useTranslation();
  const status = sourceStatus(source);
  const icon =
    status === 'synced' ? (
      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
    ) : status === 'failed' ? (
      <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
    ) : (
      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
    );
  return (
    <OmniBadge tone={STATUS_TONE[status]}>
      {icon}
      <span>{t(`agenticAi.knowledgeBase.status.${status}`)}</span>
    </OmniBadge>
  );
}

/**
 * "Synced · File · ⚡ Smart Search" — the chips of a source card and of the source page header.
 * The type chip names the kind: File, Shopify or Magento.
 */
export function SourceBadges({
  source,
}: {
  source: Pick<AiSource, 'sync_status' | 'synced_at' | 'needs_resync' | 'structured' | 'kind'> & {
    agent_desktop?: boolean;
  };
}) {
  const { t } = useTranslation();
  const KindIcon = source.kind === 'file' ? FileText : source.kind === 'website' ? Globe : Store;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <SourceStatusBadge source={source} />
      <OmniBadge tone="neutral">
        <KindIcon className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{t(sourceKindKey(source.kind))}</span>
      </OmniBadge>
      {source.structured && (
        <OmniBadge tone="teal">
          <Zap className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('agenticAi.knowledgeBase.smartSearch')}</span>
        </OmniBadge>
      )}
      {source.agent_desktop && (
        <OmniBadge tone="info">
          <span>{t('agenticAi.knowledgeBase.manage.agentDesktop')}</span>
        </OmniBadge>
      )}
    </span>
  );
}

/** A running sync as a bar only (no status words); `label` names what is syncing. */
export function TaskProgressBar({ task, label, testId }: { task: AiTask; label: string; testId?: string }) {
  const progress = Math.min(100, Math.max(0, Math.round(task.progress)));
  return (
    <div data-testid={testId}>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
        className="h-2 w-full overflow-hidden rounded-full bg-[#EAECF0]"
      >
        <div
          className="h-full w-full origin-left rtl:origin-right rounded-full bg-[var(--omni-primary)] transition-transform duration-300 motion-reduce:transition-none"
          style={{ transform: `scaleX(${progress / 100})` }}
        />
      </div>
    </div>
  );
}

/** The polite live region that says how a sync ended. */
export function SyncAnnouncer({ message, testId = 'source-announcer' }: { message: string; testId?: string }) {
  return (
    <p role="status" aria-live="polite" aria-atomic="true" data-testid={testId} className="sr-only">
      {message}
    </p>
  );
}
