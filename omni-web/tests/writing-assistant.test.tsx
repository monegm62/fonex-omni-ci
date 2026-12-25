import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import type { InboxMessageItem } from '@/app/api';
import { ConversationSummary } from '@/modules/inbox/ConversationSummary';
import { MessageTranslation } from '@/modules/inbox/MessageTranslation';
import { resetWritingStatusCache, translationTarget } from '@/modules/inbox/useWritingAssistant';
import { WritingAssistantMenu } from '@/modules/inbox/WritingAssistantMenu';

const api = { writingStatus: vi.fn(), writingHelp: vi.fn() };
vi.mock('@/app/aiApi', () => ({ getAiApi: () => api }));

const ui = (node: React.ReactElement) => render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);

function Box({ initial = 'helo there' }: { initial?: string }) {
  const [draft, setDraft] = useState(initial);
  return (
    <>
      <textarea aria-label="box" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <WritingAssistantMenu conversationId={7} mode="whisper" draft={draft} onReplace={setDraft} disabled={false} />
    </>
  );
}

const box = () => screen.getByRole('textbox', { name: 'box' });
const openMenu = async () => {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Writing Assistant' }));
  return user;
};

/** A request the test answers itself; it records the abort signal. */
function pending() {
  let answer!: (value: unknown) => void;
  const seen: { signal?: AbortSignal } = {};
  api.writingHelp.mockImplementation((_path: string, _body: unknown, signal: AbortSignal) => {
    seen.signal = signal;
    return new Promise((resolve) => (answer = resolve));
  });
  return { seen, answer: (value: unknown) => act(async () => answer(value)) };
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.resetAllMocks();
  resetWritingStatusCache();
  api.writingStatus.mockResolvedValue({ enabled: true });
});

describe('Writing Assistant on the draft', () => {
  it('replaces the draft, and one click brings the old one back', async () => {
    api.writingHelp.mockResolvedValue({ status: 'ok', text: 'Hello there.' });
    ui(<Box />);

    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: 'Fix spelling and grammar' }));

    await waitFor(() => expect(box()).toHaveValue('Hello there.'));
    expect(api.writingHelp.mock.calls[0].slice(0, 2)).toEqual([
      'draft',
      { conversation_id: 7, mode: 'whisper', text: 'helo there', action: 'fix' },
    ]);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(box()).toHaveValue('helo there');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('is absent while the workspace switch is Off', async () => {
    api.writingStatus.mockResolvedValue({ enabled: false });
    ui(<Box />);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Writing Assistant' })).not.toBeInTheDocument();
  });

  it('cannot be opened for an empty draft', async () => {
    ui(<Box initial="  " />);
    expect(await screen.findByRole('button', { name: 'Writing Assistant' })).toBeDisabled();
  });

  it('works by keyboard and closes with Escape, focus back on the button', async () => {
    ui(<Box />);
    const user = await openMenu();
    const first = screen.getByRole('menuitem', { name: 'Fix spelling and grammar' });
    expect(first).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Professional' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'English' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Writing Assistant' })).toHaveFocus();
  });

  it('says why when the answer is refused, and keeps the draft', async () => {
    api.writingHelp.mockResolvedValue({ status: 'unavailable', reason: 'cost_cap' });
    ui(<Box />);
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: 'Shorten' }));
    expect(await screen.findByText('The AI cost limit was reached.')).toBeInTheDocument();
    expect(box()).toHaveValue('helo there');
  });

  it('can be cancelled while it waits', async () => {
    const call = pending();
    ui(<Box />);
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: 'Expand' }));
    expect(screen.getByRole('status')).toHaveTextContent('Loading');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(call.seen.signal?.aborted).toBe(true);
    await call.answer({ status: 'ok', text: 'late' });
    expect(box()).toHaveValue('helo there');
  });

  it('never writes over text typed while it waited', async () => {
    const call = pending();
    ui(<Box />);
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: 'Friendly' }));
    await user.type(box(), '!');
    await call.answer({ status: 'ok', text: 'late' });
    expect(box()).toHaveValue('helo there!');
    expect(screen.getByRole('status')).toHaveTextContent('Something went wrong');
  });

  it('drops the answer when the conversation changed', async () => {
    const call = pending();
    const onReplace = vi.fn();
    const view = ui(
      <WritingAssistantMenu conversationId={7} mode="message" draft="a" onReplace={onReplace} disabled={false} />
    );
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: 'العربية' }));
    view.unmount();
    expect(call.seen.signal?.aborted).toBe(true);
    await call.answer({ status: 'ok', text: 'late' });
    expect(onReplace).not.toHaveBeenCalled();
  });
});

const message = { id: 11, conversation_id: 7, content: 'أين طلبي؟' } as InboxMessageItem;

describe('Translate a customer message', () => {
  it('shows the translation under the message', async () => {
    api.writingHelp.mockResolvedValue({ status: 'ok', text: 'Where is my order?' });
    ui(<MessageTranslation message={message} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Translate' }));
    expect(await screen.findByText('Where is my order?')).toBeInTheDocument();
    expect(api.writingHelp.mock.calls[0][1]).toEqual({ conversation_id: 7, message_id: 11, language: 'en' });
  });

  it('never translates a message into its own language', () => {
    expect(translationTarget('مرحبا')).toBe('en');
    expect(translationTarget('hello')).toBe('ar');
  });
});

describe('Conversation summary', () => {
  it('shows it in a panel that Escape closes', async () => {
    api.writingHelp.mockResolvedValue({ status: 'ok', text: 'The customer asks about an order.' });
    ui(<ConversationSummary conversationId={7} />);
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Summarize' });
    await user.click(button);

    const panel = await screen.findByRole('region', { name: 'Conversation summary' });
    expect(panel).toHaveTextContent('The customer asks about an order.');
    expect(panel).toHaveFocus();
    expect(api.writingHelp.mock.calls[0].slice(0, 2)).toEqual(['summary', { conversation_id: 7, language: 'en' }]);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('speaks Arabic in an Arabic interface', async () => {
    await i18n.changeLanguage('ar');
    ui(<ConversationSummary conversationId={7} />);
    expect(await screen.findByRole('button', { name: 'تلخيص' })).toBeInTheDocument();
  });
});
