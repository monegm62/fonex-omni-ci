import { useId, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '@/stores/ui.store';
import { downloadCardData, type CardExportRow } from './cardExport';
import { runReportExport, useReportExportScope } from './reportExport';
import { useDismissable, useMenuKeyboard } from './useDismissable';

interface ReportCardMenuProps {
  /** Card title; also the client-side download file name. */
  title: string;
  testId?: string;
  /**
   * The card is the active tab's main table: download through the
   * server exporter with the dashboard filters and tab, no `card` param.
   */
  mainTable?: boolean;
  /**
   * Response key of the aggregate this chart / KPI / secondary table
   * card renders (e.g. `by_agent`, `trends.daily`): download that
   * aggregate through the server exporter (`card=<key>`).
   */
  exportCard?: string | null;
  /** Client-side rows, used only when the card has no server data key. */
  rows?: CardExportRow[];
}

/**
 * Card "⋯" menu (work order R7 C3 / R8 F1): top-right of every report
 * card, with the (i) tooltip placed left of it by the card header.
 * "Download CSV" / "Download XLSX" export the FULL data of the card
 * through the server exporter (same filters, same tab, capped at 10,000
 * rows with the truncated notice) — never just the rows on screen.
 */
export function ReportCardMenu({
  title,
  testId,
  mainTable = false,
  exportCard,
  rows,
}: ReportCardMenuProps) {
  const { t } = useTranslation();
  const scope = useReportExportScope();
  const pushToast = useUiStore((s) => s.pushToast);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const menuId = useId();
  const { containerRef, triggerRef } = useDismissable<HTMLDivElement, HTMLButtonElement>(open, () =>
    setOpen(false)
  );

  useMenuKeyboard(open, containerRef, () => setOpen(false));

  const serverExport = scope != null && (mainTable || Boolean(exportCard));
  if (!serverExport && !rows) return null;

  async function download(format: 'csv' | 'xlsx'): Promise<void> {
    setOpen(false);
    triggerRef.current?.focus();
    if (!serverExport || !scope) {
      downloadCardData(title, rows ?? [], format);
      return;
    }
    setBusy(true);
    try {
      await runReportExport({
        slug: scope.slug,
        params: scope.params,
        format,
        card: mainTable ? undefined : (exportCard ?? undefined),
      });
    } catch {
      pushToast({ type: 'error', title: t('reports.exportFailed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('reports.cardMenuFor', { title })}
        data-testid={testId ? `${testId}-menu` : undefined}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) setOpen((value) => !value);
        }}
        className="h-6 w-6 inline-flex items-center justify-center rounded text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#1A1D24] aria-disabled:opacity-50 cursor-pointer"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={t('reports.cardMenuFor', { title })}
          data-testid={testId ? `${testId}-menu-panel` : undefined}
          className="absolute end-0 top-[calc(100%+4px)] z-40 w-44 rounded-[8px] border border-[#E5E7EB] bg-white py-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            data-testid={testId ? `${testId}-download-csv` : undefined}
            onClick={() => void download('csv')}
            className="block w-full px-3 py-2 text-start text-[13px] text-[#374151] hover:bg-[#F9FAFB] cursor-pointer"
          >
            {t('reports.downloadCsv')}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid={testId ? `${testId}-download-xlsx` : undefined}
            onClick={() => void download('xlsx')}
            className="block w-full px-3 py-2 text-start text-[13px] text-[#374151] hover:bg-[#F9FAFB] cursor-pointer"
          >
            {t('reports.downloadXlsx')}
          </button>
        </div>
      )}
    </div>
  );
}
