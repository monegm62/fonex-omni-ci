import { useState } from 'react';
import {
  Activity,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  MoreVertical,
  RotateCcw,
  Ticket,
  UserPlus,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { hasRole } from '@/app/navigation';
import { SentimentChip } from './SentimentChip';
import { SlaBadge } from '@/modules/sla/SlaBadge';
import { useDismissable } from '@/modules/reports/components/useDismissable';

export interface InboxConversationHeaderProps {
  onJoin: () => void;
  onOpenTransfer: () => void;
  onSnooze: (isoUntil: string) => void;
  onUnsnooze: () => void;
  onResolve: () => void;
  onResolveWithTicket: () => void;
  onReopen: () => void;
  onExport: (fmt: 'txt' | 'json' | 'csv', includeInternal: boolean) => void;
  onOpenTroubleshoot: () => void;
  onOpenFlowsAudit: () => void;
  onOpenCreateTicket: () => void;
}

export function InboxConversationHeader({
  onJoin,
  onOpenTransfer,
  onSnooze,
  onUnsnooze,
  onResolve,
  onResolveWithTicket,
  onReopen,
  onExport,
  onOpenTroubleshoot,
  onOpenFlowsAudit,
  onOpenCreateTicket,
}: InboxConversationHeaderProps) {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const conv = useInboxStore((s) => s.activeConversation);
  const updateActiveSentiment = useInboxStore((s) => s.updateActiveSentiment);

  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const [resolveMenuOpen, setResolveMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const snooze = useDismissable(snoozeMenuOpen, () => setSnoozeMenuOpen(false));
  const resolve = useDismissable(resolveMenuOpen, () => setResolveMenuOpen(false));
  const more = useDismissable(moreMenuOpen, () => setMoreMenuOpen(false));
  const [customSnoozeAt, setCustomSnoozeAt] = useState('');
  const [exportIncludeInternal, setExportIncludeInternal] = useState(false);

  if (!conv) return null;

  const canSupervise = hasRole(role, 'supervisor');

  function closeMenus(): void {
    setSnoozeMenuOpen(false);
    setResolveMenuOpen(false);
    setMoreMenuOpen(false);
  }

  function triggerSnoozeMinutes(minutes: number): void {
    closeMenus();
    const target = new Date(Date.now() + minutes * 60_000).toISOString();
    onSnooze(target);
  }

  function triggerTomorrowMorning(): void {
    closeMenus();
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    onSnooze(d.toISOString());
  }

  function triggerCustomSnooze(): void {
    if (!customSnoozeAt) return;
    closeMenus();
    onSnooze(new Date(customSnoozeAt).toISOString());
    setCustomSnoozeAt('');
  }

  function triggerExport(fmt: 'txt' | 'json' | 'csv'): void {
    closeMenus();
    onExport(fmt, canSupervise && exportIncludeInternal);
  }

  return (
    <header
      data-testid="inbox-conversation-header"
      className="relative z-20 bg-white border-b border-[var(--omni-border)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 shrink-0"
    >
      {/* Leading: Contact identity + Channel & Workgroup badges */}
      <div className="relative z-30 flex flex-1 items-center gap-2.5 min-w-[min(100%,260px)]">
        <span className="h-9 w-9 rounded-full bg-[var(--omni-primary)]/12 text-[var(--omni-primary)] text-xs font-bold inline-flex items-center justify-center shrink-0">
          {conv.contact?.initials || 'U'}
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h2 dir="auto" className="text-sm font-bold text-[var(--omni-text-primary)] truncate">
              {conv.contact?.name || t('inbox.unknownVisitor')}
            </h2>
            <span className="text-xs font-mono text-[var(--omni-text-muted)] shrink-0">
              #{conv.display_id}
            </span>
          </div>
          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
            <span dir="auto" className="text-[11px] font-medium text-[var(--omni-primary)] truncate max-w-[140px]">
              {conv.channel.name}
            </span>
            {conv.workgroup && (
              <>
                <span className="text-[11px] text-[var(--omni-text-muted)]">·</span>
                <span dir="auto" className="text-[11px] text-[var(--omni-text-secondary)] truncate max-w-[150px]">
                  {conv.workgroup.name}
                </span>
              </>
            )}
            {conv.assignee && (
              <>
                <span className="text-[11px] text-[var(--omni-text-muted)]">·</span>
                <span dir="auto" className="text-[11px] text-emerald-700 font-medium truncate max-w-[120px]">
                  {conv.assignee.name}
                </span>
              </>
            )}
            {conv.sla && <SlaBadge clock={conv.sla} />}
            <SentimentChip
              sentiment={conv.sentiment}
              interactive
              compact
              canEdit={role !== 'collaborator'}
              onCorrect={updateActiveSentiment}
            />
          </div>
        </div>
      </div>

      {/* Trailing: Action Bar. Below `lg` a menu opens under the header, not its button: there it fits. */}
      <div className="ms-auto flex flex-wrap items-center justify-end gap-1.5">
        {conv.can_join && (
          <button
            type="button"
            data-testid="btn-join-conversation"
            className="whitespace-nowrap h-8 px-3 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            onClick={onJoin}
          >
            <UserPlus className="h-3.5 w-3.5" />
            <span>{t('inbox.joinConversation')}</span>
          </button>
        )}

        {conv.can_write && (
          <button
            type="button"
            data-testid="btn-open-transfer"
            className="whitespace-nowrap h-8 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white hover:bg-gray-50 text-xs font-medium text-[var(--omni-text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
            onClick={onOpenTransfer}
          >
            <ArrowRightLeft className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{t('inbox.transfer')}</span>
          </button>
        )}

        {conv.can_write && (
          <div ref={snooze.containerRef} className="lg:relative">
            {conv.status === 'snoozed' ? (
              <button
                type="button"
                data-testid="btn-unsnooze"
                className="whitespace-nowrap h-8 px-2.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-xs font-medium text-amber-800 inline-flex items-center gap-1.5 cursor-pointer"
                onClick={onUnsnooze}
              >
                <Clock className="h-3.5 w-3.5" />
                <span>{t('inbox.unsnooze')}</span>
              </button>
            ) : (
              <button
                ref={snooze.triggerRef}
                type="button"
                aria-expanded={snoozeMenuOpen}
                data-testid="btn-snooze-menu"
                className="whitespace-nowrap h-8 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white hover:bg-gray-50 text-xs font-medium text-[var(--omni-text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                onClick={() => setSnoozeMenuOpen((v) => !v)}
              >
                <Clock className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{t('inbox.snooze')}</span>
              </button>
            )}

            {snoozeMenuOpen && (
              <div
                data-testid="snooze-dropdown"
                className="absolute top-[calc(100%+6px)] end-0 max-lg:end-3 w-56 rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-2 z-40 space-y-1"
              >
                <button
                  type="button"
                  data-testid="snooze-15m"
                  className="w-full text-start px-2.5 py-1.5 rounded text-xs hover:bg-gray-50 cursor-pointer"
                  onClick={() => triggerSnoozeMinutes(15)}
                >
                  {t('inbox.snooze15m')}
                </button>
                <button
                  type="button"
                  data-testid="snooze-1h"
                  className="w-full text-start px-2.5 py-1.5 rounded text-xs hover:bg-gray-50 cursor-pointer"
                  onClick={() => triggerSnoozeMinutes(60)}
                >
                  {t('inbox.snooze1h')}
                </button>
                <button
                  type="button"
                  data-testid="snooze-tomorrow"
                  className="w-full text-start px-2.5 py-1.5 rounded text-xs hover:bg-gray-50 cursor-pointer"
                  onClick={triggerTomorrowMorning}
                >
                  {t('inbox.snoozeTomorrow')}
                </button>
                <div className="pt-1.5 mt-1 border-t border-[var(--omni-border)] flex items-center gap-1">
                  <input
                    aria-label={t('inbox.snooze')}
                    value={customSnoozeAt}
                    type="datetime-local"
                    className="flex-1 h-7 px-1.5 rounded border border-[var(--omni-border)] text-[11px]"
                    onChange={(e) => setCustomSnoozeAt(e.target.value)}
                  />
                  <button
                    type="button"
                    className="h-7 px-2 rounded bg-[var(--omni-primary)] text-white text-[11px] font-medium cursor-pointer"
                    onClick={triggerCustomSnooze}
                  >
                    {t('common.apply')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {conv.can_write && (
          <div ref={resolve.containerRef} className="lg:relative">
            {conv.status === 'resolved' ? (
              <button
                type="button"
                data-testid="btn-reopen"
                className="whitespace-nowrap h-8 px-3 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold text-emerald-800 inline-flex items-center gap-1.5 cursor-pointer"
                onClick={onReopen}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t('inbox.reopen')}</span>
              </button>
            ) : (
              <div className="inline-flex rounded-lg overflow-hidden border border-[var(--omni-primary)]">
                <button
                  type="button"
                  data-testid="btn-resolve"
                  className="whitespace-nowrap h-8 px-3 bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  onClick={onResolve}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>{t('inbox.resolve')}</span>
                </button>
                <button
                  ref={resolve.triggerRef}
                  type="button"
                  aria-expanded={resolveMenuOpen}
                  data-testid="btn-resolve-dropdown"
                  aria-label={t('common.moreActions')}
                  className="whitespace-nowrap h-8 px-1.5 bg-[var(--omni-primary-dark)] hover:opacity-90 text-white inline-flex items-center cursor-pointer"
                  onClick={() => setResolveMenuOpen((v) => !v)}
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {resolveMenuOpen && (
              <div
                data-testid="resolve-dropdown-menu"
                className="absolute top-[calc(100%+6px)] end-0 max-lg:end-3 w-52 rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-1.5 z-40"
              >
                <button
                  type="button"
                  data-testid="btn-resolve-and-ticket"
                  className="w-full text-start px-2.5 py-2 rounded text-xs font-medium text-[var(--omni-text-primary)] hover:bg-gray-50 flex items-center gap-2 cursor-pointer"
                  onClick={() => {
                    closeMenus();
                    onResolveWithTicket();
                  }}
                >
                  <Ticket className="h-3.5 w-3.5 text-[var(--omni-primary)]" />
                  <span>{t('inbox.resolveAndCreateTicket')}</span>
                </button>
              </div>
            )}
          </div>
        )}

        <div ref={more.containerRef} className="lg:relative">
          <button
            ref={more.triggerRef}
            type="button"
            aria-expanded={moreMenuOpen}
            data-testid="btn-conv-more"
            aria-label={t('inbox.moreActions')}
            className="h-8 w-8 rounded-lg border border-[var(--omni-border)] bg-white hover:bg-gray-50 inline-flex items-center justify-center cursor-pointer"
            onClick={() => setMoreMenuOpen((v) => !v)}
          >
            <MoreVertical className="h-4 w-4 text-[var(--omni-text-secondary)]" />
          </button>

          {moreMenuOpen && (
            <div
              data-testid="conv-more-menu"
              className="absolute top-[calc(100%+6px)] end-0 max-lg:end-3 w-60 rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-2 z-40 space-y-1"
            >
              <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--omni-text-muted)]">
                {t('inbox.exportTranscript')}
              </div>
              {canSupervise && (
                <label className="flex items-center gap-2 px-2 py-1 text-[11px] text-[var(--omni-text-secondary)] cursor-pointer">
                  <input
                    checked={exportIncludeInternal}
                    type="checkbox"
                    className="rounded border-gray-300"
                    onChange={(e) => setExportIncludeInternal(e.target.checked)}
                  />
                  <span>{t('inbox.exportIncludeInternal')}</span>
                </label>
              )}
              <div className="grid grid-cols-3 gap-1 px-1 pb-1.5 border-b border-[var(--omni-border)]">
                <button
                  type="button"
                  data-testid="btn-export-txt"
                  className="h-7 rounded border border-[var(--omni-border)] text-[11px] font-medium hover:bg-gray-50 inline-flex items-center justify-center gap-1 cursor-pointer"
                  onClick={() => triggerExport('txt')}
                >
                  <Download className="h-3 w-3" /> TXT
                </button>
                <button
                  type="button"
                  data-testid="btn-export-json"
                  className="h-7 rounded border border-[var(--omni-border)] text-[11px] font-medium hover:bg-gray-50 inline-flex items-center justify-center gap-1 cursor-pointer"
                  onClick={() => triggerExport('json')}
                >
                  <Download className="h-3 w-3" /> JSON
                </button>
                <button
                  type="button"
                  data-testid="btn-export-csv"
                  className="h-7 rounded border border-[var(--omni-border)] text-[11px] font-medium hover:bg-gray-50 inline-flex items-center justify-center gap-1 cursor-pointer"
                  onClick={() => triggerExport('csv')}
                >
                  <Download className="h-3 w-3" /> CSV
                </button>
              </div>

              <button
                type="button"
                data-testid="btn-open-troubleshoot"
                className="w-full text-start px-2.5 py-1.5 rounded text-xs hover:bg-gray-50 flex items-center gap-2 cursor-pointer"
                onClick={() => {
                  closeMenus();
                  onOpenTroubleshoot();
                }}
              >
                <Wrench className="h-3.5 w-3.5 text-[var(--omni-text-secondary)]" />
                <span>{t('inbox.troubleshoot')}</span>
              </button>

              <button
                type="button"
                data-testid="btn-open-flows-audit"
                className="w-full text-start px-2.5 py-1.5 rounded text-xs hover:bg-gray-50 flex items-center gap-2 cursor-pointer"
                onClick={() => {
                  closeMenus();
                  onOpenFlowsAudit();
                }}
              >
                <Activity className="h-3.5 w-3.5 text-[var(--omni-text-secondary)]" />
                <span>{t('inbox.flowsAudit')}</span>
              </button>

              {conv.can_write && (
                <button
                  type="button"
                  data-testid="btn-menu-create-ticket"
                  className="w-full text-start px-2.5 py-1.5 rounded text-xs hover:bg-gray-50 flex items-center gap-2 cursor-pointer"
                  onClick={() => {
                    closeMenus();
                    onOpenCreateTicket();
                  }}
                >
                  <Ticket className="h-3.5 w-3.5 text-[var(--omni-primary)]" />
                  <span>{t('inbox.createTicket')}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
