import { useEffect, useRef } from 'react';
import { Inbox, Mail, MessageCircle, Search, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useInboxStore, type InboxScope, type InboxSort } from '@/stores/inbox.store';
import type { InboxScopeCounts } from '@/app/api';
import { InboxConversationRow } from './InboxConversationRow';
import { LoadFailed } from '@/design-system/LoadFailed';
import { SlaListFilter } from '@/modules/sla/SlaListFilter';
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

/** About six rows: the next ones are there before the reader is. */
const NEAR_END_PX = 600;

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
    shownRows,
    moreLoading,
    moreFailed,
    listError,
    filterKey,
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
      shownRows: s.shownRows,
      moreLoading: s.moreLoading,
      moreFailed: s.moreFailed,
      listError: s.listError,
      filterKey: [s.mode, s.scope, s.sort, s.selectedChannelId, s.selectedLabel, s.fromAds, s.slaFilter, s.searchQuery, s.includeOlder].join('|'),
    }))
  );

  const conversations = held.slice(0, shownRows);
  const rowsBox = useRef<HTMLDivElement | null>(null);

  function goOn(): void {
    const box = rowsBox.current;
    if (!box || box.clientHeight === 0) return;
    if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX) useInboxStore.getState().showMoreRows();
  }

  function followReader(): void {
    if (rowsBox.current?.scrollTop === 0) useInboxStore.getState().showFirstRows();
    else goOn();
  }

  // A reader who waits at the end gets the page when it comes, and a tall screen is filled.
  useEffect(goOn, [held.length, shownRows, listLoading]);

  // Another filter is another list.
  useEffect(() => {
    if (rowsBox.current) rowsBox.current.scrollTop = 0;
    useInboxStore.getState().showFirstRows();
  }, [filterKey]);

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
      className="w-[320px] max-lg:w-full shrink-0 border-e border-[var(--omni-border)] bg-white flex flex-col min-h-0"
    >
      {/* Filters Header */}
      <div className="p-3 border-b border-[var(--omni-border)] space-y-2.5 shrink-0">
        <div className="flex items-center gap-2">
          <select
            data-testid="inbox-scope-select"
            aria-label={t('contacts.tabs.conversations')}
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
            aria-label={t('inbox.searchPlaceholder')}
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
              aria-label={t('helpCenter.fields.order')}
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
            aria-label={t('channels.breadcrumbChannel')}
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
      <div
        ref={rowsBox}
        data-testid="inbox-list-rows"
        tabIndex={-1}
        className="flex-1 overflow-y-auto divide-y divide-[var(--omni-border)]"
        onScroll={followReader}
      >
        {listError && !listLoading && (
          <LoadFailed className="p-4 text-center" onRetry={() => void useInboxStore.getState().fetchConversations(true)} />
        )}
        {listError && conversations.length === 0 ? null : listLoading && conversations.length === 0 ? (
          <div role="status" className="p-6 text-center text-xs text-[var(--omni-text-muted)]">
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
          <>
            {conversations.map((conv) => (
              <InboxConversationRow
                key={conv.id}
                conv={conv}
                age={shortAge(conv.last_activity_at || conv.created_at, i18n.language) || t('inbox.justNow')}
                selected={selectedId === conv.id}
                onSelect={onSelect}
              />
            ))}
            {moreFailed ? (
              <div className="p-3 text-center">
                <button
                  type="button"
                  className="h-8 px-3 rounded-lg border border-[var(--omni-border)] text-xs font-medium text-[var(--omni-text-primary)] hover:bg-gray-50 cursor-pointer"
                  onClick={() => {
                    // The button goes: the focus stays in the list.
                    rowsBox.current?.focus();
                    void useInboxStore.getState().loadNextPage();
                  }}
                >
                  {t('aiQuality.loadMore')}
                </button>
              </div>
            ) : moreLoading && held.length <= shownRows ? (
              <div role="status" className="p-3 text-center text-xs text-[var(--omni-text-muted)]">{t('common.loading')}</div>
            ) : null}
          </>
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
