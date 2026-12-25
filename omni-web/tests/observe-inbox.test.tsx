import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { InboxDiagnosticsDrawer } from '@/modules/inbox/InboxDiagnosticsDrawer';
import { useAuthStore } from '@/stores/auth.store';
import { detail, RUN_FAILED, RUN_OK } from './observeFixtures';

const event = { id: 1, event_type: 'automation_dispatch', summary: 'A flow took the message', occurred_at: '2026-12-22T09:00:00Z' };
let api: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  api = { getConversationFlowsAudit: vi.fn(), getConversationFlowRun: vi.fn().mockResolvedValue(detail(RUN_FAILED)) };
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
});
afterEach(() => vi.clearAllMocks());

function open(answer: object) {
  api.getConversationFlowsAudit.mockResolvedValue({ queue_history: [], ...answer });
  render(
    <I18nextProvider i18n={i18n}>
      <InboxDiagnosticsDrawer conversationId={501} kind="flows-audit" onClose={vi.fn()} />
    </I18nextProvider>,
  );
  return userEvent.setup();
}

const section = () => screen.findByRole('region', { name: 'Flows' });

describe('Flows in the conversation audit', () => {
  it('lists the runs of the conversation beside the events, and opens one step by step', async () => {
    const user = open({ events: [event], runs: [RUN_OK, RUN_FAILED] });
    const flows = await section();
    expect(screen.getByText('A flow took the message')).toBeInTheDocument();
    const run = within(flows).getByRole('button', { name: /Order Status/ });
    expect(run).toHaveAttribute('aria-expanded', 'false');
    await user.click(run);
    expect(await within(flows).findAllByTestId('run-step')).toHaveLength(4);
    expect(api.getConversationFlowRun).toHaveBeenCalledWith(501, RUN_FAILED.id, 1);
  });

  it('shows the runs when there are no events', async () => {
    open({ events: [], runs: [RUN_OK] });
    expect(within(await section()).getByRole('button', { name: /Welcome Flow/ })).toBeInTheDocument();
    expect(screen.queryByText('No routing or workflow events recorded yet.')).not.toBeInTheDocument();
  });

  it('does not also say there are no events when the runs could not be read', async () => {
    open({ events: [], runs: null });
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to get flow run statuses');
    expect(screen.queryByText(i18n.t('inbox.noAuditEvents'))).not.toBeInTheDocument();
  });

  it('gives a known event a plain title, and an unknown one only its summary', async () => {
    open({ events: [event, { ...event, id: 2, event_type: 'brand_new_thing', summary: 'Something happened' }], runs: [] });
    expect(await screen.findByText('Something happened')).toBeInTheDocument();
    expect(screen.getByText('Automation')).toBeInTheDocument();
    expect(screen.queryByText(/automation_dispatch|brand_new_thing/)).not.toBeInTheDocument();
  });

  it('keeps the events when the runs could not be read', async () => {
    open({ events: [event], runs: null });
    expect(within(await section()).getByRole('alert')).toHaveTextContent('Failed to get flow run statuses');
    expect(screen.getByText('A flow took the message')).toBeInTheDocument();
  });

  it('has no Flows section for a server that does not send runs, or a conversation without any', async () => {
    open({ events: [event] });
    await screen.findByText('A flow took the message');
    expect(screen.queryByRole('region', { name: 'Flows' })).not.toBeInTheDocument();
  });
});
