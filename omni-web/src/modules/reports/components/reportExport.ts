import { createContext, useContext } from 'react';
import type { BinaryExportResult, ReportQueryParams } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import { saveBlob } from './cardExport';

/**
 * Server export scope of the dashboard a card lives in (work order R8
 * F1): the report slug and the SAME filter params + tab its data request
 * uses, so a card download is the full data set, not the rows on screen.
 */
export interface ReportExportScope {
  slug: string;
  params: ReportQueryParams;
}

export const ReportExportContext = createContext<ReportExportScope | null>(null);

export function useReportExportScope(): ReportExportScope | null {
  return useContext(ReportExportContext);
}

export interface ReportExportRequest extends ReportExportScope {
  format: 'csv' | 'xlsx';
  /**
   * Response key of the aggregate a chart / KPI card renders (dot path
   * for nested keys, e.g. `trends.daily`). Omitted for the active tab's
   * main table.
   */
  card?: string;
}

/**
 * Download a report (or one card of it) through the server exporter and
 * record whether the 10,000-row cap truncated it, which the dashboard
 * header shows as the truncated notice.
 */
export async function runReportExport(request: ReportExportRequest): Promise<BinaryExportResult> {
  const { slug, format, params, card } = request;
  const result = await useAuthStore
    .getState()
    .api.exportReport(slug, format, card ? { ...params, card } : params);
  useReportsStore
    .getState()
    .setExportTruncated(result.truncated ? { slug, total: result.total } : null);
  saveBlob(result.blob, result.filename);
  return result;
}
