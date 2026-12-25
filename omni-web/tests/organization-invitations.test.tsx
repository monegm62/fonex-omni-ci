import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderAppRouter, renderWithProviders } from './renderWithProviders';
import { ApiError, type WorkspaceInvitation } from '@/app/api';
import { InvitationsView } from '@/modules/organization/InvitationsView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const LINK = 'https://omni.demo.test/app/invitation#raw-token';

function invitation(id: number, status: WorkspaceInvitation['status']): WorkspaceInvitation {
  return {
    id,
    name: `Guest ${status}`,
    email: `${status}@demo.local`,
    role: 'agent',
    status,
    initials: 'GD',
    expires_at: '2026-12-26T10:00:00.000Z',
    created_at: '2026-12-25T10:00:00.000Z',
  };
}

const ROWS = [
  invitation(1, 'pending'),
  invitation(2, 'expired'),
  invitation(3, 'accepted'),
  invitation(4, 'rejected'),
];

describe('Workspace invitations', () => {
  const pushToast = vi.fn();

  function mockList(rows = ROWS, total = rows.length) {
    const { api } = useAuthStore.getState();
    const list = vi
      .spyOn(api, 'listInvitations')
      .mockImplementation(async ({ page = 1 } = {}) => ({
        invitations: rows,
        meta: { total, page, per_page: 25 },
      }));
    return { api, list };
  }

  async function pick(user: ReturnType<typeof userEvent.setup>, id: number, item: string) {
    await user.click(await screen.findByTestId(`invitation-menu-${id}`));
    await user.click(await screen.findByRole('menuitem', { name: item }));
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    pushToast.mockClear();
    useUiStore.setState({ pushToast });
    useAuthStore.setState({ initialized: true, isAuthenticated: true, role: 'admin' });
  });

  it('shows each status, and actions only while an answer is awaited', async () => {
    mockList();
    renderWithProviders(<InvitationsView />);

    const table = within(await screen.findByRole('table'));
    expect(table.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'User Name',
      'Email',
      'Status',
      'Role',
      'Actions',
    ]);
    for (const chip of ['Pending', 'Expired', 'Accepted', 'Rejected']) {
      expect(table.getByText(chip)).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Manage Teams' })).toHaveAttribute('href', '/organization/users');
    expect(screen.getByTestId('invitation-menu-1')).toBeInTheDocument();
    expect(screen.getByTestId('invitation-menu-2')).toBeInTheDocument();
    expect(screen.queryByTestId('invitation-menu-3')).not.toBeInTheDocument();
    expect(screen.queryByTestId('invitation-menu-4')).not.toBeInTheDocument();
  });

  it('filters from the first page on, and pages', async () => {
    const user = userEvent.setup();
    const { list } = mockList(ROWS, 60);
    renderWithProviders(<InvitationsView />);

    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ q: '', role: '', page: 2 }));
    expect(await screen.findByText('Page 2 of 3 (60 total)')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Roles'), 'admin');
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ q: '', role: 'admin', page: 1 }));
    await user.type(screen.getByLabelText('Username'), 'g');
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ q: 'g', role: 'admin', page: 1 }));
    await user.click(screen.getByRole('button', { name: 'Clear Filters' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ q: '', role: '', page: 1 }));
  });

  it('says so when the e-mail went out again, and when it did not', async () => {
    const user = userEvent.setup();
    const { api } = mockList();
    const resend = vi
      .spyOn(api, 'resendInvitation')
      .mockResolvedValueOnce({ invitation: ROWS[0]!, email_sent: true })
      .mockResolvedValueOnce({ invitation: ROWS[0]!, email_sent: false })
      .mockRejectedValueOnce(new ApiError(429, 'x', { error: 'too_many_invitations' }));
    renderWithProviders(<InvitationsView />);

    const titles = [
      ['success', 'Invitation Email Resent Successfully'],
      ['error', 'Error in resending invitation email.'],
      ['error', 'Too many actions. Please try again in a few minutes.'],
    ];
    for (const [type, title] of titles) {
      await pick(user, 1, 'Resend Invitation');
      await waitFor(() => expect(pushToast).toHaveBeenLastCalledWith({ type, title }));
    }
    expect(resend).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId('invitation-link-dialog')).not.toBeInTheDocument();
  });

  it('hands over the new link when the server cannot send e-mail', async () => {
    const user = userEvent.setup();
    const { api } = mockList();
    vi.spyOn(api, 'resendInvitation').mockResolvedValue({ invitation: ROWS[1]!, email_sent: false, link: LINK });
    renderWithProviders(<InvitationsView />);

    await pick(user, 2, 'Resend Invitation');

    expect(await screen.findByLabelText('Invitation link')).toHaveValue(LINK);
    expect(pushToast).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('button', { name: 'Link Copied' })).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(LINK);
  });

  it('edits name and role of a waiting invitation', async () => {
    const user = userEvent.setup();
    const { api, list } = mockList();
    const update = vi.spyOn(api, 'updateInvitation').mockResolvedValue({ invitation: ROWS[0]! });
    renderWithProviders(<InvitationsView />);

    await pick(user, 1, 'Edit');
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Invited User Details' }));
    const name = dialog.getByLabelText('Full Name');
    await user.clear(name);
    await user.click(dialog.getByRole('button', { name: 'Save Changes' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Fill all fields');
    await user.type(name, 'Renamed Guest');
    await user.click(dialog.getByRole('radio', { name: /^Supervisor/ }));
    list.mockClear();
    await user.click(dialog.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(update).toHaveBeenCalledWith(1, { name: 'Renamed Guest', role: 'supervisor' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(list).toHaveBeenCalled();
  });

  it('deletes only after a confirmation that names the person', async () => {
    const user = userEvent.setup();
    const { api, list } = mockList();
    const remove = vi.spyOn(api, 'deleteInvitation').mockResolvedValue(undefined);
    renderWithProviders(<InvitationsView />);

    await pick(user, 1, 'Delete');
    const dialog = await screen.findByRole('dialog', { name: 'Confirm Action' });
    expect(dialog).toHaveTextContent('pending@demo.local');
    expect(remove).not.toHaveBeenCalled();
    list.mockClear();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith(1));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith({ type: 'success', title: 'Invitation Deleted Successfully' })
    );
    expect(list).toHaveBeenCalled();
  });

  it('keeps the invite dialog open with the link when the server cannot send e-mail', async () => {
    const user = userEvent.setup();
    const { api, list } = mockList([]);
    const create = vi
      .spyOn(api, 'createInvitation')
      .mockResolvedValue({ invitation: ROWS[0]!, email_sent: false, link: LINK });
    renderWithProviders(<InvitationsView />);
    expect(await screen.findByText('No results found')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Invite Users' }));
    await user.type(screen.getByLabelText(/Email Address/), 'pending@demo.local');
    await user.type(screen.getByLabelText(/Full Name/), 'Guest Demo');
    await user.click(screen.getByRole('radio', { name: /^Agent/ }));
    list.mockClear();
    await user.click(screen.getByRole('button', { name: 'Invite' }));

    expect(await screen.findByLabelText('Invitation link')).toHaveValue(LINK);
    expect(create).toHaveBeenCalledTimes(1);
    expect(pushToast).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // The link is shown once: the next invitation starts with an empty form.
    await user.click(screen.getByRole('button', { name: 'Invite Users' }));
    expect(screen.queryByLabelText('Invitation link')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Email Address/)).toHaveValue('');
  });

  it('never claims that a failed e-mail was sent', async () => {
    const user = userEvent.setup();
    const { api } = mockList([]);
    vi.spyOn(api, 'createInvitation').mockResolvedValue({ invitation: ROWS[0]!, email_sent: false });
    renderWithProviders(<InvitationsView />);

    await user.click(await screen.findByRole('button', { name: 'Invite Users' }));
    await user.type(screen.getByLabelText(/Email Address/), 'pending@demo.local');
    await user.type(screen.getByLabelText(/Full Name/), 'Guest Demo');
    await user.click(screen.getByRole('radio', { name: /^Agent/ }));
    await user.click(screen.getByRole('button', { name: 'Invite' }));

    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith({ type: 'error', title: 'Error in resending invitation email.' })
    );
    expect(pushToast).toHaveBeenCalledTimes(1);
  });

  it('is an Admin page', async () => {
    const { list } = mockList();
    useAuthStore.setState({ role: 'supervisor' });
    const { router } = renderAppRouter(['/organization/users/invitations']);

    await waitFor(() => expect(router.state.location.pathname).toBe('/access-denied'));
    expect(list).not.toHaveBeenCalled();
  });
});
