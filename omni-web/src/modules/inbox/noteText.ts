import type { TFunction } from 'i18next';
import type { InboxMessageItem } from '@/app/api';
import { serverText } from '@/app/serverCodes';

/** A note the server wrote by itself comes with a code, and reads in the reader's language. */
export function noteText(message: InboxMessageItem, t: TFunction): string {
  const code = message.content_attributes?.omni_notice;
  if (typeof code !== 'string') return message.content;
  // "Comment: …": the server's label, then the customer's own words.
  if (code === 'comment') return t('metaSafety.notes.comment', { text: message.content.replace(/^[^:]*: /, '') });
  const words = serverText(code, t);
  // A code from a newer server: its English text is better than the code.
  return words === code ? message.content : words;
}
