import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Route, RouterProvider, Routes } from 'react-router';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { ApiError } from '@/app/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { AllFlowsView } from '@/modules/automation-studio/AllFlowsView';
import { FlowDetailsView } from '@/modules/automation-studio/FlowDetailsView';
import { StudioCenterView } from '@/modules/automation-studio/StudioCenterView';
import { TableDataView } from '@/modules/automation-studio/TableDataView';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { renderWithProviders } from './renderWithProviders';

const categories = [
  { id: 1, name: 'Support', flow_count: 2 },
  { id: 2, name: 'Sales', flow_count: 0 },
];
const flow = {
  id: 11,
  category_id: 1,
  name: 'Welcome Flow',
  description: 'Greets users',
  type: 'web_chat' as const,
  version_label: '1.0',
  active: true,
  created_at: '2026-12-18T10:00:00Z',
  draft_revision: 1,
  draft_configurations: {
    greeting: 'Hello',
  },
  draft_configuration_schema: [
    { key: 'greeting', type: 'text' },
    { key: 'prices', type: 'table', columns: [
      { name: 'plan', key: 'plan', type: 'text' },
      { name: 'price', key: 'price', type: 'text' },
    ] },
  ],
  draft_translations: { ar: { hello: 'مرحبا' } },
};
const flow2 = { ...flow, id: 12, name: 'Sales Flow', category_id: 2, type: 'whatsapp' as const, active: false };

type MockApi = Record<string, ReturnType<typeof vi.fn>>;

function mockApi(): MockApi {
  const api = useAuthStore.getState().api as unknown as Record<string, unknown>;
  const mocks: MockApi = {
    listAutomationCategories: vi.fn().mockResolvedValue(categories),
    createAutomationCategory: vi.fn().mockResolvedValue({ id: 3, name: 'New Cat', flow_count: 0 }),
    renameAutomationCategory: vi.fn().mockResolvedValue({ id: 1, name: 'Renamed', flow_count: 2 }),
    deleteAutomationCategory: vi.fn().mockResolvedValue(undefined),
    exportAutomationCategory: vi.fn().mockResolvedValue({ category: 'Support' }),
    listAutomationFlows: vi.fn().mockResolvedValue({ items: [flow, flow2], total: 2, page: 1, per_page: 20 }),
    createAutomationFlow: vi.fn().mockResolvedValue({ ...flow, id: 99 }),
    getAutomationFlow: vi.fn().mockResolvedValue(flow),
    setAutomationFlowActivation: vi.fn().mockResolvedValue({}),
    saveAutomationFlowDraft: vi.fn().mockResolvedValue({ draft_revision: 2 }),
    deleteAutomationFlow: vi.fn().mockResolvedValue(undefined),
    exportAutomationFlow: vi.fn().mockResolvedValue({ flow: 'Welcome Flow' }),
    importAutomationFlow: vi.fn().mockResolvedValue({ ...flow, id: 55 }),
    importAutomationFlowsBulk: vi.fn().mockResolvedValue({ imported: 2 }),
    getFlowTriggers: vi.fn().mockResolvedValue({
      items: [{ id: 5, trigger_key: 'INTENT', trigger_value: 'greet', priority: 1 }],
      draft_revision: 1,
    }),
    saveFlowTriggers: vi.fn().mockResolvedValue({ items: [], draft_revision: 2 }),
    listFlowTableRows: vi.fn().mockResolvedValue([{ id: 7, data: { plan: 'Basic', price: '10' } }]),
    createFlowTableRow: vi.fn().mockResolvedValue({ id: 8, data: { plan: 'Pro', price: '20' } }),
    updateFlowTableRow: vi.fn().mockResolvedValue({ id: 7, data: { plan: 'Basic+', price: '12' } }),
    deleteFlowTableRow: vi.fn().mockResolvedValue(undefined),
  };
  Object.assign(api, mocks);
  return mocks;
}

let api: MockApi;

beforeEach(async () => {
  vi.restoreAllMocks();
  setAppLocale('en');
  await i18n.changeLanguage('en');
  useAuthStore.setState({ role: 'admin', initialized: true, isAuthenticated: true });
  useUiStore.getState().reset();
  api = mockApi();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function toastTitles(): string[] {
  return useUiStore.getState().toasts.map((t) => t.title);
}

describe('studio center', () => {
  it('renders title, subtitle, category folders with counts; search filters', async () => {
    const user = userEvent.setup();
    renderWithProviders(<StudioCenterView />, { initialEntries: ['/setup/automation'] });
    expect(await screen.findByText('Automation Studio Center')).toBeInTheDocument();
    expect(screen.getByText('Select a category below to view and manage flows for your automation system.')).toBeInTheDocument();
    expect(await screen.findByText('Support')).toBeInTheDocument();
    expect(screen.getByText('Sales')).toBeInTheDocument();
    expect(screen.getByText(/2 flows/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Profile Settings' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Flows Audit' })).toHaveAttribute('href', '/setup/automation/flows-audit');
    expect(screen.queryByRole('button', { name: 'Add New Category' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Search category/), 'sal');
    expect(screen.queryByText('Support')).not.toBeInTheDocument();
    expect(screen.getByText('Sales')).toBeInTheDocument();
  });

  it('empty and error states', async () => {
    api.listAutomationCategories.mockResolvedValueOnce([]);
    const first = renderWithProviders(<StudioCenterView />);
    expect(await screen.findByText('There are no folders available')).toBeInTheDocument();
    first.unmount();
    api.listAutomationCategories.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<StudioCenterView />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('category menu: rename, export download, delete only when empty', async () => {
    const createObjectURL = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    renderWithProviders(<StudioCenterView />);
    await screen.findByText('Support');
    const menus = screen.getAllByRole('button', { name: /More actions/ });
    await user.click(menus[0]);
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Export' }));
    await waitFor(() => expect(api.exportAutomationCategory).toHaveBeenCalledWith(1));
    expect(createObjectURL).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    // rename Sales
    await user.click(screen.getAllByRole('button', { name: /More actions/ })[1]);
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText(/Category Name/);
    await user.clear(input);
    await user.type(input, 'Renamed');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.renameAutomationCategory).toHaveBeenCalledWith(2, 'Renamed'));
    // delete Sales (empty)
    await user.click(screen.getAllByRole('button', { name: /More actions/ })[1]);
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteAutomationCategory).toHaveBeenCalledWith(2));
    expect(toastTitles()).toContain('Deleted Successfully');
  });

  it('All Flows button navigates; folder click opens category flows', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <Routes>
        <Route path="/setup/automation" element={<StudioCenterView />} />
        <Route path="/setup/automation/flows" element={<div>all-flows-page</div>} />
      </Routes>,
      { initialEntries: ['/setup/automation'] },
    );
    await screen.findByText('Support');
    await user.click(screen.getByRole('button', { name: /^Support/ }));
    expect(await screen.findByText('all-flows-page')).toBeInTheDocument();
  });
});

describe('create flow dialog', () => {
  async function openCreate(user: ReturnType<typeof userEvent.setup>) {
    renderWithProviders(
      <Routes>
        <Route path="/setup/automation" element={<StudioCenterView />} />
        <Route path="/setup/automation/flows/:id/canvas" element={<div>flow-canvas-page</div>} />
      </Routes>,
      { initialEntries: ['/setup/automation'] },
    );
    await screen.findByText('Support');
    await user.click(screen.getByRole('button', { name: /Create New/ }));
    await user.click(screen.getByRole('menuitem', { name: 'New Flow' }));
    expect(await screen.findByText('Select Channel Type')).toBeInTheDocument();
    expect(screen.getByText('To create a flow, please select the content type that best fits your needs')).toBeInTheDocument();
  }

  it('channel tiles, validation errors, inline category, success opens the canvas', async () => {
    const user = userEvent.setup();
    await openCreate(user);
    for (const label of ['Web Chat', 'Facebook', 'WhatsApp', 'General']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('button', { name: 'WhatsApp' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByText('Please provide a valid flow name')).toBeInTheDocument();
    expect(within(dialog).getByText('Category is required')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Type Flow Name/), 'Order Flow');
    // inline add category
    await user.click(within(dialog).getByRole('button', { name: 'Add New Category' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(api.createAutomationCategory).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/Category Name/), 'New Cat');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.createAutomationCategory).toHaveBeenCalledWith('New Cat'));
    const version = within(dialog).getByLabelText(/Version/);
    await user.clear(version);
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByText('Version is required')).toBeInTheDocument();
    await user.type(version, '2.0');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('flow-canvas-page')).toBeInTheDocument();
    expect(api.createAutomationFlow).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Order Flow', category_id: 3, type: 'whatsapp', version_label: '2.0' }),
    );
  });

  it('server error is shown and stays in dialog', async () => {
    api.createAutomationFlow.mockRejectedValueOnce(new ApiError(409, 'name_taken'));
    const user = userEvent.setup();
    await openCreate(user);
    await user.click(screen.getByRole('button', { name: 'General' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Type Flow Name/), 'Welcome Flow');
    await user.selectOptions(within(dialog).getByLabelText(/Select Category/), '1');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByText('Please enter a different descriptive name')).toBeInTheDocument();
  });
});

describe('import flow dialog', () => {
  async function openImport(user: ReturnType<typeof userEvent.setup>) {
    renderWithProviders(<StudioCenterView />, { initialEntries: ['/setup/automation'] });
    await screen.findByText('Support');
    await user.click(screen.getByRole('button', { name: /Create New/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Import Flow' }));
    return screen.findByRole('dialog');
  }

  it('validates JSON file and imports single flow with success toast', async () => {
    const user = userEvent.setup();
    const dialog = await openImport(user);
    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await within(dialog).findByText('Please select a JSON file.')).toBeInTheDocument();
    const input = within(dialog).getByLabelText(/Browse/);
    fireEvent.change(input, { target: { files: [new File(['nope'], 'flow.txt')] } });
    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await within(dialog).findByText('Please select a valid JSON file.')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [new File(['{bad json'], 'flow.json', { type: 'application/json' })] } });
    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await within(dialog).findByText('Please select a valid JSON file.')).toBeInTheDocument();
    const good = new File(['{"name":"Imported"}'], 'flow.json', { type: 'application/json' });
    fireEvent.change(input, { target: { files: [good] } });
    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(api.importAutomationFlow).toHaveBeenCalledWith({ name: 'Imported' }));
    expect(toastTitles()).toContain('Flow imported successfully');
  });

  it('bulk import and server error toast', async () => {
    const user = userEvent.setup();
    const dialog = await openImport(user);
    await user.click(within(dialog).getByLabelText(/Multiple flows/));
    const file = new File(['[]'], 'flows.json', { type: 'application/json' });
    fireEvent.change(within(dialog).getByLabelText(/Browse/), { target: { files: [file] } });
    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(api.importAutomationFlowsBulk).toHaveBeenCalledWith([]));
    expect(toastTitles()).toContain('Import completed successfully');
    // error path: reopen on the same render
    await user.click(screen.getByRole('button', { name: /Create New/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Import Flow' }));
    const dialog2 = await screen.findByRole('dialog');
    api.importAutomationFlow.mockRejectedValueOnce(new Error('bad'));
    fireEvent.change(within(dialog2).getByLabelText(/Browse/), {
      target: { files: [new File(['{}'], 'flow.json', { type: 'application/json' })] },
    });
    await user.click(within(dialog2).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(toastTitles()).toContain(
      'There was an error importing the flow. Please check the file and try again.',
    ));
  });
});

describe('all flows', () => {
  it('renders table, breadcrumb, filters apply/reset wired to API params', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AllFlowsView />, { initialEntries: ['/setup/automation/flows'] });
    expect(await screen.findByText('Welcome Flow')).toBeInTheDocument();
    expect(screen.getByText(/Automation Dashboard/)).toBeInTheDocument();
    for (const h of ['Flow Name', 'Category', 'Channel', 'Version', 'Created', 'Status']) {
      expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument();
    }
    expect(screen.getAllByText('WhatsApp').length).toBeGreaterThan(0);
    await user.selectOptions(screen.getByLabelText('Select Flow Status'), 'inactive');
    await user.selectOptions(screen.getByLabelText(/Select Category/), '2');
    await user.selectOptions(screen.getByLabelText(/Channel/), 'whatsapp');
    await user.type(screen.getByLabelText(/Search flow names/), 'sales');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.listAutomationFlows).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'inactive', category_id: 2, type: 'whatsapp', q: 'sales', page: 1 }),
    ));
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(api.listAutomationFlows).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1 }),
    ));
    const last = api.listAutomationFlows.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(last.status).toBeUndefined();
    expect(last.q).toBeUndefined();
  });

  it('category query param sets breadcrumb and initial filter', async () => {
    renderWithProviders(<AllFlowsView />, { initialEntries: ['/setup/automation/flows?category=1'] });
    expect(await screen.findByText('Welcome Flow')).toBeInTheDocument();
    await waitFor(() => expect(api.listAutomationFlows).toHaveBeenCalledWith(
      expect.objectContaining({ category_id: 1 }),
    ));
    expect(screen.getAllByText(/Support/).length).toBeGreaterThan(0);
  });

  it('empty state and no-match state', async () => {
    api.listAutomationFlows.mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    const user = userEvent.setup();
    renderWithProviders(<AllFlowsView />, { initialEntries: ['/setup/automation/flows'] });
    expect(await screen.findByText('There are no flows yet')).toBeInTheDocument();
    expect(screen.getByText('A flow is a sequence of steps you create to design how your chatbot interacts with users.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Search flow names/), 'zzz');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('No records match your filter criteria')).toBeInTheDocument();
    expect(screen.getByText('Adjust your filters and try again')).toBeInTheDocument();
  });

  it('toggle active, export, delete with confirm, pagination', async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    api.listAutomationFlows.mockResolvedValue({ items: [flow], total: 30, page: 1, per_page: 20 });
    const user = userEvent.setup();
    renderWithProviders(<AllFlowsView />, { initialEntries: ['/setup/automation/flows'] });
    await screen.findByText('Welcome Flow');
    const toggle = screen.getByRole('switch', { name: /Welcome Flow/ });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    await waitFor(() => expect(api.setAutomationFlowActivation).toHaveBeenCalledWith(11, false));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.listAutomationFlows).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
    ));
    const menus = screen.getAllByRole('button', { name: /More actions/ });
    await user.click(menus[0]);
    await user.click(screen.getByRole('menuitem', { name: 'Export' }));
    await waitFor(() => expect(api.exportAutomationFlow).toHaveBeenCalledWith(11));
    await user.click(screen.getAllByRole('button', { name: /More actions/ })[0]);
    await user.click(screen.getByRole('menuitem', { name: 'Delete Flow' }));
    const confirm = await screen.findByRole('dialog');
    expect(within(confirm).getByText(/Welcome Flow/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteAutomationFlow).toHaveBeenCalledWith(11));
    expect(toastTitles()).toContain('Deleted Successfully');
  });

  it('export failure toast and list error state', async () => {
    api.exportAutomationFlow.mockRejectedValueOnce(new Error('x'));
    const user = userEvent.setup();
    const view = renderWithProviders(<AllFlowsView />, { initialEntries: ['/setup/automation/flows'] });
    await screen.findByText('Welcome Flow');
    await user.click(screen.getAllByRole('button', { name: /More actions/ })[0]);
    await user.click(screen.getByRole('menuitem', { name: 'Export' }));
    await waitFor(() => expect(toastTitles()).toContain('Failed to export flow'));
    view.unmount();
    api.listAutomationFlows.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<AllFlowsView />, { initialEntries: ['/setup/automation/flows'] });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

function renderDetails() {
  const router = createMemoryRouter(
    [
      { path: '/setup/automation/flows/:id', element: <FlowDetailsView /> },
      { path: '/setup/automation/flows/:id/tables/:tableKey', element: <TableDataView /> },
    ],
    { initialEntries: ['/setup/automation/flows/11'] },
  );
  return render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

describe('flow details', () => {
  it('header fields, activation toggle, tabs render, canvas button', async () => {
    const user = userEvent.setup();
    renderDetails();
    expect(await screen.findByRole('heading', { name: 'Welcome Flow' })).toBeInTheDocument();
    expect(screen.getAllByText('Greets users').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Go to Canvas' })).toBeInTheDocument();
    for (const tab of ['Details', 'Configurations', 'Translations', 'Triggers', 'Version']) {
      expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('switch', { name: /Activation/ }));
    await waitFor(() => expect(api.setAutomationFlowActivation).toHaveBeenCalledWith(11, false));
    await user.click(screen.getByRole('tab', { name: 'Configurations' }));
    expect(await screen.findByText('greeting')).toBeInTheDocument();
    expect(screen.getByText('prices')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Translations' }));
    expect(await screen.findByDisplayValue('مرحبا')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Triggers' }));
    expect(await screen.findByDisplayValue('greet')).toBeInTheDocument();
  });

  it('error state when flow fails to load', async () => {
    api.getAutomationFlow.mockRejectedValueOnce(new Error('nope'));
    renderDetails();
    expect(await screen.findByTestId('automation-flow-load-failed')).toBeInTheDocument();
    expect(screen.queryByText('nope')).not.toBeInTheDocument();
  });

  it('add configuration validation and save; table config with columns', async () => {
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('tab', { name: 'Configurations' }));
    await user.click(await screen.findByRole('button', { name: 'Add Configuration' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/Enter a descriptive key/)).not.toBeInTheDocument();
    await user.hover(within(dialog).getByTestId('configuration-hint'));
    expect(await screen.findByText(/Enter a descriptive key/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Key is required')).toBeInTheDocument();
    const keyInput = within(dialog).getByLabelText(/Key \*/);
    await user.type(keyInput, 'has space');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Key cannot contain spaces')).toBeInTheDocument();
    await user.clear(keyInput);
    await user.type(keyInput, 'greeting');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Key already exists')).toBeInTheDocument();
    await user.clear(keyInput);
    await user.type(keyInput, 'menu');
    await user.selectOptions(within(dialog).getByLabelText(/Key Type/), 'table');
    expect(within(dialog).getByText('Define Table Columns')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/Column name cannot be empty|At least one column/)).toBeInTheDocument();
    const colInputs = within(dialog).getAllByPlaceholderText('Enter Column Name');
    await user.type(colInputs[0], 'name');
    await user.type(within(dialog).getByLabelText('Key 1'), 'name');
    await user.click(within(dialog).getByRole('button', { name: /Add Column/ }));
    const colInputs2 = within(dialog).getAllByPlaceholderText('Enter Column Name');
    await user.type(colInputs2[1], 'name');
    await user.type(within(dialog).getByLabelText('Key 2'), 'phone');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Column name already exists')).toBeInTheDocument();
    await user.clear(colInputs2[1]);
    await user.type(colInputs2[1], 'phone');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveAutomationFlowDraft).toHaveBeenCalledWith(11, 1, {
      draft_configuration_schema: expect.arrayContaining([
        { key: 'menu', type: 'table', columns: [
          { name: 'name', key: 'name', type: 'text' },
          { name: 'phone', key: 'phone', type: 'text' },
        ] },
      ]),
      draft_configurations: { greeting: 'Hello' },
    }));
  });

  it('dynamic configuration requires source; edit and delete configuration', async () => {
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('tab', { name: 'Configurations' }));
    await user.click(await screen.findByRole('button', { name: 'Add Configuration' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Key \*/), 'team');
    await user.click(within(dialog).getByLabelText(/Make it Dynamic/));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Dynamic option type is required')).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText(/Select dynamic option type/), 'workgroup');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveAutomationFlowDraft).toHaveBeenCalledWith(11, 1, {
      draft_configuration_schema: expect.arrayContaining([
        expect.objectContaining({ key: 'team', dynamic: true, dynamic_source: 'workgroup' }),
      ]),
      draft_configurations: { greeting: 'Hello', team: '' },
    }));
    // delete greeting
    const row = screen.getByText('greeting').closest('tr') ?? screen.getByText('greeting').parentElement!;
    await user.click(within(row as HTMLElement).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      const calls = api.saveAutomationFlowDraft.mock.calls as [number, number, { draft_configurations?: Record<string, unknown> }][];
      const last = calls.at(-1)?.[2];
      expect(calls.at(-1)?.[1]).toBe(2);
      expect(last?.draft_configurations).not.toHaveProperty('greeting');
      expect(JSON.stringify(last)).not.toContain('greeting');
    });
  });

  it('empty configurations state', async () => {
    api.getAutomationFlow.mockResolvedValue({ ...flow, draft_configurations: {}, draft_configuration_schema: [], draft_translations: {} });
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('tab', { name: 'Configurations' }));
    expect(await screen.findByText('No configurations available')).toBeInTheDocument();
    expect(screen.getByText('To get started, please add your first configuration')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Translations' }));
    expect(await screen.findByText('Sorry, no translation has been added yet.')).toBeInTheDocument();
    api.getFlowTriggers.mockResolvedValue({ items: [], draft_revision: 1 });
    await user.click(screen.getByRole('tab', { name: 'Triggers' }));
    expect(await screen.findByText('Sorry, no trigger has been added yet.')).toBeInTheDocument();
  });

  it('table data CRUD calls with reference toasts', async () => {
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('tab', { name: 'Configurations' }));
    await user.click(await screen.findByRole('link', { name: 'View / Edit Table Data' }));
    expect(await screen.findByText(/Table Data/)).toBeInTheDocument();
    await waitFor(() => expect(api.listFlowTableRows).toHaveBeenCalledWith(11, 'prices'));
    expect(await screen.findByText('Basic')).toBeInTheDocument();
    // add
    await user.click(screen.getByRole('button', { name: 'Add New Entry' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('plan'), 'Pro');
    await user.type(within(dialog).getByLabelText('price'), '20');
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    await waitFor(() => expect(api.createFlowTableRow).toHaveBeenCalledWith(11, 'prices', expect.objectContaining({ data: { plan: 'Pro', price: '20' } })));
    expect(toastTitles()).toContain('Entry added successfully!');
    // edit
    const row = screen.getByText('Basic').closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    dialog = await screen.findByRole('dialog');
    const planInput = within(dialog).getByLabelText('plan');
    await user.clear(planInput);
    await user.type(planInput, 'Basic+');
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    await waitFor(() => expect(api.updateFlowTableRow).toHaveBeenCalledWith(11, 'prices', 7, expect.objectContaining({ data: expect.objectContaining({ plan: 'Basic+' }) })));
    expect(toastTitles()).toContain('Entry updated successfully!');
    // delete
    await user.click(within(screen.getByText('Basic').closest('tr')!).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteFlowTableRow).toHaveBeenCalledWith(11, 'prices', 7));
    expect(toastTitles()).toContain('Entry deleted successfully!');
  });

  it('table data empty and add failure toast', async () => {
    api.listFlowTableRows.mockResolvedValue([]);
    api.createFlowTableRow.mockRejectedValueOnce(new Error('x'));
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('tab', { name: 'Configurations' }));
    await user.click(await screen.findByRole('link', { name: 'View / Edit Table Data' }));
    expect(await screen.findByText('No entries configured yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add New Row' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('plan'), 'Pro');
    await user.click(within(dialog).getByRole('button', { name: 'Save Entry' }));
    await waitFor(() => expect(toastTitles()).toContain('Failed to add entry. Please try again.'));
  });

  it('translations: add language, edit rows, save', async () => {
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('tab', { name: 'Translations' }));
    expect(await screen.findByDisplayValue('hello')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create New Translation' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Language/), 'fr');
    await user.click(within(dialog).getByRole('button', { name: 'Add language' }));
    // now fr selected, add a row
    await user.click(await screen.findByRole('button', { name: /Add Translation/ }));
    const keyInputs = screen.getAllByLabelText(/^Key/);
    const textInputs = screen.getAllByLabelText(/^Text/);
    await user.type(keyInputs.at(-1)!, 'bye');
    await user.type(textInputs.at(-1)!, 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveAutomationFlowDraft).toHaveBeenCalledWith(11, 1, {
      draft_translations: expect.objectContaining({ fr: { bye: 'Au revoir' }, ar: { hello: 'مرحبا' } }),
    }));
  });

  it('triggers: create, edit, delete, save', async () => {
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('tab', { name: 'Triggers' }));
    expect(await screen.findByDisplayValue('greet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create New Triggers' }));
    const selects = screen.getAllByLabelText(/Select Trigger/);
    await user.selectOptions(selects.at(-1)!, 'NEW_MESSAGE');
    const values = screen.getAllByLabelText('Value');
    await user.type(values.at(-1)!, 'price');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveFlowTriggers).toHaveBeenCalledWith(11, expect.arrayContaining([
      expect.objectContaining({ trigger_key: 'INTENT', trigger_value: 'greet', priority: 1 }),
      expect.objectContaining({ trigger_key: 'NEW_MESSAGE', trigger_value: 'price' }),
    ]), 1));
    const deleteButtons = screen.getAllByRole('button', { name: 'Delete Trigger' });
    await user.click(deleteButtons[0]);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const last = api.saveFlowTriggers.mock.calls.at(-1)?.[1] as unknown[];
      expect(last).toHaveLength(1);
    });
  });


  it('edit configuration, export from details header, trigger validation', async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    renderDetails();
    await screen.findByRole('heading', { name: 'Welcome Flow' });
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(api.exportAutomationFlow).toHaveBeenCalledWith(11));
    await user.click(screen.getByRole('tab', { name: 'Configurations' }));
    const row = (await screen.findByText('greeting')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    const valueInput = within(dialog).getByLabelText(/^Value/);
    await user.clear(valueInput);
    await user.type(valueInput, 'Hi there');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveAutomationFlowDraft).toHaveBeenCalledWith(11, 1, {
      draft_configuration_schema: expect.arrayContaining([{ key: 'greeting', type: 'text' }]),
      draft_configurations: { greeting: 'Hi there' },
    }));
    await user.click(screen.getByRole('tab', { name: 'Triggers' }));
    await screen.findByDisplayValue('greet');
    await user.click(screen.getByRole('button', { name: 'Create New Triggers' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Please choose a trigger')).toBeInTheDocument();
    expect(api.saveFlowTriggers).not.toHaveBeenCalled();
  });

  it('Arabic RTL smoke on studio center', async () => {
    setAppLocale('ar');
    await i18n.changeLanguage('ar');
    renderWithProviders(<StudioCenterView />, { initialEntries: ['/setup/automation'] });
    expect(await screen.findByText('مركز استوديو الأتمتة')).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
  });
});
