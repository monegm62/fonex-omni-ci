import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, OmniApiClient } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { AllFlowsView } from '@/modules/automation-studio/AllFlowsView';
import { FlowDetailsView } from '@/modules/automation-studio/FlowDetailsView';
import { ProfileSettingsView } from '@/modules/automation-studio/ProfileSettingsView';
import { StudioCenterView } from '@/modules/automation-studio/StudioCenterView';
import { TableDataView } from '@/modules/automation-studio/TableDataView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const flow = {
  id: 11,
  category_id: 1,
  name: 'Welcome Flow',
  type: 'web_chat' as const,
  version_label: '1.0',
  active: false,
  created_at: '2026-12-18T10:00:00Z',
  draft_revision: 3,
  draft_configurations: {
    limit: 5,
  },
  draft_configuration_schema: [
    { key: 'limit', type: 'integer' },
    { key: 'prices', type: 'table', columns: [{ name: 'Plan', key: 'plan', type: 'text' }] },
  ],
  draft_translations: { ar: { hello: 'مرحبا' }, en: { hello: 'Hello' } },
};
const list = <T,>(items: T[], total = items.length) => ({ items, total, page: 1, per_page: 20 });

function mockApi() {
  const api = useAuthStore.getState().api as unknown as Record<string, unknown>;
  const mocks = {
    listAutomationCategories: vi.fn().mockResolvedValue([{ id: 1, name: 'Support', flow_count: 1 }]),
    createAutomationCategory: vi.fn(),
    listAutomationFlows: vi.fn().mockResolvedValue(list([flow])),
    createAutomationFlow: vi.fn(),
    importAutomationFlow: vi.fn().mockResolvedValue({}),
    getAutomationFlow: vi.fn().mockResolvedValue(flow),
    setAutomationFlowActivation: vi.fn().mockResolvedValue({}),
    saveAutomationFlowDraft: vi.fn().mockResolvedValue({ draft_revision: 4 }),
    deleteAutomationFlow: vi.fn().mockResolvedValue(undefined),
    getFlowTriggers: vi.fn().mockResolvedValue({
      items: [{ id: 5, trigger_key: 'INTENT', trigger_value: 'greet', priority: 1 }],
      draft_revision: 3,
    }),
    saveFlowTriggers: vi.fn().mockResolvedValue({ items: [], draft_revision: 4 }),
    listFlowTableRows: vi.fn().mockResolvedValue([{ id: 7, data: { plan: 'Basic' } }]),
    createFlowTableRow: vi.fn().mockResolvedValue({}),
    updateFlowTableRow: vi.fn().mockResolvedValue({}),
    getAutomationSettings: vi.fn().mockResolvedValue({
      account_id: 9,
      intent_confidence_threshold: 40,
      handover_timeout_sec: 120,
      language_detection: false,
    }),
    saveAutomationSettings: vi.fn().mockImplementation((s: unknown) => Promise.resolve(s)),
    listFlowApiKeys: vi.fn().mockResolvedValue([{ id: 2, key_prefix: 'fxk_abcd', created_at: '2026-12-18T10:00:00Z' }]),
    createFlowApiKey: vi.fn().mockResolvedValue({
      id: 3,
      key: 'fxk_full-secret-value',
      key_prefix: 'fxk_full',
      created_at: '2026-12-18T10:00:00Z',
    }),
    deleteFlowApiKey: vi.fn().mockResolvedValue(undefined),
  };
  Object.assign(api, mocks);
  return mocks;
}

let api: ReturnType<typeof mockApi>;
const originalApi = { ...(useAuthStore.getState().api as unknown as Record<string, unknown>) };

beforeEach(async () => {
  vi.restoreAllMocks();
  setAppLocale('en');
  await i18n.changeLanguage('en');
  useAuthStore.setState({ role: 'admin', initialized: true, isAuthenticated: true });
  useUiStore.getState().reset();
  api = mockApi();
});

afterEach(() => {
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, originalApi);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/setup/automation', element: <StudioCenterView /> },
      { path: '/setup/automation/flows', element: <AllFlowsView /> },
      { path: '/setup/automation/flows/:id', element: <FlowDetailsView /> },
      { path: '/setup/automation/flows/:id/canvas', element: null }, // where a new flow opens
      { path: '/setup/automation/flows/:id/tables/:tableKey', element: <TableDataView /> },
      { path: '/setup/automation/profile-settings', element: <ProfileSettingsView /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return router;
}

const toasts = () => useUiStore.getState().toasts.map((t) => t.title);

async function openTab(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('tab', { name }));
}

describe('API client', () => {
  const client = () => new OmniApiClient({ getToken: () => 't', getWorkspaceId: () => 1 });
  const respond = (...bodies: unknown[]) => {
    const fetchMock = vi.fn();
    for (const body of bodies) fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('refuses a list answer without items', async () => {
    respond({ ok: true });
    await expect(client().listAutomationCategories()).rejects.toThrow();
  });

  it('loads every page of categories', async () => {
    const fetchMock = respond(list([{ id: 1, name: 'A' }], 2), list([{ id: 2, name: 'B' }], 2));
    await expect(client().listAutomationCategories()).resolves.toHaveLength(2);
    expect(fetchMock.mock.calls[1][0]).toBe('/flows/v1/categories?page=2');
  });

  it('uses the activation and draft endpoints', async () => {
    const fetchMock = respond({}, { draft_revision: 2 });
    await client().setAutomationFlowActivation(4, true);
    await client().saveAutomationFlowDraft(4, 1, { draft_translations: {} });
    expect(fetchMock.mock.calls[0]).toEqual([
      '/flows/v1/flows/4/activation',
      expect.objectContaining({ method: 'PATCH', body: '{"active":true}' }),
    ]);
    expect(fetchMock.mock.calls[1]).toEqual([
      '/flows/v1/flows/4/draft',
      expect.objectContaining({ method: 'PUT', body: '{"draft_revision":1,"draft_translations":{}}' }),
    ]);
  });
});

describe('roles', () => {
  beforeEach(() => useAuthStore.setState({ role: 'supervisor' }));

  it('supervisor: the studio has no admin actions', async () => {
    renderAt('/setup/automation');
    expect(await screen.findByRole('button', { name: /^Support/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create New' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Profile Settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /More actions/ })).not.toBeInTheDocument();
  });

  it('supervisor: reads a flow, edits only table data', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    expect(screen.queryByRole('tab', { name: 'Triggers' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    await openTab(user, 'Configurations');
    expect(screen.queryByRole('button', { name: 'Add Configuration' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View / Edit Table Data' })).toBeInTheDocument();
    await openTab(user, 'Translations');
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(api.getFlowTriggers).not.toHaveBeenCalled();
  });
});

describe('triggers', () => {
  it('offers the design enum and saves after the last trigger is deleted', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Triggers');
    const select = await screen.findByLabelText('Select Trigger');
    expect(within(select).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual([
      '',
      'INTENT',
      'NEW_MESSAGE',
      'SYSTEM_EVENT',
      'REMINDER_EXPIRATION',
      'RUN_FLOW',
      'WEBHOOK',
      'EXECUTE_FLOW',
      'RESUME_FLOWS',
    ]);
    await user.click(screen.getByRole('button', { name: 'Delete Trigger' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveFlowTriggers).toHaveBeenCalledWith(11, [], 3));
  });

  it('keeps unsaved triggers across tabs and refuses a duplicate', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Triggers');
    await user.click(await screen.findByRole('button', { name: 'Create New Triggers' }));
    await user.selectOptions(screen.getAllByLabelText('Select Trigger')[1], 'INTENT');
    await user.type(screen.getAllByLabelText('Value')[1], 'greet');
    await openTab(user, 'Details');
    await openTab(user, 'Triggers');
    expect(screen.getAllByLabelText('Value')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Trigger already exists')).toBeInTheDocument();
    expect(api.saveFlowTriggers).not.toHaveBeenCalled();
  });
});

describe('translations', () => {
  it('keeps drafts across language and tab switches, and asks before leaving', async () => {
    const user = userEvent.setup();
    const router = renderAt('/setup/automation/flows/11');
    await openTab(user, 'Translations');
    const text = () => screen.getByLabelText('Text');
    await user.clear(text());
    await user.type(text(), 'changed');
    await user.click(screen.getByRole('button', { name: 'en' }));
    await user.click(screen.getByRole('button', { name: 'ar' }));
    expect(text()).toHaveValue('changed');
    await openTab(user, 'Configurations');
    await openTab(user, 'Translations');
    expect(text()).toHaveValue('changed');
    await act(() => router.navigate('/setup/automation'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Discard unsaved changes?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toBe('/setup/automation/flows/11');
  });

  it('refuses duplicate keys', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Translations');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));
    await user.type(screen.getAllByLabelText('Key')[1], 'hello');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Key already exists')).toBeInTheDocument();
    expect(api.saveAutomationFlowDraft).not.toHaveBeenCalled();
  });

  it('409: says so, keeps the draft, and saves with the fresh revision', async () => {
    api.saveAutomationFlowDraft.mockRejectedValueOnce(new ApiError(409, 'stale_revision raw server text'));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Translations');
    await user.clear(screen.getByLabelText('Text'));
    await user.type(screen.getByLabelText('Text'), 'mine');
    api.getAutomationFlow.mockResolvedValue({ ...flow, draft_revision: 8 });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This flow was changed by someone else');
    expect(screen.queryByText(/raw server text/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Text')).toHaveValue('mine');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveAutomationFlowDraft).toHaveBeenLastCalledWith(11, 8, {
        draft_translations: { ar: { hello: 'mine' }, en: { hello: 'Hello' } },
      }),
    );
    await waitFor(() => expect(toasts()).toContain('Translations saved successfully'));
  });
});

describe('activation and configurations', () => {
  it('a failed activation restores only active', async () => {
    let reject: (e: Error) => void = () => {};
    api.setAutomationFlowActivation.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    const toggle = await screen.findByRole('switch', { name: 'Activation' });
    await user.click(toggle);
    expect(api.setAutomationFlowActivation).toHaveBeenCalledWith(11, true);
    expect(toggle).toBeDisabled();
    await openTab(user, 'Translations');
    await user.type(screen.getByLabelText('Text'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toasts()).toContain('Translations saved successfully'));
    await act(async () => reject(new Error('no')));
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByLabelText('Text')).toHaveValue('مرحبا!');
  });

  it('refuses a wrong Integer value at the field', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    await user.click(within((await screen.findByText('limit')).closest('tr')!).getByRole('button', { name: 'Edit' }));
    const input = screen.getByLabelText('Value');
    await user.clear(input);
    await user.type(input, '1.5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid value');
    expect(api.saveAutomationFlowDraft).not.toHaveBeenCalled();
  });

  it('does not rename a column key or the table key while rows exist', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    await user.click(within((await screen.findByText('prices')).closest('tr')!).getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    const columnKey = within(dialog).getByLabelText('Key 1');
    await user.clear(columnKey);
    await user.type(columnKey, 'tier');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/This table has data/)).toBeInTheDocument();
    expect(api.saveAutomationFlowDraft).not.toHaveBeenCalled();
    await user.clear(columnKey);
    await user.type(columnKey, 'plan');
    await user.type(within(dialog).getByLabelText('Column name 1'), ' name');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveAutomationFlowDraft).toHaveBeenCalled());
  });
});

describe('server rules, said at the field', () => {
  it('refuses a configuration key the server would refuse', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    await user.click(await screen.findByRole('button', { name: 'Add Configuration' }));
    await user.type(screen.getByLabelText('Key *'), '1-bad');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Use English letters, numbers and _');
    expect(api.saveAutomationFlowDraft).not.toHaveBeenCalled();
  });

  it('saves a single select with its options in the schema and the choice as the value', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    await user.click(await screen.findByRole('button', { name: 'Add Configuration' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Key *'), 'tone');
    await user.selectOptions(within(dialog).getByLabelText('Key Type'), 'single_select');
    await user.type(within(dialog).getByLabelText('Options 1'), 'calm');
    await user.selectOptions(within(dialog).getByLabelText('Value'), 'calm');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveAutomationFlowDraft).toHaveBeenCalledWith(11, 3, {
        draft_configuration_schema: [...flow.draft_configuration_schema, { key: 'tone', type: 'single_select', options: ['calm'] }],
        draft_configurations: { limit: 5, tone: 'calm' },
      }),
    );
  });

  it('asks for a listed system event and for an intent value', async () => {
    api.getFlowTriggers.mockResolvedValue({ items: [], draft_revision: 3 });
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Triggers');
    await user.click(await screen.findByRole('button', { name: 'Create New Triggers' }));
    await user.selectOptions(screen.getByLabelText('Select Trigger'), 'INTENT');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Value is required');
    await user.selectOptions(screen.getByLabelText('Select Trigger'), 'SYSTEM_EVENT');
    await user.selectOptions(screen.getByLabelText('Value'), 'handover_timeout');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveFlowTriggers).toHaveBeenCalledWith(11, [
        { trigger_key: 'SYSTEM_EVENT', trigger_value: 'handover_timeout', priority: 1 },
      ], 3),
    );
  });

  it('says why activation was refused', async () => {
    api.setAutomationFlowActivation.mockRejectedValueOnce(new ApiError(409, 'raw'));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await user.click(await screen.findByRole('switch', { name: 'Activation' }));
    await waitFor(() => expect(toasts()).toContain('This flow has no published version yet'));
  });

  it('says why a flow cannot be deleted', async () => {
    api.deleteAutomationFlow.mockRejectedValueOnce(new ApiError(409, 'raw'));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows');
    await user.click(await screen.findByRole('button', { name: 'More actions Welcome Flow' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete Flow' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toasts()).toContain('Runs are waiting on this flow. Deactivate it instead.'));
  });
});

describe('orphaned rows and imports', () => {
  it('does not delete a table configuration while rows exist', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    await user.click(within((await screen.findByText('prices')).closest('tr')!).getByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toasts().join(' ')).toContain('This table has data'));
    expect(api.saveAutomationFlowDraft).not.toHaveBeenCalled();
  });

  async function importFile(user: ReturnType<typeof userEvent.setup>) {
    renderAt('/setup/automation');
    await user.click(await screen.findByRole('button', { name: 'Create New' }));
    await user.click(screen.getByRole('menuitem', { name: 'Import Flow' }));
    await user.upload(screen.getByLabelText('Browse'), new File(['{}'], 'flow.json', { type: 'application/json' }));
    await user.click(screen.getByRole('button', { name: 'Import' }));
  }

  it('says a taken name is why the import failed', async () => {
    api.importAutomationFlow.mockRejectedValueOnce(new ApiError(409, 'raw'));
    await importFile(userEvent.setup());
    await waitFor(() => expect(toasts()).toContain('Please enter a different descriptive name'));
  });

  it('warns when the imported flow needs its secrets again', async () => {
    api.importAutomationFlow.mockResolvedValueOnce({ problems: [{ flow: 'x', message: 'raw' }] });
    await importFile(userEvent.setup());
    await waitFor(() => expect(toasts()).toContain('Secrets are not exported. Set the masked values again.'));
    expect(toasts().join(' ')).not.toContain('raw');
  });
});

describe('table data page', () => {
  it('validates by column type and posts typed data', async () => {
    api.getAutomationFlow.mockResolvedValue({
      ...flow,
      draft_configuration_schema: [
        { key: 'prices', type: 'table', columns: [{ name: 'Price', key: 'price', type: 'integer' }] },
      ],
    });
    api.listFlowTableRows.mockResolvedValue([]);
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11/tables/prices');
    await user.click(await screen.findByRole('button', { name: 'Add New Entry' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Price'), 'abc');
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Invalid value');
    await user.clear(within(dialog).getByLabelText('Price'));
    await user.type(within(dialog).getByLabelText('Price'), '12');
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    await waitFor(() =>
      expect(api.createFlowTableRow).toHaveBeenCalledWith(11, 'prices', { data: { price: 12 }, starts_at: null, ends_at: null }),
    );
  });

  const offers = { ...flow, draft_configuration_schema: [{ key: 'offers', type: 'table', columns: [{ name: 'Offer', key: 'offer', type: 'text' }] }] };
  const gold = { id: 7, data: { offer: 'Gold' }, active: true, starts_at: null, ends_at: null, updated_at: '2027-01-01T10:00:00.123Z' };

  it('switches one entry off at once, without opening it', async () => {
    api.getAutomationFlow.mockResolvedValue(offers);
    api.listFlowTableRows.mockResolvedValue([gold]);
    api.updateFlowTableRow.mockResolvedValue({ ...gold, active: false });
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11/tables/offers');
    const toggle = await screen.findByRole('switch', { name: 'Active Gold' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    await waitFor(() => expect(api.updateFlowTableRow).toHaveBeenCalledWith(11, 'offers', 7, { active: false }));
    expect(await screen.findByRole('switch', { name: 'Inactive Gold' })).toHaveAttribute('aria-checked', 'false');
  });

  it('saves the start and end dates of an entry and refuses an end before the start', async () => {
    api.getAutomationFlow.mockResolvedValue(offers);
    api.listFlowTableRows.mockResolvedValue([gold]);
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11/tables/offers');
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Start Date'), { target: { value: '2027-01-05T09:00' } });
    fireEvent.change(within(dialog).getByLabelText('End Date'), { target: { value: '2027-01-05T08:00' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Invalid value');
    expect(api.updateFlowTableRow).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('End Date'), { target: { value: '2027-01-31T23:00' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    await waitFor(() =>
      expect(api.updateFlowTableRow).toHaveBeenCalledWith(11, 'offers', 7, {
        data: { offer: 'Gold' },
        starts_at: new Date('2027-01-05T09:00').toISOString(),
        ends_at: new Date('2027-01-31T23:00').toISOString(),
        updated_at: gold.updated_at,
      }),
    );
  });

  it('does not save a half typed date as no date', async () => {
    api.getAutomationFlow.mockResolvedValue(offers);
    api.listFlowTableRows.mockResolvedValue([gold]);
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11/tables/offers');
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    // What a browser reports while only the day is typed: an empty value and badInput.
    Object.defineProperty(within(dialog).getByLabelText('End Date'), 'validity', { value: { badInput: true } });
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Invalid value');
    expect(api.updateFlowTableRow).not.toHaveBeenCalled();
  });

  it('says so and reloads when a colleague saved the entry first', async () => {
    api.getAutomationFlow.mockResolvedValue(offers);
    api.listFlowTableRows.mockResolvedValue([gold]);
    api.updateFlowTableRow.mockRejectedValue(new ApiError(409, 'conflict'));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11/tables/offers');
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const loads = api.listFlowTableRows.mock.calls.length;
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save Entry' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(api.listFlowTableRows.mock.calls.length).toBe(loads + 1));
    expect(useUiStore.getState().toasts.at(-1)?.title).toContain('This entry was changed by someone else');
  });
});

describe('all flows', () => {
  it('steps back a page after its last row is deleted', async () => {
    api.listAutomationFlows.mockResolvedValue({ items: [flow], total: 21, page: 1, per_page: 20 });
    const user = userEvent.setup();
    renderAt('/setup/automation/flows');
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'More actions Welcome Flow' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete Flow' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(api.listAutomationFlows).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })),
    );
  });

  it('ignores a stale list response', async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    api.listAutomationFlows.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)));
    api.listAutomationFlows.mockResolvedValueOnce(list([{ ...flow, id: 2, name: 'Fresh' }]));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows');
    await user.type(screen.getByLabelText('Search flow names'), 'fr');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    await act(async () => resolveFirst(list([flow])));
    expect(screen.queryByText('Welcome Flow')).not.toBeInTheDocument();
  });
});

describe('create flow', () => {
  it.each([
    [new ApiError(409, 'duplicate key value violates constraint'), 'Please enter a different descriptive name'],
    [new ApiError(500, 'duplicate key value violates constraint'), 'Failed to create flow'],
  ])('never shows server text (%#)', async (error, message) => {
    api.createAutomationFlow.mockRejectedValueOnce(error);
    const user = userEvent.setup();
    renderAt('/setup/automation');
    await user.click(await screen.findByRole('button', { name: 'Create New' }));
    await user.click(screen.getByRole('menuitem', { name: 'New Flow' }));
    await user.click(screen.getByRole('button', { name: 'General' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Type Flow Name'), 'X');
    await user.selectOptions(within(dialog).getByLabelText('Select Category'), '1');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(/constraint/)).not.toBeInTheDocument();
  });
});

describe('profile settings', () => {
  const sent = (patch: object) => ({
    intent_confidence_threshold: 40,
    handover_timeout_sec: 120,
    language_detection: false,
    ...patch,
  });

  it('each tab saves the saved values plus its own field', async () => {
    const user = userEvent.setup();
    // Like the server: the next read returns what was last saved.
    api.saveAutomationSettings.mockImplementation((next: unknown) => {
      api.getAutomationSettings.mockResolvedValue(next);
      return Promise.resolve(next);
    });
    renderAt('/setup/automation/profile-settings');
    const percent = await screen.findByLabelText('Confidence Threshold (%)');
    expect(screen.getByRole('button', { name: 'Create New' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Flows Audit' })).toHaveAttribute('href', '/setup/automation/flows-audit');
    expect(screen.getByRole('link', { name: 'Functions' })).toHaveAttribute('href', '/setup/automation/functions');
    await user.clear(percent);
    await user.type(percent, '70');
    await openTab(user, 'Routing');
    expect(screen.getByLabelText('Minutes')).toHaveValue('2');
    await user.clear(screen.getByLabelText('Hours'));
    await user.type(screen.getByLabelText('Hours'), '1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveAutomationSettings).toHaveBeenLastCalledWith(sent({ handover_timeout_sec: 3720 })),
    );
    await openTab(user, 'Language Detection');
    await user.click(screen.getByRole('switch', { name: 'Enable Language Detection' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveAutomationSettings).toHaveBeenLastCalledWith(
        sent({ handover_timeout_sec: 3720, language_detection: true }),
      ),
    );
    await openTab(user, 'AI');
    expect(screen.getByLabelText('Confidence Threshold (%)')).toHaveValue('70');
  });

  it('refuses minutes above 59', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/profile-settings');
    await openTab(user, 'Routing');
    await user.clear(screen.getByLabelText('Minutes'));
    await user.type(screen.getByLabelText('Minutes'), '75');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid value');
    expect(api.saveAutomationSettings).not.toHaveBeenCalled();
  });

  it('shows a new API key once, copies it, and deletes a key', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/profile-settings');
    await openTab(user, 'Webhook API Key');
    expect(await screen.findByText(/fxk_abcd/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Generate API Key' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByDisplayValue('fxk_full-secret-value')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Copy' }));
    expect(await navigator.clipboard.readText()).toBe('fxk_full-secret-value');
    expect(within(dialog).getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByDisplayValue('fxk_full-secret-value')).not.toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: /Delete fxk_abcd/ })[0]);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteFlowApiKey).toHaveBeenCalledWith(2));
  });

  it('empty key list', async () => {
    api.listFlowApiKeys.mockResolvedValue([]);
    const user = userEvent.setup();
    renderAt('/setup/automation/profile-settings');
    await openTab(user, 'Webhook API Key');
    expect(await screen.findByText('No API Keys available')).toBeInTheDocument();
    expect(screen.getByText('To get started, please create your Webhook API Key')).toBeInTheDocument();
  });
});

describe('second review', () => {
  const theirs = { ...flow, draft_revision: 8, draft_translations: { ar: { hello: 'مرحبا', bye: 'theirs' }, en: { hello: 'Hello' } } };

  async function editArabic(user: ReturnType<typeof userEvent.setup>) {
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Translations');
    await user.clear(screen.getByLabelText('Text'));
    await user.type(screen.getByLabelText('Text'), 'mine');
  }

  it("keeps the other person's keys when saving again after a stale draft", async () => {
    api.saveAutomationFlowDraft.mockRejectedValueOnce(new ApiError(409, 'x'));
    const user = userEvent.setup();
    await editArabic(user);
    api.getAutomationFlow.mockResolvedValue(theirs);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveAutomationFlowDraft).toHaveBeenLastCalledWith(11, 8, {
        draft_translations: { ar: { hello: 'mine', bye: 'theirs' }, en: { hello: 'Hello' } },
      }),
    );
  });

  it('never overwrites a text both changed: shows the conflict and reloads', async () => {
    api.saveAutomationFlowDraft.mockRejectedValueOnce(new ApiError(409, 'x'));
    const user = userEvent.setup();
    await editArabic(user);
    api.getAutomationFlow.mockResolvedValue({ ...flow, draft_revision: 8, draft_translations: { ar: { hello: 'their text' } } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed the same');
    expect(api.saveAutomationFlowDraft).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(screen.getByLabelText('Text')).toHaveValue('their text');
  });

  it('closes the configuration dialog on a stale draft and shows their value', async () => {
    api.saveAutomationFlowDraft.mockRejectedValueOnce(new ApiError(409, 'x'));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    const edit = async () =>
      user.click(within((await screen.findByText('limit')).closest('tr')!).getByRole('button', { name: 'Edit' }));
    await edit();
    await user.clear(screen.getByLabelText('Value'));
    await user.type(screen.getByLabelText('Value'), '6');
    api.getAutomationFlow.mockResolvedValue({ ...flow, draft_revision: 8, draft_configurations: { limit: 9 } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(toasts().join(' ')).toContain('changed by someone else');
    await edit();
    expect(screen.getByLabelText('Value')).toHaveValue('9');
  });

  it('gives a table with rows its own message, not the stale one', async () => {
    api.saveAutomationFlowDraft.mockRejectedValueOnce(new ApiError(409, 'x', { error: 'table_has_rows' }));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    await user.click(within((await screen.findByText('limit')).closest('tr')!).getByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toasts().join(' ')).toContain('This table has data'));
    expect(toasts().join(' ')).not.toContain('someone else');
  });

  it('uses the revision a trigger save returns for the next draft save', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Triggers');
    await user.type(await screen.findByLabelText('Value'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toasts()).toContain('Triggers saved successfully'));
    await openTab(user, 'Translations');
    await user.type(screen.getByLabelText('Text'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveAutomationFlowDraft).toHaveBeenCalledWith(11, 4, expect.anything()));
  });

  it('sends the newest revision for triggers after an own draft save', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Triggers');
    await user.type(await screen.findByLabelText('Value'), '!');
    await openTab(user, 'Translations');
    await user.type(screen.getByLabelText('Text'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toasts()).toContain('Translations saved successfully'));
    await openTab(user, 'Triggers');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveFlowTriggers).toHaveBeenCalledWith(11, expect.anything(), 4));
  });

  it('stale triggers: says so and reloads, never overwrites', async () => {
    api.saveFlowTriggers.mockRejectedValueOnce(new ApiError(409, 'x'));
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Triggers');
    await user.type(await screen.findByLabelText('Value'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed by someone else');
    api.getFlowTriggers.mockResolvedValue({
      items: [{ id: 6, trigger_key: 'INTENT', trigger_value: 'theirs', priority: 1 }],
      draft_revision: 9,
    });
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByDisplayValue('theirs')).toBeInTheDocument();
  });

  it('keeps a typed negative priority', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11');
    await openTab(user, 'Triggers');
    const priority = await screen.findByLabelText('Priority');
    await user.clear(priority);
    await user.type(priority, '-5');
    expect(priority).toHaveValue('-5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveFlowTriggers).toHaveBeenCalledWith(11, [{ trigger_key: 'INTENT', trigger_value: 'greet', priority: -5 }], 3),
    );
  });

  it('holds the inputs while saving, also after switching tabs', async () => {
    api.saveAutomationFlowDraft.mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    await editArabic(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Text')).toBeDisabled();
    await openTab(user, 'Triggers');
    expect(await screen.findByLabelText('Value')).toBeDisabled();
    await openTab(user, 'Translations');
    expect(screen.getByLabelText('Text')).toBeDisabled();
  });

  it("saves a settings tab over the server's current values", async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/profile-settings');
    await openTab(user, 'Routing');
    await user.clear(screen.getByLabelText('Minutes'));
    await user.type(screen.getByLabelText('Minutes'), '5');
    api.getAutomationSettings.mockResolvedValue({
      intent_confidence_threshold: 77,
      handover_timeout_sec: 120,
      language_detection: true,
    });
    api.saveAutomationSettings.mockReturnValueOnce(new Promise(() => {}));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveAutomationSettings).toHaveBeenCalledWith({
        intent_confidence_threshold: 77,
        handover_timeout_sec: 300,
        language_detection: true,
      }),
    );
    expect(screen.getByLabelText('Minutes')).toBeDisabled();
  });

  it('asks before leaving a changed configuration form', async () => {
    const user = userEvent.setup();
    const router = renderAt('/setup/automation/flows/11?tab=configurations');
    await user.click(within((await screen.findByText('limit')).closest('tr')!).getByRole('button', { name: 'Edit' }));
    await user.type(screen.getByLabelText('Value'), '0');
    await act(async () => {
      await router.navigate('/setup/automation/flows');
    });
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
  });

  it('keeps dialogs wide and returns focus to the menu that opened one', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows');
    const trigger = await screen.findByRole('button', { name: 'More actions Welcome Flow' });
    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: 'Delete Flow' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(trigger).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Welcome Flow' }));
    await openTab(user, 'Configurations');
    await user.click(await screen.findByRole('button', { name: 'Add Configuration' }));
    expect(screen.getByRole('dialog')).toHaveClass('w-full', 'max-w-lg');
  });

  it('isolates value direction inside the cell and links errors to their field', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/flows/11?tab=configurations');
    const cell = (await screen.findByText('5')).closest('td')!;
    expect(cell).not.toHaveAttribute('dir');
    expect(cell.querySelector('bdi')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add Configuration' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByLabelText('Key *')).toHaveAccessibleDescription('Key is required');
  });

  it('submits the create dialogs with Enter', async () => {
    api.createAutomationFlow.mockResolvedValue({ ...flow, id: 11 });
    api.createAutomationCategory.mockResolvedValue({ id: 2, name: 'Fresh' });
    const user = userEvent.setup();
    renderAt('/setup/automation');
    await user.click(await screen.findByRole('button', { name: 'Create New' }));
    await user.click(screen.getByRole('menuitem', { name: 'New Flow' }));
    await user.click(screen.getByRole('button', { name: 'General' }));
    await user.click(screen.getByRole('button', { name: 'Add New Category' }));
    await user.type(screen.getByLabelText('Category Name'), 'Fresh{Enter}');
    await waitFor(() => expect(api.createAutomationCategory).toHaveBeenCalledWith('Fresh'));
    expect(api.createAutomationFlow).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Type Flow Name'), 'Orders{Enter}');
    await waitFor(() => expect(api.createAutomationFlow).toHaveBeenCalled());
  });

  it('keeps the one-time key open on an outside click, and names the removal', async () => {
    const user = userEvent.setup();
    renderAt('/setup/automation/profile-settings');
    await openTab(user, 'Webhook API Key');
    await user.click(await screen.findByRole('button', { name: 'Generate API Key' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(dialog.parentElement!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: /Delete fxk_abcd/ }));
    expect(screen.getByRole('dialog', { name: 'API Key Removing' })).toBeInTheDocument();
  });
});
