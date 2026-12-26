import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMetadataEntries } from '@/modules/organization/auditActions';
import { MessageRetentionCard } from '@/modules/privacy/MessageRetentionCard';
import { privacyApi, type MessageRetention } from '@/modules/privacy/privacyApi';
import { MessageCleanupCard } from '@/modules/workspaces/MessageCleanupCard';
import type { MessageCleanup } from '@/modules/workspaces/installationApi';
import { i18n } from '@/app/i18n';
import { renderWithProviders } from './renderWithProviders';

const kept = (over: Partial<MessageRetention> = {}): MessageRetention => ({
  months: 24, pending_months: null, pending_at: null, choices: [3, 6, 12, 24, 36, 60, 0], on: true, ...over,
});
const cleanup = (over: Partial<MessageCleanup> = {}): MessageCleanup => ({
  on: false, counted: true, messages: 1200, counted_at: '2026-12-26T02:00:00Z', deleted: 0,
  workspaces: [{
    id: 1, name: 'Demo Company', months: 24, messages: 1200, pending_months: null, pending_at: null, failing: false, last_good_night: null,
    left_files: 0,
  }], ...over,
});

let sent: Array<{ call: string; body?: unknown }>;
let answers: Record<string, { status?: number; body: unknown }>;

beforeEach(() => {
  sent = [];
  answers = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const call = `${init?.method ?? 'GET'} ${String(input).replace(/^.*\/api\/omni\/v1/, '')}`;
    sent.push({ call, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const answer = answers[call];
    return new Response(JSON.stringify(answer?.body ?? {}), { status: answer?.status ?? 200 });
  });
});
afterEach(() => vi.restoreAllMocks());

const changes = () => sent.filter((one) => !one.call.startsWith('GET'));

describe('how long the company keeps its messages', () => {
  const api = privacyApi();
  const show = async (state: MessageRetention) => {
    answers['GET /message-retention'] = { body: { message_retention: state } };
    renderWithProviders(<MessageRetentionCard api={api} />);
    return screen.findByRole('combobox', { name: 'Message retention period' });
  };

  it('asks before a shorter time, with the number of messages, and saves nothing when it is closed', async () => {
    const user = userEvent.setup();
    const list = await show(kept());
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([
      '3 months', '6 months', '12 months', '24 months', '36 months', '60 months', 'No limit',
    ]);
    answers['GET /message-retention/preview?months=12'] = { body: { messages: 1200 } };
    await user.selectOptions(list, '12');
    const dialog = await screen.findByTestId('message-retention-dialog');
    expect(dialog).toHaveTextContent('Messages older than 12 months: 1,200. The new period applies after 7 days.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(changes()).toEqual([]);
    expect(list).toHaveValue('24');

    await user.selectOptions(list, '12');
    answers['PUT /message-retention'] = {
      body: { message_retention: kept({ pending_months: 12, pending_at: '2027-01-02T10:00:00Z' }) },
    };
    await user.click(within(await screen.findByTestId('message-retention-dialog')).getByRole('button', { name: i18n.t('common.save') }));
    expect(await screen.findByTestId('message-retention-pending')).toHaveTextContent('12 months');
    expect(changes()).toEqual([{ call: 'PUT /message-retention', body: { months: 12 } }]);

    answers['DELETE /message-retention/pending'] = { body: { message_retention: kept() } };
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByTestId('message-retention-pending')).not.toBeInTheDocument());
  });

  it('asks also when leaving "no limit", and when there are too many messages to count', async () => {
    const list = await show(kept({ months: 0 }));
    answers['GET /message-retention/preview?months=60'] = { body: { messages: null } };
    await userEvent.setup().selectOptions(list, '60');
    expect(await screen.findByTestId('message-retention-dialog')).toHaveTextContent('too many messages older than 60 months to count now');
  });

  it('saves a longer time at once, and says when nothing is deleted yet', async () => {
    const list = await show(kept({ on: false }));
    expect(screen.getByText(/not deleted until the installation owner/)).toBeInTheDocument();
    answers['PUT /message-retention'] = { body: { message_retention: kept({ months: 0 }) } };
    await userEvent.setup().selectOptions(list, '0');
    await waitFor(() => expect(list).toHaveValue('0'));
    expect(screen.queryByTestId('message-retention-dialog')).not.toBeInTheDocument();
  });
});

describe('the audit log', () => {
  it('says the time in words and the start as a date', () => {
    const shown = formatMetadataEntries({ from_months: 0, to_months: 12, starts_at: '2027-01-02T10:00:00Z', months: 24 }, i18n.t.bind(i18n));
    expect(shown.map((entry) => entry.value)).toEqual(['No limit', '12 months', new Date('2027-01-02T10:00:00Z').toLocaleString(i18n.language), '24']);
  });
});

describe('the switch of the installation owner', () => {
  const show = (state: MessageCleanup) => {
    answers['GET /installation/message-cleanup'] = { body: { message_cleanup: state } };
    render(<MessageCleanupCard />);
  };

  it('cannot be turned on before the messages were counted', async () => {
    show(cleanup({ counted: false, workspaces: [] }));
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeDisabled();
    expect(screen.getByText(/still being counted/)).toBeInTheDocument();
  });

  it('shows the numbers per company, and turns on only after the question, with the number that was shown', async () => {
    const user = userEvent.setup();
    show(cleanup());
    expect(await screen.findByText('Demo Company')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(changes()).toEqual([]);
    const dialog = screen.getByTestId('message-cleanup-dialog');
    expect(dialog).toHaveTextContent('at the last count: 1,200.');
    answers['PUT /installation/message-cleanup'] = { body: { message_cleanup: cleanup({ on: true }) } };
    await user.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByRole('button', { name: 'Turn off' })).toBeInTheDocument();
    expect(changes()).toEqual([{ call: 'PUT /installation/message-cleanup', body: { on: true, seen: 1200 } }]);
  });

  it('names a company that fails, its shorter time that waits, and files that stay, also while it counts', async () => {
    const [company] = cleanup().workspaces;
    show(cleanup({
      counted: false,
      workspaces: [{ ...company!, pending_months: 3, pending_at: '2027-01-02T10:00:00Z', failing: true, last_good_night: '2026-12-20', left_files: 2 }],
    }));
    const row = (await screen.findByText('Demo Company')).closest('tr');
    expect(row).toHaveTextContent('Last finished: 12/20/2026');
    expect(row).toHaveTextContent('Files that could not be deleted: 2');
    expect(row).toHaveTextContent('From 1/2/2027: 3 months');
  });

  it('shows the new number when it changed meanwhile, and stays off', async () => {
    const user = userEvent.setup();
    show(cleanup());
    await user.click(await screen.findByRole('button', { name: 'Turn on' }));
    answers['PUT /installation/message-cleanup'] = { status: 422, body: { error: 'numbers_changed' } };
    answers['GET /installation/message-cleanup'] = { body: { message_cleanup: cleanup({ messages: 1300 }) } };
    await user.click(within(screen.getByTestId('message-cleanup-dialog')).getByRole('button', { name: 'Turn on' }));
    expect(await within(screen.getByTestId('message-cleanup-dialog')).findByText(/1,300/)).toBeInTheDocument();
    expect(screen.getByTestId('message-cleanup-dialog')).toBeInTheDocument();
    expect(screen.getAllByText('Off')[0]).toBeInTheDocument();
  });
});
