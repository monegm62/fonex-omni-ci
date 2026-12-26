import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { ApiError, type WorkspaceInvitation, type WorkspaceMember } from '@/app/api';
import { NAV_SECTIONS } from '@/app/navigation';
import { RequireRole } from '@/app/RequireRole';
import { OrganizationUsersView } from '@/modules/organization/OrganizationUsersView';

const MEMBERS: WorkspaceMember[] = [
  {
    user_id: 1,
    name: 'Admin Tester',
    email: 'admin@demo.local',
    role: 'admin',
    initials: 'AT',
    last_activity_at: '2026-12-18T10:30:00.000Z',
  },
  {
    user_id: 2,
    name: 'Sara Agent',
    email: 'sara@demo.local',
    role: 'agent',
    initials: 'SA',
    last_activity_at: '2026-12-17T09:05:00.000Z',
  },
  {
    user_id: 3,
    name: 'Omar Supervisor',
    email: 'omar@demo.local',
    role: 'supervisor',
    initials: 'OS',
    last_activity_at: null,
  },
];

const INVITED: WorkspaceInvitation = {
  id: 9,
  name: 'New Person',
  email: 'new@demo.local',
  role: 'agent',
  status: 'pending',
  initials: 'NP',
  expires_at: '2026-12-26T10:00:00.000Z',
  created_at: '2026-12-25T10:00:00.000Z',
};

function setupMockApi() {
  const api = useAuthStore.getState().api;
  const listMembers = vi
    .spyOn(api, 'listMembers')
    .mockResolvedValue({ members: MEMBERS });
  const createInvitation = vi
    .spyOn(api, 'createInvitation')
    .mockResolvedValue({ invitation: INVITED, email_sent: true });
  const changeMemberRole = vi.spyOn(api, 'changeMemberRole').mockResolvedValue({
    member: { ...MEMBERS[1], role: 'supervisor' },
  });
  const removeMember = vi
    .spyOn(api, 'removeMember')
    .mockResolvedValue({ removed: true, user_id: 2 });
  return { api, listMembers, createInvitation, changeMemberRole, removeMember };
}

describe('Phase 11 S1 — Organization users (Manage Teams)', () => {
  const pushToast = vi.fn();

  beforeEach(() => {
    vi.restoreAllMocks();
    pushToast.mockClear();
    useUiStore.setState({ pushToast });
    useAuthStore.setState({
      initialized: true,
      isAuthenticated: true,
      role: 'admin',
      user: {
        id: 100,
        chatwoot_user_id: 1,
        name: 'Admin Tester',
        email: 'admin@demo.local',
        initials: 'AT',
        role: 'admin',
        preferred_locale: 'en',
      },
      activeWorkspace: {
        id: 1,
        name: 'Demo Workspace',
        logo_url: null,
        website: null,
        default_locale: 'en',
        timezone: 'UTC',
      },
    });
  });

  it('lists members with reference columns and no row menu on the own row', async () => {
    const { listMembers } = setupMockApi();
    renderWithProviders(<OrganizationUsersView />);

    expect(await screen.findByText('Manage Teams')).toBeInTheDocument();
    expect(await screen.findByText('Sara Agent')).toBeInTheDocument();
    expect(screen.getByText('sara@demo.local')).toBeInTheDocument();
    // Title column shows the member role, like the reference picture
    // (each role word appears in the Roles filter option and the cell).
    expect(screen.getAllByText('Admin')).toHaveLength(2);
    expect(screen.getAllByText('Agent')).toHaveLength(2);
    expect(screen.getAllByText('Supervisor')).toHaveLength(2);
    expect(screen.queryAllByText('-')).toHaveLength(0);
    expect(screen.getByText('Name')).toBeInTheDocument();
    expect(screen.getByText('Email')).toBeInTheDocument();
    expect(screen.getByText('Title')).toBeInTheDocument();
    expect(screen.getByText('Last Activity')).toBeInTheDocument();
    // Null last activity renders an em dash, not an invented word.
    expect(screen.getByText('—')).toBeInTheDocument();
    // Own row (chatwoot_user_id 1) has no ⋮ menu, other rows do.
    expect(screen.queryByTestId('member-menu-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('member-menu-2')).toBeInTheDocument();
    expect(screen.getByTestId('member-menu-3')).toBeInTheDocument();
    expect(listMembers).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Invitations' })).toBeInTheDocument();
  });

  it('filters by username and role through the API and clears filters', async () => {
    const user = userEvent.setup();
    const { listMembers } = setupMockApi();
    renderWithProviders(<OrganizationUsersView />);
    await screen.findByText('Sara Agent');
    listMembers.mockClear();

    await user.type(screen.getByLabelText('Username'), 'sara');
    await waitFor(() =>
      expect(listMembers).toHaveBeenCalledWith(expect.objectContaining({ q: 'sara' }))
    );

    await user.selectOptions(screen.getByLabelText('Roles'), 'agent');
    await waitFor(() =>
      expect(listMembers).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'sara', role: 'agent' })
      )
    );

    await user.click(screen.getByRole('button', { name: 'Clear Filters' }));
    await waitFor(() =>
      expect(listMembers).toHaveBeenCalledWith(expect.objectContaining({ q: '', role: '' }))
    );
    expect(screen.getByLabelText('Username')).toHaveValue('');
  });

  it('validates the invite dialog with reference errors, then invites', async () => {
    const user = userEvent.setup();
    const { createInvitation } = setupMockApi();
    renderWithProviders(<OrganizationUsersView />);
    await screen.findByText('Sara Agent');

    await user.click(screen.getByRole('button', { name: 'Invite Users' }));
    expect(await screen.findByText('Invite New User')).toBeInTheDocument();
    expect(screen.getByText('Note: Invitation link will expire within 24 hours')).toBeInTheDocument();
    // Four role cards, in the reference order.
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('value'))).toEqual([
      'agent',
      'supervisor',
      'admin',
      'collaborator',
    ]);
    expect(screen.getByRole('radio', { name: /^Collaborator/ })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Works alongside teams by collaborating on tickets, adding notes, updating statuses, and viewing relevant customer information within their assigned scope.'
      )
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('Fill all fields')).toBeInTheDocument();
    expect(screen.getByText('Email required.')).toBeInTheDocument();
    expect(createInvitation).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Email Address/), 'not-an-email');
    await user.type(screen.getByLabelText(/Full Name/), 'New Person');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('Please enter a valid email address')).toBeInTheDocument();
    expect(createInvitation).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/Email Address/));
    await user.type(screen.getByLabelText(/Email Address/), 'new@demo.local');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('Select a role')).toBeInTheDocument();
    expect(createInvitation).not.toHaveBeenCalled();

    await user.click(screen.getByRole('radio', { name: /^Agent/ }));
    await user.click(screen.getByRole('button', { name: 'Invite' }));

    await waitFor(() =>
      expect(createInvitation).toHaveBeenCalledWith({
        name: 'New Person',
        email: 'new@demo.local',
        role: 'agent',
      })
    );
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'success', title: 'Invitation Sent Successfully' })
      )
    );
    await waitFor(() => expect(screen.queryByText('Invite New User')).not.toBeInTheDocument());
  });

  it('shows the server error when inviting an existing member', async () => {
    const user = userEvent.setup();
    const { createInvitation } = setupMockApi();
    createInvitation.mockRejectedValue(new ApiError(422, 'Email already exists'));
    renderWithProviders(<OrganizationUsersView />);
    await screen.findByText('Sara Agent');

    await user.click(screen.getByRole('button', { name: 'Invite Users' }));
    await user.type(screen.getByLabelText(/Email Address/), 'sara@demo.local');
    await user.type(screen.getByLabelText(/Full Name/), 'Sara Agent');
    await user.click(screen.getByRole('radio', { name: /^Agent/ }));
    await user.click(screen.getByRole('button', { name: 'Invite' }));

    expect(await screen.findByText('Email already exists')).toBeInTheDocument();
    expect(screen.getByText('Invite New User')).toBeInTheDocument();
  });

  it('changes a member role from the row menu', async () => {
    const user = userEvent.setup();
    const { changeMemberRole, listMembers } = setupMockApi();
    renderWithProviders(<OrganizationUsersView />);
    await screen.findByText('Sara Agent');

    await user.click(screen.getByTestId('member-menu-2'));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(await screen.findByRole('button', { name: 'Change Role' })).toBeDisabled();

    expect(await screen.findByRole('radio', { name: /^Agent/ })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /^Supervisor/ }));
    listMembers.mockClear();
    await user.click(screen.getByRole('button', { name: 'Change Role' }));

    await waitFor(() => expect(changeMemberRole).toHaveBeenCalledWith(2, 'supervisor'));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'success', title: 'Role Changed Successfully' })
      )
    );
    expect(listMembers).toHaveBeenCalled();
  });

  it('shows the guard message when a role change is refused', async () => {
    const user = userEvent.setup();
    const { changeMemberRole } = setupMockApi();
    changeMemberRole.mockRejectedValue(
      new ApiError(422, 'A workspace needs at least one Admin')
    );
    renderWithProviders(<OrganizationUsersView />);
    await screen.findByText('Sara Agent');

    await user.click(screen.getByTestId('member-menu-2'));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await user.click(screen.getByRole('radio', { name: /^Admin/ }));
    await user.click(screen.getByRole('button', { name: 'Change Role' }));

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          title: 'A workspace needs at least one Admin',
        })
      )
    );
  });

  it('removes a member after the Confirm Action dialog', async () => {
    const user = userEvent.setup();
    const { removeMember, listMembers } = setupMockApi();
    renderWithProviders(<OrganizationUsersView />);
    await screen.findByText('Sara Agent');

    await user.click(screen.getByTestId('member-menu-2'));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

    expect(await screen.findByText('Confirm Action')).toBeInTheDocument();
    expect(screen.getByText('Remove from this workspace?')).toBeInTheDocument();
    // Body is the second sentence only; it must not repeat the heading.
    expect(
      screen.getByText('They lose access to this workspace at once.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Remove Sara Agent from this workspace/)).not.toBeInTheDocument();
    listMembers.mockClear();
    await user.click(screen.getByRole('button', { name: 'Remove User' }));

    await waitFor(() => expect(removeMember).toHaveBeenCalledWith(2));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'success', title: 'User Deleted Successfully' })
      )
    );
    expect(listMembers).toHaveBeenCalled();
  });

  it('marks Users implemented in navigation and guards the route to admins', async () => {
    setupMockApi();
    const organization = NAV_SECTIONS.find((s) => s.id === 'organization');
    const users = organization?.children?.find((c) => c.id === 'users');
    expect(users?.implemented).toBe(true);
    expect(users?.minRole).toBe('admin');

    useAuthStore.setState({ role: 'agent' });
    renderWithProviders(
      <RequireRole min="admin">
        <OrganizationUsersView />
      </RequireRole>,
      { initialEntries: ['/organization/users'] }
    );
    expect(screen.queryByText('Manage Teams')).not.toBeInTheDocument();
  });
});
