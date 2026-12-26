import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactPrivacyPanel } from '@/modules/privacy/ContactPrivacyPanel';
import { PrivacyView } from '@/modules/privacy/PrivacyView';
import { OrganizationUsersView } from '@/modules/organization/OrganizationUsersView';
import { WorkspacesHubView } from '@/modules/workspaces/WorkspacesHubView';
import type { PrivacyRequest, PrivacySubject } from '@/modules/privacy/privacyApi';
import { useUiStore } from '@/stores/ui.store';
import { renderWithProviders } from './renderWithProviders';

interface Call {
  method: string;
  path: string;
  body?: unknown;
  workspace: string | null;
}

const row = (over: Partial<PrivacyRequest> = {}): PrivacyRequest => ({
  id: 1, kind: 'erase', status: 'completed', keep_text: false, services: {}, subject: { type: 'contact', id: 9, name: 'Former customer #9' },
  requested_by: 'Admin Demo', created_at: '2026-12-25T10:00:00Z', completed_at: null, expires_at: null, expired: false, can_download: false,
  ...over,
});

const mona: PrivacySubject = {
  type: 'contact', id: 9, name: 'Mona Demo', email: 'mona@example.test', phone_number: '+15550100042', erased: false, held: false,
  open_request: null, same_address: [],
};

let calls: Call[];
let answers: Record<string, unknown>;

/** Answers by "METHOD /path" without the query; an Error value answers with its status and code. */
class Refusal {
  constructor(readonly status: number, readonly error: string) {}
}

beforeEach(() => {
  calls = [];
  answers = {
    'GET /privacy-requests': { requests: [], page: 1, has_more: false },
    'GET /privacy-requests/holds': { holds: [], page: 1, has_more: false },
    'GET /privacy-requests/subject': { subject: mona },
    'POST /privacy-requests': { request: row({ status: 'pending' }) },
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const [path, query] = String(input).replace(/^.*\/api\/omni\/v1/, '').split('?');
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      path: query ? `${path}?${query}` : path!,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      workspace: new Headers(init?.headers).get('X-Omni-Workspace-Id'),
    });
    const answer = answers[`${method} ${path}`];
    if (answer instanceof Refusal) return new Response(JSON.stringify({ error: answer.error }), { status: answer.status });
    if (answer instanceof Blob) return new Response(answer, { status: 200 });
    return new Response(JSON.stringify(answer ?? {}), { status: 200 });
  });
  useUiStore.setState({ toasts: [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const sent = (method: string) => calls.filter((call) => call.method === method);
const toasts = () => useUiStore.getState().toasts.map((toast) => toast.title);

describe('the privacy page', () => {
  it('shows each request in words: what, for whom, how far', async () => {
    answers['GET /privacy-requests'] = {
      requests: [
        row({ id: 1, status: 'completed' }),
        row({ id: 2, status: 'pending', keep_text: true }),
        row({ id: 3, status: 'waiting', services: { 'omni-ai': 'unreachable' } }),
        row({ id: 4, status: 'failed', services: { storage: 'unreachable', keycloak: 'unreachable' } }),
        row({ id: 5, kind: 'export', status: 'running' }),
        row({ id: 6, kind: 'export', can_download: true, expires_at: '2027-01-01T10:00:00Z' }),
        row({ id: 7, kind: 'export', expired: true, subject: { type: 'user', id: 3, name: 'Sara Agent' } }),
      ],
      page: 1,
      has_more: false,
    };
    renderWithProviders(<PrivacyView />);

    const text = async (id: number) => (await screen.findByTestId(`privacy-row-${id}`)).textContent;
    expect(await text(1)).toContain('Deleted');
    expect(await text(2)).toMatch(/Requested.*/);
    expect(await text(2)).toContain('Keep conversation text');
    expect(await text(3)).toContain('In progressWaiting for: AI service');
    expect(await text(4)).toContain('FailedNot finished: File storage, Sign-in');
    expect(await text(5)).toContain('Preparing');
    expect(await text(6)).toContain('ReadyAvailable until');
    expect(await text(7)).toContain('Sara AgentUser');
    expect(await text(7)).toContain('Expired');
    expect(screen.getAllByRole('button', { name: 'Download' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('says so when there is nothing, and when the list cannot be read', async () => {
    const { unmount } = renderWithProviders(<PrivacyView />);
    expect(await screen.findByText('No requests yet')).toBeInTheDocument();
    unmount();

    answers['GET /privacy-requests'] = new Refusal(500, 'boom');
    renderWithProviders(<PrivacyView />);
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load this. Check your connection, then try again.');
    answers['GET /privacy-requests'] = { requests: [row()], page: 1, has_more: false };
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('privacy-row-1')).toBeInTheDocument();
  });

  it('reads the list again while something is open, and stops when all is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answers['GET /privacy-requests'] = { requests: [row({ status: 'running' })], page: 1, has_more: false };
    renderWithProviders(<PrivacyView />);
    expect(await screen.findByText('In progress')).toBeInTheDocument();

    answers['GET /privacy-requests'] = { requests: [row()], page: 1, has_more: false };
    await vi.advanceTimersByTimeAsync(5_100);
    expect(await screen.findByText('Deleted')).toBeInTheDocument();
    const reads = calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toHaveLength(reads);
  });

  it('turns the pages', async () => {
    answers['GET /privacy-requests'] = { requests: [row()], page: 1, has_more: true };
    renderWithProviders(<PrivacyView />);
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(calls.some((call) => call.path === '/privacy-requests?page=2')).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(calls.filter((call) => call.path === '/privacy-requests?page=1')).toHaveLength(2));
  });

  it('downloads the file under a name that says whose it is, and says when that fails', async () => {
    answers['GET /privacy-requests'] = {
      requests: [row({ id: 6, kind: 'export', can_download: true, expires_at: '2027-01-01T10:00:00Z' })], page: 1, has_more: false,
    };
    answers['GET /privacy-requests/6/download'] = new Blob(['zip']);
    const saved: string[] = [];
    URL.createObjectURL = vi.fn(() => 'blob:zip');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    renderWithProviders(<PrivacyView />);
    await userEvent.click(await screen.findByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saved).toEqual(['personal-data-contact-9.zip']));

    answers['GET /privacy-requests/6/download'] = new Refusal(404, 'not_ready');
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(toasts()).toEqual(['Something went wrong. Please try again.']));
    expect(saved).toHaveLength(1);
  });

  it('tries a failed request again', async () => {
    answers['GET /privacy-requests'] = { requests: [row({ id: 4, status: 'failed', services: { 'omni-ai': 'unreachable' } })], page: 1, has_more: false };
    renderWithProviders(<PrivacyView />);
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sent('POST').map((call) => call.path)).toEqual(['/privacy-requests/4/retry']));
  });

  it('lists the legal holds and removes one', async () => {
    answers['GET /privacy-requests/holds'] = {
      holds: [{ contact_id: 9, name: 'Mona Demo', placed_by: 'Admin Demo', created_at: '2026-12-25T10:00:00Z' }], page: 1, has_more: false,
    };
    renderWithProviders(<PrivacyView />);
    const holds = await screen.findByTestId('privacy-holds');
    expect(holds).toHaveTextContent('Mona Demo');
    await userEvent.click(within(holds).getByRole('button', { name: 'Remove legal hold' }));
    await waitFor(() => expect(sent('DELETE').map((call) => call.path)).toEqual(['/privacy-holds/9']));

    answers['DELETE /privacy-holds/9'] = new Refusal(500, 'boom');
    await userEvent.click(within(holds).getByRole('button', { name: 'Remove legal hold' }));
    await waitFor(() => expect(toasts()).toEqual(['Something went wrong. Please try again.']));
  });

  it('finds a person, asks for the name, and only then orders the permanent deletion', async () => {
    answers['GET /privacy-requests/subjects'] = { subjects: [mona] };
    renderWithProviders(<PrivacyView />);
    await userEvent.click(await screen.findByRole('button', { name: 'New request' }));
    await userEvent.type(screen.getByRole('searchbox'), 'm');
    await userEvent.type(screen.getByRole('searchbox'), 'ona');
    const found = await screen.findByTestId('privacy-found-9');
    expect(calls.filter((call) => call.path.startsWith('/privacy-requests/subjects')).map((call) => call.path)).toEqual([
      '/privacy-requests/subjects?type=contact&q=mona',
    ]);
    await userEvent.click(within(found).getByRole('button', { name: 'Permanently delete' }));

    const dialog = await screen.findByRole('dialog', { name: 'Permanently delete contact' });
    expect(await within(dialog).findByText("This deletes the contact's data, the text of its conversations and tickets, and its files. This cannot be undone.")).toBeInTheDocument();
    const submit = within(dialog).getByTestId('privacy-submit');
    expect(submit).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText('Type the contact name to confirm'), 'Mona');
    expect(submit).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText('Type the contact name to confirm'), ' Demo');
    expect(sent('POST')).toEqual([]);
    await userEvent.click(submit);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('POST')).toEqual([
      expect.objectContaining({
        path: '/privacy-requests',
        body: { subject_type: 'contact', subject_id: 9, kind: 'erase', confirm_name: 'Mona Demo', keep_text: false },
      }),
    ]);
    expect(toasts()).toEqual(['The deletion has started']);
  });

  it('finds staff users too, says when nobody is found, and when the search fails', async () => {
    answers['GET /privacy-requests/subjects'] = { subjects: [] };
    renderWithProviders(<PrivacyView />);
    await userEvent.click(await screen.findByRole('button', { name: 'New request' }));
    await userEvent.selectOptions(screen.getByTestId('privacy-picker-type'), 'user');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Name or email address' }), 'sara');
    expect(await screen.findByText('No results found')).toBeInTheDocument();
    expect(calls.at(-1)!.path).toBe('/privacy-requests/subjects?type=user&q=sara');

    answers['GET /privacy-requests/subjects'] = new Refusal(500, 'boom');
    await userEvent.type(screen.getByRole('searchbox'), 'h');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('privacy-picker')).not.toBeInTheDocument();
  });

  it('works for a suspended company, which cannot be opened: every call names it', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/workspaces/:workspaceId/privacy" element={<PrivacyView />} />
      </Routes>,
      { initialEntries: ['/workspaces/44/privacy'] }
    );
    await screen.findByText('No requests yet');
    expect(new Set(calls.map((call) => call.workspace))).toEqual(new Set(['44']));
  });
});

describe('on the contact page', () => {
  it('orders an export', async () => {
    renderWithProviders(<ContactPrivacyPanel contactId={9} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Export data' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export data' });
    await within(dialog).findByText('Mona Demo');
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    await userEvent.hover(within(dialog).getByTestId('privacy-export-info'));
    expect(await screen.findByText(/only their names/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByTestId('privacy-submit'));
    await waitFor(() => expect(toasts()).toEqual(['The export is being prepared']));
    expect(sent('POST')[0]!.body).toEqual({ subject_type: 'contact', subject_id: 9, kind: 'export' });
  });

  it('keeps the text when asked, warns about a shared number, and shows why an order was refused', async () => {
    answers['GET /privacy-requests/subject'] = { subject: { ...mona, same_address: [{ id: 10, name: 'Omar Demo' }] } };
    answers['POST /privacy-requests'] = new Refusal(422, 'export_running');
    renderWithProviders(<ContactPrivacyPanel contactId={9} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Permanently delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('privacy-same-address')).toHaveTextContent('Omar Demo');
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Keep conversation text' }));
    await userEvent.type(within(dialog).getByTestId('privacy-confirm-name'), 'Mona Demo');
    await userEvent.click(within(dialog).getByTestId('privacy-submit'));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('An export for this person is still running.');
    expect(sent('POST')[0]!.body).toMatchObject({ keep_text: true });
    expect(within(dialog).getByTestId('privacy-submit')).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('places and removes a legal hold, which blocks the deletion', async () => {
    answers['PUT /privacy-holds/9'] = { subject: { ...mona, held: true } };
    answers['DELETE /privacy-holds/9'] = { subject: mona };
    renderWithProviders(<ContactPrivacyPanel contactId={9} />);
    const hold = await screen.findByRole('switch', { name: 'Legal hold' });
    await userEvent.click(hold);
    await waitFor(() => expect(hold).toBeChecked());
    expect(screen.getByRole('button', { name: 'Permanently delete' })).toBeDisabled();
    await userEvent.click(hold);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Permanently delete' })).toBeEnabled());

    answers['PUT /privacy-holds/9'] = new Refusal(422, 'erase_running');
    await userEvent.click(hold);
    await waitFor(() => expect(toasts()).toEqual(['The data of this person is being deleted.']));
    expect(hold).not.toBeChecked();
  });

  it('shows nothing for a contact that was erased, or that cannot be read', async () => {
    answers['GET /privacy-requests/subject'] = { subject: { ...mona, erased: true } };
    const first = renderWithProviders(<ContactPrivacyPanel contactId={9} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(first.container).toBeEmptyDOMElement();

    answers['GET /privacy-requests/subject'] = new Refusal(404, 'not_found');
    const second = renderWithProviders(<ContactPrivacyPanel contactId={10} />);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(second.container).toBeEmptyDOMElement();
  });

  it('says in the window when a hold was placed meanwhile, and does not let the order go', async () => {
    renderWithProviders(<ContactPrivacyPanel contactId={9} />);
    const open = await screen.findByRole('button', { name: 'Permanently delete' });
    answers['GET /privacy-requests/subject'] = { subject: { ...mona, held: true } };
    await userEvent.click(open);
    expect(await screen.findByRole('alert')).toHaveTextContent('This contact is under a legal hold.');
    expect(screen.getByTestId('privacy-submit')).toBeDisabled();
  });
});

describe('other ways in', () => {
  it('starts from the menu of a staff user on the Users page', async () => {
    const sara = { user_id: 3, name: 'Sara Agent', email: 'sara@example.test', role: 'agent', initials: 'SA', last_activity_at: null };
    answers['GET /members'] = { members: [sara] };
    answers['GET /privacy-requests/subject'] = { subject: { ...mona, type: 'user', id: 3, name: 'Sara Agent', phone_number: null } };
    renderWithProviders(<OrganizationUsersView />);
    await userEvent.click(await screen.findByTestId('member-menu-3'));
    expect(screen.getByRole('menuitem', { name: 'Export data' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Permanently delete' }));

    const dialog = await screen.findByRole('dialog', { name: 'Permanently delete user' });
    await userEvent.type(await within(dialog).findByLabelText('Type the user name to confirm'), 'Sara Agent');
    expect(within(dialog).queryByRole('switch')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByTestId('privacy-submit'));
    await waitFor(() => expect(sent('POST')[0]?.body).toMatchObject({ subject_type: 'user', subject_id: 3, kind: 'erase' }));
  });

  it('is on the card of a suspended company for its Admins only', async () => {
    const company = (id: number, role: string, status: string) => ({ id, name: `Company ${id}`, role, status, users_count: 1 });
    answers['GET /workspaces'] = { workspaces: [company(1, 'admin', 'closed'), company(2, 'agent', 'suspended'), company(3, 'admin', 'active')] };
    renderWithProviders(
      <Routes>
        <Route path="/workspaces" element={<WorkspacesHubView />} />
        <Route path="/workspaces/:workspaceId/privacy" element={<PrivacyView />} />
      </Routes>,
      { initialEntries: ['/workspaces'] }
    );
    await waitFor(() => expect(screen.getAllByTestId('workspace-card')).toHaveLength(3));
    await userEvent.click(screen.getByRole('button', { name: 'Privacy' }));
    expect(await screen.findByTestId('privacy-view')).toBeInTheDocument();
    expect(calls.at(-1)!.workspace).toBe('1');
  });
});
