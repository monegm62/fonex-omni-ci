import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { alertEntry } from '@/components/shell/useAdminAlerts';
import type { PublicApiSettings } from '@/modules/publicApi/api';
import { PublicApiView } from '@/modules/publicApi/PublicApiView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { renderAppRouter, renderWithProviders } from './renderWithProviders';

const request = vi.fn();
let settings: PublicApiSettings;
let deliveries: unknown[];

const body = (path: string, method: string) => {
  const call = request.mock.calls.find(([p, init]) => p === `/public-api${path}` && (init as RequestInit).method === method);
  return call ? JSON.parse(((call[1] as RequestInit).body as string) ?? 'null') : undefined;
};

beforeEach(() => {
  setAppLocale('en');
  vi.clearAllMocks();
  deliveries = [];
  settings = {
    enabled: true,
    permissions: ['contacts:read', 'contacts:write', 'conversations:read', 'notes:read', 'notes:write'],
    events: ['message.created', 'survey.answered'],
    keys: [
      { id: 1, name: 'Online store', prefix: 'omni_abcdefghij', permissions: ['contacts:read', 'contacts:write'], allowed_ranges: [],
        expires_at: null, revoked_at: null, live: true, last_used_at: null, last_used_ip: null, created_at: '2027-01-07T10:00:00Z',
        created_by: 'Nour' },
      { id: 2, name: 'Old store', prefix: 'omni_0000000000', permissions: ['contacts:read'], allowed_ranges: [], expires_at: null,
        revoked_at: '2027-01-07T11:00:00Z', live: false, last_used_at: null, last_used_ip: null, created_at: '2027-01-06T10:00:00Z',
        created_by: null },
    ],
    webhooks: [
      { id: 5, url: 'https://hooks.example.com/in', events: ['message.created'], paused: true, pause_reason: 'failing', failing: true,
        created_at: '2027-01-07T10:00:00Z' },
    ],
  };
  request.mockImplementation((path: string, init: RequestInit = {}) => {
    if (init.method === 'POST' && (path.endsWith('/keys') || path.endsWith('/webhooks') || path.endsWith('/rotate-secret'))) {
      return Promise.resolve({ secret: path.endsWith('/keys') ? 'omni_full_key' : 'whsec_full_secret' });
    }
    if (path.includes('/deliveries')) return Promise.resolve({ deliveries, more: false });
    return Promise.resolve(settings);
  });
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, { request });
  useAuthStore.setState({ role: 'admin', activeWorkspace: { id: 1, name: 'Acme Demo' } as never });
});

describe('API and webhooks', () => {
  it('makes a key with nothing allowed at first, shows it once, and forgets it', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicApiView />);
    await user.click(await screen.findByTestId('add-api-key'));
    const form = screen.getByTestId('api-key-form');
    within(form).getAllByRole('checkbox').forEach((box) => expect(box).not.toBeChecked());
    // A resource that can only be read has no Write box.
    expect(within(form).queryByLabelText('Conversations: Write')).toBeNull();

    await user.type(screen.getByTestId('key-name'), ' Shop ');
    expect(screen.getByTestId('key-create')).toBeDisabled();
    await user.click(within(form).getByLabelText('Contacts: Read'));
    await user.type(within(form).getByLabelText('Allowed IP addresses'), 'a/24{Enter}b, c');
    await user.click(screen.getByTestId('key-create'));

    expect(await screen.findByTestId('secret-value')).toHaveValue('omni_full_key');
    expect(body('/keys', 'POST')).toEqual({ name: 'Shop', permissions: ['contacts:read'], expires_on: null, allowed_ranges: ['a/24', 'b', 'c'] });
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('secret-value')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByDisplayValue('omni_full_key')).toBeNull();
  });

  it('revokes only after a question, and offers it only for a live key', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicApiView />);
    expect(await screen.findByText('Revoked')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke: Old store' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Revoke: Online store' }));
    expect(request).not.toHaveBeenCalledWith('/public-api/keys/1', expect.anything());
    await user.click(screen.getByTestId('revoke-key-confirm'));
    await waitFor(() => expect(request).toHaveBeenCalledWith('/public-api/keys/1', { method: 'DELETE' }));
  });

  it('adds a webhook and shows its signing secret once', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicApiView />);
    await user.click(await screen.findByTestId('add-webhook'));
    await user.type(screen.getByLabelText('Endpoint URL'), 'https://hooks.example.com/new');
    expect(screen.getByTestId('webhook-save')).toBeDisabled();
    await user.click(screen.getByLabelText('Survey answered'));
    await user.click(screen.getByTestId('webhook-save'));
    expect(await screen.findByTestId('secret-value')).toHaveValue('whsec_full_secret');
    expect(body('/webhooks', 'POST')).toEqual({ url: 'https://hooks.example.com/new', events: ['survey.answered'] });
  });

  it('says why an address is refused, and keeps what was typed', async () => {
    const user = userEvent.setup();
    const pushToast = vi.fn();
    useUiStore.setState({ pushToast });
    renderWithProviders(<PublicApiView />);
    await user.click(await screen.findByTestId('add-webhook'));
    await user.type(screen.getByLabelText('Endpoint URL'), 'https://inside.example.com/');
    await user.click(screen.getByLabelText('Message created'));
    request.mockRejectedValueOnce(new ApiError(422, 'no', { error: 'address_not_public' }));
    await user.click(screen.getByTestId('webhook-save'));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith({ type: 'error', title: 'The address must be a public address that starts with https://' })
    );
    expect(screen.getByLabelText('Endpoint URL')).toHaveValue('https://inside.example.com/');
  });

  it('starts a paused webhook again, and shows what a test event got', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicApiView />);
    const row = await screen.findByTestId('webhook-5');
    expect(within(row).getByText('Paused')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(body('/webhooks/5', 'PATCH')).toEqual({ paused: false }));

    const sent = { event_id: 'x', attempts: 1, created_at: '2027-01-07T10:00:00Z', next_attempt_at: null };
    deliveries = [
      { ...sent, id: 9, event: 'test', status: 'delivered', response_status: 200, error: null },
      { ...sent, id: 8, event: 'message.created', status: 'failed', response_status: null, error: 'timeout' },
    ];
    await user.click(within(row).getByRole('button', { name: 'Send test event' }));
    const log = await screen.findByTestId('deliveries-5');
    expect(await within(log).findByText('HTTP 200')).toBeInTheDocument();
    expect(within(log).getByText('The request timed out')).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('/public-api/webhooks/5/test', { method: 'POST' });
  });

  it('changes, renews and deletes a webhook, each of the last two after a question', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicApiView />);
    const row = await screen.findByTestId('webhook-5');
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const form = screen.getByTestId('webhook-form');
    await user.click(within(form).getByLabelText('Survey answered'));
    await user.click(screen.getByTestId('webhook-save'));
    await waitFor(() => expect(body('/webhooks/5', 'PATCH')?.events).toContain('survey.answered'));
    await waitFor(() => expect(screen.queryByTestId('webhook-form')).toBeNull());

    await user.click(within(row).getByRole('button', { name: i18n.t('channels.rotateHmac') }));
    expect(request).not.toHaveBeenCalledWith('/public-api/webhooks/5/rotate-secret', expect.anything());
    await user.click(screen.getByTestId('webhook-question-confirm'));
    expect(await screen.findByTestId('secret-value')).toHaveValue('whsec_full_secret');
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(within(row).getByRole('button', { name: 'Delete' }));
    expect(request).not.toHaveBeenCalledWith('/public-api/webhooks/5', { method: 'DELETE' });
    await user.click(screen.getByTestId('webhook-question-confirm'));
    await waitFor(() => expect(request).toHaveBeenCalledWith('/public-api/webhooks/5', { method: 'DELETE' }));
  });

  it('turns the switch off, and cannot test while it is off', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicApiView />);
    await user.click(await screen.findByTestId('toggle-public-api'));
    expect(body('/settings', 'PUT')).toEqual({ enabled: false });
    settings = { ...settings, enabled: false };
    await user.click(screen.getByTestId('toggle-public-api'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send test event' })).toBeDisabled());
  });

  it('is a page of the Admin only, and the notice of a paused webhook leads there', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    renderAppRouter(['/setup/api']);
    await waitFor(() => expect(screen.queryByTestId('public-api-view')).toBeNull());
    expect(request.mock.calls.some(([path]) => path === '/public-api')).toBe(false);
    const alert = { id: 1, action: 'webhook.paused', target_id: '5', metadata: { host: 'hooks.example.com' }, created_at: '' };
    expect(alertEntry(alert, (key) => key)).toEqual({ title: 'topbar.alerts.webhookPaused', body: 'hooks.example.com', to: '/setup/api' });
    const limit = (action: string) => alertEntry({ ...alert, action, metadata: {} }, (key) => key);
    expect(limit('ai.cost_limit.warning')).toEqual({ title: 'topbar.alerts.aiLimitWarning', body: '', to: '/account-settings' });
    expect(limit('ai.cost_limit.reached').title).toBe('topbar.alerts.aiLimitReached');
  });
});
