import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';
import { resetAssistStatusCache, useAgentAssist } from '@/modules/inbox/useAgentAssist';

const assistStatusMock = vi.fn();
const webSearchStatusMock = vi.fn();
const assistAutoMock = vi.fn();
const suggestReplyMock = vi.fn();
const prepareWebSearchMock = vi.fn();
const runWebSearchMock = vi.fn();

vi.mock('@/app/aiApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/aiApi')>();
  return {
    ...actual,
    getAiApi: () => ({
      assistStatus: assistStatusMock,
      webSearchStatus: webSearchStatusMock,
      assistAuto: assistAutoMock,
      suggestReply: suggestReplyMock,
      prepareWebSearch: prepareWebSearchMock,
      runWebSearch: runWebSearchMock,
      assistEvent: vi.fn().mockResolvedValue({}),
    }),
  };
});

const CONV = {
  id: 700,
  is_assignee: true,
  can_write: true,
  can_reply: true,
  investigate_mode: false,
} as unknown as InboxConversationDetail;

function customerMsg(id: number, content: string): InboxMessageItem {
  return {
    id,
    conversation_id: 700,
    content,
    message_type: 'incoming',
    private: false,
    sender_type: 'Contact',
    created_at: new Date().toISOString(),
    attachments: [],
    content_attributes: {},
  } as unknown as InboxMessageItem;
}

describe('useAgentAssist web search reset on new message (H8b)', () => {
  beforeEach(() => {
    resetAssistStatusCache();
    assistStatusMock.mockResolvedValue({ enabled: true });
    webSearchStatusMock.mockResolvedValue({ enabled: true, supported: true, auto_enabled: false });
    assistAutoMock.mockResolvedValue({ on: false });
    suggestReplyMock.mockResolvedValue({ status: 'skipped', reason: 'no_kb_source' });
    prepareWebSearchMock.mockResolvedValue({ status: 'ready', query: 'battery capacity' });
    runWebSearchMock.mockResolvedValue({
      status: 'ready',
      result: {
        answer: '5000 mAh',
        sources: [{ title: 'Specs', url: 'https://specs.example.test', domain: 'specs.example.test' }],
        contains_price: false,
      },
    });
  });

  it('clears a web search result when a new customer message arrives', async () => {
    const initialMessages = [customerMsg(1, 'What is the battery capacity?')];
    const { result, rerender } = renderHook(
      ({ msgs }) =>
        useAgentAssist({
          conv: CONV,
          messages: msgs,
          workspaceKey: 1,
          draft: '',
          onScreen: true,
        }),
      { initialProps: { msgs: initialMessages } }
    );

    await waitFor(() => expect(result.current.webSearch.available).toBe(true));

    act(() => result.current.webSearch.openEditor());
    await waitFor(() => expect(result.current.webSearch.query).toBe('battery capacity'));

    act(() => result.current.webSearch.submit());
    await waitFor(() => expect(result.current.webSearch.result?.answer).toBe('5000 mAh'));

    // New customer message arrives -> web search result must be cleared immediately
    rerender({ msgs: [...initialMessages, customerMsg(2, 'Actually what about the screen size?')] });
    await waitFor(() => expect(result.current.webSearch.result).toBeNull());
    expect(result.current.webSearch.open).toBe(false);
  });
});
