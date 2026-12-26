import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { CampaignCreateView } from '@/modules/campaigns/CampaignCreateView';
import { useAuthStore } from '@/stores/auth.store';

const channel = (id: number, name: string, status = 'connected', restriction: unknown = null) => ({
  phone_masked: '+20 10 •••• 0000', restriction,
  id, inbox_id: id, name, channel_kind: 'whatsapp_cloud', connection_status: status, enabled: true,
});
const template = (name: string, extra: Record<string, unknown> = {}) => ({
  name, language: 'en_US', category: 'MARKETING', status: 'APPROVED',
  components: [{ type: 'BODY', text: 'Hi {{1}}, welcome' }], body_text: 'Hi {{1}}, welcome', variable_count: 1,
  parameter_format: 'positional', header: null, body_variables: ['1'], buttons: [], ...extra,
});
const upload = (extra: Record<string, unknown> = {}) => ({
  id: 42, file_name: 'list.csv', columns: ['phone', 'first_name'], row_count: 5, valid_count: 3,
  skipped: { invalid: 1, duplicate: 1, opted_out: 0, no_consent: 0 },
  first_row: { phone_masked: '+20 10 •••• 0000', values: ['Nadia'] }, ...extra,
});
const limit = { tier: 'TIER_2K', unique_contacts_per_24h: 2000, template_sent_24h: 500, quality_rating: 'GREEN', checked_at: null };

function mockApi() {
  const api = useAuthStore.getState().api as unknown as Record<string, unknown>;
  const mocks = {
    listChannels: vi.fn().mockResolvedValue({ channels: [channel(2, 'Closed line', 'disconnected'), channel(1, 'Acme Demo')] }),
    getChannel: vi.fn(),
    getChannelMessagingLimit: vi.fn().mockResolvedValue(limit),
    listChannelTemplates: vi.fn().mockResolvedValue({
      templates: [template('spring_offer'), template('order_update', { category: 'UTILITY' }), template('login_code', { category: 'AUTHENTICATION' })],
    }),
    uploadCampaignAudience: vi.fn().mockResolvedValue(upload()),
    createCampaign: vi.fn().mockResolvedValue({ id: 9, status: 'running' }),
    listCampaigns: vi.fn(),
  };
  Object.assign(api, mocks);
  return mocks;
}

function open() {
  const router = createMemoryRouter(
    [
      { path: '/setup/campaigns', element: <p>the list</p> },
      { path: '/setup/campaigns/new', element: <CampaignCreateView /> },
      { path: '/setup/campaigns/:id', element: <p>the campaign</p> },
    ],
    { initialEntries: ['/setup/campaigns/new'] }
  );
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>
  );
  return router;
}

const file = () => new File(['phone,first_name\n+201200000000,Nadia'], 'list.csv', { type: 'text/csv' });
const send = () => screen.getByRole('button', { name: 'Send Campaign' });
const fileInput = () => screen.getByTestId('campaign-file') as HTMLInputElement;

async function fill({ consent = false } = {}) {
  await userEvent.type(screen.getByLabelText('Campaign name'), 'December news');
  await userEvent.click(await screen.findByRole('radio', { name: /Acme Demo/ }));
  await userEvent.click(await screen.findByRole('radio', { name: /spring_offer/ }));
  if (consent) {
    await userEvent.click(screen.getByRole('checkbox', { name: /agreed to receive/ }));
    await userEvent.type(screen.getByLabelText('Consent source'), 'Shop form');
  }
  await userEvent.upload(fileInput(), file());
  await screen.findByText('list.csv');
}

async function confirmSend() {
  await userEvent.click(send());
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send now' }));
}

describe('create campaign', () => {
  let api: ReturnType<typeof mockApi>;
  beforeEach(() => {
    setAppLocale('en');
    api = mockApi();
  });

  it('starts with the reference texts and a locked send button', async () => {
    open();
    expect(await screen.findByText('1 connected numbers')).toBeInTheDocument();
    expect(screen.getByText('Select a WhatsApp channel to see its approved templates')).toBeInTheDocument();
    expect(screen.getByText('Select a channel and template to preview the message')).toBeInTheDocument();
    expect(screen.getByText('0/255')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Closed line/ })).toBeDisabled();
    expect(screen.getByText('Disconnected')).toBeInTheDocument();
    expect(fileInput()).toBeDisabled();
    expect(send()).toBeDisabled();
  });

  it('says when there is no number, and when the numbers cannot load', async () => {
    api.listChannels.mockResolvedValueOnce({ channels: [] });
    open();
    expect(await screen.findByText('No connected WhatsApp numbers.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect a WhatsApp channel' })).toHaveAttribute('href', '/setup/channels');
  });

  it('retries the numbers after a failure', async () => {
    api.listChannels.mockRejectedValueOnce(new ApiError(500, 'x'));
    open();
    await screen.findByText('Could not load your WhatsApp numbers');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('radio', { name: /Acme Demo/ })).toBeInTheDocument();
  });

  it.each([
    [limit, '1,500'],
    [{ ...limit, tier: 'TIER_UNLIMITED', unique_contacts_per_24h: null }, 'This number has no daily cap on unique contacts.'],
    [{ ...limit, tier: null, unique_contacts_per_24h: null }, 'Limit not available'],
  ])('shows the number health %#', async (answer, text) => {
    api.getChannelMessagingLimit.mockResolvedValue(answer);
    open();
    await userEvent.click(await screen.findByRole('radio', { name: /Acme Demo/ }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('offers marketing and utility templates only, with a search', async () => {
    open();
    await userEvent.click(await screen.findByRole('radio', { name: /Acme Demo/ }));
    expect(await screen.findByRole('radio', { name: /spring_offer/ })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /login_code/ })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search templates' }), 'order');
    expect(screen.queryByRole('radio', { name: /spring_offer/ })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /order_update/ })).toBeInTheDocument();
  });

  it('shows results, skip reasons, the column of each placeholder and a filled preview', async () => {
    open();
    await fill();
    expect(screen.getByText('Invalid number')).toBeInTheDocument();
    expect(screen.getByText('Repeated number')).toBeInTheDocument();
    expect(screen.queryByText('No recorded consent')).not.toBeInTheDocument();
    expect(screen.getByTestId('campaign-mapping')).toHaveTextContent('{{1}}first_name');
    expect(screen.getByTestId('campaign-preview')).toHaveTextContent('Hi Nadia, welcome');
    expect(api.uploadCampaignAudience).toHaveBeenCalledWith(1, expect.any(File), null);
    expect(send()).toBeEnabled();
  });

  it('lists positional placeholders by number, whatever their order in the text', async () => {
    api.listChannelTemplates.mockResolvedValue({
      templates: [template('spring_offer', { body_text: '{{2}} for {{1}}', body_variables: ['2', '1'], variable_count: 2 })],
    });
    api.uploadCampaignAudience.mockResolvedValue(upload({ columns: ['phone', 'first', 'second'] }));
    open();
    await fill();
    expect(screen.getByTestId('campaign-mapping')).toHaveTextContent('{{1}}first{{2}}second');
  });

  it('sends consent with the file, and checks the file again when consent changes', async () => {
    open();
    await fill({ consent: true });
    expect(api.uploadCampaignAudience).toHaveBeenLastCalledWith(1, expect.any(File), { source: 'Shop form' });
    await userEvent.type(screen.getByLabelText('Consent source'), ' 2');
    expect(send()).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Check the file again' }));
    await waitFor(() => expect(send()).toBeEnabled());
    expect(api.uploadCampaignAudience).toHaveBeenLastCalledWith(1, expect.any(File), { source: 'Shop form 2' });
  });

  it('does not upload while consent is ticked without its source', async () => {
    open();
    await userEvent.click(await screen.findByRole('radio', { name: /Acme Demo/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /agreed to receive/ }));
    expect(screen.getByRole('button', { name: /Upload a CSV file/ })).toBeDisabled();
    await userEvent.upload(fileInput(), file());
    expect(api.uploadCampaignAudience).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Consent source'), 'Shop');
    expect(screen.getByRole('button', { name: /Upload a CSV file/ })).toBeEnabled();
  });

  it('explains a refused file in our words', async () => {
    api.uploadCampaignAudience.mockRejectedValue(new ApiError(422, 'server words', { error: 'file_name_special_chars' }));
    open();
    await userEvent.click(await screen.findByRole('radio', { name: /Acme Demo/ }));
    await userEvent.upload(fileInput(), file());
    expect(await screen.findByRole('alert')).toHaveTextContent('Remove spaces and special characters from the file name');
    expect(screen.queryByText('server words')).not.toBeInTheDocument();
  });

  it.each([
    [{ valid_count: 0 }, 'Nobody in this file can receive the campaign'],
    [{ columns: ['phone'] }, 'The template needs 1 columns after the phone column'],
  ])('blocks sending for %o', async (extra, message) => {
    api.uploadCampaignAudience.mockResolvedValue(upload(extra));
    open();
    await fill();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(send()).toBeDisabled();
  });

  it('requires the values the template needs for everyone', async () => {
    api.listChannelTemplates.mockResolvedValue({
      templates: [template('spring_offer', { header: { format: 'IMAGE' }, buttons: [{ type: 'URL', url_has_variable: true, text: 'Shop' }] })],
    });
    open();
    await fill();
    expect(send()).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Header image link'), 'https://acme.test/a.png');
    await userEvent.type(screen.getByLabelText('Button link ending'), 'sale');
    await confirmSend();
    expect(api.createCampaign.mock.calls[0][0].static_params).toEqual({
      header_media_url: 'https://acme.test/a.png', button_url_param: 'sale', button_index: 0,
    });
  });

  it('forgets the template and the file when the number changes', async () => {
    api.listChannels.mockResolvedValue({ channels: [channel(1, 'Acme Demo'), channel(3, 'Second line')] });
    open();
    await fill();
    await userEvent.click(screen.getByRole('radio', { name: /Second line/ }));
    expect(screen.queryByText('list.csv')).not.toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: /spring_offer/ })).not.toBeChecked();
  });

  it('confirms with the number of people, sends once on a double click, and says it is running', async () => {
    let done: (value: unknown) => void = () => undefined;
    api.createCampaign.mockReturnValue(new Promise((resolve) => { done = resolve; }));
    const router = open();
    await fill();
    await userEvent.click(send());
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('People receiving it: up to 3');
    expect(dialog).toHaveTextContent("sending can't be undone");
    const confirm = within(dialog).getByRole('button', { name: 'Send now' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(api.createCampaign).toHaveBeenCalledTimes(1);
    done({ id: 9, status: 'running' });
    expect(await screen.findByText('Campaign is running')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View campaign' }));
    expect(router.state.location.pathname).toBe('/setup/campaigns/9');
  });

  it('keeps the same key on a retry, and takes a new one when the campaign changed', async () => {
    api.createCampaign.mockRejectedValue(new ApiError(500, 'PG::Error'));
    open();
    await fill();
    await confirmSend();
    expect(await screen.findByRole('alert')).toHaveTextContent("We don't know if your campaign started");
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(api.createCampaign).toHaveBeenCalledTimes(2));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await userEvent.type(screen.getByLabelText('Campaign name'), ' 2');
    await confirmSend();
    await waitFor(() => expect(api.createCampaign).toHaveBeenCalledTimes(3));
    const keys = api.createCampaign.mock.calls.map((c) => c[0].idempotency_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(screen.queryByText(/PG::/)).not.toBeInTheDocument();
  });

  it('says how many were taken and why the others were not', async () => {
    api.createCampaign.mockResolvedValue({
      id: 9, status: 'running', counters: { total: 2, skipped: 1 }, skipped: { opted_out: 1, invalid: 0 },
    });
    open();
    await fill();
    expect(screen.getByText('list.csv').closest('[role="status"]')).toHaveTextContent('Will receive it: up to 3');
    await confirmSend();
    const done = await screen.findByRole('dialog', { name: 'Campaign is running' });
    expect(done).toHaveTextContent('Will receive it: 2');
    expect(done).toHaveTextContent('Asked not to be messaged1');
    expect(done).not.toHaveTextContent('Invalid number');
  });

  it('does not say it is running when nobody was left', async () => {
    api.createCampaign.mockResolvedValue({
      id: 9, status: 'running', counters: { total: 0, skipped: 3 }, skipped: { no_consent: 3 },
    });
    open();
    await fill();
    await confirmSend();
    const done = await screen.findByRole('dialog', { name: 'Nobody will receive this campaign' });
    expect(done).toHaveTextContent('No recorded consent3');
    expect(screen.queryByText('Campaign is running')).not.toBeInTheDocument();
  });

  it.each([
    ['a dropped connection', new TypeError('Failed to fetch')],
    ['a gateway error', new ApiError(502, 'x')],
  ])('does not claim a failure after %s, links to the list, and retries with the same key', async (_name, failure) => {
    api.createCampaign.mockRejectedValue(failure);
    const router = open();
    await fill();
    await confirmSend();
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("We don't know if your campaign started");
    expect(dialog).not.toHaveTextContent('Could not start');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(api.createCampaign).toHaveBeenCalledTimes(2));
    const [first, second] = api.createCampaign.mock.calls.map((c) => c[0].idempotency_key);
    expect(second).toBe(first);
    await userEvent.click(await within(dialog).findByRole('link', { name: 'Back To Campaigns' }));
    expect(router.state.location.pathname).toBe('/setup/campaigns');
  });

  it.each([401, 403, 429])('still does not claim a failure when the retry after a lost answer gets %i', async (status) => {
    api.createCampaign.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValue(new ApiError(status, 'x'));
    open();
    await fill();
    await confirmSend();
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByRole('alert');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(api.createCampaign).toHaveBeenCalledTimes(2));
    expect(within(dialog).getByRole('alert')).toHaveTextContent("We don't know if your campaign started");
    expect(dialog).not.toHaveTextContent('Could not start');
  });

  it.each([['paused', 'Paused'], ['completed', 'Completed'], ['cancelled', 'Cancelled']])('says %s, not running, when that is what the server answers', async (status, title) => {
    api.createCampaign.mockResolvedValue({ id: 9, status });
    open();
    await fill();
    await confirmSend();
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.queryByText(/Messages are being sent/)).not.toBeInTheDocument();
  });

  it('schedules for later with a zoned time', async () => {
    api.createCampaign.mockResolvedValue({ id: 9, status: 'scheduled' });
    open();
    await fill();
    await userEvent.click(send());
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Send later' }));
    expect(dialog).not.toHaveTextContent('as soon as you confirm');
    expect(within(dialog).getByRole('button', { name: 'Schedule campaign' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Date and time'), { target: { value: '2099-01-02T10:30' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Schedule campaign' }));
    expect(api.createCampaign.mock.calls[0][0].scheduled_at).toBe(new Date('2099-01-02T10:30').toISOString());
    expect(await screen.findByText('Campaign scheduled')).toBeInTheDocument();
    expect(screen.queryByText(/being sent to your contacts now/)).not.toBeInTheDocument();
  });

  it('never sends at once when the scheduled time passed while the dialog was open', async () => {
    open();
    await fill();
    await userEvent.click(send());
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Send later' }));
    fireEvent.change(within(dialog).getByLabelText('Date and time'), { target: { value: '2099-01-02T10:30' } });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date('2099-01-02T11:00').getTime());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Schedule campaign' }));
    expect(api.createCampaign).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose a time in the future');
    clock.mockRestore();
  });

  it('lists numbers masked, without reading each channel', async () => {
    open();
    expect((await screen.findAllByText('+20 10 •••• 0000'))[0]).toHaveAttribute('dir', 'ltr');
    expect(api.getChannel).not.toHaveBeenCalled();
  });

  it('takes a file with extra columns for a template without variables', async () => {
    api.listChannelTemplates.mockResolvedValue({
      templates: [template('spring_offer', { body_text: 'Hello', body_variables: [], components: [] })],
    });
    open();
    await fill();
    expect(send()).toBeEnabled();
  });

  it.each([
    ['upload_not_found', 'Check the campaign list before sending again.'],
    ['billing', 'Meta has a payment problem on this account.'],
    ['template_param_missing', 'Check the values the template needs.'],
  ])('explains the server code %s', async (code, message) => {
    api.createCampaign.mockRejectedValue(new ApiError(422, 'server words', { code }));
    open();
    await fill();
    await confirmSend();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByText('server words')).not.toBeInTheDocument();
  });

  const restricted = (extra: Record<string, unknown> = {}) => ({
    reason: 'account_restricted', until: null, active: true, confirmable: true, ...extra,
  });

  it('asks to confirm a lifted restriction before sending, when the server says it applies', async () => {
    api.listChannels.mockResolvedValue({ channels: [channel(1, 'Acme Demo', 'disconnected', restricted())] });
    api.createCampaign.mockRejectedValueOnce(new ApiError(500, 'x'));
    open();
    await fill();
    await userEvent.click(send());
    const dialog = screen.getByRole('dialog');
    const now = within(dialog).getByRole('button', { name: 'Send now' });
    expect(now).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Meta has lifted/ }));
    await userEvent.click(now);
    await waitFor(() => expect(api.createCampaign).toHaveBeenCalledTimes(1));
    await userEvent.click(now);
    await waitFor(() => expect(api.createCampaign).toHaveBeenCalledTimes(2));
    const [first, second] = api.createCampaign.mock.calls.map((c) => c[0]);
    expect(first.confirm_restriction_lifted).toBe(true);
    expect(second.idempotency_key).toBe(first.idempotency_key);
  });

  it('never offers it while the restriction runs to a date, and does not send', async () => {
    api.listChannels.mockResolvedValue({
      channels: [channel(1, 'Acme Demo', 'warning', restricted({ until: '2099-01-01T00:00:00Z', confirmable: false }))],
    });
    open();
    await fill();
    expect(screen.getByText('Meta restricted your account')).toBeInTheDocument();
    expect(send()).toBeDisabled();
  });

  it('keeps a disconnected number closed when only a utility restriction can be lifted', async () => {
    api.listChannels.mockResolvedValue({
      channels: [channel(1, 'Acme Demo', 'disconnected', restricted({ reason: 'utility_restricted' }))],
    });
    open();
    expect(await screen.findByRole('radio', { name: /Acme Demo/ })).toBeDisabled();
  });

  it('ignores a utility restriction for a marketing template', async () => {
    api.listChannels.mockResolvedValue({
      channels: [channel(1, 'Acme Demo', 'connected', restricted({ reason: 'utility_restricted' }))],
    });
    open();
    await fill();
    await userEvent.click(send());
    expect(within(screen.getByRole('dialog')).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('asks before leaving with unsaved work', async () => {
    const router = open();
    await userEvent.type(await screen.findByLabelText('Campaign name'), 'Draft');
    await userEvent.click(screen.getByRole('link', { name: 'Back To Campaigns' }));
    expect(screen.getByRole('dialog')).toHaveTextContent("You'll lose the campaign details you've entered. Leave this page?");
    expect(router.state.location.pathname).toBe('/setup/campaigns/new');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/setup/campaigns'));
  });

  it('leaves an untouched page without asking', async () => {
    const router = open();
    await userEvent.click(await screen.findByRole('link', { name: 'Back To Campaigns' }));
    expect(router.state.location.pathname).toBe('/setup/campaigns');
  });
});
