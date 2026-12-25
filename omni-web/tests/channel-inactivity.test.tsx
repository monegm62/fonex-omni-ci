import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { InactivityCard } from '@/modules/channels/InactivityCard';
import { useAuthStore } from '@/stores/auth.store';

const updateChannel = vi.fn();

function show(kind: 'webchat' | 'whatsapp_cloud' = 'webchat', settings = {}) {
  render(
    <I18nextProvider i18n={i18n}>
      <InactivityCard channelId={10} kind={kind} settings={settings} />
    </I18nextProvider>,
  );
}

describe('channel inactivity settings (B6)', () => {
  beforeEach(async () => {
    await setAppLocale('en');
    updateChannel.mockReset().mockResolvedValue({});
    Object.assign(useAuthStore.getState().api, { updateChannel });
  });

  it('saves the delays and texts as one form', async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('switch', { name: 'Active' }));
    await user.type(screen.getByLabelText('Alert after (minutes)'), '10');
    await user.type(screen.getByLabelText('Alert message before auto-closing'), 'Still there?');
    await user.type(screen.getByLabelText('Auto-close after (minutes)'), '5');
    await user.type(screen.getByLabelText('Auto-closed message'), 'Goodbye');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(updateChannel).toHaveBeenCalledWith(10, {
        inactivity_settings: {
          enabled: true,
          warning_after_minutes: 10,
          warning_text: 'Still there?',
          close_after_minutes: 5,
          closing_text: 'Goodbye',
        },
      }),
    );
  });

  it('refuses a missing close delay, a delay out of range and a warning without its delay', async () => {
    const user = userEvent.setup();
    show('webchat', { enabled: true, warning_text: 'Still there?', close_after_minutes: 2000 });
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findAllByRole('alert')).toHaveLength(2);
    expect(screen.getByLabelText('Auto-close after (minutes)')).toHaveFocus();
    expect(updateChannel).not.toHaveBeenCalled();
  });

  it('keeps the cost note in the (i), on WhatsApp only', async () => {
    const user = userEvent.setup();
    show('whatsapp_cloud');
    expect(screen.queryByText(/charges/)).not.toBeInTheDocument();
    await user.click(screen.getByTestId('inactivity-info'));
    expect(await screen.findByText(/add to your WhatsApp charges/)).toBeInTheDocument();
  });

  it('has no cost note elsewhere', async () => {
    const user = userEvent.setup();
    show('webchat');
    await user.click(screen.getByTestId('inactivity-info'));
    expect(await screen.findByText(/24 hours/)).toBeInTheDocument();
    expect(screen.queryByText(/charges/)).not.toBeInTheDocument();
  });
});
