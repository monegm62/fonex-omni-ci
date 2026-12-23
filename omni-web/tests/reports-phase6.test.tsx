import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { useAuthStore } from '@/stores/auth.store';
import { ReportsHubView } from '@/modules/reports/ReportsHubView';
import { LivePerformanceReportView } from '@/modules/reports/LivePerformanceReportView';
import { HistoricalPerformanceReportView } from '@/modules/reports/HistoricalPerformanceReportView';
import { CsatReportView } from '@/modules/reports/CsatReportView';
import { AgentsAdherenceReportView } from '@/modules/reports/AgentsAdherenceReportView';
import { TextSearchReportView } from '@/modules/reports/TextSearchReportView';
import { SalesInsightsReportView } from '@/modules/reports/SalesInsightsReportView';
import { ConversationsLabelsReportView } from '@/modules/reports/ConversationsLabelsReportView';
import { AgentsActivityReportView } from '@/modules/reports/AgentsActivityReportView';
import { AgentsPerformanceReportView } from '@/modules/reports/AgentsPerformanceReportView';
import { HomeView } from '@/modules/home/HomeView';
import { AccountSettingsView } from '@/modules/account/AccountSettingsView';
import { ReportsRoutes } from '@/modules/reports/ReportsRoutes';
import { ReportDataTable } from '@/modules/reports/components/ReportDataTable';
import { ReportTabs } from '@/modules/reports/components/ReportTabs';
import { formatDurationSec } from '@/modules/reports/formatDuration';
import { REPORT_STRUCTURE } from '@/modules/reports/components/reportStructure';
import { pickPillOption, setDayHour, setupMockApi, typeTextPill } from './reportsTestKit';

// These two tests walk every dashboard and every filter in one go; they
// need more than the 5 s default on a loaded machine.
const LONG_TEST_TIMEOUT_MS = 30_000;


describe('Phase 6 — Native React Reports, Shifts/Adherence, Arabic FTS, Sales API Key & Home Card', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      initialized: true,
      role: 'admin',
      user: {
        id: 1,
        chatwoot_user_id: 1,
        name: 'Admin Tester',
        email: 'admin@demo.local',
        initials: 'AT',
        role: 'admin',
        preferred_locale: 'en',
      },
      activeWorkspace: {
        id: 1,
        name: 'Demo Workspace',
        logo_url: null,
        website: null,
        default_locale: 'en',
        timezone: 'UTC',
      },
    });
  });

  it('renders Reports Hub [07] with all 7 primary cards and 2 agent analytics cards', async () => {
    setupMockApi();
    renderWithProviders(<ReportsHubView />);
    expect(screen.getByTestId('report-card-live-performance')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-historical-performance')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-csat')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-agents-adherence')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-text-search')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-sales-insights')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-conversations-labels')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-agents-activity')).toBeInTheDocument();
    expect(screen.getByTestId('report-card-agents-performance')).toBeInTheDocument();
  });

  it('renders Live Performance [33] with 7 tabs, 7 filters, KPI tooltips, and truncated export banner', async () => {
    const api = setupMockApi();
    const user = userEvent.setup();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));

    await user.click(screen.getByTestId('kpi-live-total-info'));
    expect(screen.getByTestId('kpi-live-total-tooltip')).toBeInTheDocument();

    // Agents Misses is a Routed-tab card in the reference structure (R7 B4).
    await user.click(screen.getByTestId('live-tab-routed'));
    await waitFor(() => expect(screen.getByTestId('kpi-live-misses')).toHaveTextContent('4'));
    await user.click(screen.getByTestId('live-tab-misses'));
    await waitFor(() => expect(screen.getByTestId('live-report-table')).toBeInTheDocument());

    await user.click(screen.getByTestId('btn-report-export'));
    await user.click(screen.getByTestId('btn-report-export-csv'));
    await waitFor(() => expect(api.exportReport).toHaveBeenCalled());
    expect(screen.getByTestId('report-export-truncated-banner')).toBeInTheDocument();
  });

  it('renders Adherence with No Shift badge and manages overnight shifts in ShiftManagementModal', async () => {
    const api = setupMockApi();
    const user = userEvent.setup();
    renderWithProviders(<AgentsAdherenceReportView />);

    await user.click(screen.getByTestId('adherence-tab-schedule_adherence'));
    await waitFor(() => expect(screen.getByTestId('no-shift-badge-3')).toHaveTextContent('No shift'));
    await user.click(screen.getByTestId('btn-open-shift-modal'));
    expect(screen.getByTestId('shift-management-modal')).toBeInTheDocument();

    await user.type(screen.getByTestId('shift-name-input'), 'Morning Shift');
    await user.click(screen.getByTestId('btn-create-shift'));
    await waitFor(() => expect(api.createReportShift).toHaveBeenCalled());
  });

  it('executes Arabic Text Search with include_private toggle and rotates Sales API key', async () => {
    const api = setupMockApi();
    const user = userEvent.setup();

    renderWithProviders(<TextSearchReportView />);
    // R8 F10: Apply inside the Text pill runs the search (no second Apply button).
    await typeTextPill(user, 'text-search-input', 'فاتوره');
    // Reference Text Search is one table card, no KPI cards (R7 B4).
    await waitFor(() =>
      expect(screen.getByTestId('text-search-results-table')).toHaveTextContent('#501')
    );
    expect(screen.getByTestId('text-search-results-table')).toHaveTextContent('الفَاتُورَة');

    renderWithProviders(<SalesInsightsReportView />);
    await user.click(screen.getByTestId('btn-rotate-sales-api-key'));
    // R8 F13: nothing is rotated until the confirmation dialog is accepted.
    expect(api.rotateSalesApiKey).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('sales-api-key-confirm-submit'));
    await waitFor(() => expect(api.rotateSalesApiKey).toHaveBeenCalled());
    expect(screen.getByTestId('sales-api-key-banner')).toHaveTextContent('omni_sk_live_generated_key_1234');
  });

  it('renders Historical, CSAT, Labels, Agents Activity/Performance, Home [03] metrics, and Account timezone', async () => {
    const api = setupMockApi();
    const user = userEvent.setup();

    renderWithProviders(<HistoricalPerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-hist-total')).toHaveTextContent('1,200'));

    renderWithProviders(<CsatReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-csat-response-rate')).toHaveTextContent('50%'));

    renderWithProviders(<ConversationsLabelsReportView />);
    await waitFor(() =>
      expect(
        screen.getByTestId('report-card-labels-main-labels-distribution')
      ).toHaveTextContent('Labels Distribution')
    );

    renderWithProviders(<AgentsActivityReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-act-ready')).toHaveTextContent('120'));

    renderWithProviders(<AgentsPerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-perf-tickets')).toHaveTextContent('3'));

    renderWithProviders(<HomeView />);
    await waitFor(() => expect(screen.getByTestId('home-live-count')).toHaveTextContent('142'));
    expect(screen.getByTestId('home-week-count')).toHaveTextContent('890');
    expect(screen.getByTestId('home-view-all-reports-btn')).toBeInTheDocument();

    renderWithProviders(<AccountSettingsView />);
    await user.selectOptions(screen.getByTestId('workspace-timezone-select'), 'Africa/Cairo');
    await user.click(screen.getByTestId('save-timezone-btn'));
    await waitFor(() => expect(api.updateWorkspaceTimezone).toHaveBeenCalledWith(1, 'Africa/Cairo'));
  });

  it('exercises ReportsRoutes, filter controls, XLSX export, and ShiftManagementModal schedules CRUD', async () => {
    const api = setupMockApi();
    vi.spyOn(api, 'deleteReportShift').mockResolvedValue(undefined);
    vi.spyOn(api, 'createShiftSchedule').mockResolvedValue({
      schedule: {
        id: 9,
        shift_id: 1,
        shift_name: 'Night Shift',
        user_id: 2,
        user_name: 'Nadia Agent',
        effective_from: '2026-12-16',
        effective_to: null,
      },
    });
    vi.spyOn(api, 'deleteShiftSchedule').mockResolvedValue(undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const user = userEvent.setup();

    renderWithProviders(<ReportsRoutes />, { initialEntries: ['/'] });
    expect(screen.getByTestId('reports-hub-view')).toBeInTheDocument();
    await user.click(screen.getByTestId('report-card-live-performance'));

    renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
    await setDayHour(user, 'filter-live-hour', '9', '17');
    await pickPillOption(user, 'filter-live-workgroup', '1');
    await pickPillOption(user, 'filter-live-platform', 'Channel::WebWidget');
    await pickPillOption(user, 'filter-live-channel', '10');
    await pickPillOption(user, 'filter-live-agent', '2');
    await typeTextPill(user, 'filter-live-session', '501');
    await user.click(screen.getByTestId('btn-report-export'));
    await user.click(screen.getByTestId('btn-report-export-xlsx'));
    await user.click(screen.getByTestId('report-breadcrumb-hub'));

    renderWithProviders(<AgentsAdherenceReportView />);
    await user.click(screen.getByTestId('adherence-tab-schedule_adherence'));
    await waitFor(() => expect(screen.getByTestId('adherence-table')).toBeInTheDocument());
    await user.click(screen.getByTestId('btn-open-shift-modal'));
    await user.click(screen.getByTestId('shift-modal-tab-schedules'));
    await user.click(screen.getByTestId('schedule-agent-select'));
    await user.click(screen.getByTestId('schedule-agent-select-option-2'));
    await user.click(screen.getByTestId('schedule-shift-select'));
    await user.click(screen.getByTestId('schedule-shift-select-option-1'));
    await user.click(screen.getByTestId('btn-assign-schedule'));
    await waitFor(() => expect(api.createShiftSchedule).toHaveBeenCalled());

    renderWithProviders(<TextSearchReportView />);
    await typeTextPill(user, 'filter-text-search-session', '501');
    await typeTextPill(user, 'text-search-input', 'فاتوره');
    // The Link column of the structure table renders "Open" (R7 B4).
    const openLink = await within(
      await screen.findByTestId('text-search-results-table')
    ).findByRole('button', { name: 'Open' });
    await user.click(openLink);
  }, LONG_TEST_TIMEOUT_MS);

  it('exercises filter inputs, pagination controls, and shift/schedule deletion callbacks', async () => {
    const api = setupMockApi();
    vi.spyOn(api, 'listShiftSchedules').mockResolvedValue({
      schedules: [
        {
          id: 9,
          shift_id: 1,
          shift_name: 'Night Shift',
          user_id: 2,
          user_name: 'Nadia Agent',
          effective_from: '2026-12-16',
          effective_to: null,
        },
      ],
    });
    vi.spyOn(api, 'deleteReportShift').mockResolvedValue(undefined);
    vi.spyOn(api, 'deleteShiftSchedule').mockResolvedValue(undefined);
    const user = userEvent.setup();

    const onPageChange = vi.fn();
    renderWithProviders(
      <ReportDataTable
        columns={[{ key: 'name', header: 'Name', render: (r: { id: number; name: string }) => r.name }]}
        rows={[{ id: 1, name: 'Row 1' }]}
        rowKey={(r) => r.id}
        pagination={{ page: 2, per_page: 1, total: 3, total_pages: 3 }}
        onPageChange={onPageChange}
      />
    );
    const pageButtons = screen.getAllByRole('button');
    await user.click(pageButtons[0]);
    await user.click(pageButtons[1]);
    expect(onPageChange).toHaveBeenCalledWith(1);
    expect(onPageChange).toHaveBeenCalledWith(3);

    renderWithProviders(<ReportsHubView />);
    await user.click(screen.getByTestId('report-card-agents-activity'));

    const { unmount: unmountSales } = renderWithProviders(<SalesInsightsReportView />);
    await waitFor(() => expect(screen.getByTestId('sales-insights-report-view')).toBeInTheDocument());
    await pickPillOption(user, 'filter-sales-root-cause', 'price');
    // A cause belongs to an abandoned order only: another Type hides the Root Cause filter.
    await pickPillOption(user, 'filter-sales-type', 'confirmed_sale');
    expect(screen.queryByTestId('filter-sales-root-cause')).not.toBeInTheDocument();
    await pickPillOption(user, 'filter-sales-lead-score', '80');
    await pickPillOption(user, 'filter-sales-platform', 'Channel::WebWidget');
    unmountSales();

    const { unmount: unmountHist } = renderWithProviders(<HistoricalPerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('historical-performance-report-view')).toBeInTheDocument());
    await setDayHour(user, 'filter-historical-hour', '9', '17');
    await pickPillOption(user, 'filter-historical-platform', 'Channel::WebWidget');
    await pickPillOption(user, 'filter-historical-channel', '10');
    await pickPillOption(user, 'filter-historical-workgroup', '1');
    await pickPillOption(user, 'filter-historical-agent', '2');
    await typeTextPill(user, 'filter-historical-session', '501');
    unmountHist();

    const { unmount: unmountCsat } = renderWithProviders(<CsatReportView />);
    await waitFor(() => expect(screen.getByTestId('csat-report-view')).toBeInTheDocument());
    await pickPillOption(user, 'filter-csat-platform', 'Channel::WebWidget');
    await pickPillOption(user, 'filter-csat-channel', '10');
    await pickPillOption(user, 'filter-csat-agent', '2');
    await pickPillOption(user, 'filter-csat-dissatisfaction-reason', 'Slow response');
    await typeTextPill(user, 'filter-csat-session', '501');
    unmountCsat();

    const { unmount: unmountLabels } = renderWithProviders(<ConversationsLabelsReportView />);
    await waitFor(() => expect(screen.getByTestId('conversations-labels-report-view')).toBeInTheDocument());
    await pickPillOption(user, 'filter-labels-platform', 'Channel::WebWidget');
    unmountLabels();

    const { unmount: unmountAct } = renderWithProviders(<AgentsActivityReportView />);
    await waitFor(() => expect(screen.getByTestId('agents-activity-report-view')).toBeInTheDocument());
    await pickPillOption(user, 'filter-activity-workgroup', '1');
    unmountAct();

    const { unmount: unmountPerf } = renderWithProviders(<AgentsPerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('agents-performance-report-view')).toBeInTheDocument());
    await pickPillOption(user, 'filter-performance-workgroup', '1');
    unmountPerf();

    const { unmount: unmountAdh } = renderWithProviders(<AgentsAdherenceReportView />);
    await waitFor(() => expect(screen.getByTestId('agents-adherence-report-view')).toBeInTheDocument());
    await pickPillOption(user, 'filter-adherence-agent', '2');
    await user.click(screen.getByTestId('btn-open-shift-modal'));
    // The view opens on the first reference tab (R7 B6), so the shift
    // name is only in the modal's shift list.
    await within(screen.getByTestId('shift-management-modal')).findByText('Night Shift');
    await user.type(screen.getByTestId('shift-tz-input'), ' ');
    const modalButtons = screen.getByTestId('shift-management-modal').querySelectorAll('button');
    await user.click(modalButtons[modalButtons.length - 1]);
    await waitFor(() => expect(api.deleteReportShift).toHaveBeenCalled());
    await user.click(screen.getByTestId('shift-modal-tab-schedules'));
    await waitFor(() => expect(screen.getAllByText('Nadia Agent').length).toBeGreaterThanOrEqual(2));
    const schedButtons = screen.getByTestId('shift-management-modal').querySelectorAll('button');
    await user.click(schedButtons[schedButtons.length - 1]);
    await waitFor(() => expect(api.deleteShiftSchedule).toHaveBeenCalled());
    unmountAdh();
  }, LONG_TEST_TIMEOUT_MS);


  it('renders reference tabs in order on Historical, CSAT and Adherence (R7 B2)', async () => {
    const api = setupMockApi();
    const user = userEvent.setup();

    const { unmount: unmountHist } = renderWithProviders(<HistoricalPerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-hist-total')).toHaveTextContent('1,200'));
    expect(screen.getByTestId('historical-tab-overall')).toHaveTextContent('Overall Sessions Performance');
    expect(screen.getByTestId('historical-tab-metrics')).toHaveTextContent('Metrics Performance Details');
    await user.click(screen.getByTestId('historical-tab-routed'));
    await waitFor(() =>
      expect(api.getHistoricalPerformanceReport).toHaveBeenCalledWith(expect.objectContaining({ tab: 'routed' }))
    );
    unmountHist();

    const { unmount: unmountCsat } = renderWithProviders(<CsatReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-csat-score')).toBeInTheDocument());
    expect(screen.getByTestId('csat-tab-overall')).toHaveTextContent('Overall Performance');
    await user.click(screen.getByTestId('csat-tab-agents'));
    await waitFor(() => expect(screen.getByTestId('csat-responses-table')).toBeInTheDocument());
    unmountCsat();

    renderWithProviders(<AgentsAdherenceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-avg-ready-time')).toBeInTheDocument());
    expect(api.getAgentsAdherenceReport).toHaveBeenCalledWith(
      expect.objectContaining({ tab: 'adherence_performance' })
    );
    expect(screen.getByTestId('adherence-tab-adherence_performance')).toHaveTextContent(
      'Agents Adherence Performance & Details'
    );
    expect(screen.getByTestId('adherence-tab-not_ready_breakdown')).toHaveTextContent('Not Ready Breakdown Details');
    expect(screen.getByTestId('adherence-tab-schedule_adherence')).toHaveTextContent('Schedule Adherence');
    await user.click(screen.getByTestId('adherence-tab-not_ready_breakdown'));
    await waitFor(() =>
      expect(api.getAgentsAdherenceReport).toHaveBeenCalledWith(
        expect.objectContaining({ tab: 'not_ready_breakdown' })
      )
    );
  });

  it('invokes all Phase 6 OmniApiClient endpoints with proper paths and query strings', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => ({}),
      blob: async () => new Blob(['ok']),
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = useAuthStore.getState().api;

    await api.updateWorkspaceTimezone(1, 'Africa/Cairo');
    await api.updateNotReadyThresholds(1, 45, 60);
    await api.getReportsCatalog();
    await api.getHomeReportsSummary();
    await api.getLivePerformanceReport({ tab: 'overall', date: '2026-12-16' });
    await api.getHistoricalPerformanceReport({ granularity: 'day' });
    await api.getCsatReport({ rating: 5 });
    await api.getAgentsAdherenceReport({ from: '2026-12-01' });
    await api.getTextSearchReport({ q: 'مرحبا' });
    await api.getSalesInsightsReport({ status: 'paid' });
    await api.getConversationsLabelsReport({});
    await api.getAgentsActivityReport({});
    await api.getAgentsPerformanceReport({});
    await api.exportReport('live-performance', 'csv', { tab: 'overall' });
    await api.rotateSalesApiKey();
    await api.listReportShifts();
    await api.createReportShift({
      name: 'S1',
      timezone: 'UTC',
      start_time: '09:00',
      end_time: '17:00',
      break_allowance_min: 30,
      days_of_week: [1, 2, 3, 4, 5],
    });
    await api.updateReportShift(1, { name: 'S1 Updated' });
    await api.deleteReportShift(1);
    await api.listShiftSchedules();
    await api.createShiftSchedule({ shift_id: 1, user_id: 2, effective_from: '2026-12-01' });
    await api.deleteShiftSchedule(1);

    expect(fetchMock).toHaveBeenCalledTimes(22);
    vi.unstubAllGlobals();
  });

  it('defines every reference card on the 24-column grid without overlaps (R7 B3)', async () => {
    const counts = Object.fromEntries(
      Object.entries(REPORT_STRUCTURE).map(([dash, tabs]) => [
        dash,
        Object.values(tabs).reduce((n, cards) => n + cards.length, 0),
      ])
    );
    expect(counts).toEqual({
      live: 40,
      historical: 45,
      csat: 15,
      adherence: 7,
      textSearch: 1,
      sales: 12,
      labels: 3,
    });
    for (const tabs of Object.values(REPORT_STRUCTURE)) {
      for (const cards of Object.values(tabs)) {
        const ids = new Set(cards.map((card) => card.id));
        expect(ids.size).toBe(cards.length);
        for (const card of cards) {
          expect(card.c).toBeGreaterThanOrEqual(0);
          expect(card.c + card.w).toBeLessThanOrEqual(24);
          expect(card.w).toBeGreaterThan(0);
          expect(card.h).toBeGreaterThan(0);
          if (card.type === 'table') expect(card.columns?.length).toBeGreaterThan(0);
          if (card.type === 'text') expect(card.noteKey).toBeTruthy();
          else expect(card.titleKey).toBeTruthy();
        }
        for (let i = 0; i < cards.length; i += 1) {
          for (let j = i + 1; j < cards.length; j += 1) {
            const a = cards[i];
            const b = cards[j];
            const overlap =
              a.c < b.c + b.w && b.c < a.c + a.w && a.r < b.r + b.h && b.r < a.r + a.h;
            expect(overlap).toBe(false);
          }
        }
      }
    }

    setupMockApi();
    renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
    const grid = screen.getByTestId('live-report-grid');
    expect(grid.style.gridTemplateColumns).toContain('repeat(24');
    expect(grid.style.gridAutoRows).toBe('50px');
    expect(grid.style.gap).toBe('16px');
    const totalItem = screen.getByTestId('kpi-live-total').parentElement;
    expect(totalItem?.style.gridColumn).toBe('1 / span 24');
    expect(totalItem?.style.gridRow).toBe('3 / span 3');
  });

  it('renders every reference card from the structure with honest empty states (R7 B4)', async () => {
    setupMockApi();
    const user = userEvent.setup();

    // Live overall: 9 cards (2 notes, 4 scalars, 2 bars, 1 line).
    const live = renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
    expect(screen.getByTestId('live-report-grid').children).toHaveLength(9);
    expect(screen.getByTestId('report-card-live-overall-note-0-0')).toHaveTextContent(
      'Daily Dashboard'
    );
    // Platforms/Channels bars bind the Live breakdown series (R7 B9).
    expect(
      screen.getByTestId('report-card-live-overall-conversations-platforms')
    ).not.toHaveTextContent('No results!');
    expect(
      screen.getByTestId('report-card-live-overall-conversations-channels')
    ).not.toHaveTextContent('No results!');
    live.unmount();

    // CSAT overall: 12 cards; gauge shows the real CSAT %.
    const csat = renderWithProviders(<CsatReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-csat-score')).toHaveTextContent('92.5%'));
    expect(screen.getByTestId('csat-report-grid').children).toHaveLength(12);
    expect(
      screen.getByTestId('report-card-csat-overall-dissatisfaction-reason')
    ).not.toHaveTextContent('No results!');
    csat.unmount();

    // Sales: 12 cards including both reference notes.
    const sales = renderWithProviders(<SalesInsightsReportView />);
    await waitFor(() =>
      expect(screen.getByTestId('report-card-sales-main-note-0-0')).toHaveTextContent(
        'updated every night at 01:00 GMT'
      )
    );
    expect(screen.getByTestId('sales-report-grid').children).toHaveLength(12);
    // B7: every Sales card binds the unified insights/orders data —
    // scalars, both donuts, the lines, the queue row chart and the table.
    await waitFor(() =>
      expect(
        screen.getByTestId('report-card-sales-main-minimum-sales-value-in-currency')
      ).toHaveTextContent('Minimum Sales Value in EGP')
    );
    for (const cardId of [
      'minimum-sales-value-in-currency',
      'conversations-classification',
      'abandoned-order-cause',
      'conversations',
      'sales-report-confirmed-sales',
      'sales-report-sales-volume-by-queue',
      'sales-report-sales-timeline',
      'average-daily-sales-value',
    ]) {
      expect(screen.getByTestId(`report-card-sales-main-${cardId}`)).not.toHaveTextContent(
        'No results!'
      );
    }
    // The table and the Average Sales Value card carry their own test ids.
    expect(screen.getByTestId('sales-orders-table')).not.toHaveTextContent('No results!');
    expect(screen.getByTestId('kpi-sales-aov')).toHaveTextContent('150.00 EGP');
    sales.unmount();

    // Labels: 3 cards, all bound to data since B5.
    const labels = renderWithProviders(<ConversationsLabelsReportView />);
    await waitFor(() =>
      expect(screen.getByTestId('labels-report-grid').children).toHaveLength(3)
    );
    expect(
      screen.getByTestId('report-card-labels-main-labels-per-session-details')
    ).toHaveTextContent('vip_order');
    labels.unmount();

    // Adherence reference tab: donut + threshold note + breakdown table.
    renderWithProviders(<AgentsAdherenceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-avg-ready-time')).toBeInTheDocument());
    await user.click(screen.getByTestId('adherence-tab-not_ready_breakdown'));
    await waitFor(() =>
      expect(screen.getByTestId('adherence-report-grid').children).toHaveLength(3)
    );
    expect(
      screen.getByTestId('report-card-adherence-not_ready_breakdown-note-5-0')
    ).toHaveTextContent('Within Limit: <= 45 minutes');
  });

  it('binds the B5 chart series on Historical, Live, CSAT and Labels (R7 B5)', async () => {
    setupMockApi();
    const user = userEvent.setup();
    const bound = (testId: string) =>
      expect(screen.getByTestId(testId)).not.toHaveTextContent('No results!');

    const hist = renderWithProviders(<HistoricalPerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-hist-total')).toHaveTextContent('1,200'));
    for (const id of ['conversations-platforms', 'conversations-channels', 'conversations-day-hour',
                      'conversations-daily', 'conversations-weekly', 'conversations-monthly']) {
      bound(`report-card-historical-overall-${id}`);
    }
    // B11: event scalars + Score Board extras on Routed.
    await user.click(screen.getByTestId('historical-tab-routed'));
    await waitFor(() =>
      expect(
        screen.getByTestId('report-card-historical-routed-misses-impacted-conversations')
      ).toHaveTextContent('5')
    );
    expect(screen.getByTestId('report-card-historical-routed-agents-misses')).toHaveTextContent('7');
    expect(screen.getByTestId('report-card-historical-routed-agents-transfers')).toHaveTextContent('3');
    expect(screen.getByTestId('report-card-historical-routed-agent-score-board')).toHaveTextContent(
      '4.25'
    );
    // B12: Assigned + Handled detail tables bind rows.
    expect(
      screen.getByTestId('report-card-historical-routed-assigned-conversations-details')
    ).toHaveTextContent('#601');
    expect(
      screen.getByTestId('report-card-historical-routed-handled-conversations-details')
    ).toHaveTextContent('#601');
    await user.click(screen.getByTestId('historical-tab-manual_joined'));
    await waitFor(() =>
      expect(
        screen.getByTestId('report-card-historical-manual_joined-manual-joined-conversations')
      ).toHaveTextContent('2')
    );
    await user.click(screen.getByTestId('historical-tab-abandoned'));
    await waitFor(() =>
      expect(screen.getByTestId('historical-report-grid').children).toHaveLength(6)
    );
    for (const id of ['abandoned-conversations-channels', 'abandoned-conversations-daily',
                      'abandoned-conversations-weekly', 'abandoned-conversations-monthly']) {
      bound(`report-card-historical-abandoned-${id}`);
    }
    await user.click(screen.getByTestId('historical-tab-metrics'));
    await waitFor(() =>
      expect(screen.getByTestId('historical-report-grid').children).toHaveLength(9)
    );
    for (const id of ['metrics-performance-queues', 'metrics-performance-channels',
                      'metrics-performance-platforms', 'metrics-performance-day-hour',
                      'metrics-performance-monthly']) {
      bound(`report-card-historical-metrics-${id}`);
    }
    hist.unmount();

    const live = renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
    bound('report-card-live-overall-conversations-day-hour');
    expect(screen.getByTestId('report-card-live-overall-note-8-0')).toHaveTextContent(
      'Any difference between Routed'
    );
    // B9: operational scalars on Routed, Metrics Performance bars.
    await user.click(screen.getByTestId('live-tab-routed'));
    await waitFor(() =>
      expect(
        screen.getByTestId('report-card-live-routed-operational-routed-conversations-to-agent')
      ).toHaveTextContent('180')
    );
    expect(
      screen.getByTestId('report-card-live-routed-operational-waiting-time-avg')
    ).not.toHaveTextContent('No results!');
    // B10: Agent Score Board + Handled details bind real rows.
    expect(screen.getByTestId('report-card-live-routed-agent-score-board')).toHaveTextContent(
      'Nadia Agent'
    );
    expect(screen.getByTestId('report-card-live-routed-agent-score-board')).toHaveTextContent(
      '4.50'
    );
    expect(
      screen.getByTestId('report-card-live-routed-handled-conversations-details')
    ).toHaveTextContent('#501');
    await user.click(screen.getByTestId('live-tab-metrics'));
    await waitFor(() => expect(screen.getByTestId('live-report-grid').children).toHaveLength(8));
    for (const id of ['metrics-performance-queues', 'metrics-performance-channels',
                      'metrics-performance-platforms', 'metrics-performance-day-hour']) {
      bound(`report-card-live-metrics-${id}`);
    }
    await user.click(screen.getByTestId('live-tab-abandoned'));
    await waitFor(() => expect(screen.getByTestId('live-report-grid').children).toHaveLength(3));
    bound('report-card-live-abandoned-abandoned-conversations-day-hour');
    live.unmount();

    const csat = renderWithProviders(<CsatReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-csat-score')).toHaveTextContent('92.5%'));
    for (const id of ['dissatisfaction-reason', 'csat-platform', 'csat-channel',
                      'csat-daily', 'csat-weekly', 'csat-monthly']) {
      bound(`report-card-csat-overall-${id}`);
    }
    await user.click(screen.getByTestId('csat-tab-agents'));
    await waitFor(() => expect(screen.getByTestId('csat-report-grid').children).toHaveLength(3));
    bound('report-card-csat-agents-csat-agent');
    bound('report-card-csat-agents-satisfaction-score-agent');
    expect(screen.getByTestId('csat-responses-table')).toHaveTextContent('WebWidget');
    csat.unmount();

    renderWithProviders(<ConversationsLabelsReportView />);
    await waitFor(() => expect(screen.getByTestId('labels-report-grid').children).toHaveLength(3));
    bound('report-card-labels-main-labels-distribution');
    bound('report-card-labels-main-labels-distribution-platforms');
    expect(
      screen.getByTestId('report-card-labels-main-labels-per-session-details')
    ).toHaveTextContent('vip_order');
  });

  it('formats durations as mm:ss / h m and displays error banner when a report API fails', async () => {
    expect(formatDurationSec(null)).toBe('-');
    expect(formatDurationSec(75)).toBe('01:15');
    expect(formatDurationSec(3720)).toBe('1h 2m');

    const api = setupMockApi();
    vi.spyOn(api, 'getLivePerformanceReport').mockRejectedValueOnce(new Error('Backend unavailable'));
    renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('report-error-banner')).toHaveTextContent('Backend unavailable'));
  });

  it('binds the reference adherence tabs and admin thresholds (R7 B6)', async () => {
    const api = setupMockApi();
    const user = userEvent.setup();

    // Opening tab is Tab 1: both KPI cards, Score Card and Details.
    renderWithProviders(<AgentsAdherenceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-avg-ready-time')).toHaveTextContent('7h 4m'));
    expect(screen.getByTestId('kpi-avg-not-ready-time')).toHaveTextContent('55:18');
    expect(screen.getByTestId('adherence-report-grid').children).toHaveLength(4);
    expect(screen.getByTestId('adherence-score-card-table')).toHaveTextContent('Nadia Agent');
    expect(screen.getByTestId('adherence-score-card-table')).toHaveTextContent('100%');
    expect(screen.getByTestId('adherence-details-table')).toHaveTextContent('Within Limit');
    expect(screen.getByTestId('adherence-details-table')).toHaveTextContent('2026-12-16');

    // Tab 2: donut with the three statuses, threshold note, breakdown rows.
    await user.click(screen.getByTestId('adherence-tab-not_ready_breakdown'));
    await waitFor(() =>
      expect(screen.getByTestId('not-ready-breakdown-table')).toHaveTextContent('Break')
    );
    expect(screen.getByTestId('not-ready-status-donut')).not.toHaveTextContent('No results!');
    expect(
      screen.getByTestId('report-card-adherence-not_ready_breakdown-note-5-0')
    ).toHaveTextContent('Warning: 46-60 minutes');

    // Tab 3 keeps our scheduled-shift adherence.
    await user.click(screen.getByTestId('adherence-tab-schedule_adherence'));
    await waitFor(() => expect(screen.getByTestId('adherence-table')).toBeInTheDocument());
    expect(screen.getByTestId('kpi-adherence-avg')).toHaveTextContent('94%');

    // Admin edits the thresholds from Account Settings.
    renderWithProviders(<AccountSettingsView />);
    const warningInput = screen.getByTestId('not-ready-warning-min-input');
    const exceededInput = screen.getByTestId('not-ready-exceeded-min-input');
    await user.clear(warningInput);
    await user.type(warningInput, '30');
    await user.clear(exceededInput);
    await user.type(exceededInput, '50');
    await user.click(screen.getByTestId('save-thresholds-btn'));
    await waitFor(() => expect(api.updateNotReadyThresholds).toHaveBeenCalledWith(1, 30, 50));
  });

  it('opens the card menu with Download CSV/XLSX for the card data (R7 C3)', async () => {
    setupMockApi();
    const user = userEvent.setup();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toBeInTheDocument());
    await user.click(screen.getByTestId('kpi-live-total-menu'));
    expect(screen.getByTestId('kpi-live-total-download-csv')).toHaveTextContent('Download CSV');
    expect(screen.getByTestId('kpi-live-total-download-xlsx')).toHaveTextContent('Download XLSX');
    await user.click(screen.getByTestId('kpi-live-total-download-csv'));
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it('renders the tab bar on one line with overflow chevron (R7 C4)', async () => {
    setupMockApi();
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(
      <ReportTabs
        tabs={[
          { key: 'overall', labelKey: 'reports.tabs.overallConversations' },
          { key: 'routed', labelKey: 'reports.tabs.routed' },
        ]}
        value="overall"
        onChange={onChange}
        testId="c4-tabs"
        tabTestIdPrefix="c4-tab"
      />
    );
    expect(screen.getByTestId('c4-tab-overall')).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByTestId('c4-tab-routed'));
    expect(onChange).toHaveBeenCalledWith('routed');
  });

  it('shows only Reports in the hub breadcrumb (R7 C5)', async () => {
    setupMockApi();
    renderWithProviders(<ReportsHubView />);
    await waitFor(() => expect(screen.getByTestId('reports-hub-view')).toBeInTheDocument());
    expect(screen.getByTestId('reports-hub-view')).toHaveTextContent('Reports');
    expect(screen.getByTestId('report-card-live-performance')).toHaveTextContent('VIEW');
  });

  it('caps detail tables at 2,000 rows and shows No results! when empty (R7 C7)', async () => {
    setupMockApi();
    const rows = Array.from({ length: 2005 }, (_, index) => ({ id: index + 1, name: `Row ${index + 1}` }));
    const capped = renderWithProviders(
      <ReportDataTable
        testId="c7-capped-table"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[{ key: 'name', header: 'Name', render: (row) => row.name }]}
      />
    );
    expect(screen.getByTestId('c7-capped-table-row-cap')).toHaveTextContent(
      'Showing first 2,000 rows'
    );
    expect(screen.getByTestId('c7-capped-table')).not.toHaveTextContent('Row 2005');
    capped.unmount();

    renderWithProviders(
      <ReportDataTable
        testId="c7-empty-table"
        rows={[]}
        rowKey={(row: { id: number }) => row.id}
        columns={[{ key: 'name', header: 'Name', render: () => '' }]}
      />
    );
    expect(screen.getByTestId('c7-empty-table-empty')).toHaveTextContent('No results!');
  });

  it('drops the Agent filter on Transfers and Abandoned tabs (R7 C7)', async () => {
    setupMockApi();
    const user = userEvent.setup();
    renderWithProviders(<LivePerformanceReportView />);
    await waitFor(() => expect(screen.getByTestId('filter-live-agent')).toBeInTheDocument());
    await user.click(screen.getByTestId('live-tab-transfers'));
    await waitFor(() =>
      expect(screen.queryByTestId('filter-live-agent')).not.toBeInTheDocument()
    );
    await user.click(screen.getByTestId('live-tab-abandoned'));
    await waitFor(() =>
      expect(screen.queryByTestId('filter-live-agent')).not.toBeInTheDocument()
    );
  });

  it('shows the Home onboarding banner driven by real state (R7 C8)', async () => {
    const api = setupMockApi();
    const user = userEvent.setup();
    vi.spyOn(api, 'listWorkspaceMembers').mockResolvedValue({
      members: [
        { user_id: 1, name: 'Owner', email: 'owner@demo.local', role: 'admin' },
        { user_id: 2, name: 'Nadia Agent', email: 'nadia@demo.local', role: 'agent' },
      ],
    } as never);
    vi.spyOn(api, 'listInboxConversations').mockResolvedValue({
      conversations: [],
      meta: { total: 0, page: 1, per_page: 1, scope: 'all', scope_counts: {} },
    } as never);
    renderWithProviders(<HomeView />);
    await waitFor(() =>
      expect(screen.getByTestId('home-onboarding-banner')).toHaveTextContent(
        "Let's get you started by completing these onboarding milestones"
      )
    );
    await waitFor(() =>
      expect(screen.getByTestId('home-onboarding-invite-team')).toHaveTextContent('Completed ✓')
    );
    expect(screen.getByTestId('home-onboarding-connect-channels-link')).toBeInTheDocument();
    expect(screen.getByTestId('home-onboarding-try-conversation-link')).toBeInTheDocument();
    await user.click(screen.getByTestId('home-onboarding-skip'));
    expect(screen.queryByTestId('home-onboarding-banner')).not.toBeInTheDocument();
  });
});
