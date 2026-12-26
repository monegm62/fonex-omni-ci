import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { CampaignsListView } from '@/modules/campaigns/CampaignsListView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { renderWithProviders } from './renderWithProviders';

const campaign = (id: number, extra: Record<string, unknown> = {}) => ({
  id, name: `Campaign ${id}`, channel: { id: 3, name: 'Acme Demo', phone_masked: '+20 10 •••• 0000' },
  status: 'completed', pause_reason: null, created_at: '2026-12-20T10:00:00Z', template_name: 'promo', language: 'en_US',
  counters: { total: 10, sent: 4, delivered: 3, read: 1, failed: 0, replied: 0, skipped: 0 }, ...extra,
});
const page = (data: unknown[], extra: Record<string, unknown> = {}) => ({
  data, pagination: { total: data.length, limit: 20, page: 1, totalPages: data.length ? 1 : 0, ...extra },
});

function mockApi() {
  const api = useAuthStore.getState().api as unknown as Record<string, unknown>;
  const mocks = {
    listCampaigns: vi.fn().mockResolvedValue(page([campaign(1)])),
    cancelCampaign: vi.fn().mockResolvedValue(campaign(1)),
    resumeCampaign: vi.fn().mockResolvedValue(campaign(1)),
  };
  Object.assign(api, mocks);
  return mocks;
}

const render = () => renderWithProviders(<CampaignsListView />);
const row = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement;

describe('campaigns list', () => {
  let api: ReturnType<typeof mockApi>;
  beforeEach(() => {
    setAppLocale('en');
    api = mockApi();
  });
  afterEach(() => {
    vi.useRealTimers();
    useUiStore.getState().reset();
  });

  it('shows the columns of the reference and a row', async () => {
    render();
    const cells = await row('Campaign 1');
    for (const name of ['Campaign', 'Channel', 'Status', 'Created at', '#ID']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(within(cells).getByText('Acme Demo')).toBeInTheDocument();
    expect(within(cells).getByText('Completed')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
  });

  it('shows the empty state with its action', async () => {
    api.listCampaigns.mockResolvedValue(page([]));
    render();
    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument();
    expect(screen.getByText('Create your first campaign to reach out to your audience.')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Create New Campaign' })).toHaveLength(2);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('offers to try again when the list cannot load', async () => {
    api.listCampaigns.mockRejectedValueOnce(new ApiError(500, 'boom'));
    render();
    expect(await screen.findByText('Could not load your campaigns')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Campaign 1')).toBeInTheDocument();
  });

  it('searches and filters on the server, from the first page', async () => {
    api.listCampaigns.mockResolvedValue(page([campaign(1)], { total: 45, totalPages: 3 }));
    render();
    await screen.findByText('Page 1 of 3 (45 total)');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    api.listCampaigns.mockResolvedValue(page([campaign(7, { name: 'Winter offer' })]));
    await userEvent.type(screen.getByRole('searchbox'), 'winter');
    expect(await screen.findByText('Winter offer')).toBeInTheDocument();
    expect(api.listCampaigns).toHaveBeenLastCalledWith(1, 20, { q: 'winter', status: '' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'completed');
    await waitFor(() => expect(api.listCampaigns).toHaveBeenLastCalledWith(1, 20, { q: 'winter', status: 'completed' }));
  });

  it('says nothing matches only once the server has answered', async () => {
    render();
    await screen.findByText('Campaign 1');
    api.listCampaigns.mockImplementation(() => new Promise(() => undefined));
    await userEvent.type(screen.getByRole('searchbox'), 'winter');
    expect(await screen.findByText('Loading campaigns…')).toBeInTheDocument();
    expect(screen.queryByText('No matching campaigns')).not.toBeInTheDocument();
    expect(screen.queryByText('Campaign 1')).not.toBeInTheDocument();
    api.listCampaigns.mockResolvedValue(page([]));
    await userEvent.type(screen.getByRole('searchbox'), 's');
    expect(await screen.findByText('No matching campaigns')).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
  });

  it('shows when a scheduled campaign will be sent', async () => {
    api.listCampaigns.mockResolvedValue(page([campaign(1, { status: 'scheduled', scheduled_at: '2027-01-05T12:00:00Z' })]));
    render();
    expect(within(await row('Campaign 1')).getByText(/^Sends .*05\/01\/2027/)).toBeInTheDocument();
  });

  it('pages on the server and changes the page size', async () => {
    api.listCampaigns.mockResolvedValue(page([campaign(1)], { total: 45, totalPages: 3 }));
    render();
    await screen.findByText('Page 1 of 3 (45 total)');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.listCampaigns).toHaveBeenLastCalledWith(2, 20, { q: '', status: '' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Campaigns per page' }), '50');
    await waitFor(() => expect(api.listCampaigns).toHaveBeenLastCalledWith(1, 50, { q: '', status: '' }));
  });

  it('says so when another page cannot load', async () => {
    api.listCampaigns.mockResolvedValueOnce(page([campaign(1)], { total: 45, totalPages: 3 }));
    api.listCampaigns.mockRejectedValueOnce(new ApiError(500, 'x'));
    render();
    await screen.findByText('Campaign 1');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your campaigns');
    expect(screen.queryByText('Campaign 1')).not.toBeInTheDocument();
    api.listCampaigns.mockResolvedValue(page([campaign(21)], { total: 45, totalPages: 3 }));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Campaign 21')).toBeInTheDocument();
  });

  it('refreshes a running campaign in place and keeps the rows when a refresh fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.listCampaigns.mockResolvedValue(page([campaign(1, { status: 'running' })]));
    render();
    const before = await row('Campaign 1');
    expect(within(before).getByText('4 of 10 sent')).toBeInTheDocument();
    api.listCampaigns.mockRejectedValueOnce(new ApiError(500, 'boom'));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getByText('4 of 10 sent')).toBeInTheDocument();
    expect(screen.queryByText('Could not load your campaigns')).not.toBeInTheDocument();
    api.listCampaigns.mockResolvedValue(
      page([campaign(1, { status: 'running', counters: { total: 10, sent: 9 } })])
    );
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getByText('9 of 10 sent')).toBeInTheDocument();
    expect(await row('Campaign 1')).toBe(before);
  });

  it('does not poll when nothing is running', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render();
    await screen.findByText('Campaign 1');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.listCampaigns).toHaveBeenCalledTimes(1);
  });

  it('says why a campaign is paused and resumes it after confirmation', async () => {
    api.listCampaigns.mockResolvedValue(page([campaign(1, { status: 'paused', pause_reason: 'billing' })]));
    render();
    const cells = await row('Campaign 1');
    expect(within(cells).getByText('Payment problem with Meta')).toBeInTheDocument();
    expect(screen.queryByText(/Fix the payment method/)).not.toBeInTheDocument();
    await userEvent.hover(within(cells).getByRole('button', { name: /Fix the payment method/ }));
    await userEvent.click(within(cells).getByRole('button', { name: 'Resume' }));
    expect(api.resumeCampaign).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(api.resumeCampaign).toHaveBeenCalledWith(1, false));
  });

  it('cancels only after confirmation', async () => {
    api.listCampaigns.mockResolvedValue(page([campaign(1, { status: 'running' })]));
    render();
    await userEvent.click(within(await row('Campaign 1')).getByRole('button', { name: 'Cancel campaign' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Keep campaign' }));
    expect(api.cancelCampaign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel campaign' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel campaign' }));
    await waitFor(() => expect(api.cancelCampaign).toHaveBeenCalledWith(1));
  });

  it('keeps the dialog and shows its own words when resume is refused', async () => {
    api.listCampaigns.mockResolvedValue(page([campaign(1, { status: 'paused', pause_reason: 'quality' })]));
    api.resumeCampaign.mockRejectedValue(new ApiError(409, 'Phone number quality is RED', { code: 'quality' }));
    render();
    await userEvent.click(within(await row('Campaign 1')).getByRole('button', { name: 'Resume' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resume' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'The quality of this number or template is too low to send now.'
    );
    expect(screen.queryByText(/RED/)).not.toBeInTheDocument();
  });

  const held = (confirmable: boolean, until: string | null = null) => ({
    reason: 'account_restricted', until, active: true, confirmable,
  });

  it.each([
    ['the server reports no restriction', null],
    ['the server does not take it', held(false, '2027-01-01T00:00:00Z')],
  ])('does not offer the lift confirmation when %s', async (_, restriction) => {
    api.listCampaigns.mockResolvedValue(
      page([campaign(1, { status: 'paused', pause_reason: 'account_restricted', restriction })])
    );
    render();
    await userEvent.click(within(await row('Campaign 1')).getByRole('button', { name: 'Resume' }));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(api.resumeCampaign).toHaveBeenCalledWith(1, false));
  });

  it('asks for an explicit confirmation when the server says it applies', async () => {
    api.listCampaigns.mockResolvedValue(
      page([campaign(1, { status: 'paused', pause_reason: 'quality', restriction: held(true) })])
    );
    api.resumeCampaign.mockRejectedValue(
      new ApiError(409, 'Meta restricted sending from this number', { code: 'account_restricted' })
    );
    render();
    await userEvent.click(within(await row('Campaign 1')).getByRole('button', { name: 'Resume' }));
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Confirm and resume' });
    expect(confirm).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(confirm);
    await waitFor(() => expect(api.resumeCampaign).toHaveBeenCalledWith(1, true));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('did not pass the check');
  });

  it('is fully translated in Arabic', async () => {
    api.listCampaigns.mockResolvedValue(page([]));
    setAppLocale('ar');
    render();
    expect(await screen.findByText(i18n.t('campaigns.emptyTitle'))).toHaveTextContent('لا توجد حملات بعد');
    setAppLocale('en');
  });
});
