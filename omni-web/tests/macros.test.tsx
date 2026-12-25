import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { ApiError, type InboxConversationDetail } from '@/app/api';
import { MacrosButton } from '@/modules/inbox/macros/MacrosButton';
import { MacrosView } from '@/modules/inbox/macros/MacrosView';
import type { Macro, MacroOptions } from '@/modules/inbox/macros/macrosApi';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { renderWithProviders } from './renderWithProviders';

const OPTIONS: MacroOptions = {
  labels: [{ slug: 'billing', title: 'Billing', color: '#000000' }],
  canned_responses: [{ id: 3, short_code: 'hi', content: 'Hello' }],
  workgroups: [{ id: 5, name: 'Sales' }],
  agents: [{ id: 7, name: 'Mona' }],
};

const macro = (over: Partial<Macro> = {}): Macro => ({
  id: 1,
  name: 'Close billing',
  description: null,
  shared: true,
  workgroup_ids: [],
  broken: [],
  actions: [
    { type: 'add_labels', labels: ['billing'], detail: 'Billing' },
    { type: 'resolve', detail: null },
  ],
  ...over,
});

const request = vi.fn();
const selectConversation = vi.fn();
let macros: Macro[] = [];
let run: () => Promise<unknown>;

beforeEach(() => {
  setAppLocale('en');
  vi.clearAllMocks();
  macros = [macro(), macro({ id: 2, name: 'Gone', broken: ['label_missing'], shared: false })];
  run = () => Promise.resolve({ status: 'completed', steps: [] });
  request.mockImplementation((path: string, init?: RequestInit) => {
    if (path.endsWith('/run')) return run();
    if (path === '/macros/options') return Promise.resolve(OPTIONS);
    if (init?.method) return Promise.resolve({ macro: macro() });
    return Promise.resolve({ macros });
  });
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, { request });
  useAuthStore.setState({ role: 'agent', activeWorkspace: { id: 1, name: 'Acme Demo' } as never });
  useInboxStore.setState({
    activeConversation: { id: 501 } as InboxConversationDetail,
    selectConversation,
    fetchConversations: vi.fn(),
  });
});

const runCalls = () => request.mock.calls.filter(([path]) => String(path).endsWith('/run'));
const keyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string).idempotency_key;

async function openPicker() {
  const user = userEvent.setup();
  renderWithProviders(<MacrosButton />);
  await user.click(screen.getByRole('button', { name: 'Macros' }));
  await screen.findByText('Close billing');
  return user;
}

describe('applying a macro', () => {
  it('searches, previews and runs once for a double click', async () => {
    let finish: (v: unknown) => void = () => undefined;
    run = () => new Promise((resolve) => (finish = resolve));
    const user = await openPicker();

    await user.type(screen.getByRole('searchbox'), 'close');
    expect(screen.queryByText('Gone')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Close billing/ }));
    expect(screen.getByTestId('macro-preview')).toHaveTextContent('Add labels: Billing');
    expect(screen.getByTestId('macro-preview')).toHaveTextContent('Resolve');
    await user.dblClick(screen.getByRole('button', { name: 'Apply macro' }));

    expect(runCalls()).toHaveLength(1);
    expect(runCalls()[0][0]).toBe('/inbox/conversations/501/macros/1/run');
    expect(keyOf(runCalls()[0])).toMatch(/.{8,}/);
    finish({ status: 'completed', steps: [] });
    await waitFor(() => expect(screen.queryByTestId('macros-modal')).toBeNull());
    expect(selectConversation).toHaveBeenCalledWith(501);
  });

  it('keeps the same key when the answer was lost, so a second try cannot run it twice', async () => {
    run = () => Promise.reject(new TypeError('network'));
    const user = await openPicker();
    await user.click(screen.getByRole('button', { name: /Close billing/ }));
    await user.click(screen.getByRole('button', { name: 'Apply macro' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Apply macro' }));

    expect(keyOf(runCalls()[1])).toBe(keyOf(runCalls()[0]));
  });

  it('says why nothing ran, and which actions ran when one failed', async () => {
    run = () =>
      Promise.reject(
        new ApiError(422, 'blocked', { reasons: [{ index: 1, type: 'resolve', code: 'not_assignee' }] })
      );
    const user = await openPicker();
    await user.click(screen.getByRole('button', { name: /Close billing/ }));
    await user.click(screen.getByRole('button', { name: 'Apply macro' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Join the conversation first');

    run = () =>
      Promise.resolve({
        status: 'partial',
        steps: [
          { type: 'add_labels', status: 'done' },
          { type: 'resolve', status: 'failed' },
        ],
      });
    await user.click(screen.getByRole('button', { name: 'Apply macro' }));
    const report = await screen.findByTestId('macro-report');
    const rows = within(report).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/Add labels.*Completed/);
    expect(rows[1]).toHaveTextContent(/Resolve.*Failed/);
    // Applying again would repeat the action that is done.
    expect(screen.getByRole('button', { name: 'Apply macro' })).toBeDisabled();
  });

  it('lets a broken macro be repaired: the deleted label is no longer chosen', async () => {
    macros = [macro({ shared: false, broken: ['label_missing'], actions: [{ type: 'add_labels', labels: ['billing', 'gone'] }] })];
    const user = await openPicker();
    await user.click(screen.getByRole('button', { name: 'Edit: Close billing' }));
    await screen.findByLabelText('Billing');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    const saved = request.mock.calls.find(([path, init]) => path === '/macros/1' && init?.method === 'PATCH');
    expect(JSON.parse(saved![1].body).actions).toEqual([{ type: 'add_labels', labels: ['billing'] }]);
  });

  it('does not offer to run a broken macro, and speaks Arabic', async () => {
    setAppLocale('ar');
    const user = userEvent.setup();
    renderWithProviders(<MacrosButton />);
    await user.click(screen.getByRole('button', { name: 'الخطوات السريعة' }));
    await user.click(await screen.findByRole('button', { name: /^Gone/ }));

    expect(screen.getByRole('button', { name: 'تشغيل الخطوة السريعة' })).toBeDisabled();
  });

  it('is not shown to a Collaborator', () => {
    useAuthStore.setState({ role: 'collaborator' });
    renderWithProviders(<MacrosButton />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('lets an Agent create a private macro', async () => {
    const user = await openPicker();
    await user.click(screen.getByRole('button', { name: 'Create macro' }));
    await user.type(await screen.findByLabelText('Macro name'), 'Mine');
    expect(screen.queryByText('Available for')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Action 1'), 'note');
    await user.type(screen.getByLabelText('Note'), 'checked');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    const saved = request.mock.calls.find(([path, init]) => path === '/macros' && init?.method === 'POST');
    expect(JSON.parse(saved![1].body)).toEqual({
      name: 'Mine', description: '', shared: false, workgroup_ids: [],
      actions: [{ type: 'note', text: 'checked' }],
    });
  });
});

describe('the macros screen', () => {
  it('lists shared macros, marks the broken ones and creates one for a workgroup', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    macros = [macro(), macro({ id: 2, name: 'Gone', broken: ['label_missing'] })];
    const user = userEvent.setup();
    renderWithProviders(<MacrosView />);
    expect(await screen.findByText('Gone')).toBeInTheDocument();
    expect(screen.getByText('This label was not found.')).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('/macros?scope=manage');

    await user.click(screen.getByRole('button', { name: 'Create macro' }));
    await user.type(await screen.findByLabelText('Macro name'), 'Team');
    await user.click(screen.getByLabelText('Sales'));
    await user.selectOptions(screen.getByLabelText('Action 1'), 'resolve');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    const saved = request.mock.calls.find(([path, init]) => path === '/macros' && init?.method === 'POST');
    expect(JSON.parse(saved![1].body)).toMatchObject({ shared: true, workgroup_ids: [5] });
  });
});
