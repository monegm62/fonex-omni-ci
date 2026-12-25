/** Owner report 2026-12-23: each message reloaded the open chat at its first message, and a voice note had no player. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { renderWithProviders } from './renderWithProviders';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';

const conversation = (id: number) =>
  ({ id, display_id: id, channel: { id: 3, inbox_id: 3, name: 'WhatsApp', kind: 'whatsapp' }, social_comments: [] }) as unknown as InboxConversationDetail;

const message = (id: number, content: string, attachments: InboxMessageItem['attachments'] = []) =>
  ({
    id, conversation_id: 1, content, message_type: 'incoming', mode: 'message', private: false, status: 'sent',
    external_error: null, sender_type: 'Contact', sender_id: 5, sender_name: 'Demo', sender_initials: 'D',
    content_attributes: {}, template_params: null, attachments, created_at: '2026-12-18T09:05:00Z',
  }) as InboxMessageItem;

function open(messages: InboxMessageItem[]) {
  useInboxStore.setState({ selectedId: 1, detailLoading: false, activeConversation: conversation(1), messages, events: [] });
  return renderWithProviders(<InboxMessageTimeline />);
}

/** Each request waits until the test answers it. */
function pendingApi() {
  const answers = new Map<number, (messages: InboxMessageItem[]) => void>();
  const getInboxConversation = vi.fn(
    (id: number) =>
      new Promise((resolve) => {
        answers.set(id, (messages) => resolve({ conversation: conversation(id), messages, events: [] }));
      }),
  );
  vi.spyOn(useAuthStore, 'getState').mockReturnValue({ api: { getInboxConversation } } as never);
  return answers;
}

describe('The open conversation while it is fetched again', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useInboxStore.getState().reset();
  });

  it('keeps its messages on screen, and shows Loading only for another conversation', async () => {
    const answers = pendingApi();
    open([message(1, 'First words')]);

    act(() => void useInboxStore.getState().selectConversation(1));
    expect(useInboxStore.getState().detailLoading).toBe(true);
    expect(screen.getByText('First words')).toBeInTheDocument();
    await act(async () => answers.get(1)!([message(1, 'First words'), message(2, 'Second words')]));
    expect(screen.getByText('Second words')).toBeInTheDocument();

    act(() => void useInboxStore.getState().selectConversation(2));
    expect(screen.queryByText('First words')).not.toBeInTheDocument();
  });

  it('drops the late answer of a conversation that is no longer open', async () => {
    const answers = pendingApi();
    open([message(1, 'First words')]);
    act(() => void useInboxStore.getState().selectConversation(1));
    act(() => void useInboxStore.getState().selectConversation(2));
    await act(async () => answers.get(2)!([message(9, 'Other customer')]));
    await act(async () => answers.get(1)!([message(1, 'First words')]));

    expect(screen.getByText('Other customer')).toBeInTheDocument();
    expect(useInboxStore.getState().activeConversation?.id).toBe(2);
    expect(useInboxStore.getState().detailLoading).toBe(false);
  });

  it('plays a voice note', () => {
    open([message(1, '', [{ id: 4, file_type: 'audio', data_url: 'https://files.example.test/note.ogg', filename: 'note.ogg' }] as never)]);
    const player = screen.getByLabelText('Audio');
    expect(player.tagName).toBe('AUDIO');
    expect(player).toHaveAttribute('controls');
    expect(player).toHaveAttribute('src', 'https://files.example.test/note.ogg');
  });
});
