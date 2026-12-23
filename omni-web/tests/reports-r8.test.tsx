/**
 * Work order R8 — reports frontend fixes, part 1: card export (F1),
 * list filters (B3), hidden filters (F3), independent pages (F4),
 * charts (F5/F15), the Live note (F6) and popovers/menus/tabs (F7).
 * Pure helpers and the structure parity live in
 * reports-r8-structure.test.ts; the remaining flows in
 * reports-r8-flows.test.tsx.
 */
import { cloneElement, useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import {
  PAGED,
  lastCallArg,
  mockCatalog,
  pickPillOption,
  setupMockApi,
  signInAs,
} from './reportsTestKit';
import { i18n } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import { useUiStore } from '@/stores/ui.store';
import { AgentsAdherenceReportView } from '@/modules/reports/AgentsAdherenceReportView';
import { CsatReportView } from '@/modules/reports/CsatReportView';
import { HistoricalPerformanceReportView } from '@/modules/reports/HistoricalPerformanceReportView';
import { LivePerformanceReportView } from '@/modules/reports/LivePerformanceReportView';
import { SalesInsightsReportView } from '@/modules/reports/SalesInsightsReportView';
import { ReportChartCard } from '@/modules/reports/components/ReportChartCard';
import { ReportDataTable } from '@/modules/reports/components/ReportDataTable';
import { ReportFilters, type ReportFilterDef } from '@/modules/reports/components/ReportFilters';
import { ReportNoteCard } from '@/modules/reports/components/ReportNoteCard';
import { ReportTabPanel, ReportTabs } from '@/modules/reports/components/ReportTabs';

// happy-dom has no layout, so give every chart a real size; the charts
// then render their axes, legend and reference lines as in a browser.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({
      children,
    }: {
      children: ReactElement<{ width?: number; height?: number }>;
    }) => cloneElement(children, { width: 800, height: 400 }),
  };
});

const LONG_TEST_TIMEOUT_MS = 30_000;

function yAxisTicks(card: HTMLElement): Array<string | null> {
  return Array.from(
    card.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')
  ).map((node) => node.textContent);
}

describe('Work order R8 — reports frontend (export, filters, charts, popovers, tabs)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    signInAs('admin');
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    if (i18n.language !== 'en') {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  // -------------------------------------------------------------------
  // F1 — card downloads go through the server exporter
  // -------------------------------------------------------------------
  describe('F1 — card "⋯" download exports the full card through the server', () => {
    it('exports the active tab main table with the dashboard filters and no card param', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
      await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());
      await pickPillOption(user, 'filter-live-workgroup', '1');
      await user.click(screen.getByTestId('live-tab-misses'));
      await screen.findByTestId('live-report-table');

      await user.click(screen.getByTestId('live-report-table-menu'));
      await user.click(screen.getByTestId('live-report-table-download-csv'));

      await waitFor(() => expect(api.exportReport).toHaveBeenCalledTimes(1));
      const [slug, format, params] = vi.mocked(api.exportReport).mock.calls[0];
      expect(slug).toBe('live-performance');
      expect(format).toBe('csv');
      expect(params).toMatchObject({ tab: 'misses', workgroup_id: '1' });
      expect(params).not.toHaveProperty('card');
      // Not the page on screen: no paging params travel with the export.
      expect(params).not.toHaveProperty('page');

      // The mocked exporter reports truncation -> the existing notice shows.
      expect(await screen.findByTestId('report-export-truncated-banner')).toHaveTextContent(
        'Export capped at 10,000 rows (12500 total).'
      );
    });

    it('moves focus into the card menu and supports arrow keys and Tab (R8 review)', async () => {
      setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));

      await user.click(screen.getByTestId('kpi-live-total-menu'));
      const csv = screen.getByTestId('kpi-live-total-download-csv');
      const xlsx = screen.getByTestId('kpi-live-total-download-xlsx');
      await waitFor(() => expect(csv).toHaveFocus());
      await user.keyboard('{ArrowDown}');
      expect(xlsx).toHaveFocus();
      await user.keyboard('{ArrowDown}');
      expect(csv).toHaveFocus();
      await user.keyboard('{End}');
      expect(xlsx).toHaveFocus();
      await user.keyboard('{Tab}');
      await waitFor(() => expect(screen.queryByTestId('kpi-live-total-menu-panel')).not.toBeInTheDocument());
    });

    it('exports a chart / KPI card with card=<response key> and clears the notice when not truncated', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));

      await user.click(screen.getByTestId('report-card-live-overall-conversations-platforms-menu'));
      await user.click(
        screen.getByTestId('report-card-live-overall-conversations-platforms-download-xlsx')
      );
      await waitFor(() =>
        expect(api.exportReport).toHaveBeenCalledWith(
          'live-performance',
          'xlsx',
          expect.objectContaining({ tab: 'overall', card: 'by_platform' })
        )
      );
      await screen.findByTestId('report-export-truncated-banner');

      vi.mocked(api.exportReport).mockResolvedValueOnce({
        blob: new Blob(['metric,value']),
        filename: 'kpis.csv',
        contentType: 'text/csv',
        truncated: false,
        limit: 10000,
        total: 9,
        exported: 9,
      });
      await user.click(screen.getByTestId('kpi-live-total-menu'));
      await user.click(screen.getByTestId('kpi-live-total-download-csv'));
      await waitFor(() =>
        expect(api.exportReport).toHaveBeenLastCalledWith(
          'live-performance',
          'csv',
          expect.objectContaining({ tab: 'overall', card: 'kpis' })
        )
      );
      await waitFor(() =>
        expect(screen.queryByTestId('report-export-truncated-banner')).not.toBeInTheDocument()
      );
    });

    it('sends the secondary tables of the Routed tab with their aggregate key', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<HistoricalPerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-hist-total')).toHaveTextContent('1,200'));
      await user.click(screen.getByTestId('historical-tab-routed'));
      await screen.findByTestId('report-card-historical-routed-agent-score-board');

      await user.click(screen.getByTestId('report-card-historical-routed-agent-score-board-menu'));
      await user.click(
        screen.getByTestId('report-card-historical-routed-agent-score-board-download-csv')
      );
      await waitFor(() =>
        expect(api.exportReport).toHaveBeenLastCalledWith(
          'historical-performance',
          'csv',
          expect.objectContaining({ tab: 'routed', card: 'by_agent' })
        )
      );

      await user.click(
        screen.getByTestId('report-card-historical-routed-handled-conversations-details-menu')
      );
      await user.click(
        screen.getByTestId(
          'report-card-historical-routed-handled-conversations-details-download-xlsx'
        )
      );
      await waitFor(() =>
        expect(api.exportReport).toHaveBeenLastCalledWith(
          'historical-performance',
          'xlsx',
          expect.objectContaining({ tab: 'routed', card: 'handled_rows' })
        )
      );

      // Assigned Conversations Details is the tab's main table: no card.
      await user.click(
        screen.getByTestId('report-card-historical-routed-assigned-conversations-details-menu')
      );
      await user.click(
        screen.getByTestId(
          'report-card-historical-routed-assigned-conversations-details-download-csv'
        )
      );
      await waitFor(() => expect(api.exportReport).toHaveBeenCalledTimes(3));
      expect(vi.mocked(api.exportReport).mock.calls[2][2]).not.toHaveProperty('card');
      expect(vi.mocked(api.exportReport).mock.calls[2][2]).toMatchObject({ tab: 'routed' });
    });

    it('reports a failed export and keeps a client CSV only for cards with no server key', async () => {
      const api = setupMockApi();
      vi.mocked(api.exportReport).mockRejectedValueOnce(new Error('boom'));
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
      await user.click(screen.getByTestId('kpi-live-total-menu'));
      await user.click(screen.getByTestId('kpi-live-total-download-csv'));
      await waitFor(() =>
        expect(
          useUiStore
            .getState()
            .toasts.some((toast) => toast.title === 'Export failed. Please try again.')
        ).toBe(true)
      );

      // A text note has no server data: its menu is the client export.
      vi.mocked(api.exportReport).mockClear();
      vi.mocked(URL.createObjectURL).mockClear();
      await user.click(screen.getByTestId('report-card-live-overall-note-0-0-menu'));
      await user.click(screen.getByTestId('report-card-live-overall-note-0-0-download-csv'));
      expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
      await user.click(screen.getByTestId('report-card-live-overall-note-0-0-menu'));
      await user.click(screen.getByTestId('report-card-live-overall-note-0-0-download-xlsx'));
      expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
      expect(api.exportReport).not.toHaveBeenCalled();
    });

    it('renders no download menu for a table outside a dashboard (nothing on screen is exported)', () => {
      renderWithProviders(
        <ReportDataTable
          title="Loose table"
          testId="loose-table"
          rows={[{ id: 1, name: 'Row 1' }]}
          rowKey={(row) => row.id}
          columns={[{ key: 'name', header: 'Name', render: (row) => row.name }]}
        />
      );
      expect(screen.getByTestId('loose-table')).toHaveTextContent('Row 1');
      expect(screen.queryByTestId('loose-table-menu')).not.toBeInTheDocument();
    });

    it('builds the export URL with card, repeated list params and reads the export headers', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename="report_csat.csv"',
          'X-Omni-Export-Total': '12000',
          'X-Omni-Export-Exported': '10000',
          'X-Omni-Export-Truncated': 'true',
        }),
        blob: async () => new Blob(['ok']),
      });
      vi.stubGlobal('fetch', fetchMock);
      try {
        const result = await useAuthStore.getState().api.exportReport('csat', 'xlsx', {
          tab: 'overall',
          card: 'trends.daily',
          dissatisfaction_reason: ['Slow, rude reply', 'Other'],
          agent_id: '',
          session_id: undefined,
        });
        const url = new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost');
        expect(url.pathname.endsWith('/reports/csat/export')).toBe(true);
        expect(url.searchParams.get('format')).toBe('xlsx');
        expect(url.searchParams.get('card')).toBe('trends.daily');
        expect(url.searchParams.get('tab')).toBe('overall');
        expect(url.searchParams.getAll('dissatisfaction_reason[]')).toEqual([
          'Slow, rude reply',
          'Other',
        ]);
        expect(url.searchParams.has('dissatisfaction_reason')).toBe(false);
        expect(url.searchParams.has('agent_id')).toBe(false);
        expect(url.searchParams.has('session_id')).toBe(false);
        expect(result).toMatchObject({
          filename: 'report_csat.csv',
          truncated: true,
          total: 12000,
          exported: 10000,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  // -------------------------------------------------------------------
  // B3 — free-text multi filters travel as lists
  // -------------------------------------------------------------------
  describe('B3 — Dissatisfaction Reason / Root Cause are sent as lists', () => {
    it('sends every selected reason intact, even one that contains a comma', async () => {
      const api = setupMockApi();
      vi.mocked(api.getReportsCatalog).mockResolvedValue({
        ...mockCatalog,
        options: {
          ...mockCatalog.options,
          dissatisfaction_reasons: ['Slow, rude reply', 'Other'],
        },
      });
      const user = userEvent.setup();
      renderWithProviders(<CsatReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-csat-score')).toBeInTheDocument());
      await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());

      await user.click(screen.getByTestId('filter-csat-dissatisfaction-reason'));
      await user.click(
        screen.getByTestId('filter-csat-dissatisfaction-reason-option-Slow, rude reply')
      );
      await user.click(screen.getByTestId('filter-csat-dissatisfaction-reason-option-Other'));
      await user.click(screen.getByTestId('filter-csat-dissatisfaction-reason-apply'));

      await waitFor(() =>
        expect(lastCallArg(vi.mocked(api.getCsatReport))).toMatchObject({
          dissatisfaction_reason: ['Slow, rude reply', 'Other'],
        })
      );
      expect(screen.getByTestId('filter-csat-dissatisfaction-reason')).toHaveTextContent(
        '2 selected'
      );

      // Re-opening shows both values still ticked (nothing was split).
      await user.click(screen.getByTestId('filter-csat-dissatisfaction-reason'));
      expect(
        screen.getByTestId('filter-csat-dissatisfaction-reason-option-Slow, rude reply')
      ).toBeChecked();
      await user.keyboard('{Escape}');

      // The export uses the same list.
      await user.click(screen.getByTestId('btn-report-export'));
      await user.click(screen.getByTestId('btn-report-export-csv'));
      await waitFor(() =>
        expect(api.exportReport).toHaveBeenCalledWith(
          'csat',
          'csv',
          expect.objectContaining({ dissatisfaction_reason: ['Slow, rude reply', 'Other'] })
        )
      );
    });

    it('sends Root Cause as a list on Sales Insights', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<SalesInsightsReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-sales-aov')).toHaveTextContent('150.00'));
      await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());
      await pickPillOption(user, 'filter-sales-root-cause', 'price');
      await waitFor(() =>
        expect(lastCallArg(vi.mocked(api.getSalesInsightsReport))).toMatchObject({
          root_cause: ['price'],
        })
      );
      // The stored key is sent; its label is shown (wayfinder #22).
      expect(screen.getByTestId('filter-sales-root-cause')).toHaveTextContent('Price');
    });
  });

  // -------------------------------------------------------------------
  // F3 / F4 — hidden filters and independent pages
  // -------------------------------------------------------------------
  describe('F3 — a filter the tab hides is not sent', () => {
    it.each([
      ['live', 'filter-live-agent', 'live-tab', 'live-performance'],
      ['historical', 'filter-historical-agent', 'historical-tab', 'historical-performance'],
    ] as const)(
      '%s: Agent is dropped on Transfers / Abandoned, request and export',
      async (kind, pill, tabPrefix, slug) => {
        const api = setupMockApi();
        const spy =
          kind === 'live'
            ? vi.mocked(api.getLivePerformanceReport)
            : vi.mocked(api.getHistoricalPerformanceReport);
        const user = userEvent.setup();
        renderWithProviders(
          kind === 'live' ? <LivePerformanceReportView /> : <HistoricalPerformanceReportView />
        );
        await screen.findByTestId(pill);
        await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());
        await pickPillOption(user, pill, '2');
        await waitFor(() => expect(lastCallArg(spy)).toMatchObject({ agent_id: '2' }));

        for (const hiddenTab of ['transfers', 'abandoned']) {
          await user.click(screen.getByTestId(`${tabPrefix}-${hiddenTab}`));
          await waitFor(() => expect(lastCallArg(spy)).toMatchObject({ tab: hiddenTab }));
          expect(lastCallArg(spy).agent_id).toBeUndefined();
          expect(screen.queryByTestId(pill)).not.toBeInTheDocument();
        }

        await user.click(screen.getByTestId('btn-report-export'));
        await user.click(screen.getByTestId('btn-report-export-csv'));
        await waitFor(() => expect(api.exportReport).toHaveBeenCalledTimes(1));
        const [exportSlug, , exportParams] = vi.mocked(api.exportReport).mock.calls[0];
        expect(exportSlug).toBe(slug);
        expect(exportParams).toMatchObject({ tab: 'abandoned' });
        expect((exportParams as Record<string, unknown>).agent_id).toBeUndefined();

        // The choice is kept, and sent again where the filter is visible.
        await user.click(screen.getByTestId(`${tabPrefix}-misses`));
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({ tab: 'misses', agent_id: '2' })
        );
      },
      LONG_TEST_TIMEOUT_MS
    );
  });

  describe('F4 — Routed tab pages Assigned and Handled independently', () => {
    it.each([
      [
        'live',
        'live-tab',
        'live-report-table',
        'report-card-live-routed-handled-conversations-details',
      ],
      [
        'historical',
        'historical-tab',
        'report-card-historical-routed-assigned-conversations-details',
        'report-card-historical-routed-handled-conversations-details',
      ],
    ] as const)(
      '%s: page and handled_page are separate',
      async (kind, tabPrefix, assignedCard, handledCard) => {
        const api = setupMockApi();
        const user = userEvent.setup();
        if (kind === 'live') {
          const fixture = await api.getLivePerformanceReport({});
          vi.mocked(api.getLivePerformanceReport).mockResolvedValue({
            ...fixture,
            pagination: PAGED,
            handled_pagination: PAGED,
          });
        } else {
          const fixture = await api.getHistoricalPerformanceReport({});
          vi.mocked(api.getHistoricalPerformanceReport).mockResolvedValue({
            ...fixture,
            pagination: PAGED,
            handled_pagination: PAGED,
          });
        }
        const spy =
          kind === 'live'
            ? vi.mocked(api.getLivePerformanceReport)
            : vi.mocked(api.getHistoricalPerformanceReport);
        renderWithProviders(
          kind === 'live' ? <LivePerformanceReportView /> : <HistoricalPerformanceReportView />
        );
        await user.click(await screen.findByTestId(`${tabPrefix}-routed`));
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({ tab: 'routed', page: 1, handled_page: 1 })
        );

        await user.click(
          within(await screen.findByTestId(handledCard)).getByRole('button', { name: 'Next' })
        );
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({ page: 1, handled_page: 2 })
        );

        await user.click(
          within(screen.getByTestId(assignedCard)).getByRole('button', { name: 'Next' })
        );
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({ page: 2, handled_page: 2 })
        );

        // Other tabs have one table: only `page` is sent, back at 1.
        await user.click(screen.getByTestId(`${tabPrefix}-misses`));
        await waitFor(() => expect(lastCallArg(spy)).toMatchObject({ tab: 'misses', page: 1 }));
        expect(lastCallArg(spy).handled_page).toBeUndefined();
      },
      LONG_TEST_TIMEOUT_MS
    );
  });

  // -------------------------------------------------------------------
  // F5 / F15 — charts
  // -------------------------------------------------------------------
  describe('F5 — CSAT charts keep the Goal line visible', () => {
    it('draws a fixed 0-100 axis and the dashed Goal line even when every value is low', async () => {
      renderWithProviders(
        <>
          <ReportChartCard
            type="bar"
            title="CSAT % - Platform"
            tooltip="tip"
            testId="goal-bar"
            points={[{ label: 'Web', csatPct: 40 }]}
            series={[{ key: 'csatPct', nameKey: 'csatPct' }]}
            goalValue={80}
            percentScale
          />
          <ReportChartCard
            type="line"
            title="CSAT % - Daily"
            tooltip="tip"
            testId="goal-line"
            points={[
              { label: '2026-12-14', csatPct: 20 },
              { label: '2026-12-15', csatPct: 35 },
            ]}
            series={[{ key: 'csatPct', nameKey: 'csatPct' }]}
            goalValue={80}
            percentScale
          />
        </>
      );
      for (const testId of ['goal-bar', 'goal-line']) {
        const card = screen.getByTestId(testId);
        await waitFor(() => expect(card.querySelector('.recharts-reference-line')).not.toBeNull());
        const ticks = yAxisTicks(card);
        expect(ticks[0]).toBe('0');
        expect(ticks[ticks.length - 1]).toBe('100');
        // The label of the reference line is drawn in the chart's label layer.
        expect(within(card).getByRole('img')).toHaveTextContent('Goal');
      }
    });

    it('binds the CSAT % cards to the percent scale and the workspace goal', async () => {
      const api = setupMockApi();
      const fixture = await api.getCsatReport({});
      vi.mocked(api.getCsatReport).mockResolvedValue({
        ...fixture,
        csat_goal_pct: 85,
        by_platform: [
          { name: 'Channel::WebWidget', total: 10, csats: 3, dsats: 7, csat_score_pct: 30 },
        ],
      });
      renderWithProviders(<CsatReportView />);
      const card = await screen.findByTestId('report-card-csat-overall-csat-platform');
      await waitFor(() => expect(card.querySelector('.recharts-reference-line')).not.toBeNull());
      const ticks = yAxisTicks(card);
      expect(ticks[ticks.length - 1]).toBe('100');
      expect(within(card).getByRole('img')).toHaveAccessibleName(
        'CSAT % - Platform: bar chart with 1 data points. CSAT %: highest 30% at WebWidget, lowest 30% at WebWidget. Goal line at 85%.'
      );
    });
  });

  describe('F15 — chart accessibility', () => {
    it('exposes every chart type as one role="img" with a summary', () => {
      renderWithProviders(
        <>
          <ReportChartCard
            type="pie"
            title="Dissatisfaction Reason"
            tooltip="tip"
            testId="a11y-pie"
            slices={[
              { name: 'Slow response', value: 3 },
              { name: 'Other', value: 1 },
            ]}
          />
          <ReportChartCard
            type="gauge"
            title="CSAT Percentage"
            tooltip="tip"
            testId="a11y-gauge"
            gaugeValue={92.5}
          />
          <ReportChartCard
            type="line"
            title="Conversations - Daily"
            tooltip="tip"
            testId="a11y-line"
            trendLine
            points={[
              { label: '2026-12-14', total: 10 },
              { label: '2026-12-15', total: 30 },
            ]}
            series={[{ key: 'total', nameKey: 'allConversations' }]}
          />
          <ReportChartCard
            type="row"
            title="Sales Volume by Queue"
            tooltip="tip"
            testId="a11y-row"
            points={[{ label: 'Sales Desk', value: 300 }]}
            series={[{ key: 'value', nameKey: 'salesValue' }]}
          />
          <ReportChartCard
            type="bar"
            title="Satisfaction Score - Agent"
            tooltip="tip"
            testId="a11y-stacked"
            stacked100
            points={[{ label: 'Nadia Agent', csats: 3, dsats: 1 }]}
            series={[
              { key: 'csats', nameKey: 'csats', color: '#1AB296' },
              { key: 'dsats', nameKey: 'dsats', color: '#DC2626' },
            ]}
          />
          <ReportChartCard type="bar" title="Empty chart" tooltip="tip" testId="a11y-empty" />
        </>
      );
      expect(within(screen.getByTestId('a11y-pie')).getByRole('img')).toHaveAccessibleName(
        'Dissatisfaction Reason: donut chart. Slow response 3 (75%), Other 1 (25%).'
      );
      expect(within(screen.getByTestId('a11y-gauge')).getByRole('img')).toHaveAccessibleName(
        'CSAT Percentage: gauge at 92.5%.'
      );
      expect(within(screen.getByTestId('a11y-line')).getByRole('img')).toHaveAccessibleName(
        'Conversations - Daily: line chart with 2 data points. All Conversations: highest 30 at 2026-12-15, lowest 10 at 2026-12-14.'
      );
      expect(within(screen.getByTestId('a11y-row')).getByRole('img')).toHaveAccessibleName(
        /horizontal bar chart with 1 data points/
      );
      expect(within(screen.getByTestId('a11y-stacked')).getByRole('img')).toHaveAccessibleName(
        /CSATs: highest 3 at Nadia Agent.*DSATs: highest 1 at Nadia Agent/
      );
      // No data: the empty state is shown instead of an unlabeled image.
      expect(within(screen.getByTestId('a11y-empty')).queryByRole('img')).not.toBeInTheDocument();
      expect(screen.getByTestId('a11y-empty-empty')).toHaveTextContent('No results!');
    });

    it('names the series that uses the right-hand axis in the legend', async () => {
      setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await user.click(await screen.findByTestId('live-tab-metrics'));
      const card = await screen.findByTestId('report-card-live-metrics-metrics-performance-queues');
      await waitFor(() =>
        expect(card.querySelector('.recharts-legend-wrapper')).toHaveTextContent(
          'Avg Handling Time (right axis)'
        )
      );
      const legend = card.querySelector('.recharts-legend-wrapper');
      expect(legend).toHaveTextContent('Avg FRT');
      expect(legend).not.toHaveTextContent('Avg FRT (right axis)');
      expect(within(card).getByRole('img').getAttribute('aria-label')).toContain(
        'Avg Handling Time (right axis): highest 4 at Billing Desk'
      );
    });
  });

  // -------------------------------------------------------------------
  // F6 — note text
  // -------------------------------------------------------------------
  describe('F6 — Live difference note', () => {
    it('renders the full reference sentence with both bullets, in en and ar', async () => {
      setupMockApi();
      const full =
        'Any difference between Routed Conversations and Handled Conversations will be: • Abandoned Conversations • Conversations responded by an agent and resolved by another one (multiple agents)';
      const view = renderWithProviders(<LivePerformanceReportView />);
      expect(await screen.findByTestId('report-card-live-overall-note-8-0')).toHaveTextContent(
        full
      );
      view.unmount();

      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      renderWithProviders(
        <ReportNoteCard testId="ar-note" text={i18n.t('reports.structure.notes.liveDifference')} />
      );
      expect(screen.getByTestId('ar-note')).toHaveTextContent('• المحادثات المهجورة');
      expect(screen.getByTestId('ar-note')).not.toHaveTextContent('…');
    });
  });

  // -------------------------------------------------------------------
  // F7 — popovers, menus and tabs
  // -------------------------------------------------------------------
  describe('F7 — dismissable popovers and keyboard tabs', () => {
    const queueDef: ReportFilterDef = {
      key: 'workgroup_id',
      kind: 'select',
      labelKey: 'reports.filters.queues',
      testId: 'f7-queue',
      options: [
        { value: '1', label: 'Billing Desk' },
        { value: '3', label: 'Sales Desk' },
      ],
    };

    function FilterHarness({ initial = {} }: { initial?: Record<string, string> }) {
      const [values, setValues] = useState<Record<string, string>>(initial);
      return (
        <>
          <ReportFilters
            defs={[queueDef]}
            values={values}
            onChange={(key, value) => setValues((prev) => ({ ...prev, [key]: value }))}
          />
          <button type="button" data-testid="f7-outside">
            outside
          </button>
        </>
      );
    }

    it('pill: aria wiring, Escape closes it and returns focus, outside click closes it', async () => {
      const user = userEvent.setup();
      renderWithProviders(<FilterHarness />);
      const pill = screen.getByTestId('f7-queue');
      expect(pill).toHaveAttribute('aria-haspopup', 'dialog');
      expect(pill).toHaveAttribute('aria-expanded', 'false');

      await user.click(pill);
      expect(pill).toHaveAttribute('aria-expanded', 'true');
      const popover = screen.getByTestId('f7-queue-popover');
      expect(popover).toHaveAttribute('role', 'dialog');
      expect(pill.getAttribute('aria-controls')).toBe(popover.id);
      // Focus moved into the popover.
      expect(popover.contains(document.activeElement)).toBe(true);

      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('f7-queue-popover')).not.toBeInTheDocument();
      expect(pill).toHaveFocus();
      expect(pill).toHaveAttribute('aria-expanded', 'false');

      await user.click(pill);
      expect(screen.getByTestId('f7-queue-popover')).toBeInTheDocument();
      await user.click(screen.getByTestId('f7-outside'));
      expect(screen.queryByTestId('f7-queue-popover')).not.toBeInTheDocument();
    });

    it('pill: the accessible name includes the current value', async () => {
      const user = userEvent.setup();
      renderWithProviders(<FilterHarness initial={{ workgroup_id: '1' }} />);
      expect(screen.getByRole('button', { name: 'Queues: Billing Desk' })).toBe(
        screen.getByTestId('f7-queue')
      );
      expect(screen.getByRole('button', { name: 'Clear Queues' })).toBe(
        screen.getByTestId('f7-queue-clear')
      );
      await user.click(screen.getByTestId('f7-queue-clear'));
      expect(screen.getByRole('button', { name: 'Queues' })).toBe(screen.getByTestId('f7-queue'));
    });

    it('Escape inside a dialog closes only the popover, then the dialog', async () => {
      setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<AgentsAdherenceReportView />);
      await user.click(await screen.findByTestId('btn-open-shift-modal'));
      await user.click(screen.getByTestId('shift-modal-tab-schedules'));
      await user.click(screen.getByTestId('schedule-agent-select'));
      expect(screen.getByTestId('schedule-agent-select-popover')).toBeInTheDocument();

      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('schedule-agent-select-popover')).not.toBeInTheDocument();
      expect(screen.getByTestId('shift-management-modal')).toBeInTheDocument();
      expect(screen.getByTestId('schedule-agent-select')).toHaveFocus();

      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('shift-management-modal')).not.toBeInTheDocument();
    });

    it('card menu and header export menu: Escape closes and returns focus to the trigger', async () => {
      setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));

      const cardTrigger = screen.getByTestId('kpi-live-total-menu');
      expect(cardTrigger).toHaveAttribute('aria-haspopup', 'menu');
      expect(cardTrigger).toHaveAccessibleName('Card menu: Total Number Of Conversations');
      await user.click(cardTrigger);
      expect(cardTrigger).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByTestId('kpi-live-total-menu-panel')).toHaveAttribute('role', 'menu');
      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('kpi-live-total-menu-panel')).not.toBeInTheDocument();
      expect(cardTrigger).toHaveFocus();

      const exportTrigger = screen.getByTestId('btn-report-export');
      expect(exportTrigger).toHaveAttribute('aria-haspopup', 'menu');
      await user.click(exportTrigger);
      expect(exportTrigger).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByTestId('report-export-menu')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('report-export-menu')).not.toBeInTheDocument();
      expect(exportTrigger).toHaveFocus();

      await user.click(exportTrigger);
      await user.click(screen.getByTestId('kpi-live-total'));
      expect(screen.queryByTestId('report-export-menu')).not.toBeInTheDocument();
    });

    const TAB_DEFS = [
      { key: 'overall', labelKey: 'reports.tabs.overallConversations' },
      { key: 'routed', labelKey: 'reports.tabs.routed' },
      { key: 'misses', labelKey: 'reports.tabs.misses' },
    ];

    function TabsHarness({ onChange }: { onChange: (key: string) => void }) {
      const [value, setValue] = useState('overall');
      return (
        <>
          <ReportTabs
            tabs={TAB_DEFS}
            value={value}
            onChange={(key) => {
              setValue(key);
              onChange(key);
            }}
            testId="f7-tabs"
            tabTestIdPrefix="f7-tab"
          />
          <ReportTabPanel tabsId="f7-tabs" activeKey={value}>
            <p>panel of {value}</p>
          </ReportTabPanel>
        </>
      );
    }

    it('tabs: tablist / tab / tabpanel wiring with a roving tabindex', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      renderWithProviders(<TabsHarness onChange={onChange} />);
      const tablist = screen.getByRole('tablist');
      const tabs = within(tablist).getAllByRole('tab');
      const panel = screen.getByRole('tabpanel');
      expect(tabs).toHaveLength(3);
      for (const tab of tabs) expect(tab).toHaveAttribute('aria-controls', panel.id);
      expect(panel).toHaveAttribute('aria-labelledby', tabs[0].id);
      expect(panel).toHaveAccessibleName('Overall Conversations View');
      expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual([
        'true',
        'false',
        'false',
      ]);
      expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);

      // Arrow keys move focus only; nothing is activated (no request per tab).
      act(() => tabs[0].focus());
      await user.keyboard('{ArrowRight}');
      expect(tabs[1]).toHaveFocus();
      expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
      expect(onChange).not.toHaveBeenCalled();
      await user.keyboard('{End}');
      expect(tabs[2]).toHaveFocus();
      await user.keyboard('{ArrowRight}');
      expect(tabs[0]).toHaveFocus();
      await user.keyboard('{ArrowLeft}');
      expect(tabs[2]).toHaveFocus();
      await user.keyboard('{Home}');
      expect(tabs[0]).toHaveFocus();
      await user.keyboard('a');
      expect(tabs[0]).toHaveFocus();

      // Enter activates the focused tab; the panel is relabelled.
      await user.keyboard('{ArrowRight}{Enter}');
      expect(onChange).toHaveBeenCalledWith('routed');
      expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
      expect(panel).toHaveAttribute('aria-labelledby', tabs[1].id);
      expect(panel).toHaveTextContent('panel of routed');
    });

    it('tabs: arrow keys are mirrored in RTL', async () => {
      const user = userEvent.setup();
      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      renderWithProviders(<TabsHarness onChange={vi.fn()} />);
      const tabs = screen.getAllByRole('tab');
      act(() => tabs[0].focus());
      await user.keyboard('{ArrowLeft}');
      expect(tabs[1]).toHaveFocus();
      await user.keyboard('{ArrowRight}');
      expect(tabs[0]).toHaveFocus();
    });

    it('dashboard tabs drive the report request from the keyboard', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
      const panel = screen.getByRole('tabpanel');
      expect(panel).toHaveAttribute('aria-labelledby', screen.getByTestId('live-tab-overall').id);
      // Filters and cards are inside the panel.
      expect(within(panel).getByTestId('live-report-filters')).toBeInTheDocument();
      expect(within(panel).getByTestId('live-report-grid')).toBeInTheDocument();

      act(() => screen.getByTestId('live-tab-overall').focus());
      await user.keyboard('{ArrowRight}');
      expect(screen.getByTestId('live-tab-routed')).toHaveFocus();
      expect(
        vi
          .mocked(api.getLivePerformanceReport)
          .mock.calls.every(([params]) => params?.tab === 'overall')
      ).toBe(true);
      await user.keyboard('{Enter}');
      await waitFor(() =>
        expect(api.getLivePerformanceReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ tab: 'routed' })
        )
      );
    });
  });
});
