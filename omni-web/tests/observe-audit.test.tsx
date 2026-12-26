import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { FlowsAuditView } from '@/modules/automation-studio/observe/FlowsAuditView';
import { useAuthStore } from '@/stores/auth.store';
import { RUN_FAILED, RUN_OK } from './observeFixtures';
import { renderAppRouter } from './renderWithProviders';

let api: Record<string, ReturnType<typeof vi.fn>>;
const page = (items: unknown[], total = items.length) => ({ items, total, page: 1, per_page: 2 });

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  api = {
    listFlowRuns: vi.fn().mockResolvedValue(page([RUN_OK, RUN_FAILED])),
    listAllAutomationFlows: vi.fn().mockResolvedValue([{ id: 11, name: 'Welcome Flow' }]),
    getFlowRun: vi.fn(),
  };
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
});
afterEach(() => vi.clearAllMocks());

function open() {
  const router = createMemoryRouter([{ path: '/', element: <FlowsAuditView /> }]);
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return userEvent.setup();
}

const button = (name: string) => screen.getByRole('button', { name });
const row = async (name: string) => (await screen.findByRole('cell', { name })).closest('tr')!;

describe('Flows Audit list', () => {
  it('shows each run with its columns', async () => {
    open();
    const failed = await row('Order Status');
    for (const header of ['Flow Name', 'Flow ID', 'Conversation ID', 'Platform', 'Executed Steps', 'Execution Duration', 'Errors', 'Timestamp']) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    expect(within(failed).getByText('Step failed')).toBeInTheDocument();
    expect(failed).not.toHaveTextContent('STEP_EXECUTION_ERROR');
    // The date the other lists use, so it stays on one line.
    expect(failed).toHaveTextContent(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2} [AP]M/);
    expect(within(failed).getByText('2 min 5 s')).toBeInTheDocument();
    expect(within(failed).getByText('WhatsApp')).toBeInTheDocument();
    const ok = await row('Welcome Flow');
    expect(within(ok).getByText('501')).toBeInTheDocument();
    expect(within(ok).getByText('2.4 s')).toBeInTheDocument();
    expect(within(ok).getByRole('button', { name: 'Inspect Details Welcome Flow' })).toBeInTheDocument();
  });

  it('shows the empty state of the reference, without its second line when something is filtered', async () => {
    api.listFlowRuns.mockResolvedValue(page([]));
    const user = open();
    expect(await screen.findByText('There is no data to show yet')).toBeInTheDocument();
    expect(screen.getByText('This log will automatically update once a flow has been added to your studio')).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'x');
    await user.click(button('Apply'));
    await waitFor(() => expect(api.listFlowRuns).toHaveBeenLastCalledWith({ q: 'x', page: 1 }));
    await waitFor(() => expect(screen.queryByText(/This log will automatically/)).not.toBeInTheDocument());
  });

  it('sends the filters when Apply is pressed, the failed switch replacing the status', async () => {
    const user = open();
    await row('Welcome Flow');
    await user.click(button('Filter'));
    await screen.findByRole('option', { name: 'Welcome Flow' });
    await user.selectOptions(screen.getByLabelText('Flow Name'), '11');
    await user.selectOptions(screen.getByLabelText('Select Flow Status'), 'completed');
    await user.type(screen.getByLabelText('From'), '2026-12-01');
    await user.type(screen.getByLabelText('To'), '2026-12-22');
    expect(api.listFlowRuns).toHaveBeenCalledTimes(1);
    await user.click(button('Apply'));
    // Midnight in Cairo, the zone of a company that did not choose one: the list below shows the same clocks.
    const from = '2026-11-30T22:00:00.000Z';
    // The last day is included: the request ends at the start of the next one.
    const to = '2026-12-22T22:00:00.000Z';
    await waitFor(() => expect(api.listFlowRuns).toHaveBeenLastCalledWith({ flow_id: 11, status: 'completed', from, to, page: 1 }));
    await user.click(screen.getByRole('checkbox', { name: 'Filter failed flows' }));
    expect(screen.getByLabelText('Select Flow Status')).toBeDisabled();
    await user.click(button('Apply'));
    await waitFor(() => expect(api.listFlowRuns).toHaveBeenLastCalledWith({ flow_id: 11, failed: true, from, to, page: 1 }));
  });

  it('pages, and Refresh asks for the same page while the rows stay', async () => {
    api.listFlowRuns.mockResolvedValue(page([RUN_OK, RUN_FAILED], 3));
    const user = open();
    await row('Welcome Flow');
    await user.click(button('Next'));
    await waitFor(() => expect(api.listFlowRuns).toHaveBeenLastCalledWith({ page: 2 }));
    api.listFlowRuns.mockReturnValue(new Promise(() => undefined));
    await user.click(button('Refresh'));
    expect(api.listFlowRuns).toHaveBeenLastCalledWith({ page: 2 });
    expect(screen.getByRole('cell', { name: 'Welcome Flow' })).toBeInTheDocument();
  });

  it('ignores an answer that arrives after a newer one', async () => {
    let late: (value: unknown) => void = () => undefined;
    api.listFlowRuns.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    const user = open();
    api.listFlowRuns.mockResolvedValue(page([RUN_FAILED]));
    await user.click(button('Refresh'));
    await row('Order Status');
    await act(async () => late(page([RUN_OK])));
    expect(screen.queryByRole('cell', { name: 'Welcome Flow' })).not.toBeInTheDocument();
  });

  it('says when the runs cannot be read and tries again', async () => {
    api.listFlowRuns.mockRejectedValueOnce(new Error('down'));
    const user = open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to get flow run statuses');
    await user.click(button('Try again'));
    expect(await row('Welcome Flow')).toBeInTheDocument();
  });

  it('is right-to-left in Arabic', async () => {
    setAppLocale('ar');
    open();
    expect(await screen.findByRole('columnheader', { name: 'اسم التدفق' })).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
  });
});

describe('Flows Audit access', () => {
  const seed = (role: 'agent' | 'supervisor') =>
    useAuthStore.setState({ initialized: true, isAuthenticated: true, role, selectedWorkspaceId: 1 });

  it('opens for a supervisor', async () => {
    seed('supervisor');
    renderAppRouter(['/setup/automation/flows-audit']);
    expect(await screen.findByRole('heading', { name: 'Flows Audit Dashboard' })).toBeInTheDocument();
  });

  it('does not open for an agent', async () => {
    seed('agent');
    renderAppRouter(['/setup/automation/flows-audit']);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Flows Audit Dashboard' })).not.toBeInTheDocument());
    expect(api.listFlowRuns).not.toHaveBeenCalled();
  });
});
