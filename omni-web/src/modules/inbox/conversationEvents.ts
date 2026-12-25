import type { InboxConversationEventItem } from '@/app/api';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * Text of one conversation timeline event.
 *
 * Event types we know how to word are built from i18n (so they read in
 * the user's language); every other type shows the summary the server
 * sent. A type we do not know and that came without a summary falls
 * back to a neutral sentence — a raw event key is never shown.
 */
export function conversationEventText(event: InboxConversationEventItem, t: Translate): string {
  if (event.event_type === 'released') {
    // The agent's conversations went back to the queue because the agent
    // went offline or was disconnected (metadata.reason).
    const name = event.actor_name?.trim() || t('inbox.events.someAgent');
    const reason = event.metadata?.reason;
    if (reason === 'offline') return t('inbox.events.releasedOffline', { name });
    if (reason === 'disconnected') return t('inbox.events.releasedDisconnected', { name });
    return t('inbox.events.released');
  }
  if (event.event_type === 'csat_rated' && typeof event.metadata?.rating === 'string') {
    return t('csat.rated', { rating: t(`csat.choices.${event.metadata.rating}`) });
  }
  if (event.event_type === 'csat_not_sent') return t('csat.notSent');
  return event.summary?.trim() || t('inbox.events.generic');
}
