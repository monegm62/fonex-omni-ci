import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { i18n } from '@/app/i18n';
import { StoreMessagesView } from '@/modules/storeMessages/StoreMessagesView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.restoreAllMocks();
});

const rule = {
  event_type: 'order_placed', category: 'UTILITY', enabled: false, channel_config_id: null, template_name: null,
  template_language: null, variables: [], button_value: null, header_media_url: null, wait_minutes: 0, max_age_minutes: 1440,
};
const template = (name: string, category: string) => ({
  name, language: 'en_US', category, body: 'Order {{1}}', variables: ['1'], button: false, media_header: false,
});

const generic = { id: 7, name: 'Shop', platform: 'generic', enabled: true, status_map: {}, path: '/api/omni/v1/webhooks/stores/abc', user: null };

function mockApi(connections: unknown[] = [generic]) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  vi.spyOn(useAuthStore.getState().api, 'request').mockImplementation(async (path: string, init: RequestInit = {}) => {
    calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (path === '/store-events/log') {
      return {
        events: [
          { id: 1, event_type: 'order_placed', order_number: '#1001', store: 'Shop', status: 'skipped', reason: 'no_phone',
            received_at: '2026-10-01T10:00:00Z' },
        ],
      };
    }
    if (path === '/store-events') {
      return {
        enabled: false, queued: 2, values: ['order_number', 'customer_name'], rules: [rule],
        channels: [{ id: 3, name: 'Sales number', templates: [template('order_update', 'UTILITY'), template('offer', 'MARKETING')] }],
        connections,
      };
    }
    if (path === '/store-events/connections' || path.endsWith('/secret')) return { connection: {}, secret: 'made-once' };
    return {};
  });
  const patch = vi.spyOn(useAuthStore.getState().api, 'updateLivechatSettings').mockResolvedValue({} as never);
  return { calls, patch };
}

describe('Store messages', () => {
  it('shows why an event was not sent, turns the feature on and sends a test event', async () => {
    const { calls, patch } = mockApi();
    renderWithProviders(<StoreMessagesView />);
    const user = userEvent.setup();

    expect(await screen.findByText(/No phone number/)).toBeInTheDocument();
    await user.click(screen.getByTestId('toggle-store-events'));
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ store_events_enabled: true }));
    await user.click(screen.getByTestId('test-rule-order_placed'));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/store-events/test')?.body).toEqual({ connection_id: 7, event_type: 'order_placed' })
    );
  });

  it('offers only utility templates for an order update and saves its values', async () => {
    const { calls } = mockApi();
    renderWithProviders(<StoreMessagesView />);
    const user = userEvent.setup();
    const card = await screen.findByTestId('store-rule-order_placed');

    await user.selectOptions(within(card).getByLabelText('WhatsApp number'), '3');
    expect(within(card).queryByRole('option', { name: 'offer (en_US)' })).toBeNull();
    await user.selectOptions(within(card).getByLabelText('Message template'), 'order_update|en_US');
    await user.selectOptions(within(card).getByLabelText('{1}'), 'order_number');
    await user.click(within(card).getByTestId('save-rule-order_placed'));

    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeDefined());
    const sent = calls.find((c) => c.method === 'PUT');
    expect(sent?.path).toBe('/store-events/rules/order_placed');
    expect(sent?.body).toMatchObject({ channel_config_id: 3, template_name: 'order_update', variables: ['order_number'] });
  });

  it('asks where customers agree when an order rule is first turned on', async () => {
    const { calls } = mockApi();
    renderWithProviders(<StoreMessagesView />);
    const user = userEvent.setup();
    const card = await screen.findByTestId('store-rule-order_placed');
    const label = 'How do customers agree to order updates?';

    expect(within(card).queryByLabelText(label)).toBeNull();
    await user.click(within(card).getByTestId('toggle-rule-order_placed'));
    await user.type(within(card).getByLabelText(label), 'A box in the checkout');
    await user.click(within(card).getByTestId('save-rule-order_placed'));

    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ enabled: true, consent_statement: 'A box in the checkout' })
    );
  });

  it('translates a refusal, and cancels waiting messages', async () => {
    const { calls } = mockApi();
    renderWithProviders(<StoreMessagesView />);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('btn-cancel-queued'));
    await waitFor(() => expect(calls.find((c) => c.path === '/store-events/cancel-queued')).toBeDefined());

    vi.spyOn(useAuthStore.getState().api, 'request').mockRejectedValueOnce(new Error('secret_required'));
    await user.click(screen.getByTestId('btn-add-store'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((toast) => toast.title)).toContain('Paste the signing key from the store.')
    );
  });

  it('shows a secret we made once', async () => {
    mockApi();
    renderWithProviders(<StoreMessagesView />);
    const user = userEvent.setup();

    await user.selectOptions(await screen.findByLabelText('Platform'), 'generic');
    await user.click(screen.getByTestId('btn-add-store'));

    expect(await screen.findByTestId('store-secret-once')).toHaveTextContent('made-once');
  });

  it('maps the statuses of a store, takes a new key and switches the store off', async () => {
    const { calls } = mockApi([{ ...generic, platform: 'salla', status_map: { delivered: 'order_delivered' } }]);
    renderWithProviders(<StoreMessagesView />);
    const user = userEvent.setup();
    const store = await screen.findByTestId('store-7');
    const sent = () => calls.filter((c) => c.method === 'PATCH').at(-1);

    expect(within(store).getByLabelText('Order delivered')).toHaveValue('delivered');
    await user.type(within(store).getByLabelText('Order shipped'), 'on the way، shipped');
    const [saveKey, saveStatuses] = within(store).getAllByRole('button', { name: 'Save Changes' });
    await user.click(saveStatuses!);
    await waitFor(() =>
      expect(sent()?.body).toEqual({
        status_map: { 'on the way': 'order_shipped', shipped: 'order_shipped', delivered: 'order_delivered' },
      })
    );

    expect(saveKey).toBeDisabled();
    await user.type(within(store).getByLabelText(i18n.t('storeMessages.secret')), 'new-key');
    await user.click(saveKey!);
    await waitFor(() => expect(sent()?.body).toEqual({ secret: 'new-key' }));
    await user.click(within(store).getByRole('switch'));
    await waitFor(() => expect(sent()?.body).toEqual({ enabled: false }));
  });

  it('makes a new secret, and removes a store only after a question', async () => {
    const { calls } = mockApi();
    renderWithProviders(<StoreMessagesView />);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('renew-secret-7'));
    expect(await screen.findByTestId('store-secret-once')).toHaveTextContent('made-once');

    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const remove = within(screen.getByTestId('store-7')).getByRole('button', { name: 'Delete' });
    await user.click(remove);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await user.click(remove);
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.path).toBe('/store-events/connections/7'));
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});
