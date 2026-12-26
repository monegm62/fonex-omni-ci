import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { formatDateTime } from '@/lib/dates';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/app/api';
import { setAppLocale } from '@/app/i18n';
import { CampaignDetailView } from '@/modules/campaigns/CampaignDetailView';
import { CampaignsListView } from '@/modules/campaigns/CampaignsListView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const campaign = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 5, name: 'Spring offer', channel: { id: 3, name: 'Acme Demo', phone_masked: '+20 10 •••• 0000' },
  status: 'completed', pause_reason: null, created_at: '2026-12-20T10:00:00Z', template_name: 'promo', language: 'en_US',
  counters: { total: 10, sent: 8, delivered: 6, read: 4, failed: 2, replied: 1, skipped: 3 },
  skipped: { invalid: 2, duplicate: 1 },
  failure_reasons: [{ error_code: '131026', error_title: 'Message undeliverable', count: 2 }],
  ...extra,
});
const recipient = (id: number, extra: Record<string, unknown> = {}) => ({
  id, phone_masked: '+20 12 •••• 0001', status: 'read', sent_at: '2026-12-20T10:01:00Z', delivered_at: '2026-12-20T10:02:00Z',
  read_at: '2026-12-20T10:03:00Z', failed_at: null, replied_at: null, error_code: null, error_title: null, conversation_id: null, ...extra,
});
const ROWS = [
  recipient(1, { replied_at: '2026-12-20T11:00:00Z', conversation_id: 42 }),
  recipient(2, { status: 'failed', failed_at: '2026-12-20T10:02:00Z', error_code: '131026', error_title: 'Message undeliverable' }),
  recipient(3, { status: 'held', phone_masked: 'erased' }),
  recipient(4, { status: 'failed', phone_masked: 'BSUID', error_title: 'Unknown error' }),
];
const rowsPage = (data: unknown[] = ROWS, extra: Record<string, unknown> = {}) => ({
  data, pagination: { total: data.length, limit: 20, page: 1, totalPages: data.length ? 1 : 0, ...extra },
});

function mockApi() {
  const api = useAuthStore.getState().api as unknown as Record<string, unknown>;
  const mocks = {
    getCampaign: vi.fn().mockResolvedValue(campaign()),
    listCampaignRecipients: vi.fn().mockResolvedValue(rowsPage()),
    listCampaigns: vi.fn().mockResolvedValue({ data: [campaign()], pagination: { total: 1, limit: 20, page: 1, totalPages: 1 } }),
    cancelCampaign: vi.fn().mockResolvedValue(campaign()),
    resumeCampaign: vi.fn().mockResolvedValue(campaign()),
  };
  Object.assign(api, mocks);
  return mocks;
}

function open(path = '/setup/campaigns/5') {
  const router = createMemoryRouter(
    [
      { path: '/setup/campaigns', element: <CampaignsListView /> },
      { path: '/setup/campaigns/:id', element: <CampaignDetailView /> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const counter = (key: string) => screen.getByTestId(`counter-${key}`);
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const fail = (status: number) => new ApiError(status, 'no', {});

describe('campaign detail', () => {
  let api: ReturnType<typeof mockApi>;
  beforeEach(() => {
    setAppLocale('en');
    api = mockApi();
  });
  afterEach(() => {
    vi.useRealTimers();
    useUiStore.getState().reset();
  });

  it('shows the header, the funnel with its shares, what was skipped and why sends failed', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Spring offer' })).toBeInTheDocument();
    expect(screen.getByText('#5')).toBeInTheDocument();
    expect(screen.getByText('promo')).toBeInTheDocument();
    expect(screen.getByText('Acme Demo')).toBeInTheDocument();
    expect(within(counter('sent')).getByText('8')).toBeInTheDocument();
    expect(within(counter('delivered')).getByText('75%')).toBeInTheDocument();
    expect(within(counter('read')).getByText('50%')).toBeInTheDocument();
    expect(within(counter('replied')).getByText('1')).toBeInTheDocument();
    expect(within(counter('failed')).getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Skipped: 3' })).toBeInTheDocument();
    expect(screen.getByText('Invalid number')).toBeInTheDocument();
    const reasons = screen.getByRole('region', { name: 'Failure reasons' });
    expect(within(reasons).getByText('131026')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel campaign' })).not.toBeInTheDocument();
  });

  it('lists recipients with masked numbers, and links a conversation only when there is one', async () => {
    open();
    const table = await screen.findByRole('region', { name: 'Recipients' });
    const links = await within(table).findAllByRole('link', { name: 'Open conversation' });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', '/service-desk/inbox?conversation=42');
    for (const text of ['Number deleted', 'No phone number', 'Held', 'Unknown error', 'Replied']) {
      expect(within(table).getByText(text)).toBeInTheDocument();
    }
    expect(api.listCampaignRecipients).toHaveBeenCalledWith(5, 1, 20);
  });

  it('asks the server for another page', async () => {
    api.listCampaignRecipients.mockImplementation((_id: number, page: number) =>
      Promise.resolve(rowsPage([recipient(page)], { total: 40, page, totalPages: 2 })));
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.listCampaignRecipients).toHaveBeenLastCalledWith(5, 2, 20));
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Recipients per page' }), '50');
    await waitFor(() => expect(api.listCampaignRecipients).toHaveBeenLastCalledWith(5, 1, 50));
  });

  it('says it is loading', () => {
    api.getCampaign.mockReturnValue(new Promise(() => {}));
    open();
    expect(screen.getByRole('status')).toHaveTextContent('Loading campaign…');
  });

  it('a failed load can be tried again', async () => {
    api.getCampaign.mockRejectedValueOnce(fail(500));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this campaign');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Spring offer' })).toBeInTheDocument();
  });

  it('says when there is no such campaign, also for an id that is not a number', async () => {
    api.getCampaign.mockRejectedValue(fail(404));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Campaign not found');
    expect(screen.getByRole('link', { name: 'Back To Campaigns' })).toHaveAttribute('href', '/setup/campaigns');
    api.getCampaign.mockClear();
    open('/setup/campaigns/abc');
    expect(screen.getAllByText('Campaign not found')).toHaveLength(2);
    expect(api.getCampaign).not.toHaveBeenCalled();
  });

  it('keeps the counters when only the recipients fail, and shows an empty list', async () => {
    api.listCampaignRecipients.mockRejectedValueOnce(fail(500)).mockResolvedValue(rowsPage([]));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the recipients');
    expect(counter('sent')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No recipients')).toBeInTheDocument();
  });

  it('refreshes every 5 seconds while running, keeps the data when a refresh fails, and stops when done', async () => {
    vi.useFakeTimers();
    api.getCampaign.mockResolvedValueOnce(campaign({ status: 'running' }));
    open();
    await tick(0);
    api.getCampaign.mockRejectedValueOnce(fail(500));
    await tick(5_000);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load this campaign');
    expect(counter('sent')).toBeInTheDocument();
    await tick(5_000);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await tick(30_000);
    expect(api.getCampaign).toHaveBeenCalledTimes(3);
    expect(api.listCampaignRecipients).toHaveBeenCalledTimes(3);
  });

  it('a campaign the server resumes itself is refreshed less often', async () => {
    vi.useFakeTimers();
    api.getCampaign.mockResolvedValue(campaign({ status: 'paused', pause_reason: 'daily_limit' }));
    open();
    await tick(0);
    await tick(14_000);
    expect(api.getCampaign).toHaveBeenCalledTimes(1);
    await tick(1_000);
    expect(api.getCampaign).toHaveBeenCalledTimes(2);
  });

  it('says that quiet hours hold a running campaign, and until when, here and in the list', async () => {
    const held = campaign({ status: 'running', quiet_until: '2026-12-21T06:00:00Z' });
    api.getCampaign.mockResolvedValue(held);
    api.listCampaigns.mockResolvedValue({ data: [held], pagination: { total: 1, limit: 20, page: 1, totalPages: 1 } });
    // Written like every other date, in the company's zone.
    const until = formatDateTime(held.quiet_until as string);
    expect(until).toMatch(/^21\/12\/2026 /);
    open();
    expect(await screen.findByTestId('campaign-quiet')).toHaveTextContent(`Quiet hours: Until ${until}`);
    cleanup();
    open('/setup/campaigns');
    expect(await screen.findByTestId('campaign-quiet')).toHaveTextContent(`Quiet hours: Until ${until}`);
  });

  it('shows why it is paused, and resumes and cancels through the confirmation', async () => {
    api.getCampaign.mockResolvedValue(campaign({ status: 'paused', pause_reason: 'billing' }));
    open();
    expect(await screen.findByText('Payment problem with Meta')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(api.resumeCampaign).toHaveBeenCalledWith(5, false));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel campaign' }));
    api.getCampaign.mockResolvedValue(campaign({ status: 'cancelled' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel campaign' }));
    await waitFor(() => expect(api.cancelCampaign).toHaveBeenCalledWith(5));
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel campaign' })).not.toBeInTheDocument();
  });

  it('is told in Arabic', async () => {
    setAppLocale('ar');
    open();
    expect(await screen.findByRole('region', { name: 'المستلمون' })).toBeInTheDocument();
    expect(await screen.findByText('الرقم محذوف')).toBeInTheDocument();
  });

  it('opens from a click on the row and from the name with the keyboard', async () => {
    const router = open('/setup/campaigns');
    await userEvent.click(await screen.findByText('#5'));
    expect(router.state.location.pathname).toBe('/setup/campaigns/5');
    await act(() => router.navigate('/setup/campaigns'));
    (await screen.findByRole('link', { name: 'Spring offer' })).focus();
    await userEvent.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe('/setup/campaigns/5');
  });

  it('counts failures out of everything tried, even when nothing was sent', async () => {
    api.getCampaign.mockResolvedValue(campaign({ counters: { total: 10, sent: 0, delivered: 0, read: 0, failed: 10, replied: 0, skipped: 0 } }));
    open();
    expect(await screen.findByTestId('counter-failed')).toHaveTextContent('100%');
  });

  it('puts our own codes into words and never shows them', async () => {
    api.listCampaignRecipients.mockResolvedValue(rowsPage([
      recipient(1, { status: 'unknown', error_code: 'watchdog_timeout', error_title: 'Dispatcher stopped before response was recorded' }),
      recipient(2, { status: 'unknown', error_code: '502', error_title: 'HTTP 502' }),
      recipient(3, { status: 'failed', error_code: 'frequency_cap', error_title: 'Frequency cap' }),
    ]));
    open();
    const table = await screen.findByRole('region', { name: 'Recipients' });
    expect(await within(table).findAllByText('No answer from WhatsApp')).toHaveLength(2);
    expect(within(table).getByText('Already reached the message limit')).toBeInTheDocument();
    expect(table).not.toHaveTextContent(/watchdog|Dispatcher|HTTP 502|frequency_cap/);
  });

  it('shows the rest of the total, only above zero', async () => {
    api.getCampaign.mockResolvedValue(campaign({
      counters: { total: 16, sent: 8, delivered: 6, read: 4, failed: 2, replied: 1, skipped: 3, unknown: 2, held: 1, pending: 0, cancelled: 0, suppressed: 3 },
    }));
    open();
    const rest = await screen.findByTestId('counter-rest');
    expect(rest).toHaveTextContent('Held1');
    expect(rest).toHaveTextContent('No answer from WhatsApp2');
    expect(rest).toHaveTextContent('Skipped at send time3');
    expect(rest).not.toHaveTextContent(/Pending|Cancelled/);
  });

  it('calls a row held back on purpose skipped, not failed', async () => {
    api.listCampaignRecipients.mockResolvedValue(rowsPage([recipient(1, { status: 'failed', error_code: 'cooldown' })]));
    open();
    const table = await screen.findByRole('region', { name: 'Recipients' });
    expect(await within(table).findByText('Skipped')).toBeInTheDocument();
    expect(table).not.toHaveTextContent('Failed');
  });

  it('says why a violation paused it', async () => {
    api.getCampaign.mockResolvedValue(campaign({ status: 'paused', pause_reason: 'policy_violation' }));
    open();
    expect(await screen.findByText('Meta reported a policy violation')).toBeInTheDocument();
  });

  it('says an account review paused it', async () => {
    api.getCampaign.mockResolvedValue(campaign({ status: 'paused', pause_reason: 'account_review' }));
    open();
    expect(await screen.findByText('Meta is still reviewing your account')).toBeInTheDocument();
  });
});
