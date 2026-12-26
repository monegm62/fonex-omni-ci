import { beforeEach, describe, expect, it } from 'vitest';
import { i18n } from '@/app/i18n';
import type { InboxConversationEventItem, InboxMessageItem } from '@/app/api';
import { conversationEventText } from '@/modules/inbox/conversationEvents';
import { refusalText } from '@/modules/inbox/marketingRefusal';
import { noteText } from '@/modules/inbox/noteText';

const t = i18n.t.bind(i18n);
const event = (event_type: string, summary: string, metadata: object = {}) =>
  conversationEventText({ id: 1, event_type, summary, metadata } as unknown as InboxConversationEventItem, t);
const note = (content: string, code?: string) =>
  noteText({ content, content_attributes: { omni_kind: 'note', omni_notice: code } } as unknown as InboxMessageItem, t);

describe('what the server writes by itself, for an Arabic reader', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ar');
  });

  it('puts events in words of their own language', () => {
    expect(event('answered_elsewhere', 'Answered outside this inbox')).toBe('تم الرد من خارج صندوق الوارد هذا');
    expect(event('campaign_opt_out', 'Customer opted out of marketing messages')).toBe('أوقف العميل الرسائل التسويقية');
    expect(event('resolved', 'x', { reason: 'customer_stop' })).toBe('طلب العميل إيقاف الرسائل، وأُغلقت المحادثة');
  });

  it('leaves another resolve, and one without a reason, as they came', () => {
    expect(event('resolved', 'Closed for inactivity')).toBe('Closed for inactivity');
    expect(event('resolved', 'Mona resolved the conversation', { reason: 'other' })).toBe('Mona resolved the conversation');
  });

  it('translates notes by their code and keeps the customer’s own words', () => {
    expect(note('The other side also looks like an automatic system.', 'another_system')).toBe(
      'يبدو أن الطرف الآخر نظام آلي أيضًا. تم تحويل المحادثة.'
    );
    expect(note('The customer asked for a person', 'asked_for_person')).toBe('طلب العميل التحدث إلى وكيل');
    expect(note('Comment: size: M?', 'comment')).toBe('تعليق: size: M?');
  });

  it('shows a note a person wrote, or with a code from a newer server, as it is', () => {
    expect(note('Comment: call him back')).toBe('Comment: call him back');
    expect(note('Something new', 'something_new')).toBe('Something new');
  });

  it('says why a template did not go, and passes on what Meta said', () => {
    expect(refusalText('contact_blocked', t)).toBe('جهة الاتصال محظورة في واتساب');
    expect(refusalText('131026: Undeliverable', t)).toBe('131026: Undeliverable');
  });
});
