import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ChannelDetail } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { WhatsappSendingCard } from '@/modules/channels/WhatsappSendingCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const updateChannel = vi.fn();
const pushToast = vi.fn();

const details = (api: Record<string, unknown> = {}, account: string | null = null) => ({
  marketing_api: { route: 'automatic', address: 'messages', missing: 'terms', ...api },
  messaging_account_id: account,
});

function show(channel_details = details()) {
  render(
    <I18nextProvider i18n={i18n}>
      <WhatsappSendingCard channel={{ id: 10, channel_details } as unknown as ChannelDetail} />
    </I18nextProvider>,
  );
}

describe('how a WhatsApp number sends marketing templates', () => {
  beforeEach(async () => {
    await setAppLocale('en');
    updateChannel.mockReset().mockResolvedValue({
      channel: { channel_details: details({ route: 'marketing_messages', address: 'marketing_messages', missing: null }) },
    });
    pushToast.mockReset();
    useUiStore.setState({ pushToast });
    Object.assign(useAuthStore.getState().api, { updateChannel });
  });

  it('shows the address used now and what is missing', () => {
    show();
    expect(screen.getByTestId('wa-marketing-used')).toHaveTextContent('Used now: Cloud API');
    expect(screen.getByTestId('wa-marketing-missing')).toHaveTextContent('Accept the terms');
  });

  it('shows nothing missing once the account is ready', () => {
    show(details({ address: 'marketing_messages', missing: null }));
    expect(screen.getByTestId('wa-marketing-used')).toHaveTextContent('Marketing Messages API for WhatsApp');
    expect(screen.queryByTestId('wa-marketing-missing')).not.toBeInTheDocument();
  });

  it('saves the choice and the Messaging account, and shows the new state', async () => {
    const user = userEvent.setup();
    show();
    await user.selectOptions(screen.getByLabelText('Send through'), 'marketing_messages');
    await user.type(screen.getByLabelText('Messaging account ID'), ' 15550100123 ');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(updateChannel).toHaveBeenCalledWith(10, { marketing_route: 'marketing_messages', messaging_account_id: '15550100123' }),
    );
    expect(screen.queryByTestId('wa-marketing-missing')).not.toBeInTheDocument();
    expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('sends an emptied account, and refuses one that is not a number', async () => {
    const user = userEvent.setup();
    show(details({}, '15550100123'));
    const field = screen.getByLabelText('Messaging account ID');
    await user.clear(field);
    await user.type(field, 'my account');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(field).toHaveFocus();
    expect(updateChannel).not.toHaveBeenCalled();

    await user.clear(field);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateChannel).toHaveBeenCalledWith(10, { marketing_route: 'automatic', messaging_account_id: '' }));
  });

  it("shows the server's words when it refuses", async () => {
    updateChannel.mockRejectedValue(new ApiError(422, 'The Messaging account ID contains digits only'));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith({ type: 'error', title: 'The Messaging account ID contains digits only' }),
    );
  });

  it('is in Arabic too', async () => {
    await setAppLocale('ar');
    show();
    expect(screen.getByRole('heading')).toHaveTextContent('القوالب التسويقية');
    expect(screen.getByTestId('wa-marketing-missing')).toHaveTextContent('اقبل شروط');
  });
});
