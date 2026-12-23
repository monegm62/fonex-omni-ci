import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { AiApiError, OmniAiClient, type AiHeldCall } from '@/app/aiApi';
import { i18n, setAppLocale } from '@/app/i18n';
import { InboxApprovalPanel } from '@/modules/inbox/InboxApprovalPanel';
import { useInboxStore } from '@/stores/inbox.store';
import { useUiStore } from '@/stores/ui.store';

const held: AiHeldCall = {
  id: 5,
  tool_name: 'create_ticket',
  agent_name: 'Sales',
  can_decide: true,
  arguments: [
    { name: 'subject', value: 'Refund 1001' },
    { name: 'items.1.id', value: '4' },
  ],
};
let read: MockInstance<OmniAiClient['getConversationApproval']>;
let decide: MockInstance<OmniAiClient['decideConversationApproval']>;

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  useUiStore.setState({ toasts: [] });
  useInboxStore.setState({ messages: [] });
  read = vi.spyOn(OmniAiClient.prototype, 'getConversationApproval').mockResolvedValue(held);
  decide = vi.spyOn(OmniAiClient.prototype, 'decideConversationApproval').mockResolvedValue({ status: 'reply', delivered: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const open = (readOnly = false) =>
  render(
    <I18nextProvider i18n={i18n}>
      <InboxApprovalPanel conversationId={501} readOnly={readOnly} />
    </I18nextProvider>,
  );
const panel = () => screen.findByRole('region', { name: 'Approval' });
const gone = () => expect(screen.queryByRole('region', { name: 'Approval' })).not.toBeInTheDocument();
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('a call that waits for approval in the inbox', () => {
  it('shows a supervisor what the agent wants to run, as a list', async () => {
    open();
    const found = await panel();
    expect(found).toHaveTextContent('Sales is waiting for approval');
    expect(found).toHaveTextContent('Create ticket');
    expect(found).not.toHaveTextContent('create_ticket');
    expect(within(found).getAllByRole('term').map((t) => t.textContent)).toEqual(['Subject', 'Items › 1 › Id']);
    expect(found).not.toHaveTextContent('{');
    expect(read).toHaveBeenCalledWith(501);
  });

  it('decides once on a double click and goes away', async () => {
    let done!: (value: { status: string }) => void;
    decide.mockReturnValue(new Promise((resolve) => (done = resolve)));
    open();
    const approve = within(await panel()).getByRole('button', { name: 'Approve' });
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith(5, 'approve');
    expect(within(await panel()).getByRole('button', { name: 'Reject' })).toBeDisabled();
    read.mockResolvedValue(null);
    await act(async () => done({ status: 'reply' }));
    gone();
  });

  it('shows anyone else only that it waits', async () => {
    read.mockResolvedValue({ ...held, can_decide: false, arguments: null });
    open();
    const found = await panel();
    expect(found).toHaveTextContent('Sales is waiting for approval');
    expect(within(found).queryByRole('button')).not.toBeInTheDocument();
    expect(within(found).queryByRole('term')).not.toBeInTheDocument();
  });

  it.each([
    ['This call was already approved or rejected', 'This call was already approved or rejected'],
    ['This call waited more than 24 hours and expired; send a new message', 'This call expired'],
    ['This call was not decided in time and expired', 'This call expired'],
    ['The conversation was closed or handed over to a person', 'The conversation was closed or handed over to a person'],
    ['The AI Agent is not active on this channel', 'The AI Agent is not active'],
    ['This call is still running', 'Still running'],
    ['something else', 'The decision could not be saved'],
  ])('says why a decision was refused: %s', async (detail, shown) => {
    decide.mockRejectedValue(new AiApiError(409, detail, null));
    open();
    fireEvent.click(within(await panel()).getByRole('button', { name: 'Reject' }));
    read.mockResolvedValue(null);
    await later(0);
    expect(useUiStore.getState().toasts.map((t) => t.title)).toEqual([shown]);
  });

  it('says when the reply did not reach the customer', async () => {
    decide.mockResolvedValue({ status: 'reply', delivered: false });
    open();
    fireEvent.click(within(await panel()).getByRole('button', { name: 'Approve' }));
    await later(0);
    expect(useUiStore.getState().toasts.map((t) => t.title)).toEqual(['The reply could not be delivered']);
  });

  it('decides once when two clicks land before the buttons can disable', async () => {
    decide.mockReturnValue(new Promise(() => {}));
    open();
    const found = within(await panel());
    const [approve, reject] = [found.getByRole('button', { name: 'Approve' }), found.getByRole('button', { name: 'Reject' })];
    act(() => {
      approve.click();
      reject.click();
    });
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('does not call a second held call an undelivered reply', async () => {
    decide.mockResolvedValue({ status: 'awaiting_approval', delivered: false });
    open();
    fireEvent.click(within(await panel()).getByRole('button', { name: 'Approve' }));
    await later(0);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('offers no decision where the conversation is read-only', async () => {
    open(true);
    const found = await panel();
    expect(within(found).queryByRole('button')).not.toBeInTheDocument();
    expect(within(found).getAllByRole('term')).toHaveLength(2);
  });

  it('ignores an older read that answers after a newer one', async () => {
    let late!: (value: AiHeldCall | null) => void;
    read.mockReturnValueOnce(new Promise((resolve) => (late = resolve))).mockResolvedValue(null);
    open();
    await act(async () => useInboxStore.setState({ messages: [{ id: 9 }] as never }));
    await act(async () => late(held));
    gone();
  });

  it('does not re-read while the page is hidden', async () => {
    let visibility = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    try {
      open();
      await panel();
      await later(30_000);
      expect(read).toHaveBeenCalledTimes(1);
      visibility = 'visible';
      await later(10_000);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      delete (document as { visibilityState?: string }).visibilityState;
    }
  });

  it('announces the wait in a status region that was there before it', async () => {
    let answer!: (value: AiHeldCall) => void;
    read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    open();
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    await act(async () => answer(held));
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('Sales is waiting for approval');
  });

  it('appears and leaves without a reload: on a new message and as time passes', async () => {
    read.mockResolvedValue(null);
    open();
    await later(0);
    gone();
    read.mockResolvedValue(held);
    await act(async () => useInboxStore.setState({ messages: [{ id: 9 }] as never }));
    expect(await panel()).toBeInTheDocument();
    // Somebody else decided.
    read.mockResolvedValue(null);
    await later(10_000);
    gone();
  });

  it('keeps what it shows when a re-read fails', async () => {
    open();
    await panel();
    read.mockRejectedValue(new AiApiError(503, 'down', null));
    await later(10_000);
    expect(await panel()).toBeInTheDocument();
  });

  it('speaks Arabic', async () => {
    setAppLocale('ar');
    await i18n.changeLanguage('ar');
    open();
    expect(await screen.findByRole('button', { name: 'موافقة' })).toBeInTheDocument();
  });
});
