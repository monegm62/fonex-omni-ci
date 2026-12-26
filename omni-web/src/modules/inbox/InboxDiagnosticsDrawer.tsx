import { conversationEventText } from './conversationEvents';
import { useEffect, useState } from 'react';
import { Activity, AlertCircle, CheckCircle2, Wrench, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { formatDateTime } from '@/lib/dates';
import { Modal } from '@/components/shared/Modal';
import { ConversationRuns } from '@/modules/automation-studio/observe/ConversationRuns';
import { useAuthStore } from '@/stores/auth.store';
import type { InboxFlowsAuditResponse, InboxTroubleshootResponse } from '@/app/api';

export interface InboxDiagnosticsDrawerProps {
  conversationId: number;
  kind: 'troubleshoot' | 'flows-audit';
  onClose: () => void;
}

export function InboxDiagnosticsDrawer({
  conversationId,
  kind,
  onClose,
}: InboxDiagnosticsDrawerProps) {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [troubleshoot, setTroubleshoot] = useState<InboxTroubleshootResponse | null>(null);
  const [flowsAudit, setFlowsAudit] = useState<InboxFlowsAuditResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      try {
        const api = useAuthStore.getState().api;
        if (kind === 'troubleshoot') {
          const res = await api.getConversationTroubleshoot(conversationId);
          if (!cancelled) setTroubleshoot(res);
        } else {
          const res = await api.getConversationFlowsAudit(conversationId);
          if (!cancelled) setFlowsAudit(res);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [conversationId, kind]);

  return (
    <Modal
      open
      onClose={onClose}
      variant="drawer"
      testId={`drawer-${kind}`}
      ariaLabel={kind === 'troubleshoot' ? t('inbox.troubleshoot') : t('inbox.flowsAudit')}
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          {kind === 'troubleshoot' ? (
            <Wrench className="h-4 w-4 text-[var(--omni-primary)]" />
          ) : (
            <Activity className="h-4 w-4 text-[var(--omni-primary)]" />
          )}
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {kind === 'troubleshoot' ? t('inbox.troubleshoot') : t('inbox.flowsAudit')}
          </h3>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[var(--omni-text-muted)] hover:text-gray-700 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
        {loading ? (
          <div className="text-center py-8 text-[var(--omni-text-muted)]">
            {t('common.loading')}
          </div>
        ) : kind === 'troubleshoot' && troubleshoot ? (
          <>
            <div className="rounded-xl border border-[var(--omni-border)] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[var(--omni-text-muted)]">{t('inbox.channelLabel')}</span>
                <span className="font-semibold">
                  {troubleshoot.channel.name} ({troubleshoot.channel.kind})
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--omni-text-muted)]">
                  {t('inbox.replyWindowStatus')}
                </span>
                <span
                  className={clsx(
                    'inline-flex items-center gap-1 font-semibold',
                    troubleshoot.can_reply ? 'text-emerald-700' : 'text-amber-700'
                  )}
                >
                  {troubleshoot.can_reply ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5" />
                  )}
                  {troubleshoot.can_reply ? t('inbox.windowOpen') : t('inbox.windowClosed')}
                </span>
              </div>
            </div>

            <div>
              <h4 className="font-semibold text-[var(--omni-text-primary)] mb-2">
                {t('inbox.failedMessages')}
              </h4>
              {troubleshoot.failed_messages.length === 0 ? (
                <div className="text-[var(--omni-text-muted)]">{t('inbox.noFailedMessages')}</div>
              ) : (
                troubleshoot.failed_messages.map((fm) => (
                  <div
                    key={fm.id}
                    className="rounded-lg border border-red-200 bg-red-50/70 p-2.5 mb-2"
                  >
                    <div className="font-medium text-red-900">{fm.content}</div>
                    <div className="text-[11px] text-red-700 mt-1">
                      {fm.error || 'Delivery error'}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        ) : kind === 'flows-audit' && flowsAudit ? (
          <>
            {(flowsAudit.runs === null || Boolean(flowsAudit.runs?.length)) && (
              <ConversationRuns conversationId={conversationId} runs={flowsAudit.runs ?? null} />
            )}
            {flowsAudit.events.length > 0 ? (
              <ol className="space-y-2.5">
                {flowsAudit.events.map((ev) => (
                  <li
                    key={ev.id}
                    className="rounded-xl border border-[var(--omni-border)] p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-[var(--omni-primary)]">
                        {i18n.exists(`observe.event.${ev.event_type}`) && t(`observe.event.${ev.event_type}`)}
                      </span>
                      <span className="text-[10.5px] text-[var(--omni-text-muted)]">
                        {formatDateTime(ev.occurred_at)}
                      </span>
                    </div>
                    <p className="text-[var(--omni-text-primary)]">{conversationEventText(ev, t)}</p>
                  </li>
                ))}
              </ol>
            ) : (
              flowsAudit.runs !== null && !flowsAudit.runs?.length && (
                <div className="text-[var(--omni-text-muted)]">{t('inbox.noAuditEvents')}</div>
              )
            )}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
