import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { ChannelEditView } from '@/modules/channels/ChannelEditView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const channel = (webhook_error: string | null, app_callback_url?: string) => ({
  id: 4, inbox_id: 4, name: 'Acme WA', tag: 'acme_wa', channel_kind: 'whatsapp_cloud', brand_label: 'Acme', enabled: true,
  connection_status: 'connected', last_error: null, webhook_url: 'https://omni.example.com/webhooks/whatsapp/+15550100077',
  masked_credentials: {}, widget_settings: null, deploy: null, external_account_id: '1', webhook_verify_token: 't',
  channel_details: { webhook_error, app_callback_url }, created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:00Z',
});

describe('WhatsApp webhook subscription on the channel page', () => {
  let subscribe: ReturnType<typeof vi.fn>;
  const open = (error: string | null, url?: string) => {
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, {
      getChannel: vi.fn().mockResolvedValue({ channel: channel(error, url) }),
      subscribeWhatsappWebhook: subscribe,
    });
    render(<RouterProvider router={createMemoryRouter([{ path: '/setup/channels/:id/edit', element: <ChannelEditView /> }], { initialEntries: ['/setup/channels/4/edit'] })} />);
  };
  beforeEach(() => {
    setAppLocale('en');
    useUiStore.getState().reset();
    subscribe = vi.fn().mockResolvedValue({ channel: channel(null) });
  });

  it('says Meta refused, and the alert goes when trying again works', async () => {
    open('refused');
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to subscribe to WhatsApp webhooks');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(subscribe).toHaveBeenCalledWith(4);
    expect(useUiStore.getState().toasts.at(-1)?.title).toBe('Subscribed to WhatsApp webhooks');
  });

  it('keeps the alert when it still fails', async () => {
    subscribe.mockResolvedValue({ channel: channel('address_not_public') });
    open('address_not_public');
    expect(await screen.findByRole('alert')).toHaveTextContent('not a public https address');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('says that nothing signed has arrived when Meta could not tell whose app it is', async () => {
    open('no_signed_event');
    expect(await screen.findByRole('alert')).toHaveTextContent('passed the signature check yet');
  });

  it('reports a request that fails', async () => {
    subscribe.mockRejectedValue(new Error('down'));
    open('refused');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(useUiStore.getState().toasts).toHaveLength(1));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('shows nothing when it is subscribed', async () => {
    open(null);
    expect(await screen.findByTestId('sync-wa-templates-btn')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers the same button for a number that was never subscribed', async () => {
    open('not_subscribed');
    expect(await screen.findByRole('alert')).toHaveTextContent('not subscribed to WhatsApp webhooks yet');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it.each([
    ['refused', /did not accept the subscription/],
    ['not_subscribed', /not subscribed to Meta's webhooks yet/],
    ['address_not_public', /not a public https address/],
  ])('says %s for a comment channel in its own words, with the verify token to copy', async (error, words) => {
    const comments = { ...channel(error), channel_kind: 'facebook_comments', webhook_verify_token: 'verify-me' };
    subscribe.mockResolvedValue({ channel: { ...comments, channel_details: { webhook_error: null } } });
    open(null);
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, {
      getChannel: vi.fn().mockResolvedValue({ channel: comments }),
      listChannelComments: vi.fn().mockResolvedValue({ comments: [] }),
      // The muted posts of the channel.
      request: vi.fn().mockResolvedValue({ posts: [], more: false }),
    });
    cleanup();
    render(<RouterProvider router={createMemoryRouter([{ path: '/setup/channels/:id/edit', element: <ChannelEditView /> }], { initialEntries: ['/setup/channels/4/edit'] })} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.getByLabelText('Verify token')).toHaveValue('verify-me');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(useUiStore.getState().toasts.at(-1)?.title).toBe("Subscribed to Meta's webhooks"));
  });

  it('warns until account updates arrive, with the app callback address only in the tip', async () => {
    open(null, 'https://omni.example.com/webhooks/whatsapp');
    const warning = await screen.findByTestId('app-webhook-warning');
    expect(warning).toHaveTextContent('have not arrived yet');
    expect(warning.textContent).not.toContain('omni.example.com');
    // The token to type in Meta is on the page (wa-6).
    expect(screen.getByLabelText('Verify token')).toHaveValue('t');
    expect(within(warning).getByRole('button', { name: /https:\/\/omni\.example\.com\/webhooks\/whatsapp$/ })).toBeInTheDocument();
  });
});

describe('the quality of the number', () => {
  it.each([['YELLOW', 'Medium'], ['RED', 'Low']])('shows %s in words', async (rating, words) => {
    setAppLocale('en');
    const detail = channel(null);
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, {
      getChannel: vi.fn().mockResolvedValue({ channel: { ...detail, channel_details: { ...detail.channel_details, quality_rating: rating } } }),
    });
    render(<RouterProvider router={createMemoryRouter([{ path: '/setup/channels/:id/edit', element: <ChannelEditView /> }], { initialEntries: ['/setup/channels/4/edit'] })} />);

    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.getByText('Quality')).toBeInTheDocument();
  });
});
