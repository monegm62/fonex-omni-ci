import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { UserManager } from 'oidc-client-ts';
import { i18n, setAppLocale } from '@/app/i18n';
import { setOidcManagerForTest } from '@/app/oidc';
import type { OmniRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { AccessDeniedView } from '@/modules/auth/AccessDeniedView';
import { InboxComposer } from '@/modules/inbox/InboxComposer';
import { renderAppRouter } from './renderWithProviders';

type Active = ReturnType<typeof useInboxStore.getState>['activeConversation'];

function seedRole(role: OmniRole) {
  useAuthStore.setState({
    accessToken: 'jwt',
    initialized: true,
    isAuthenticated: true,
    role,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Demo User',
      email: 'user@demo.local',
      initials: 'DU',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
}

function conversation(rights: Record<string, unknown>): Active {
  return {
    id: 501,
    display_id: 42,
    status: 'open',
    can_reply: true,
    channel: { id: 10, inbox_id: 101, name: 'Acme Chat', kind: 'webchat' },
    labels: [],
    read_only: false,
    investigate_mode: false,
    requires_join: false,
    can_join: false,
    ...rights,
  } as unknown as Active;
}

beforeEach(() => {
  vi.restoreAllMocks();
  setAppLocale('en');
  // Every API call of the pages under test gets an empty answer.
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response(JSON.stringify({}), { status: 200 })
  );
});

describe('composer for a Collaborator', () => {
  function renderComposer(rights: Record<string, unknown>, onSend = vi.fn()) {
    useInboxStore.setState({ activeConversation: conversation(rights), messages: [] });
    render(
      <I18nextProvider i18n={i18n}>
        <InboxComposer
          onSend={onSend}
          onJoin={vi.fn()}
          onUpdateLabels={vi.fn()}
          onOpenTemplate={vi.fn()}
          onOpenCannedManager={vi.fn()}
        />
      </I18nextProvider>
    );
    return onSend;
  }

  it('opens on Note, offers no Reply, Whisper or Join, and sends a note', async () => {
    const user = userEvent.setup();
    seedRole('collaborator');
    const onSend = renderComposer({
      can_write: false,
      can_whisper: false,
      can_note: true,
      // What the API really answers to someone who is not the assignee.
      read_only: true,
      requires_join: true,
    });

    expect(screen.getByTestId('composer-tab-note')).toBeEnabled();
    expect(screen.queryByTestId('composer-tab-message')).not.toBeInTheDocument();
    expect(screen.queryByTestId('composer-tab-whisper')).not.toBeInTheDocument();
    expect(screen.queryByTestId('composer-join-banner')).not.toBeInTheDocument();

    await user.type(screen.getByTestId('composer-textarea'), 'Checked the order');
    await user.click(screen.getByTestId('composer-send-btn'));
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'note', content: 'Checked the order' })
    );
  });

  it('keeps the three tabs for a role that can write', () => {
    seedRole('agent');
    renderComposer({ can_write: true, can_whisper: true, can_note: true });

    expect(screen.getByTestId('composer-tab-message')).toBeEnabled();
    expect(screen.getByTestId('composer-tab-whisper')).toBeEnabled();
    expect(screen.getByTestId('composer-tab-note')).toBeEnabled();
  });
});

describe('landing page by role', () => {
  it.each([
    ['collaborator', '/', '/service-desk/inbox'],
    ['collaborator', '/no-such-page', '/service-desk/inbox'],
    ['agent', '/', '/home'],
    ['admin', '/no-such-page', '/home'],
  ] as const)('%s opening %s lands on %s', async (role, from, to) => {
    seedRole(role);
    const { router } = renderAppRouter([from]);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
  });

  it('leads a Collaborator from Access denied to the inbox', async () => {
    const user = userEvent.setup();
    seedRole('collaborator');
    const router = createMemoryRouter(
      [
        { path: '/access-denied', element: <AccessDeniedView /> },
        { path: '*', element: <p>a page</p> },
      ],
      { initialEntries: ['/access-denied'] }
    );
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );
    await user.click(await screen.findByRole('button', { name: 'Back to Home' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/service-desk/inbox'));
  });

  it.each([
    [undefined, 'collaborator', '/service-desk/inbox'],
    [{ returnTo: '/home' }, 'collaborator', '/service-desk/inbox'],
    [undefined, 'supervisor', '/home'],
  ] as const)('sends the sign-in (%j, %s) to %s', async (state, role, to) => {
    useAuthStore.getState().reset();
    setOidcManagerForTest({
      signinRedirectCallback: vi.fn().mockResolvedValue({ access_token: 't', state }),
    } as unknown as UserManager);
    vi.spyOn(useAuthStore.getState().api, 'getMe').mockResolvedValue({
      user: { id: 1, chatwoot_user_id: 10, name: 'Demo', email: 'demo@demo.local', role },
      role,
      permissions: {},
      active_workspace: { id: 100, name: 'Acme Demo' },
      workspaces: [{ id: 100, name: 'Acme Demo' }],
      branding: {},
    } as unknown as Awaited<ReturnType<ReturnType<typeof useAuthStore.getState>['api']['getMe']>>);
    vi.spyOn(useAuthStore.getState().api, 'listMyInvitations').mockResolvedValue({ invitations: [] });

    await expect(useAuthStore.getState().completeOidcCallback()).resolves.toBe(to);
    setOidcManagerForTest(null);
  });
});

describe('live updates for a Collaborator', () => {
  it('refetches on a payload-free change event', async () => {
    vi.useFakeTimers();
    const { selectConversation, fetchConversations } = useInboxStore.getState();
    const select = vi.fn().mockResolvedValue(undefined);
    const list = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ role: 'collaborator' });
    useInboxStore.setState({
      activeConversation: conversation({}),
      selectConversation: select,
      fetchConversations: list,
    });
    try {
      const { handleCableEvent } = useInboxStore.getState();
      handleCableEvent('omni.conversation.changed', { account_id: 100, conversation_id: 7 });
      expect(select).not.toHaveBeenCalled();
      handleCableEvent('omni.conversation.changed', { account_id: 100, conversation_id: 42 });
      expect(select).toHaveBeenCalledWith(501);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(list).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      useInboxStore.setState({ selectConversation, fetchConversations, activeConversation: null });
    }
  });
});
