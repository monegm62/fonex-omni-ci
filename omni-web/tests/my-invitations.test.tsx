import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserManager } from 'oidc-client-ts';
import { renderAppRouter } from './renderWithProviders';
import { ApiError, type MeResponse, type MyInvitation } from '@/app/api';
import { setAppLocale } from '@/app/i18n';
import { landingPath } from '@/app/navigation';
import { setOidcManagerForTest } from '@/app/oidc';
import { useAuthStore } from '@/stores/auth.store';

const TOKEN = 'raw-invitation-token';
const TOKEN_KEY = 'fonex_omni_invitation';
const WORKSPACE_KEY = 'fonex_omni_workspace_id';

const INVITATION: MyInvitation = {
  id: 7,
  workspace_name: 'Beta Demo',
  role: 'supervisor',
  state: 'pending',
  inviter_name: 'Inviter Demo',
  created_at: '2026-12-24T10:00:00.000Z',
};

const NOWHERE: MeResponse = {
  user: {
    id: 5,
    chatwoot_user_id: 5,
    name: 'Guest Demo',
    email: 'guest@demo.local',
    initials: 'GD',
    role: null,
    preferred_locale: 'en',
  },
  role: null,
  permissions: {},
  active_workspace: null,
  workspaces: [],
  branding: useAuthStore.getState().branding,
};

function signedInWithoutWorkspace() {
  useAuthStore.setState({
    initialized: true,
    isAuthenticated: true,
    accessToken: 'token',
    user: NOWHERE.user,
    role: null,
    activeWorkspace: null,
    workspaces: [],
  });
  const { api } = useAuthStore.getState();
  vi.spyOn(api, 'listWorkspaces').mockResolvedValue({ workspaces: [] });
  return api;
}

beforeEach(() => {
  setAppLocale('en');
  useAuthStore.getState().reset();
  window.sessionStorage.clear();
  window.localStorage.removeItem(WORKSPACE_KEY);
});

afterEach(() => {
  setOidcManagerForTest(null);
  vi.restoreAllMocks();
});

describe('Invitation link page', () => {
  function signedOut() {
    useAuthStore.setState({ initialized: true, isAuthenticated: false });
    return useAuthStore.getState().api;
  }

  it('lets a new person choose a password, then log in and come back', async () => {
    const user = userEvent.setup();
    const api = signedOut();
    vi.spyOn(api, 'lookAtInvitation').mockResolvedValue({ account: false });
    const open = vi.spyOn(api, 'openInvitation').mockResolvedValue({ email: 'guest@demo.local' });
    const signinRedirect = vi.fn().mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect } as unknown as UserManager);

    const { router } = renderAppRouter([`/invitation#${TOKEN}`]);

    const first = await screen.findByLabelText('New Password');
    // The secret leaves the address bar at once.
    expect(router.state.location.hash).toBe('');
    expect(first).toHaveAttribute('type', 'password');
    const confirm = screen.getByRole('button', { name: 'Confirm' });

    await user.type(first, 'short');
    await user.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter at least 8 characters');

    await user.type(first, '-but-longer');
    await user.type(screen.getByLabelText('Repeat New Password'), 'something else');
    await user.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent('Password must match');
    expect(open).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Repeat New Password'));
    await user.type(screen.getByLabelText('Repeat New Password'), 'short-but-longer');
    await user.click(confirm);

    expect(await screen.findByRole('status')).toHaveTextContent('New password created successfully');
    expect(screen.getByText('guest@demo.local')).toBeInTheDocument();
    expect(open).toHaveBeenCalledWith(TOKEN, 'short-but-longer');
    expect(document.querySelector('input')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(signinRedirect.mock.calls[0]![0]).toMatchObject({ state: { returnTo: '/invitation' } });
    expect(window.sessionStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it('shows only "Log in" to a person who has an account', async () => {
    vi.spyOn(signedOut(), 'lookAtInvitation').mockResolvedValue({ account: true });
    renderAppRouter([`/invitation#${TOKEN}`]);

    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument();
    expect(document.querySelector('input')).toBeNull();
  });

  it('says that a dead link has expired, in the language the person picks', async () => {
    const user = userEvent.setup();
    const look = vi
      .spyOn(signedOut(), 'lookAtInvitation')
      .mockRejectedValue(new ApiError(410, 'This link has expired', { error: 'invitation_expired' }));
    renderAppRouter([`/invitation#${TOKEN}`]);

    expect(await screen.findByRole('alert')).toHaveTextContent('This link has expired');
    expect(screen.queryByRole('button', { name: 'Log in' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'العربية' }));
    expect(screen.getByRole('alert')).toHaveTextContent('لقد انتهت مدة هذه الدعوة.');
    expect(look).toHaveBeenCalledTimes(1);
  });

  it('keeps the form after a refused password, and goes to "Log in" when the account exists by now', async () => {
    const user = userEvent.setup();
    const api = signedOut();
    vi.spyOn(api, 'lookAtInvitation').mockResolvedValue({ account: false });
    vi.spyOn(api, 'openInvitation')
      .mockRejectedValueOnce(new ApiError(422, 'x', { error: 'password_rejected' }))
      .mockRejectedValueOnce(new ApiError(409, 'Log in', { error: 'account_exists' }));
    renderAppRouter([`/invitation#${TOKEN}`]);

    await user.type(await screen.findByLabelText('New Password'), 'demo-pass-1');
    await user.type(screen.getByLabelText('Repeat New Password'), 'demo-pass-1');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("doesn't match password policies");

    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument();
  });

  it('claims the link after the sign-in, forgets it, and opens My Invitations', async () => {
    window.sessionStorage.setItem(TOKEN_KEY, TOKEN);
    const api = signedInWithoutWorkspace();
    const claim = vi.spyOn(api, 'claimInvitation').mockResolvedValue({ invitation: INVITATION });
    vi.spyOn(api, 'listMyInvitations').mockResolvedValue({ invitations: [INVITATION] });

    const { router } = renderAppRouter(['/invitation']);

    expect(await screen.findByText('Beta Demo')).toBeInTheDocument();
    expect(claim).toHaveBeenCalledWith(TOKEN);
    expect(router.state.location.pathname).toBe('/workspaces/invitations');
    expect(window.sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('tells a person signed in with another e-mail why the link does not work', async () => {
    vi.spyOn(signedInWithoutWorkspace(), 'claimInvitation').mockRejectedValue(
      new ApiError(422, 'x', { error: 'wrong_email' })
    );
    renderAppRouter([`/invitation#${TOKEN}`]);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invites can only be redeemed by the exact email address to which they were sent.'
    );
    expect(screen.getByRole('button', { name: 'Workspaces Hub' })).toBeInTheDocument();
  });
});

describe('My Invitations', () => {
  it('lists each state in its own tab', async () => {
    const user = userEvent.setup();
    const list = vi
      .spyOn(signedInWithoutWorkspace(), 'listMyInvitations')
      .mockImplementation(async (state) => ({ invitations: state === 'pending' ? [INVITATION] : [] }));
    renderAppRouter(['/workspaces/invitations']);

    expect(await screen.findByText('Beta Demo')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pending Invites' })).toBeInTheDocument();
    expect(screen.getByText('Supervisor')).toBeInTheDocument();
    expect(screen.getByText('Inviter Demo')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Rejected' }));
    expect(await screen.findByText('No results found')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Rejected Invites' })).toBeInTheDocument();
    expect(list).toHaveBeenLastCalledWith('rejected');
  });

  it('accepts only after the pop-up, and then loads the new workspace', async () => {
    const user = userEvent.setup();
    const api = signedInWithoutWorkspace();
    vi.spyOn(api, 'listMyInvitations').mockResolvedValue({ invitations: [INVITATION] });
    const answer = vi.spyOn(api, 'answerInvitation').mockResolvedValue({});
    const workspace = { id: 9, name: 'Beta Demo' };
    vi.spyOn(api, 'getMe').mockResolvedValue({
      ...NOWHERE,
      role: 'supervisor',
      active_workspace: workspace,
      workspaces: [workspace],
    });
    renderAppRouter(['/workspaces/invitations']);

    await user.click(await screen.findByRole('button', { name: 'Accept Invitation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invitation Acceptance' });
    expect(dialog).toHaveTextContent('Are you sure you want to accept it?');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(answer).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Accept Invitation' })
    );

    await waitFor(() => expect(answer).toHaveBeenCalledWith(7, 'accept'));
    expect(await screen.findByRole('heading', { name: 'Accepted Invites' })).toBeInTheDocument();
    await waitFor(() => expect(useAuthStore.getState().role).toBe('supervisor'));
  });

  it('rejects through its own pop-up', async () => {
    const user = userEvent.setup();
    const api = signedInWithoutWorkspace();
    vi.spyOn(api, 'listMyInvitations').mockResolvedValue({ invitations: [INVITATION] });
    const answer = vi.spyOn(api, 'answerInvitation').mockResolvedValue({});
    const getMe = vi.spyOn(api, 'getMe');
    renderAppRouter(['/workspaces/invitations']);

    await user.click(await screen.findByRole('button', { name: 'Reject Invitation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invitation Rejection' });
    await user.click(within(dialog).getByRole('button', { name: 'Reject Invitation' }));

    await waitFor(() => expect(answer).toHaveBeenCalledWith(7, 'reject'));
    expect(await screen.findByRole('heading', { name: 'Rejected Invites' })).toBeInTheDocument();
    expect(getMe).not.toHaveBeenCalled();
  });
});

describe('A person without a workspace', () => {
  it('lands on the Workspaces Hub, also when a workspace page was asked for', async () => {
    signedInWithoutWorkspace();
    expect(landingPath(null)).toBe('/workspaces');

    for (const path of ['/', '/organization/users', '/access-denied']) {
      const { router, unmount } = renderAppRouter([path]);
      expect(await screen.findByText('You don’t have any workspaces yet.')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/workspaces');
      unmount();
    }
  });

  it('gets from the Hub to the invitations, and has no workspace items in the menu', async () => {
    const user = userEvent.setup();
    const api = signedInWithoutWorkspace();
    vi.spyOn(api, 'listMyInvitations').mockResolvedValue({ invitations: [] });
    const agentState = vi.spyOn(api, 'getMyAgentState');
    const { router } = renderAppRouter(['/workspaces']);

    await user.click(await screen.findByTestId('user-menu-trigger'));
    expect(screen.getByTestId('menu-logout')).toBeInTheDocument();
    expect(screen.queryByTestId('menu-account-settings')).not.toBeInTheDocument();
    expect(screen.queryByTestId('menu-system-health')).not.toBeInTheDocument();
    expect(agentState).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Invitations' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/workspaces/invitations'));
  });

  it('says "No results found" only for a search', async () => {
    const user = userEvent.setup();
    signedInWithoutWorkspace();
    renderAppRouter(['/workspaces']);
    await screen.findByText('You don’t have any workspaces yet.');
    await user.type(screen.getByTestId('workspace-search-input'), 'zzz');
    expect(await screen.findByText('No results found')).toBeInTheDocument();
  });
});

describe('A remembered workspace the person is no longer in', () => {
  function signIn() {
    window.localStorage.setItem(WORKSPACE_KEY, '42');
    useAuthStore.getState().reset();
    const getUser = vi.fn().mockResolvedValue({ access_token: 'token', expired: false });
    setOidcManagerForTest({ getUser } as unknown as UserManager);
    return vi.spyOn(useAuthStore.getState().api, 'getMe');
  }

  it('is forgotten, and the sign-in goes on without it', async () => {
    const getMe = signIn().mockRejectedValueOnce(new ApiError(403, 'x')).mockResolvedValueOnce(NOWHERE);

    await useAuthStore.getState().initialize();

    expect(getMe).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, role: null, selectedWorkspaceId: null });
    expect(window.localStorage.getItem(WORKSPACE_KEY)).toBeNull();
  });

  it('is kept when the server only failed', async () => {
    const getMe = signIn().mockRejectedValue(new ApiError(500, 'x'));

    await useAuthStore.getState().initialize();

    expect(getMe).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(window.localStorage.getItem(WORKSPACE_KEY)).toBe('42');
  });
});
