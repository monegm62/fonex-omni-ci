import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Download, Eye, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AuditLogItem } from '@/app/api';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import {
  KNOWN_AUDIT_ACTIONS,
  TARGET_TYPE_KEYS,
  extractTargetName,
  formatMetadataEntries,
  humanizeAuditAction,
} from './auditActions';

const PER_PAGE = 20;

const INPUT_CLASS =
  'w-full h-10 rounded-lg border border-[#D0D5DD] bg-white px-3 text-sm text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)]';

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function formatInTimezone(iso: string, timeZone: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
      timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

export function AuditLogView() {
  const { t, i18n } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const activeWsTimezone = useAuthStore((s) => s.activeWorkspace?.timezone) || 'Africa/Cairo';

  const [actorDraft, setActorDraft] = useState('');
  const [actionDraft, setActionDraft] = useState('');
  const [fromDraft, setFromDraft] = useState('');
  const [toDraft, setToDraft] = useState('');

  const [appliedFilters, setAppliedFilters] = useState({
    actor: '',
    action: '',
    from: '',
    to: '',
  });
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [responseTimezone, setResponseTimezone] = useState(activeWsTimezone);
  const [availableActions, setAvailableActions] = useState<string[]>([...KNOWN_AUDIT_ACTIONS]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [selected, setSelected] = useState<AuditLogItem | null>(null);
  const requestIdRef = useRef(0);

  const actionLabel = useCallback(
    (action: string): string => {
      const key = `auditLog.actions.${action}`;
      if (i18n.exists(key)) return t(key);
      return humanizeAuditAction(action);
    },
    [i18n, t]
  );

  // F11: plain-word target label (e.g. "User: Salma"), never raw "Omni::WorkspaceMembership #20".
  const targetLabel = useCallback(
    (row: AuditLogItem): string => {
      if (!row.target_type) return '—';
      const mappedKey = TARGET_TYPE_KEYS[row.target_type];
      const kindLabel = mappedKey
        ? t(`auditLog.targets.${mappedKey}`)
        : humanizeAuditAction(row.target_type.replace(/^Omni::/, ''));
      const name = extractTargetName(row.metadata);
      if (name) return `${kindLabel}: ${name}`;
      return row.target_id ? `${kindLabel} #${row.target_id}` : kindLabel;
    },
    [t]
  );

  const fetchLogs = useCallback(
    async (targetPage: number, filters: typeof appliedFilters) => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      setLoadError(false);
      try {
        const res = await useAuthStore.getState().api.listAuditLogs({
          actor: filters.actor || undefined,
          action: filters.action || undefined,
          from: filters.from || undefined,
          to: filters.to || undefined,
          page: targetPage,
          per_page: PER_PAGE,
        });
        if (requestId !== requestIdRef.current) return;
        setItems(res.audit_logs ?? []);
        setTotal(res.total ?? 0);
        if (res.timezone) setResponseTimezone(res.timezone);
        if (res.actions && res.actions.length > 0) {
          const merged = Array.from(new Set([...KNOWN_AUDIT_ACTIONS, ...res.actions])).sort();
          setAvailableActions(merged);
        }
      } catch {
        if (requestId === requestIdRef.current) setLoadError(true);
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void fetchLogs(page, appliedFilters);
  }, [page, appliedFilters, fetchLogs]);

  function handleApply(e: FormEvent): void {
    e.preventDefault();
    setPage(1);
    setAppliedFilters({
      actor: actorDraft.trim(),
      action: actionDraft,
      from: fromDraft,
      to: toDraft,
    });
  }

  function handleReset(): void {
    setActorDraft('');
    setActionDraft('');
    setFromDraft('');
    setToDraft('');
    setPage(1);
    setAppliedFilters({ actor: '', action: '', from: '', to: '' });
  }

  async function handleExport(): Promise<void> {
    if (exporting) return;
    setExporting(true);
    setExportError(false);
    try {
      const res = await useAuthStore.getState().api.exportAuditLogs({
        actor: appliedFilters.actor || undefined,
        action: appliedFilters.action || undefined,
        from: appliedFilters.from || undefined,
        to: appliedFilters.to || undefined,
      });
      saveBlob(res.blob, res.filename);
      pushToast({ type: 'success', title: t('auditLog.exportSuccess') });
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));
  const hasFilters = Boolean(
    appliedFilters.actor || appliedFilters.action || appliedFilters.from || appliedFilters.to
  );

  return (
    <div className="space-y-5" data-testid="audit-log-view">
      {/* F14 + F15: single title at top with (i) InfoTip beside it; buttons wrap cleanly at 375 px */}
      <div className="rounded-[12px] bg-white border border-[var(--omni-border)] px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-lg font-bold text-[var(--omni-primary)] truncate">
            {t('auditLog.title')}
          </h1>
          <InfoTip text={t('auditLog.info')} testId="audit-log-info" />
        </div>
        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <OmniButton
            variant="secondary"
            data-testid="audit-refresh-btn"
            onClick={() => void fetchLogs(page, appliedFilters)}
          >
            <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('app.refresh')}</span>
          </OmniButton>
          <OmniButton
            variant="primary"
            data-testid="audit-export-btn"
            disabled={exporting}
            onClick={() => void handleExport()}
          >
            <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('auditLog.exportNow')}</span>
          </OmniButton>
        </div>
      </div>

      {exportError && (
        <div
          role="alert"
          data-testid="audit-export-error"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-[var(--omni-danger)]"
        >
          {t('auditLog.exportError')}
        </div>
      )}

      <OmniCard>
        <form onSubmit={handleApply} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          <input
            type="text"
            data-testid="audit-filter-actor"
            aria-label={t('auditLog.actor')}
            placeholder={t('auditLog.actorPlaceholder')}
            className={INPUT_CLASS}
            value={actorDraft}
            onChange={(e) => setActorDraft(e.target.value)}
          />

          <select
            data-testid="audit-filter-action"
            aria-label={t('auditLog.actionType')}
            className={INPUT_CLASS}
            value={actionDraft}
            onChange={(e) => setActionDraft(e.target.value)}
          >
            <option value="">{t('auditLog.allActions')}</option>
            {availableActions.map((act) => (
              <option key={act} value={act}>
                {actionLabel(act)}
              </option>
            ))}
          </select>

          <input
            type="date"
            dir="ltr"
            data-testid="audit-filter-from"
            aria-label={t('auditLog.fromDate')}
            className={INPUT_CLASS}
            value={fromDraft}
            onChange={(e) => setFromDraft(e.target.value)}
          />

          <input
            type="date"
            dir="ltr"
            data-testid="audit-filter-to"
            aria-label={t('auditLog.toDate')}
            className={INPUT_CLASS}
            value={toDraft}
            onChange={(e) => setToDraft(e.target.value)}
          />

          <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap justify-end gap-2">
            <OmniButton
              type="button"
              variant="secondary"
              data-testid="audit-reset-btn"
              onClick={handleReset}
            >
              {t('auditLog.resetFilter')}
            </OmniButton>
            <OmniButton type="submit" data-testid="audit-apply-btn">
              {t('auditLog.applyFilter')}
            </OmniButton>
          </div>
        </form>

        {loadError ? (
          <div
            role="alert"
            data-testid="audit-load-error"
            className="py-8 text-center text-sm text-[var(--omni-danger)]"
          >
            {t('auditLog.loadError')}
          </div>
        ) : loading && items.length === 0 ? (
          <div className="py-10 text-center text-sm text-[var(--omni-text-secondary)]">
            {t('app.loading')}
          </div>
        ) : items.length === 0 ? (
          <div
            data-testid="audit-empty-state"
            className="py-10 text-center text-sm text-[var(--omni-text-secondary)]"
          >
            {hasFilters ? t('auditLog.emptyFiltered') : t('auditLog.empty')}
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-start border-collapse text-sm" data-testid="audit-log-table">
                <thead>
                  <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-xs font-semibold">
                    <th className="py-3 px-4 text-start">{t('auditLog.time')}</th>
                    <th className="py-3 px-4 text-start">{t('auditLog.actor')}</th>
                    <th className="py-3 px-4 text-start">{t('auditLog.action')}</th>
                    <th className="py-3 px-4 text-start">{t('auditLog.target')}</th>
                    <th className="py-3 px-4 text-end">{t('auditLog.details')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((row) => (
                    <tr key={row.id} data-testid={`audit-row-${row.id}`} className="hover:bg-slate-50">
                      <td className="py-3 px-4 whitespace-nowrap text-xs text-[var(--omni-text-secondary)]">
                        {formatInTimezone(row.created_at, responseTimezone, i18n.language)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-[var(--omni-text-primary)]">
                          {row.actor_name ||
                            row.actor_email ||
                            (row.actor_user_id ? `#${row.actor_user_id}` : t('auditLog.systemActor'))}
                        </div>
                        {row.actor_email && row.actor_name && (
                          <div className="text-xs text-[var(--omni-text-muted)]">{row.actor_email}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-medium text-[var(--omni-text-primary)]" data-testid={`audit-action-${row.id}`}>
                        {actionLabel(row.action)}
                      </td>
                      <td className="py-3 px-4 text-xs text-[var(--omni-text-secondary)]" data-testid={`audit-target-${row.id}`}>
                        {targetLabel(row)}
                      </td>
                      <td className="py-3 px-4 text-end">
                        <OmniButton
                          variant="secondary"
                          data-testid={`audit-details-btn-${row.id}`}
                          onClick={() => setSelected(row)}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t('auditLog.details')}</span>
                        </OmniButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* F15: Mobile card layout (375 px) */}
            <div className="md:hidden space-y-3" data-testid="audit-mobile-cards">
              {items.map((row) => (
                <div
                  key={row.id}
                  className="rounded-lg border border-[var(--omni-border)] p-3.5 space-y-1.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-[var(--omni-text-primary)]">
                      {actionLabel(row.action)}
                    </span>
                    <OmniButton variant="secondary" onClick={() => setSelected(row)}>
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('auditLog.details')}</span>
                    </OmniButton>
                  </div>
                  <div className="text-[var(--omni-text-secondary)]">
                    {row.actor_name || row.actor_email || t('auditLog.systemActor')} · {targetLabel(row)}
                  </div>
                  <div className="text-[11px] text-[var(--omni-text-muted)]">
                    {formatInTimezone(row.created_at, responseTimezone, i18n.language)}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {total > 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--omni-text-secondary)]">
            <span data-testid="audit-pagination-summary">
              {t('auditLog.paginationSummary', { page, totalPages, total })}
            </span>
            <div className="flex gap-2">
              <OmniButton
                variant="secondary"
                data-testid="audit-prev-page"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t('auditLog.previous')}
              </OmniButton>
              <OmniButton
                variant="secondary"
                data-testid="audit-next-page"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                {t('auditLog.next')}
              </OmniButton>
            </div>
          </div>
        )}
      </OmniCard>

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        variant="drawer"
        testId="audit-details-drawer"
        ariaLabel={t('auditLog.details')}
        overlayClassName="bg-black/40"
        panelClassName="w-full max-w-md bg-white h-full shadow-2xl border-s border-[#E5E7EB] flex flex-col"
      >
        {selected && (
          <>
            <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
                {actionLabel(selected.action)}
              </h3>
              <button
                type="button"
                aria-label={t('app.close')}
                className="p-1.5 rounded-md text-[#6B7280] hover:bg-gray-100 cursor-pointer"
                onClick={() => setSelected(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div>
                <div className="font-medium text-[var(--omni-text-secondary)]">{t('auditLog.time')}</div>
                <div className="mt-0.5 text-[var(--omni-text-primary)]">
                  {formatInTimezone(selected.created_at, responseTimezone, i18n.language)}
                </div>
              </div>
              <div>
                <div className="font-medium text-[var(--omni-text-secondary)]">{t('auditLog.actor')}</div>
                <div className="mt-0.5 text-[var(--omni-text-primary)]">
                  {selected.actor_name || selected.actor_email || t('auditLog.systemActor')}
                  {selected.actor_email && selected.actor_name ? ` (${selected.actor_email})` : ''}
                </div>
              </div>
              <div>
                <div className="font-medium text-[var(--omni-text-secondary)]">{t('auditLog.target')}</div>
                <div className="mt-0.5 text-[var(--omni-text-primary)]">
                  {targetLabel(selected)}
                </div>
              </div>
              <div>
                <div className="font-medium text-[var(--omni-text-secondary)]">{t('auditLog.ipAddress')}</div>
                <div className="mt-0.5 text-[var(--omni-text-primary)]" dir="ltr">
                  {selected.ip_address || '—'}
                </div>
              </div>
              <div>
                <div className="font-medium text-[var(--omni-text-secondary)]">{t('auditLog.userAgent')}</div>
                <div className="mt-0.5 text-[var(--omni-text-primary)] break-all" dir="ltr">
                  {selected.user_agent || '—'}
                </div>
              </div>
              <div>
                <div className="font-medium text-[var(--omni-text-secondary)] mb-1.5">
                  {t('auditLog.metadata')}
                </div>
                {formatMetadataEntries(selected.metadata, t).length === 0 ? (
                  <p className="text-[var(--omni-text-muted)]">—</p>
                ) : (
                  <dl
                    data-testid="audit-metadata-list"
                    className="rounded-lg bg-slate-50 border border-[var(--omni-border)] divide-y divide-slate-200"
                  >
                    {formatMetadataEntries(selected.metadata, t).map((entry) => (
                      <div key={entry.label} className="px-3 py-2 flex flex-wrap justify-between gap-2">
                        <dt className="font-medium text-[var(--omni-text-secondary)]">{entry.label}</dt>
                        <dd className="text-[var(--omni-text-primary)] break-all">{entry.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
