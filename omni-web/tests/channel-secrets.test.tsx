import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { ChannelCreateView } from '@/modules/channels/ChannelCreateView';
import { ChannelEditView } from '@/modules/channels/ChannelEditView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const ERROR = 'Enter the 32-character App secret from Meta.';
const SECRET = '0123456789abcdef0123456789ABCDEF';
const WITH_SECRET = ['whatsapp_cloud', 'facebook_comments', 'instagram_comments'];

const channel = (channel_kind: string) => ({
  id: 4, inbox_id: 4, name: 'Acme', tag: 'acme', channel_kind, brand_label: 'Acme', enabled: true,
  connection_status: 'connected', last_error: null, webhook_url: '', masked_credentials: {}, widget_settings: null,
  deploy: null, external_account_id: '1', webhook_verify_token: 't', channel_details: {},
  created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:00Z',
});

const open = (path: string, url: string, element: React.ReactElement) =>
  render(<RouterProvider router={createMemoryRouter([{ path, element }, { path: '*', element: <div /> }], { initialEntries: [url] })} />);
const secretInput = () => screen.getByTestId('channel-app-secret');
const passwords = (root: HTMLElement) => Array.from(root.querySelectorAll('input[type="password"]'));

describe('channel secret fields', () => {
  let create: ReturnType<typeof vi.fn>;
  let update: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setAppLocale('en');
    useUiStore.getState().reset();
    create = vi.fn().mockResolvedValue({ channel: { id: 4 } });
    update = vi.fn().mockImplementation(() => Promise.resolve({ channel: channel('whatsapp_cloud') }));
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, { createChannel: create, updateChannel: update });
  });

  const openCreate = (kind: string) => open('/setup/channels/new/:kind', `/setup/channels/new/${kind}`, <ChannelCreateView />);
  const openEdit = async (kind: string) => {
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, {
      getChannel: vi.fn().mockResolvedValue({ channel: channel(kind) }),
      getLanguageSettings: vi.fn().mockResolvedValue(null),
      listChannelComments: vi.fn().mockResolvedValue({ comments: [] }),
    });
    open('/setup/channels/:id/edit', '/setup/channels/4/edit?tab=settings', <ChannelEditView />);
    await screen.findByTestId('channel-edit-save');
  };
  const submit = (container: HTMLElement) => {
    // Bypass native `required` so only our own check is under test.
    container.querySelector('form')!.noValidate = true;
    return userEvent.click(container.querySelector('button[type="submit"]')!);
  };
  const fillNames = async () => {
    await userEvent.type(screen.getByTestId('create-channel-name'), 'Acme');
    await userEvent.type(screen.getByTestId('create-channel-tag'), 'acme');
  };

  it.each(['whatsapp_cloud', 'messenger', 'facebook_comments', 'instagram_dm', 'instagram_comments', 'email'])(
    'never lets the browser fill a saved sign-in password on the %s create form', (kind) => {
      const { container } = openCreate(kind);
      if (kind !== 'email') expect(passwords(container).length).toBeGreaterThan(0);
      for (const input of passwords(container)) expect(input).toHaveAttribute('autocomplete', 'new-password');
    });

  it.each(['whatsapp_cloud', 'messenger', 'facebook_comments', 'instagram_dm', 'instagram_comments'])(
    'nor on the %s edit form', async (kind) => {
      await openEdit(kind);
      expect(passwords(document.body).length).toBeGreaterThan(0);
      for (const input of passwords(document.body)) expect(input).toHaveAttribute('autocomplete', 'new-password');
    });

  it.each(WITH_SECRET)('refuses a wrong App secret on a new %s channel', async (kind) => {
    const { container } = openCreate(kind);
    await fillNames();
    for (const wrong of ['MyLoginPassword1!', SECRET.slice(1), `${SECRET}a`, 'g'.repeat(32), '   ']) {
      await userEvent.clear(secretInput());
      await userEvent.type(secretInput(), wrong);
      await submit(container);
      expect(screen.getByText(ERROR)).toBeInTheDocument();
      expect(secretInput()).toHaveAttribute('aria-invalid', 'true');
    }
    expect(create).not.toHaveBeenCalled();
  });

  it.each(WITH_SECRET)('sends a trimmed 32-character App secret for %s', async (kind) => {
    const { container } = openCreate(kind);
    await fillNames();
    await userEvent.type(secretInput(), ` ${SECRET} `);
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
    await submit(container);
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ app_secret: SECRET })));
  });

  it.each(WITH_SECRET)('refuses a wrong App secret on the %s edit form', async (kind) => {
    await openEdit(kind);
    await userEvent.type(secretInput(), 'MyLoginPassword1!');
    expect(screen.getByText(ERROR)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('channel-edit-save'));
    expect(update).not.toHaveBeenCalled();
  });

  it.each(['whatsapp_cloud', 'messenger', 'instagram_dm'])('takes a %s channel without an App secret, and sends one that is given', async (kind) => {
    const { container } = openCreate(kind);
    await fillNames();
    await submit(container);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0].app_secret).toBeUndefined();
  });

  it.each(['messenger', 'instagram_dm'])('checks and sends the App secret of a %s channel', async (kind) => {
    const { container } = openCreate(kind);
    await fillNames();
    await userEvent.type(secretInput(), 'x');
    expect(screen.getByText(ERROR)).toBeInTheDocument();
    await userEvent.clear(secretInput());
    await userEvent.type(secretInput(), SECRET);
    await submit(container);
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ app_secret: SECRET })));
  });

  it('keeps the stored secret when the edit field is empty, and sends a good one', async () => {
    await openEdit('whatsapp_cloud');
    await userEvent.type(secretInput(), '  ');
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('channel-edit-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).not.toHaveProperty('app_secret');

    await userEvent.type(secretInput(), SECRET);
    await userEvent.click(screen.getByTestId('channel-edit-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1][1]).toHaveProperty('app_secret', SECRET);
  });

  it('says it in Arabic too', async () => {
    setAppLocale('ar');
    openCreate('whatsapp_cloud');
    await userEvent.type(secretInput(), 'x');
    expect(screen.getByText('أدخل سر التطبيق من Meta، وطوله 32 حرفًا.')).toBeInTheDocument();
  });
});
