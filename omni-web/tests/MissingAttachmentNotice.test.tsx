import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setAppLocale } from '@/app/i18n';
import type { InboxMessageItem } from '@/app/api';
import { MissingAttachmentNotice } from '@/modules/inbox/MissingAttachmentNotice';

function makeMsg(type: string, expired: boolean): InboxMessageItem {
  return {
    id: 101,
    conversation_id: 55,
    content: '',
    message_type: 'incoming',
    private: false,
    created_at: new Date().toISOString(),
    attachments: [],
    content_attributes: {
      omni_missing_attachment: {
        type,
        reason: expired ? 'expired' : 'download_failed',
        expired,
      },
    },
  } as unknown as InboxMessageItem;
}

describe('MissingAttachmentNotice (H10)', () => {
  it('renders full approved sentences for failed and expired attachments and Try again button', () => {
    setAppLocale('en');
    render(<MissingAttachmentNotice message={makeMsg('audio', false)} />);
    expect(screen.getByTestId('missing-attachment-101').textContent).toContain('Failed to load voice note');
    expect(screen.getByTestId('retry-attachment-101').textContent).toContain('Try again');

    render(<MissingAttachmentNotice message={{ ...makeMsg('image', true), id: 102 }} />);
    expect(screen.getByTestId('missing-attachment-102').textContent).toContain('Photo no longer available');
    expect(screen.queryByTestId('retry-attachment-102')).toBeNull();
  });
});
