/**
 * Work order R8 — reports frontend fixes, part 2: date validation (F8),
 * tab overflow chevron (F9), Text Search (F10), loading / errors (F11),
 * headings (F12), Sales API key (F13), Adherence paging (F14), Home
 * banner (F16), the remaining F17 UI checks, and the UI half of B13.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import {
  deferred,
  lastCallArg,
  mockCatalog,
  pickPillOption,
  setDayHour,
  setupMockApi,
  signInAs,
  typeTextPill,
} from './reportsTestKit';
import { i18n } from '@/app/i18n';
import { ApiError } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import { useUiStore } from '@/stores/ui.store';
import { AccountSettingsView } from '@/modules/account/AccountSettingsView';
import { HomeView } from '@/modules/home/HomeView';
import { onboardingSkipStorageKey } from '@/modules/home/onboardingSkip';
import { AgentsActivityReportView } from '@/modules/reports/AgentsActivityReportView';
import { AgentsAdherenceReportView } from '@/modules/reports/AgentsAdherenceReportView';
import { AgentsPerformanceReportView } from '@/modules/reports/AgentsPerformanceReportView';
import { HistoricalPerformanceReportView } from '@/modules/reports/HistoricalPerformanceReportView';
import { LivePerformanceReportView } from '@/modules/reports/LivePerformanceReportView';
import { ReportsHubView } from '@/modules/reports/ReportsHubView';
import { SalesInsightsReportView } from '@/modules/reports/SalesInsightsReportView';
import { TextSearchReportView } from '@/modules/reports/TextSearchReportView';
import { ReportKpiCard } from '@/modules/reports/components/ReportKpiCard';
import { ReportTabs } from '@/modules/reports/components/ReportTabs';

const LONG_TEST_TIMEOUT_MS = 30_000;

describe('Work order R8 — reports frontend (validation, states, paging, home, settings)', () => {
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
  // F8 — date validation
  // -------------------------------------------------------------------
  describe('F8 — date text inputs are validated', () => {
    it(
      'range: rejects an impossible date and from > to, then applies a valid range',
      async () => {
        const api = setupMockApi();
        const user = userEvent.setup();
        renderWithProviders(<HistoricalPerformanceReportView />);
        await waitFor(() => expect(screen.getByTestId('kpi-hist-total')).toBeInTheDocument());
        await user.click(screen.getByTestId('filter-historical-date'));
        await user.click(screen.getByTestId('filter-historical-date-preset-custom'));
        const from = screen.getByTestId('filter-historical-date-from');
        const to = screen.getByTestId('filter-historical-date-to');
        const apply = screen.getByTestId('filter-historical-date-apply');
        expect(apply).toBeEnabled();

        await user.type(from, '2026-02-30');
        expect(screen.getByTestId('filter-historical-date-error')).toHaveTextContent(
          'Enter a real date as YYYY-MM-DD.'
        );
        expect(screen.getByRole('alert')).toBe(screen.getByTestId('filter-historical-date-error'));
        expect(from).toHaveAttribute('aria-invalid', 'true');
        expect(from).toHaveAccessibleDescription('Enter a real date as YYYY-MM-DD.');
        expect(apply).toBeDisabled();

        await user.clear(from);
        await user.type(from, '2026-12-10');
        await user.type(to, '2026-12-01');
        expect(screen.getByTestId('filter-historical-date-error')).toHaveTextContent(
          'From must be on or before To.'
        );
        expect(apply).toBeDisabled();

        await user.clear(to);
        await user.type(to, '2026-12-16');
        expect(screen.queryByTestId('filter-historical-date-error')).not.toBeInTheDocument();
        expect(from).toHaveAttribute('aria-invalid', 'false');
        expect(apply).toBeEnabled();
        await user.click(apply);
        await waitFor(() =>
          expect(api.getHistoricalPerformanceReport).toHaveBeenLastCalledWith(
            expect.objectContaining({ from: '2026-12-10', to: '2026-12-16' })
          )
        );
        expect(screen.getByTestId('filter-historical-date')).toHaveTextContent(
          '2026-12-10 → 2026-12-16'
        );
      },
      LONG_TEST_TIMEOUT_MS
    );

    it('single date: rejects a date that does not exist', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toBeInTheDocument());
      await user.click(screen.getByTestId('filter-live-date'));
      await user.click(screen.getByTestId('filter-live-date-preset-custom'));
      const input = screen.getByTestId('filter-live-date-custom');
      await user.type(input, '2026-13-01');
      expect(screen.getByTestId('filter-live-date-error')).toHaveTextContent(
        'Enter a real date as YYYY-MM-DD.'
      );
      expect(screen.getByTestId('filter-live-date-apply')).toBeDisabled();
      await user.clear(input);
      await user.type(input, '2026-12-16');
      await user.click(screen.getByTestId('filter-live-date-apply'));
      await waitFor(() =>
        expect(api.getLivePerformanceReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ date: '2026-12-16' })
        )
      );
    });

    it(
      'shift modal: the schedule dates must be real and ordered before assigning',
      async () => {
        const api = setupMockApi();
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
        const user = userEvent.setup();
        renderWithProviders(<AgentsAdherenceReportView />);
        await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());
        await user.click(await screen.findByTestId('btn-open-shift-modal'));
        await user.click(screen.getByTestId('shift-modal-tab-schedules'));
        await user.click(screen.getByTestId('schedule-agent-select'));
        await user.click(screen.getByTestId('schedule-agent-select-option-2'));
        await user.click(screen.getByTestId('schedule-shift-select'));
        await user.click(await screen.findByTestId('schedule-shift-select-option-1'));

        const from = screen.getByLabelText('From Date');
        const to = screen.getByLabelText('To Date (optional)');
        await user.clear(from);
        await user.type(from, '2026-12-20');
        await user.type(to, '2026-12-01');
        expect(screen.getByTestId('schedule-date-error')).toHaveTextContent(
          'From must be on or before To.'
        );
        expect(screen.getByTestId('btn-assign-schedule')).toBeDisabled();

        await user.clear(to);
        await user.type(to, '2026-02-31');
        expect(screen.getByTestId('schedule-date-error')).toHaveTextContent(
          'Enter a real date as YYYY-MM-DD.'
        );
        expect(api.createShiftSchedule).not.toHaveBeenCalled();

        await user.clear(to);
        expect(screen.queryByTestId('schedule-date-error')).not.toBeInTheDocument();
        await user.click(screen.getByTestId('btn-assign-schedule'));
        await waitFor(() =>
          expect(api.createShiftSchedule).toHaveBeenCalledWith({
            shift_id: 1,
            user_id: 2,
            effective_from: '2026-12-20',
            effective_to: null,
          })
        );
      },
      LONG_TEST_TIMEOUT_MS
    );
  });

  // -------------------------------------------------------------------
  // F9 / F17 — tab bar overflow chevron
  // -------------------------------------------------------------------
  describe('F9 — tab bar overflow chevron', () => {
    let scrollWidth = 400;
    const clientWidth = 400;
    let scrollLeft = 0;
    const scrollBy = vi.fn();
    const originals: Record<string, PropertyDescriptor | undefined> = {};

    beforeEach(() => {
      scrollWidth = 400;
      scrollLeft = 0;
      scrollBy.mockClear();
      for (const key of ['scrollWidth', 'clientWidth', 'scrollLeft', 'scrollBy']) {
        originals[key] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
      }
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
        configurable: true,
        get: () => scrollWidth,
      });
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get: () => clientWidth,
      });
      Object.defineProperty(HTMLElement.prototype, 'scrollLeft', {
        configurable: true,
        get: () => scrollLeft,
        set: () => undefined,
      });
      Object.defineProperty(HTMLElement.prototype, 'scrollBy', {
        configurable: true,
        writable: true,
        value: scrollBy,
      });
    });

    afterEach(() => {
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
      }
    });

    const tabs = [
      { key: 'overall', labelKey: 'reports.tabs.overallConversations' },
      { key: 'routed', labelKey: 'reports.tabs.routed' },
    ];

    it('shows the chevron while tabs overflow, scrolls forward, and hides at the end', async () => {
      scrollWidth = 900;
      const user = userEvent.setup();
      renderWithProviders(
        <ReportTabs
          tabs={tabs}
          value="overall"
          onChange={vi.fn()}
          testId="f9-tabs"
          tabTestIdPrefix="f9-tab"
        />
      );
      const chevron = screen.getByTestId('f9-tabs-scroll-chevron');
      expect(chevron).toHaveAccessibleName('More tabs');
      await user.click(chevron);
      expect(scrollBy).toHaveBeenCalledWith({ left: 200, behavior: 'smooth' });

      scrollLeft = 500;
      fireEvent.scroll(screen.getByTestId('f9-tabs'));
      expect(screen.queryByTestId('f9-tabs-scroll-chevron')).not.toBeInTheDocument();
    });

    it('re-measures on resize and when the language changes the label widths', async () => {
      renderWithProviders(
        <ReportTabs
          tabs={tabs}
          value="overall"
          onChange={vi.fn()}
          testId="f9-tabs"
          tabTestIdPrefix="f9-tab"
        />
      );
      expect(screen.queryByTestId('f9-tabs-scroll-chevron')).not.toBeInTheDocument();

      scrollWidth = 900;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(screen.getByTestId('f9-tabs-scroll-chevron')).toBeInTheDocument();

      // Back to "fits"; only a language change happens next (no resize).
      scrollWidth = 400;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(screen.queryByTestId('f9-tabs-scroll-chevron')).not.toBeInTheDocument();

      scrollWidth = 900;
      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      expect(screen.getByTestId('f9-tabs-scroll-chevron')).toBeInTheDocument();
      // RTL scrolls the other way.
      await userEvent.setup().click(screen.getByTestId('f9-tabs-scroll-chevron'));
      expect(scrollBy).toHaveBeenLastCalledWith({ left: -200, behavior: 'smooth' });
    });
  });

  // -------------------------------------------------------------------
  // F10 — Text Search
  // -------------------------------------------------------------------
  describe('F10 — the Text pill runs the search', () => {
    it('searches on Enter inside the pill and has no second Apply button', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<TextSearchReportView />);
      expect(screen.queryByTestId('btn-text-search-submit')).not.toBeInTheDocument();
      expect(api.getTextSearchReport).not.toHaveBeenCalled();

      await user.click(screen.getByTestId('text-search-input'));
      await user.type(screen.getByTestId('text-search-input-input'), '  فاتوره {Enter}');
      await waitFor(() =>
        expect(api.getTextSearchReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ q: 'فاتوره', page: 1 })
        )
      );
      expect(screen.queryByTestId('text-search-input-popover')).not.toBeInTheDocument();
      expect(screen.getByTestId('text-search-input')).toHaveTextContent('فاتوره');
      expect(await screen.findByTestId('text-search-results-table')).toHaveTextContent('#501');
      // With every popover closed there is no Apply button left on the page.
      expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
    });

    it('searches on the pill Apply button and clears the results with the query', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<TextSearchReportView />);
      await typeTextPill(user, 'text-search-input', 'refund');
      await waitFor(() =>
        expect(api.getTextSearchReport).toHaveBeenLastCalledWith(
          expect.objectContaining({ q: 'refund' })
        )
      );
      await screen.findByText('#501');
      await user.click(screen.getByTestId('text-search-input-clear'));
      await waitFor(() =>
        expect(screen.getByTestId('text-search-results-table')).toHaveTextContent('No results!')
      );
    });
  });

  // -------------------------------------------------------------------
  // F11 / F12 — loading, errors, headings
  // -------------------------------------------------------------------
  describe('F11 — loading and error states', () => {
    it('clears KPI and chart data when a reload fails', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
      await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());
      expect(
        screen.getByTestId('report-card-live-overall-conversations-platforms')
      ).not.toHaveTextContent('No results!');

      vi.mocked(api.getLivePerformanceReport).mockRejectedValueOnce(
        new Error('Backend unavailable')
      );
      await pickPillOption(user, 'filter-live-workgroup', '1');
      expect(await screen.findByTestId('report-error-banner')).toHaveTextContent(
        'Backend unavailable'
      );
      expect(screen.getByTestId('kpi-live-total')).not.toHaveTextContent('256');
      expect(screen.getByTestId('kpi-live-total-empty')).toHaveTextContent('No results!');
      expect(
        screen.getByTestId('report-card-live-overall-conversations-platforms')
      ).toHaveTextContent('No results!');
    });

    it('dims the cards while a reload is running and keeps the rows on screen', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      const fixture = await api.getLivePerformanceReport({});
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
      await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());
      expect(screen.getByTestId('kpi-live-total')).not.toHaveAttribute('aria-busy');
      await user.click(screen.getByTestId('live-tab-misses'));
      await waitFor(() => expect(screen.getByTestId('live-report-table')).toHaveTextContent('#501'));

      const pending = deferred<typeof fixture>();
      vi.mocked(api.getLivePerformanceReport).mockReturnValueOnce(pending.promise);
      await pickPillOption(user, 'filter-live-workgroup', '1');
      const kpi = screen.getByTestId('report-card-live-misses-missed-impacted-conversations');
      await waitFor(() => expect(kpi).toHaveAttribute('aria-busy', 'true'));
      expect(kpi.className).toContain('opacity-60');
      const table = within(screen.getByTestId('live-report-table')).getByRole('table');
      expect(table).toHaveAttribute('aria-busy', 'true');
      expect(table.className).toContain('opacity-60');
      expect(table).toHaveTextContent('#501');
      expect(table).not.toHaveTextContent('Loading...');

      await act(async () => {
        pending.resolve(fixture);
        await pending.promise;
      });
      await waitFor(() => expect(kpi).not.toHaveAttribute('aria-busy'));
      expect(kpi.className).not.toContain('opacity-60');
    });

    it('shows the empty state, not 0 or 00:00, for a KPI the API did not return', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      const fixture = await api.getLivePerformanceReport({});
      vi.mocked(api.getLivePerformanceReport).mockResolvedValue({
        ...fixture,
        kpis: { ...fixture.kpis, avg_wait_sec: undefined, avg_operational_wait_sec: undefined },
      });
      renderWithProviders(<LivePerformanceReportView />);
      await user.click(await screen.findByTestId('live-tab-routed'));
      const waiting = await screen.findByTestId('report-card-live-routed-total-waiting-time-avg');
      await waitFor(() => expect(screen.getByTestId('kpi-live-frt')).toHaveTextContent('00:35'));
      expect(waiting).toHaveTextContent('No results!');
      expect(waiting).not.toHaveTextContent('00:00');
      expect(
        screen.getByTestId('report-card-live-routed-operational-waiting-time-avg')
      ).toHaveTextContent('No results!');

      // A real zero is still a value.
      renderWithProviders(
        <ReportKpiCard testId="zero-kpi" label="Real zero" value={0} tooltip="tip" />
      );
      expect(screen.getByTestId('zero-kpi')).toHaveTextContent('0');
      expect(screen.queryByTestId('zero-kpi-empty')).not.toBeInTheDocument();
    });

    it('does not print 0 on the agent dashboards when the load failed', async () => {
      const api = setupMockApi();
      vi.mocked(api.getAgentsActivityReport).mockRejectedValue(new Error('down'));
      vi.mocked(api.getAgentsPerformanceReport).mockRejectedValue(new Error('down too'));
      const activity = renderWithProviders(<AgentsActivityReportView />);
      expect(await screen.findByTestId('report-error-banner')).toHaveTextContent('down');
      for (const id of ['kpi-act-agents', 'kpi-act-ready', 'kpi-act-notready', 'kpi-act-transitions']) {
        expect(screen.getByTestId(`${id}-empty`)).toHaveTextContent('No results!');
      }
      // Column headers come from i18n.
      expect(screen.getByRole('columnheader', { name: 'Not Ready (min)' })).toBeInTheDocument();
      activity.unmount();

      renderWithProviders(<AgentsPerformanceReportView />);
      expect(await screen.findByTestId('report-error-banner')).toHaveTextContent('down too');
      for (const id of ['kpi-perf-handled', 'kpi-perf-resolved', 'kpi-perf-misses', 'kpi-perf-tickets']) {
        expect(screen.getByTestId(`${id}-empty`)).toHaveTextContent('No results!');
      }
    });
  });

  describe('F12 — Live Performance heading', () => {
    it('renders the dashboard title once as h1 and once as h2', async () => {
      setupMockApi();
      renderWithProviders(<LivePerformanceReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
      expect(
        screen.getAllByRole('heading', { level: 1, name: 'Live Performance Dashboard' })
      ).toHaveLength(1);
      expect(
        screen.getAllByRole('heading', { level: 2, name: 'Live Performance Dashboard' })
      ).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------
  // F13 — Sales API key
  // -------------------------------------------------------------------
  describe('B4 — Sales table shows the real amount for every status', () => {
    it('shows a pending order with its amount, not a dash', async () => {
      setupMockApi();
      renderWithProviders(<SalesInsightsReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-sales-aov')).toHaveTextContent('150.00'));
      const pendingRow = screen.getAllByRole('row').find((row) => row.textContent?.includes('502'));
      expect(pendingRow).toBeDefined();
      expect(pendingRow).toHaveTextContent('42.50 USD');
      expect(pendingRow).not.toHaveTextContent(/\s-\s*$/);
    });
  });

  describe('F13 — Sales "Generate API key"', () => {
    it('asks for confirmation; Cancel rotates nothing', async () => {
      const api = setupMockApi();
      const user = userEvent.setup();
      renderWithProviders(<SalesInsightsReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-sales-aov')).toHaveTextContent('150.00'));
      await user.click(screen.getByTestId('btn-rotate-sales-api-key'));
      const dialog = screen.getByRole('dialog', { name: 'Generate a new Sales API key?' });
      expect(dialog).toHaveTextContent('The current key stops working immediately.');
      await user.click(screen.getByTestId('sales-api-key-confirm-cancel'));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(api.rotateSalesApiKey).not.toHaveBeenCalled();
      expect(screen.queryByTestId('sales-api-key-banner')).not.toBeInTheDocument();
    });

    it('shows an error toast when the rotation fails and keeps the dialog open', async () => {
      const api = setupMockApi();
      vi.mocked(api.rotateSalesApiKey).mockRejectedValueOnce(new Error('nope'));
      const user = userEvent.setup();
      renderWithProviders(<SalesInsightsReportView />);
      await waitFor(() => expect(screen.getByTestId('kpi-sales-aov')).toHaveTextContent('150.00'));
      await user.click(screen.getByTestId('btn-rotate-sales-api-key'));
      await user.click(screen.getByTestId('sales-api-key-confirm-submit'));
      await waitFor(() =>
        expect(
          useUiStore
            .getState()
            .toasts.some(
              (toast) =>
                toast.type === 'error' &&
                toast.title === 'Could not generate the Sales API key. Please try again.'
            )
        ).toBe(true)
      );
      expect(screen.getByTestId('sales-api-key-confirm')).toBeInTheDocument();
      expect(screen.queryByTestId('sales-api-key-banner')).not.toBeInTheDocument();

      await waitFor(() => expect(screen.getByTestId('sales-api-key-confirm-submit')).toBeEnabled());
      await user.click(screen.getByTestId('sales-api-key-confirm-submit'));
      expect(await screen.findByTestId('sales-api-key-banner')).toHaveTextContent(
        'omni_sk_live_generated_key_1234'
      );
      expect(screen.queryByTestId('sales-api-key-confirm')).not.toBeInTheDocument();
    });

    it('translates the "API Key:" label', async () => {
      setupMockApi();
      const view = renderWithProviders(<SalesInsightsReportView />);
      expect(await screen.findByTestId('sales-api-key-prefix')).toHaveTextContent(
        'API Key: omni_sk_abcd12…'
      );
      view.unmount();
      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      renderWithProviders(<SalesInsightsReportView />);
      expect(await screen.findByTestId('sales-api-key-prefix')).toHaveTextContent(
        'مفتاح API: omni_sk_abcd12…'
      );
    });
  });

  // -------------------------------------------------------------------
  // F14 — Adherence server pagination
  // -------------------------------------------------------------------
  describe('F14 — Adherence Details / Breakdown are paged by the server', () => {
    it(
      'requests 25 rows per page and pages with the real totals',
      async () => {
        const api = setupMockApi();
        const user = userEvent.setup();
        const fixture = await api.getAgentsAdherenceReport({});
        vi.mocked(api.getAgentsAdherenceReport).mockResolvedValue({
          ...fixture,
          reference: fixture.reference
            ? {
                ...fixture.reference,
                pagination: { page: 1, per_page: 25, total: 130, total_pages: 6 },
              }
            : null,
        });
        const spy = vi.mocked(api.getAgentsAdherenceReport);
        renderWithProviders(<AgentsAdherenceReportView />);
        const details = await screen.findByTestId('adherence-details-table');
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({
            tab: 'adherence_performance',
            page: 1,
            per_page: 25,
          })
        );
        await waitFor(() => expect(details).toHaveTextContent('1 / 6 (130)'));
        // The Score Card is an aggregate: it has no pager of its own.
        expect(
          within(screen.getByTestId('adherence-score-card-table')).queryByRole('button', {
            name: 'Next',
          })
        ).not.toBeInTheDocument();

        await user.click(within(details).getByRole('button', { name: 'Next' }));
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({
            tab: 'adherence_performance',
            page: 2,
            per_page: 25,
          })
        );

        // Tab 2 pages the breakdown table and starts again at page 1.
        await user.click(screen.getByTestId('adherence-tab-not_ready_breakdown'));
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({
            tab: 'not_ready_breakdown',
            page: 1,
            per_page: 25,
          })
        );
        const breakdown = await screen.findByTestId('not-ready-breakdown-table');
        await user.click(within(breakdown).getByRole('button', { name: 'Next' }));
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({ tab: 'not_ready_breakdown', page: 2 })
        );

        // The scheduled-shift tab is not paged.
        await user.click(screen.getByTestId('adherence-tab-schedule_adherence'));
        await waitFor(() =>
          expect(lastCallArg(spy)).toMatchObject({ tab: 'schedule_adherence' })
        );
        expect(lastCallArg(spy)).not.toHaveProperty('per_page');
        expect(lastCallArg(spy)).not.toHaveProperty('page');
      },
      LONG_TEST_TIMEOUT_MS
    );
  });

  // -------------------------------------------------------------------
  // F16 — Home onboarding banner
  // -------------------------------------------------------------------
  describe('F16 — Home onboarding banner', () => {
    function mockHome(options: { members: number; channelsUsed: number; conversations: number }) {
      const api = setupMockApi();
      vi.spyOn(api, 'listWorkspaceMembers').mockResolvedValue({
        members: Array.from({ length: options.members }, (_, index) => ({
          user_id: index + 1,
          name: `Member ${index + 1}`,
          email: `member${index + 1}@demo.local`,
          role: 'agent',
        })),
      } as never);
      vi.spyOn(api, 'listInboxConversations').mockResolvedValue({
        conversations: [],
        meta: {
          total: options.conversations,
          page: 1,
          per_page: 1,
          scope: 'all',
          scope_counts: {},
        },
      } as never);
      vi.mocked(api.listChannels).mockResolvedValue({
        channels: [],
        limits: { webchat: { used: options.channelsUsed, limit: 5 } },
      } as never);
      return api;
    }

    it('hides itself when all three milestones are complete', async () => {
      mockHome({ members: 2, channelsUsed: 1, conversations: 4 });
      renderWithProviders(<HomeView />);
      await waitFor(() => expect(screen.getByTestId('home-live-count')).toHaveTextContent('142'));
      await waitFor(() =>
        expect(screen.getByTestId('home-channels-card')).toHaveTextContent(
          '1 connected channels / 5'
        )
      );
      expect(screen.queryByTestId('home-onboarding-banner')).not.toBeInTheDocument();
    });

    it('stays while a milestone is open and stores "Skip for now" per user and workspace', async () => {
      mockHome({ members: 2, channelsUsed: 0, conversations: 0 });
      const user = userEvent.setup();
      const first = renderWithProviders(<HomeView />);
      expect(await screen.findByTestId('home-onboarding-banner')).toBeInTheDocument();
      await user.click(screen.getByTestId('home-onboarding-skip'));
      expect(screen.queryByTestId('home-onboarding-banner')).not.toBeInTheDocument();

      const key = onboardingSkipStorageKey(1, 1);
      expect(key).toContain('u1');
      expect(key).toContain('w1');
      expect(window.localStorage.getItem(key)).toBe('1');
      // The old global flag is not written any more.
      expect(window.localStorage.getItem('omni-onboarding-skipped')).toBeNull();
      first.unmount();

      // Same user, same workspace: still skipped after a reload.
      const again = renderWithProviders(<HomeView />);
      await waitFor(() => expect(screen.getByTestId('home-live-count')).toHaveTextContent('142'));
      expect(screen.queryByTestId('home-onboarding-banner')).not.toBeInTheDocument();
      again.unmount();

      // Another workspace, and another user, each get the banner again.
      signInAs('admin', 2, 1);
      const otherWorkspace = renderWithProviders(<HomeView />);
      expect(await screen.findByTestId('home-onboarding-banner')).toBeInTheDocument();
      otherWorkspace.unmount();
      signInAs('admin', 1, 7);
      renderWithProviders(<HomeView />);
      expect(await screen.findByTestId('home-onboarding-banner')).toBeInTheDocument();
      expect(onboardingSkipStorageKey(7, 1)).not.toBe(key);
      expect(onboardingSkipStorageKey(1, 2)).not.toBe(key);
      expect(onboardingSkipStorageKey(undefined, null)).toBe(
        'omni-onboarding-skipped:uanon:wnone'
      );
    });
  });

  // -------------------------------------------------------------------
  // F17 — remaining UI checks
  // -------------------------------------------------------------------
  describe('F17 — hub breadcrumb, multi-select pill, Day Hour clamp', () => {
    it('shows exactly "Reports" in the hub breadcrumb', () => {
      setupMockApi();
      renderWithProviders(<ReportsHubView />);
      const breadcrumb = within(screen.getByTestId('omni-breadcrumb-card')).getByRole(
        'navigation',
        { name: 'Breadcrumb' }
      );
      expect(breadcrumb.textContent).toBe('Reports');
      expect(within(breadcrumb).getAllByRole('heading')).toHaveLength(1);
      expect(within(breadcrumb).queryByRole('link')).not.toBeInTheDocument();
    });

    it(
      'multi-select pill: several values, "N selected", search and clear',
      async () => {
        const api = setupMockApi();
        vi.mocked(api.getReportsCatalog).mockResolvedValue({
          ...mockCatalog,
          options: {
            ...mockCatalog.options,
            workgroups: [
              { id: 1, name: 'Billing Desk' },
              { id: 3, name: 'Sales Desk' },
              { id: 5, name: 'Returns' },
            ],
          },
        });
        const user = userEvent.setup();
        renderWithProviders(<LivePerformanceReportView />);
        await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
        await waitFor(() => expect(useReportsStore.getState().options).not.toBeNull());

        const pill = screen.getByTestId('filter-live-workgroup');
        await user.click(pill);
        await user.click(screen.getByTestId('filter-live-workgroup-option-1'));
        await user.click(screen.getByTestId('filter-live-workgroup-option-3'));
        // The search box narrows the list without losing the ticks.
        await user.type(screen.getByTestId('filter-live-workgroup-search'), 'ret');
        expect(screen.queryByTestId('filter-live-workgroup-option-1')).not.toBeInTheDocument();
        expect(screen.getByTestId('filter-live-workgroup-option-5')).toBeInTheDocument();
        await user.type(screen.getByTestId('filter-live-workgroup-search'), 'zzz');
        expect(screen.getByTestId('filter-live-workgroup-popover')).toHaveTextContent(
          'No records match the selected filters.'
        );
        await user.click(screen.getByTestId('filter-live-workgroup-apply'));

        await waitFor(() =>
          expect(api.getLivePerformanceReport).toHaveBeenLastCalledWith(
            expect.objectContaining({ workgroup_id: '1,3' })
          )
        );
        expect(pill).toHaveTextContent('2 selected');
        expect(pill).toHaveAccessibleName('Queues: 2 selected');

        // Re-opening shows the applied ticks; un-ticking one leaves one name.
        await user.click(pill);
        expect(screen.getByTestId('filter-live-workgroup-option-1')).toBeChecked();
        expect(screen.getByTestId('filter-live-workgroup-option-3')).toBeChecked();
        expect(screen.getByTestId('filter-live-workgroup-option-5')).not.toBeChecked();
        await user.click(screen.getByTestId('filter-live-workgroup-option-1'));
        await user.click(screen.getByTestId('filter-live-workgroup-apply'));
        await waitFor(() => expect(pill).toHaveTextContent('Sales Desk'));

        await user.click(screen.getByTestId('filter-live-workgroup-clear'));
        await waitFor(() =>
          expect(lastCallArg(vi.mocked(api.getLivePerformanceReport)).workgroup_id).toBeUndefined()
        );
        expect(pill).toHaveTextContent('Queues');
      },
      LONG_TEST_TIMEOUT_MS
    );

    it(
      'Day Hour: clamps to 0-23, orders the range and collapses a single hour',
      async () => {
        const api = setupMockApi();
        const user = userEvent.setup();
        renderWithProviders(<LivePerformanceReportView />);
        await waitFor(() => expect(screen.getByTestId('kpi-live-total')).toHaveTextContent('256'));
        const pill = screen.getByTestId('filter-live-hour');

        await setDayHour(user, 'filter-live-hour', '99', '-5');
        await waitFor(() =>
          expect(api.getLivePerformanceReport).toHaveBeenLastCalledWith(
            expect.objectContaining({ day_hour: '0-23' })
          )
        );
        expect(pill).toHaveTextContent('00:00 – 23:00');

        await user.click(pill);
        await user.clear(screen.getByTestId('filter-live-hour-from'));
        await user.clear(screen.getByTestId('filter-live-hour-to'));
        await user.type(screen.getByTestId('filter-live-hour-from'), '9.7');
        await user.type(screen.getByTestId('filter-live-hour-to'), '9');
        await user.click(screen.getByTestId('filter-live-hour-apply'));
        await waitFor(() =>
          expect(api.getLivePerformanceReport).toHaveBeenLastCalledWith(
            expect.objectContaining({ day_hour: '9' })
          )
        );
        expect(pill).toHaveTextContent('09:00');

        await user.click(pill);
        await user.clear(screen.getByTestId('filter-live-hour-from'));
        await user.clear(screen.getByTestId('filter-live-hour-to'));
        await user.click(screen.getByTestId('filter-live-hour-apply'));
        await waitFor(() =>
          expect(lastCallArg(vi.mocked(api.getLivePerformanceReport)).day_hour).toBeUndefined()
        );
        expect(pill).toHaveTextContent('Day Hour');
      },
      LONG_TEST_TIMEOUT_MS
    );
  });

  // -------------------------------------------------------------------
  // B13 (UI half) — workspace CSAT goal
  // -------------------------------------------------------------------
  describe('B13 — admin sets the workspace CSAT goal', () => {
    it(
      'validates 1..100 inline and saves a valid goal',
      async () => {
        const api = setupMockApi();
        vi.spyOn(api, 'updateCsatGoal').mockResolvedValue({ workspace_id: 1, csat_goal_pct: 85 });
        useAuthStore.setState((state) => ({
          activeWorkspace: state.activeWorkspace
            ? { ...state.activeWorkspace, csat_goal_pct: 70 }
            : state.activeWorkspace,
        }));
        const user = userEvent.setup();
        renderWithProviders(<AccountSettingsView />);
        const input = screen.getByLabelText('CSAT goal (%)');
        const save = screen.getByTestId('save-csat-goal-btn');
        expect(input).toHaveValue(70);
        expect(save).toBeEnabled();
        expect(screen.queryByTestId('csat-goal-error')).not.toBeInTheDocument();
        // The explanation lives in the (i) popover, not under the field.
        expect(screen.queryByText(/dashed Goal line/)).not.toBeInTheDocument();
        await user.click(screen.getByTestId('csat-goal-info'));
        expect(screen.getByTestId('csat-goal-tooltip')).toHaveTextContent('dashed Goal line');

        for (const bad of ['0', '101', '12.5']) {
          await user.clear(input);
          await user.type(input, bad);
          expect(screen.getByTestId('csat-goal-error')).toHaveTextContent(
            'Enter a whole number from 1 to 100.'
          );
          expect(input).toHaveAttribute('aria-invalid', 'true');
          expect(input).toHaveAccessibleDescription('Enter a whole number from 1 to 100.');
          expect(save).toBeDisabled();
        }
        await user.clear(input);
        expect(save).toBeDisabled();
        expect(api.updateCsatGoal).not.toHaveBeenCalled();

        await user.type(input, '85');
        expect(screen.queryByTestId('csat-goal-error')).not.toBeInTheDocument();
        await user.click(save);
        await waitFor(() => expect(api.updateCsatGoal).toHaveBeenCalledWith(1, 85));
        await waitFor(() =>
          expect(useAuthStore.getState().activeWorkspace?.csat_goal_pct).toBe(85)
        );
        expect(
          useUiStore.getState().toasts.some((toast) => toast.title === 'CSAT goal updated.')
        ).toBe(true);
      },
      LONG_TEST_TIMEOUT_MS
    );

    it('shows the server message when the goal is rejected, and hides the field from non-admins', async () => {
      const api = setupMockApi();
      vi.spyOn(api, 'updateCsatGoal').mockRejectedValue(
        new ApiError(422, 'csat_goal_pct must be between 1 and 100')
      );
      const user = userEvent.setup();
      const admin = renderWithProviders(<AccountSettingsView />);
      expect(screen.getByTestId('csat-goal-input')).toHaveValue(80);
      await user.click(screen.getByTestId('save-csat-goal-btn'));
      await waitFor(() =>
        expect(
          useUiStore
            .getState()
            .toasts.some(
              (toast) =>
                toast.type === 'error' &&
                toast.message === 'csat_goal_pct must be between 1 and 100'
            )
        ).toBe(true)
      );
      admin.unmount();

      signInAs('supervisor');
      renderWithProviders(<AccountSettingsView />);
      expect(screen.queryByTestId('csat-goal-input')).not.toBeInTheDocument();
    });

    it('shows the goal saved on the workspace list item when the session does not carry it', async () => {
      const api = setupMockApi();
      vi.mocked(api.listWorkspaces).mockResolvedValue({
        workspaces: [
          { id: 2, name: 'Other Workspace', csat_goal_pct: 55 },
          { id: 1, name: 'Demo Workspace', csat_goal_pct: 92 },
        ],
      });
      renderWithProviders(<AccountSettingsView />);
      expect(screen.getByTestId('csat-goal-input')).toHaveValue(80);
      await waitFor(() => expect(screen.getByTestId('csat-goal-input')).toHaveValue(92));
      expect(useAuthStore.getState().activeWorkspace?.csat_goal_pct).toBe(92);
      expect(api.listWorkspaces).toHaveBeenCalledTimes(1);
    });

    it('PATCHes /workspaces/:id/csat-goal with the integer goal', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({ workspace_id: 4, csat_goal_pct: 90 }),
      });
      vi.stubGlobal('fetch', fetchMock);
      try {
        const result = await useAuthStore.getState().api.updateCsatGoal(4, 90);
        expect(result).toEqual({ workspace_id: 4, csat_goal_pct: 90 });
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url.endsWith('/workspaces/4/csat-goal')).toBe(true);
        expect(init.method).toBe('PATCH');
        expect(JSON.parse(String(init.body))).toEqual({ csat_goal_pct: 90 });
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});
