import {
  Bot,
  Clock,
  Globe,
  Inbox,
  Mail,
  MessageCircle,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import clsx from 'clsx';
import { useInboxStore, type InboxScope, type InboxSort } from '@/stores/inbox.store';
import { LIST_ROWS } from '@/stores/liveList';
import type { InboxConversationSummary, InboxScopeCounts } from '@/app/api';
import { missingAttachmentFailedKey } from './MissingAttachmentNotice';
import { SentimentChip } from './SentimentChip';
import { SlaBadge } from '@/modules/sla/SlaBadge';
import { SlaListFilter } from '@/modules/sla/SlaListFilter';
import { WaitingLamp } from './WaitingLamp';
import { shortAge } from './relativeTime';

export interface InboxConversationListProps {
  onSelect: (id: number) => void;
  onFiltersChanged: () => void;
  onResetFilters: () => void;
  onOpenOutboundEmail: () => void;
  onOpenOutboundTemplate: () => void;
}

interface ScopeOption {
  value: InboxScope;
  labelKey: string;
  countKey: keyof InboxScopeCounts;
}

const ALL_SCOPE_OPTIONS: ScopeOption[] = [
  { value: 'my_assigned', labelKey: 'inbox.scopes.myAssigned', countKey: 'my_assigned' },
  { value: 'all_assigned', labelKey: 'inbox.scopes.allAssigned', countKey: 'all_assigned' },
  { value: 'my_snoozed', labelKey: 'inbox.scopes.mySnoozed', countKey: 'my_snoozed' },
  { value: 'all_snoozed', labelKey: 'inbox.scopes.allSnoozed', countKey: 'all_snoozed' },
  { value: 'unassigned', labelKey: 'inbox.scopes.unassigned', countKey: 'unassigned' },
  { value: 'my_resolved', labelKey: 'inbox.scopes.myResolved', countKey: 'my_resolved' },
  { value: 'all_resolved', labelKey: 'inbox.scopes.allResolved', countKey: 'all_resolved' },
  { value: 'with_bot', labelKey: 'inbox.scopes.withBot', countKey: 'with_bot' },
  { value: 'all', labelKey: 'inbox.scopes.all', countKey: 'all' },
];

function channelBadgeClass(kind: string): string {
  switch (kind) {
    case 'whatsapp_cloud':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'email':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'messenger':
    case 'facebook_comments':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'instagram_dm':
    case 'instagram_comments':
      return 'bg-pink-50 text-pink-700 border-pink-200';
    default:
      return 'bg-[var(--omni-tint)] text-[var(--omni-primary)] border-[var(--omni-tint-strong)]';
  }
}

function statusPillClass(conv: InboxConversationSummary): string {
  if (conv.is_bot_handled) return 'bg-indigo-50 text-indigo-700';
  if (conv.status === 'snoozed') return 'bg-amber-50 text-amber-700';
  if (conv.status === 'resolved') return 'bg-emerald-50 text-emerald-700';
  return 'bg-gray-100 text-[var(--omni-text-secondary)]';
}

export function InboxConversationList({
  onSelect,
  onFiltersChanged,
  onResetFilters,
  onOpenOutboundEmail,
  onOpenOutboundTemplate,
}: InboxConversationListProps) {
  const { t, i18n } = useTranslation();

  const {
    mode,
    scope,
    sort,
    selectedChannelId,
    fromAds,
    searchQuery,
    includeOlder,
    conversations: held,
    total,
    scopeCounts,
    historyCutoffAt,
    showAllFilters,
    listLoading,
    selectedId,
    channels,
    slaEnabled,
  } = useInboxStore(
    useShallow((s) => ({
      mode: s.mode,
      scope: s.scope,
      sort: s.sort,
      selectedChannelId: s.selectedChannelId,
      fromAds: s.fromAds,
      searchQuery: s.searchQuery,
      includeOlder: s.includeOlder,
      conversations: s.conversations,
      total: s.total,
      scopeCounts: s.scopeCounts,
      historyCutoffAt: s.historyCutoffAt,
      showAllFilters: s.showAllFilters,
      listLoading: s.listLoading,
      selectedId: s.selectedId,
      channels: s.channels,
      slaEnabled: s.slaEnabled,
    }))
  );

  const conversations = held.slice(0, LIST_ROWS);
  const isAiDesktop = mode === 'ai_desktop';

  const scopeOptions = isAiDesktop
    ? ALL_SCOPE_OPTIONS.filter((o) => o.value === 'with_bot')
    : !showAllFilters
      ? ALL_SCOPE_OPTIONS.filter((o) =>
          ['my_assigned', 'my_snoozed', 'my_resolved'].includes(o.value)
        )
      : ALL_SCOPE_OPTIONS;

  return (
    <aside
      data-testid="inbox-conversation-list"
      className="w-[320px] shrink-0 border-e border-[var(--omni-border)] bg-white flex flex-col min-h-0"
    >
      {/* Filters Header */}
      <div className="p-3 border-b border-[var(--omni-border)] space-y-2.5 shrink-0">
        <div className="flex items-center gap-2">
          <select
            data-testid="inbox-scope-select"
            value={isAiDesktop ? 'with_bot' : scope}
            disabled={isAiDesktop}
            className="flex-1 h-9 rounded-lg border border-[var(--omni-border)] bg-white px-2.5 text-xs font-semibold text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => {
              useInboxStore.setState({ scope: e.target.value as InboxScope, page: 1 });
              onFiltersChanged();
            }}
          >
            {scopeOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)} ({scopeCounts[opt.countKey] ?? 0})
              </option>
            ))}
          </select>

          <span
            data-testid="inbox-total-badge"
            className="h-9 px-2.5 rounded-lg bg-[var(--omni-tint)] text-[var(--omni-primary)] text-xs font-bold inline-flex items-center justify-center shrink-0"
          >
            {total}
          </span>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="h-3.5 w-3.5 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
          <input
            value={searchQuery}
            type="search"
            data-testid="inbox-search-input"
            placeholder={t('inbox.searchPlaceholder')}
            className="w-full h-8 ps-8 pe-3 rounded-lg border border-[var(--omni-border)] bg-[#F8FAFC] text-xs text-[var(--omni-text-primary)] placeholder:text-[var(--omni-text-muted)] focus:bg-white focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => {
              useInboxStore.setState({ searchQuery: e.target.value, page: 1 });
              onFiltersChanged();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onFiltersChanged();
            }}
          />
        </div>

        {/* Sort + Channel Row */}
        <div className="grid grid-cols-2 gap-2">
          <div className="relative">
            <SlidersHorizontal className="h-3 w-3 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-2 pointer-events-none" />
            <select
              data-testid="inbox-sort-select"
              value={sort}
              className="w-full h-8 ps-6 pe-2 rounded-lg border border-[var(--omni-border)] bg-white text-[11px] font-medium text-[var(--omni-text-secondary)] focus:outline-none focus:border-[var(--omni-primary)]"
              onChange={(e) => {
                useInboxStore.setState({ sort: e.target.value as InboxSort, page: 1 });
                onFiltersChanged();
              }}
            >
              <option value="latest_message">{t('inbox.sort.latestMessage')}</option>
              <option value="oldest_assigned">{t('inbox.sort.oldestAssigned')}</option>
              <option value="newest_assigned">{t('inbox.sort.newestAssigned')}</option>
              <option value="highest_priority">{t('inbox.sort.highestPriority')}</option>
              {slaEnabled && <option value="sla_due">{t('sla.sortDue')}</option>}
            </select>
          </div>

          <select
            data-testid="inbox-channel-select"
            value={selectedChannelId}
            className="w-full h-8 px-2 rounded-lg border border-[var(--omni-border)] bg-white text-[11px] font-medium text-[var(--omni-text-secondary)] focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => {
              useInboxStore.setState({ selectedChannelId: e.target.value, page: 1 });
              onFiltersChanged();
            }}
          >
            <option value="">{t('inbox.allChannels')}</option>
            {channels.map((ch) => (
              <option key={ch.id} value={String(ch.id)}>
                {ch.name}
              </option>
            ))}
          </select>
        </div>
        <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--omni-text-secondary)]">
          <input
            type="checkbox"
            data-testid="inbox-from-ads"
            checked={fromAds}
            onChange={(e) => {
              useInboxStore.setState({ fromAds: e.target.checked, page: 1 });
              onFiltersChanged();
            }}
          />
          {t('adSource.fromAds')}
        </label>
        {slaEnabled && <SlaListFilter onChange={onFiltersChanged} />}
      </div>

      {/* Conversations Scroll List */}
      <div className="flex-1 overflow-y-auto divide-y divide-[var(--omni-border)]">
        {listLoading && conversations.length === 0 ? (
          <div className="p-6 text-center text-xs text-[var(--omni-text-muted)]">
            {t('common.loading')}
          </div>
        ) : conversations.length === 0 ? (
          <div
            data-testid="inbox-list-empty"
            className="h-full flex flex-col items-center justify-center p-6 text-center"
          >
            <div className="h-14 w-14 rounded-2xl bg-[var(--omni-tint)] text-[var(--omni-primary)] flex items-center justify-center mb-3">
              <Inbox className="h-7 w-7" />
            </div>
            <h3 className="text-sm font-semibold text-[var(--omni-text-primary)] mb-1">
              {t('inbox.emptyListTitle')}
            </h3>
            <p className="text-xs text-[var(--omni-text-secondary)] mb-4 max-w-[240px]">
              {t('inbox.emptyListSubtitle')}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                data-testid="inbox-reset-filters-btn"
                className="h-8 px-3 rounded-lg border border-[var(--omni-border)] text-xs font-medium text-[var(--omni-text-primary)] hover:bg-gray-50 cursor-pointer"
                onClick={onResetFilters}
              >
                {t('inbox.resetFilters')}
              </button>
              <button
                type="button"
                className="h-8 px-3 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-medium hover:bg-[var(--omni-primary-dark)] cursor-pointer"
                onClick={onOpenOutboundEmail}
              >
                {t('inbox.outboundEmail')}
              </button>
            </div>
          </div>
        ) : (
          conversations.map((conv) => (
            <button
              key={conv.id}
              type="button"
              data-testid={`conversation-item-${conv.id}`}
              className={clsx(
                'relative w-full text-start ps-[18px] pe-3.5 py-3 transition-colors cursor-pointer block',
                selectedId === conv.id
                  ? 'bg-[var(--omni-tint-strong)]'
                  : 'bg-white hover:bg-[#F8FAFC]'
              )}
              aria-current={selectedId === conv.id || undefined}
              onClick={() => onSelect(conv.id)}
            >
              {conv.waiting_since && (
                <WaitingLamp since={conv.waiting_since} fullAt={conv.sla?.answer_due_at ?? conv.sla?.due_at} />
              )}
              <div className="flex items-start gap-2.5">
                <span className="h-9 w-9 rounded-full bg-[var(--omni-primary)]/12 text-[var(--omni-primary)] text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                  {conv.contact?.initials || 'U'}
                </span>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--omni-text-primary)] truncate">
                      {conv.contact?.name || t('inbox.unknownVisitor')}
                    </span>
                    <span className="text-[11px] text-[var(--omni-text-muted)] shrink-0">
                      {shortAge(conv.last_activity_at || conv.created_at, i18n.language) || t('inbox.justNow')}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <p className="text-xs text-[var(--omni-text-secondary)] truncate">
                      {conv.last_message?.content ||
                        (conv.last_message?.missing_attachment_type
                          ? t(missingAttachmentFailedKey(conv.last_message.missing_attachment_type))
                          : t('inbox.noMessagesYet'))}
                    </p>
                    {conv.unread_count > 0 && (
                      <span
                        data-testid={`unread-count-${conv.id}`}
                        className="min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--omni-primary)] text-white text-[10px] font-bold inline-flex items-center justify-center shrink-0"
                      >
                        {conv.unread_count}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center flex-wrap gap-1.5 mt-2">
                    <span
                      className={clsx(
                        'inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium',
                        channelBadgeClass(conv.channel.kind)
                      )}
                    >
                      {conv.channel.kind === 'email' ? (
                        <Mail className="h-2.5 w-2.5" />
                      ) : conv.channel.kind === 'whatsapp_cloud' ? (
                        <MessageCircle className="h-2.5 w-2.5" />
                      ) : (
                        <Globe className="h-2.5 w-2.5" />
                      )}
                      <span className="truncate max-w-[96px]">{conv.channel.name}</span>
                    </span>

                    {(conv.is_bot_handled || conv.status !== 'open') && (
                      <span
                        className={clsx(
                          'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium',
                          statusPillClass(conv)
                        )}
                      >
                        {conv.is_bot_handled ? (
                          <Bot className="h-2.5 w-2.5" />
                        ) : conv.status === 'snoozed' ? (
                          <Clock className="h-2.5 w-2.5" />
                        ) : null}
                        <span>
                          {conv.is_bot_handled
                            ? t('inbox.statusBot')
                            : t(`inbox.statuses.${conv.status}`)}
                        </span>
                      </span>
                    )}

                    {conv.sla && <SlaBadge clock={conv.sla} />}

                    <SentimentChip sentiment={conv.sentiment} compact />

                    {conv.from_ad && (
                      <span data-testid={`from-ad-${conv.id}`} className="px-1.5 py-0.5 rounded border text-[10px] font-medium">
                        {t('adSource.ad')}
                      </span>
                    )}

                    {conv.labels.slice(0, 2).map((lbl) => (
                      <span
                        key={lbl.slug}
                        className="inline-flex items-center gap-1 text-[10px] text-[var(--omni-text-secondary)]"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: lbl.color }}
                        />
                        <span className="truncate max-w-[68px]">{lbl.title}</span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </button>
          ))
        )}
      </div>

      {/* Older history link */}
      {historyCutoffAt && !includeOlder && (
        <div className="px-3 py-2 border-t border-[var(--omni-border)] bg-[#F8FAFC] text-center shrink-0">
          <button
            type="button"
            data-testid="inbox-show-older-btn"
            className="text-[11px] font-medium text-[var(--omni-primary)] hover:underline cursor-pointer"
            onClick={() => {
              useInboxStore.setState({ includeOlder: true });
              onFiltersChanged();
            }}
          >
            {t('inbox.showOlderConversations')}
          </button>
        </div>
      )}

      {/* Sticky Outbound Footer */}
      <div
        data-testid="inbox-list-footer"
        className="grid grid-cols-2 border-t border-[var(--omni-border)] bg-white shrink-0"
      >
        <button
          type="button"
          data-testid="btn-outbound-email"
          className="py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-[11px] font-medium text-[var(--omni-text-secondary)] hover:bg-[#F8FAFC] hover:text-[var(--omni-primary)] transition-colors cursor-pointer border-e border-[var(--omni-border)]"
          onClick={onOpenOutboundEmail}
        >
          <Mail className="h-4 w-4 text-[var(--omni-primary)]" />
          <span className="truncate">{t('inbox.sendAnEmail')}</span>
        </button>

        <button
          type="button"
          data-testid="btn-outbound-template"
          className="py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-[11px] font-medium text-[var(--omni-text-secondary)] hover:bg-[#F8FAFC] hover:text-emerald-700 transition-colors cursor-pointer"
          onClick={onOpenOutboundTemplate}
        >
          <MessageCircle className="h-4 w-4 text-emerald-600" />
          <span className="truncate">{t('inbox.sendTemplateFooter')}</span>
        </button>
      </div>
    </aside>
  );
}
