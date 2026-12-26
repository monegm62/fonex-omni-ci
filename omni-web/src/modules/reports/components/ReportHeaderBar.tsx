import { useEffect, useId, useState, type ReactNode } from 'react';
import { ChevronRight, CloudDownload, ShieldAlert } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useReportsStore } from '@/stores/reports.store';
import { useUiStore } from '@/stores/ui.store';
import type { ReportQueryParams } from '@/app/api';
import { runReportExport } from './reportExport';
import { useDismissable, useMenuKeyboard } from './useDismissable';

export interface ReportHeaderBarProps {
  title: string;
  slug: string;
  exportParams?: ReportQueryParams;
  actions?: ReactNode;
}

const EMPTY_PARAMS: ReportQueryParams = {};

export function ReportHeaderBar({
  title,
  slug,
  exportParams = EMPTY_PARAMS,
  actions,
}: ReportHeaderBarProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const restricted = useReportsStore((s) => s.options?.restricted_scope ?? false);
  const exportTruncated = useReportsStore((s) => s.exportTruncated);
  const pushToast = useUiStore((s) => s.pushToast);

  const [exporting, setExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const menuId = useId();
  const { containerRef, triggerRef } = useDismissable<HTMLDivElement, HTMLButtonElement>(
    exportMenuOpen,
    () => setExportMenuOpen(false)
  );

  useMenuKeyboard(exportMenuOpen, containerRef, () => setExportMenuOpen(false));

  // The truncated notice belongs to this dashboard's last export with the
  // current filters only: a filter or tab change clears it.
  const exportParamsKey = JSON.stringify(exportParams);
  useEffect(() => {
    useReportsStore.getState().setExportTruncated(null);
    return () => useReportsStore.getState().setExportTruncated(null);
  }, [slug, exportParamsKey]);

  const truncatedTotal = exportTruncated?.slug === slug ? exportTruncated.total : null;

  async function handleExport(format: 'csv' | 'xlsx'): Promise<void> {
    setExportMenuOpen(false);
    triggerRef.current?.focus();
    setExporting(true);
    try {
      await runReportExport({ slug, format, params: exportParams });
    } catch {
      pushToast({ type: 'error', title: t('reports.exportFailed') });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-2">
      <div
        data-testid="report-header-bar"
        className="bg-white rounded-[12px] border border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]"
      >
        <div className="flex flex-wrap items-center gap-2 text-[17px]">
          <button
            type="button"
            data-testid="report-breadcrumb-hub"
            className="font-medium text-[var(--omni-primary)] hover:underline cursor-pointer"
            onClick={() => void navigate('/supervisor/reports')}
          >
            {t('reports.title')}
          </button>
          <ChevronRight className="h-4 w-4 text-[#6B7280] rtl:rotate-180" aria-hidden="true" />
          <h1 className="font-semibold text-[var(--omni-primary)]">{title}</h1>
          {restricted && (
            <span
              data-testid="report-restricted-badge"
              className="inline-flex items-center gap-1 rounded-full bg-[var(--omni-tint-strong)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--omni-primary)]"
            >
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              {t('reports.restrictedScopeBadge')}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {actions}
        </div>
      </div>

      {/* R7 C6 dashboard header: title left, cloud-download export icon
          button right; its menu holds CSV/XLSX for the whole dashboard. */}
      <div data-testid="report-dashboard-header" className="flex items-center justify-between gap-3 px-1">
        <h2 className="text-[20px] font-semibold text-[#1A1D24]">{title}</h2>
        <div ref={containerRef} className="relative">
          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={exportMenuOpen}
            aria-controls={exportMenuOpen ? menuId : undefined}
            aria-label={t('reports.exportDashboard')}
            data-testid="btn-report-export"
            aria-disabled={exporting || undefined}
            onClick={() => {
              if (!exporting) setExportMenuOpen((value) => !value);
            }}
            className="h-9 w-9 inline-flex items-center justify-center rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[#374151] aria-disabled:opacity-50 cursor-pointer"
          >
            <CloudDownload className="h-4.5 w-4.5" aria-hidden="true" />
          </button>
          {exportMenuOpen && (
            <div
              id={menuId}
              role="menu"
              aria-label={t('reports.exportDashboard')}
              data-testid="report-export-menu"
              className="absolute end-0 top-[calc(100%+4px)] z-40 w-44 rounded-[8px] border border-[#E5E7EB] bg-white py-1 shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                data-testid="btn-report-export-csv"
                disabled={exporting}
                onClick={() => void handleExport('csv')}
                className="block w-full px-3 py-2 text-start text-[13px] text-[#374151] hover:bg-[#F9FAFB] aria-disabled:opacity-50 cursor-pointer"
              >
                {t('reports.downloadCsv')}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="btn-report-export-xlsx"
                disabled={exporting}
                onClick={() => void handleExport('xlsx')}
                className="block w-full px-3 py-2 text-start text-[13px] text-[#374151] hover:bg-[#F9FAFB] aria-disabled:opacity-50 cursor-pointer"
              >
                {t('reports.downloadXlsx')}
              </button>
            </div>
          )}
        </div>
      </div>

      {truncatedTotal !== null && (
        <div
          role="status"
          data-testid="report-export-truncated-banner"
          className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-2 text-xs text-amber-800"
        >
          {t('reports.exportTruncated', { total: truncatedTotal })}
        </div>
      )}
    </div>
  );
}
