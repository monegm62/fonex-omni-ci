/**
 * Phase 7 voice add-on (wayfinder #27): a WhatsApp voice note's automatic
 * transcription under the audio — pending, done (collapsed, "Show more"),
 * failed with its reason — and the live update from `message.updated`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { i18n } from '@/app/i18n';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { useInboxStore } from '@/stores/inbox.store';

const voice = {
  id: 9,
  message_id: 1,
  file_type: 'audio',
  filename: 'voice.ogg',
  content_type: 'audio/ogg',
  byte_size: 4096,
  data_url: 'https://files.example.test/voice.ogg',
  created_at: '2026-12-18T09:05:00Z',
};

function message(overrides: Partial<InboxMessageItem>): InboxMessageItem {
  return {
    id: 1,
    conversation_id: 77,
    content: '',
    message_type: 'incoming',
    mode: 'message',
    private: false,
    status: 'sent',
    external_error: null,
    sender_type: 'Contact',
    sender_id: 5,
    sender_name: 'Tariq Visitor',
    sender_initials: 'TV',
    content_attributes: {},
    template_params: null,
    attachments: [voice],
    created_at: '2026-12-18T09:05:00Z',
    ...overrides,
  };
}

function show(messages: InboxMessageItem[]) {
  useInboxStore.setState({
    selectedId: 77,
    detailLoading: false,
    activeConversation: {
      id: 77,
      // The cable names a conversation by its display id, not the database id.
      display_id: 3,
      channel: { id: 3, inbox_id: 3, name: 'WhatsApp', kind: 'whatsapp' },
      social_comments: [],
    } as unknown as InboxConversationDetail,
    messages,
    events: [],
  });
  return renderWithProviders(<InboxMessageTimeline />);
}

const LONG = 'عايز أرجّع الأوردر اللي وصلني امبارح لأن المقاس مش مظبوط. '.repeat(8).trim();

describe('Voice-note transcription in the conversation', () => {
  afterEach(async () => {
    if (i18n.language !== 'en') {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('shows nothing extra for a voice note that was never sent for transcription', () => {
    show([message({})]);
    expect(screen.queryByTestId('voice-transcript')).not.toBeInTheDocument();
  });

  it('says the note is being transcribed while pending', () => {
    show([message({ content_attributes: { omni_transcript: { status: 'pending' } } })]);
    const block = screen.getByTestId('voice-transcript');
    expect(block).toHaveTextContent('Transcribing voice note…');
    expect(block).toHaveAttribute('aria-live', 'polite');
  });

  it('shows a done transcript once, marked as automatic, collapsed with Show more', async () => {
    show([
      message({
        content: LONG,
        content_attributes: { omni_transcript: { status: 'done', text: LONG, engine: 'local' } },
      }),
    ]);
    const bubble = screen.getByTestId('message-bubble-message');
    const block = within(bubble).getByTestId('voice-transcript');
    expect(block).toHaveTextContent('Automatic transcription');
    // The text is the transcript, not a typed message: it is shown only once.
    expect(within(bubble).getAllByText(LONG)).toHaveLength(1);
    const text = within(block).getByTestId('voice-transcript-text');
    expect(text).toHaveAttribute('dir', 'auto');
    expect(text.className).toContain('line-clamp-3');

    const toggle = within(block).getByRole('button', { name: 'Show more' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', text.id);
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('Show less');
    expect(text.className).not.toContain('line-clamp-3');
  });

  it('keeps a caption the customer typed above the transcript', () => {
    show([
      message({
        content: 'my order',
        content_attributes: { omni_transcript: { status: 'done', text: 'spoken words' } },
      }),
    ]);
    expect(screen.getByText('my order')).toBeInTheDocument();
    expect(screen.getByTestId('voice-transcript-text')).toHaveTextContent('spoken words');
  });

  it('shows why a transcription failed', () => {
    show([
      message({
        content_attributes: { omni_transcript: { status: 'failed', reason: 'too_long' } },
      }),
    ]);
    expect(screen.getByTestId('voice-transcript')).toHaveTextContent(
      'Could not transcribe: the voice note is too long.'
    );
  });

  it('falls back to a general reason for an unknown one', () => {
    show([
      message({
        content_attributes: { omni_transcript: { status: 'failed', reason: 'something_new' } },
      }),
    ]);
    expect(screen.getByTestId('voice-transcript')).toHaveTextContent(
      'Could not transcribe: an error occurred.'
    );
  });

  it('is translated to Arabic', async () => {
    await act(async () => {
      await i18n.changeLanguage('ar');
    });
    show([
      message({ content_attributes: { omni_transcript: { status: 'done', text: 'كلام' } } }),
    ]);
    expect(screen.getByTestId('voice-transcript')).toHaveTextContent('تفريغ تلقائي');
  });

  it('updates the open conversation live from message.updated', () => {
    show([message({})]);
    act(() => {
      useInboxStore.getState().handleCableEvent('message.updated', {
        id: 1,
        conversation_id: 3,
        content: 'hello there',
        content_attributes: { omni_transcript: { status: 'done', text: 'hello there' } },
      });
    });
    expect(screen.getByTestId('voice-transcript-text')).toHaveTextContent('hello there');
  });

  it('ignores updates for other conversations and messages', () => {
    show([message({})]);
    act(() => {
      useInboxStore.getState().handleCableEvent('message.updated', {
        id: 1,
        conversation_id: 78,
        content: 'x',
        content_attributes: { omni_transcript: { status: 'done', text: 'x' } },
      });
      useInboxStore.getState().handleCableEvent('message.updated', {
        id: 2,
        conversation_id: 3,
        content: 'y',
        content_attributes: { omni_transcript: { status: 'done', text: 'y' } },
      });
    });
    expect(screen.queryByTestId('voice-transcript')).not.toBeInTheDocument();
  });
});
