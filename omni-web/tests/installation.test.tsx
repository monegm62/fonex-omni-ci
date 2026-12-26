import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { afterSignInPath } from '@/app/navigation';
import { InstallationBanners } from '@/components/shell/InstallationBanners';
import { InstallationPanel } from '@/modules/workspaces/InstallationPanel';
import { useAuthStore } from '@/stores/auth.store';

const company = (status: 'active' | 'suspended') => ({
  id: 7,
  name: 'Northstar Demo',
  status,
  member: false,
  users_count: 3,
  admins_count: 1,
  channels_count: 2,
  conversations_30d: 41,
  last_activity_at: null,
  ai_cost_cents: 150,
  limits: { max_users: 5, max_channels: null, max_ai_cost_cents: null, ends_on: null },
  admin_invitation: null,
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const show = (element: React.ReactElement) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>{element}</MemoryRouter>
    </I18nextProvider>
  );

describe('where a person lands after signing in', () => {
  const base = { role: 'agent', invited: false, owner: false, workspaces: 1, remembered: false } as const;

  it.each([
    [{}, '/home'],
    [{ role: 'collaborator' }, '/service-desk/inbox'],
    [{ invited: true, remembered: true }, '/workspaces/invitations'],
    [{ workspaces: 0, role: null }, '/workspaces'],
    [{ workspaces: 2 }, '/workspaces'],
    [{ owner: true }, '/workspaces'],
    [{ owner: true, workspaces: 2, remembered: true }, '/home'],
  ] as const)('%j goes to %s', (change, to) => {
    expect(afterSignInPath({ ...base, ...change })).toBe(to);
  });
});

describe("the owner's list of companies", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    void i18n.changeLanguage('en');
    // The panel re-reads /me after a change; that is not what this test is about.
    useAuthStore.setState({ hydrateFromApi: vi.fn(async () => true) as never });
  });

  it('marks a company that shares its Meta app with another one', async () => {
    const page = { total: 2, page: 1, per_page: 25, maintenance: null };
    const workspaces = [{ ...company('active'), shared_meta_app: true }, { ...company('active'), id: 8, shared_meta_app: false }];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ ...page, workspaces }));
    show(<InstallationPanel query="" />);

    const rows = await screen.findAllByTestId('company-row');
    expect(within(rows[0]).getByTestId('shared-meta-app')).toHaveTextContent('Shared Meta app');
    expect(within(rows[1]).queryByTestId('shared-meta-app')).toBeNull();
  });

  it('shows the counts, and asks before suspending', async () => {
    const calls: Array<[string, string, unknown]> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      calls.push([init?.method ?? 'GET', String(input), init?.body]);
      if (init?.method === 'PATCH') return json({ workspace: company('suspended') });
      return json({ workspaces: [company('active')], total: 1, page: 1, per_page: 25, maintenance: null });
    });
    const user = userEvent.setup();
    show(<InstallationPanel query="" />);

    const row = await screen.findByTestId('company-row');
    expect(row).toHaveTextContent('Northstar Demo');
    expect(row).toHaveTextContent('3 / 5');
    expect(row).toHaveTextContent('41');
    // The owner only gives a company its first Admin.
    expect(within(row).queryByRole('button', { name: 'Invite New User' })).not.toBeInTheDocument();

    await user.click(within(row).getByTestId('company-to-suspended'));
    const dialog = screen.getByTestId('company-status-dialog');
    expect(dialog).toHaveTextContent('Users of Northstar Demo will not be able to use the service.');
    expect(calls.some(([method]) => method === 'PATCH')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    const patch = calls.find(([method]) => method === 'PATCH');
    expect(patch?.[1]).toContain('/installation/workspaces/7');
    expect(patch?.[2]).toBe(JSON.stringify({ status: 'suspended' }));
  });

  function backend(workspaces: unknown[], total = workspaces.length) {
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'POST') return json({ workspace: company('active'), email_sent: false, link: 'https://omni.example.test/join/abc' });
      return json({ workspaces, total, page: 1, per_page: 25, maintenance: null });
    });
    return { calls, sent: (method: string) => calls.filter((call) => call.method === method).at(-1) };
  }

  it('saves where the support center is, and says when that is no address', async () => {
    const calls: Array<[string, unknown]> = [];
    let ok = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).endsWith('/installation/support')) {
        calls.push([init?.method ?? '', JSON.parse(String(init?.body))]);
        return ok ? json({ support_url: 'https://help.example.com' }) : new Response('{"error":"invalid_url"}', { status: 422 });
      }
      return json({ workspaces: [], total: 0, page: 1, per_page: 25, maintenance: null, support_url: null });
    });
    const user = userEvent.setup();
    show(<InstallationPanel query="" />);

    const form = within(await screen.findByTestId('support-form'));
    const save = form.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled();
    await user.type(form.getByRole('textbox'), 'https://help.example.com');
    await user.click(save);
    expect(await form.findByRole('alert')).toHaveTextContent('Please add a valid url');
    ok = true;
    await user.click(save);
    await waitFor(() => expect(form.queryByRole('alert')).not.toBeInTheDocument());
    expect(calls.at(-1)).toEqual(['PUT', { support_url: 'https://help.example.com' }]);
  });

  it('creates a company, and shows the link of its Admin when the e-mail did not go out', async () => {
    const { sent } = backend([company('active')]);
    const user = userEvent.setup();
    show(<InstallationPanel query="" />);
    await user.click(await screen.findByTestId('create-workspace'));
    await user.type(screen.getByTestId('company-name'), 'Harbour Demo');
    await user.type(screen.getByTestId('company-admin-name'), 'Nour Demo');
    await user.type(screen.getByTestId('company-admin-email'), 'nour@example.test');
    await user.click(within(screen.getByTestId('create-workspace-dialog')).getByRole('button', { name: 'Add Workspace' }));

    expect(await screen.findByTestId('invitation-link-dialog')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://omni.example.test/join/abc')).toBeInTheDocument();
    expect(sent('POST')?.body).toMatchObject({ name: 'Harbour Demo', admin_name: 'Nour Demo', admin_email: 'nour@example.test' });
    await user.click(within(screen.getByTestId('invitation-link-dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('invitation-link-dialog')).not.toBeInTheDocument();
  });

  it('invites an Admin where there is none, and turns the pages', async () => {
    const { calls, sent } = backend([{ ...company('active'), admins_count: 0 }], 60);
    const user = userEvent.setup();
    show(<InstallationPanel query="" />);
    const row = await screen.findByTestId('company-row');
    await user.click(within(row).getByRole('button', { name: i18n.t('installation.inviteAdmin') }));
    const dialog = screen.getByTestId('invite-admin-dialog');
    await user.type(within(dialog).getByLabelText(i18n.t('installation.fullName')), 'Nour Demo');
    await user.type(within(dialog).getByLabelText(i18n.t('installation.email')), 'nour@example.test');
    await user.click(within(dialog).getByRole('button', { name: i18n.t('installation.inviteAdmin') }));
    await waitFor(() => expect(sent('POST')?.url).toContain('/installation/workspaces/7/admin-invitations'));
    expect(sent('POST')?.body).toEqual({ name: 'Nour Demo', email: 'nour@example.test' });
    await user.click(within(await screen.findByTestId('invitation-link-dialog')).getByRole('button', { name: 'Close' }));

    await user.click(screen.getByRole('button', { name: i18n.t('installation.next') }));
    await waitFor(() => expect(calls.at(-1)?.url).toContain('page=2'));
    await user.click(screen.getByRole('button', { name: i18n.t('installation.previous') }));
    await waitFor(() => expect(calls.at(-1)?.url).toContain('page=1'));
  });

  it('sends only the limits that changed: an empty one means no limit', async () => {
    const { sent } = backend([company('active')]);
    const user = userEvent.setup();
    show(<InstallationPanel query="" />);
    await user.click(within(await screen.findByTestId('company-row')).getByRole('button', { name: i18n.t('installation.edit') }));
    await user.clear(screen.getByTestId('company-field-max_users'));
    await user.type(screen.getByTestId('company-field-ai_cost'), '12.5');
    await user.click(within(screen.getByTestId('edit-company-dialog')).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(sent('PATCH')?.body).toEqual({ max_users: null, max_ai_cost_cents: 1250 }));
  });

  it('announces a maintenance in universal time, and clears it', async () => {
    const { sent } = backend([company('active')]);
    const user = userEvent.setup();
    show(<InstallationPanel query="" />);
    const form = await screen.findByTestId('maintenance-form');
    const save = within(form).getByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled();
    fireEvent.change(within(form).getByLabelText(i18n.t('installation.maintenance.start')), { target: { value: '2027-01-10T22:00' } });
    fireEvent.change(within(form).getByLabelText(i18n.t('installation.maintenance.end')), { target: { value: '2027-01-10T23:00' } });
    fireEvent.change(within(form).getByLabelText(i18n.t('installation.maintenance.message')), { target: { value: 'Database update' } });
    await user.click(save);
    const utc = (local: string) => new Date(`${local}:00+02:00`).toISOString().replace('.000Z', 'Z');
    await waitFor(() =>
      expect(sent('PUT')?.body).toEqual({ starts_at: utc('2027-01-10T22:00'), ends_at: utc('2027-01-10T23:00'), message: 'Database update' })
    );

    await user.click(within(form).getByRole('button', { name: i18n.t('installation.maintenance.clear') }));
    await waitFor(() => expect(sent('PUT')?.body).toEqual({}));
    expect(within(form).getByLabelText(i18n.t('installation.maintenance.message'))).toHaveValue('');
  });

  it('says when the list cannot be read', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    show(<InstallationPanel query="" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('common.error'));
  });
});

describe('the banners', () => {
  beforeEach(() => {
    window.localStorage.clear();
    void i18n.changeLanguage('en');
  });

  it('shows a coming maintenance and the end of the subscription, which can be put off once per step', async () => {
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    useAuthStore.setState({
      maintenance: { starts_at: at(1), ends_at: at(2), message: 'Database update' },
      subscription: { ends_on: '2027-01-31', days_left: 7 },
    });
    const user = userEvent.setup();
    show(<InstallationBanners />);

    expect(screen.getByTestId('maintenance-banner')).toHaveTextContent('Scheduled maintenance');
    expect(screen.getByTestId('maintenance-banner')).toHaveTextContent('Database update');
    expect(screen.getByTestId('subscription-banner')).toHaveTextContent('7 days left');

    await user.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('subscription-banner')).not.toBeInTheDocument();
  });

  it('shows nothing once the maintenance is over', () => {
    useAuthStore.setState({
      maintenance: { starts_at: '2020-01-01T00:00:00Z', ends_at: '2020-01-01T01:00:00Z', message: null },
      subscription: null,
    });
    show(<InstallationBanners />);
    expect(screen.queryByTestId('maintenance-banner')).not.toBeInTheDocument();
  });
});
