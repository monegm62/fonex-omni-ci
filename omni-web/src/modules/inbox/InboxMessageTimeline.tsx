import { Fragment, useEffect, useMemo, useRef } from 'react';
import { Check, CheckCheck, EyeOff, MessageSquareText, StickyNote, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import clsx from 'clsx';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import type { InboxConversationEventItem, InboxMessageItem } from '@/app/api';
import { serverText } from '@/app/serverCodes';
import { formatDate, formatTime } from '@/lib/dates';
import { InfoTip } from '@/design-system/InfoTip';
import { conversationEventText } from '@/modules/inbox/conversationEvents';
import { InboxMessageAttachment } from '@/modules/inbox/InboxMessageAttachment';
import { CatalogueMessageCard, hasCatalogueCard } from '@/modules/catalogue/CatalogueMessageCard';
import { AdReferralCard } from '@/modules/adSource/AdReferralCard';
import { SocialPostCard } from '@/modules/socialPost/SocialPostCard';
import { MessageTranslation } from '@/modules/inbox/MessageTranslation';
import { getMissingAttachment, MissingAttachmentNotice } from '@/modules/inbox/MissingAttachmentNotice';
import { InboxVoiceTranscript } from '@/modules/inbox/InboxVoiceTranscript';
import { refusalText } from '@/modules/inbox/marketingRefusal';
import { splitMentions } from '@/modules/inbox/mentions';
import { noteText } from '@/modules/inbox/noteText';
import { contentIsTranscript, voiceTranscriptOf } from '@/modules/inbox/voiceTranscript';

/** The message text to show as typed text: a voice note's transcript is shown
 * under the audio instead (Phase 7 voice add-on). */
function visibleText(message: InboxMessageItem): string {
  return contentIsTranscript(message, voiceTranscriptOf(message)) ? '' : message.content.trim();
}

/** Only a private message can hold mentions; a customer's text is shown as it came. */
function MessageText({ message }: { message: InboxMessageItem }) {
  const { t } = useTranslation();
  if (!message.private) return message.content;
  return splitMentions(noteText(message, t)).map((part, i) =>
    part.mention ? (
      <bdi key={i} data-testid="message-mention" className="font-bold">
        {part.text}
      </bdi>
    ) : (
      part.text
    )
  );
}

function VoiceTranscriptFor({ message }: { message: InboxMessageItem }) {
  const transcript = voiceTranscriptOf(message);
  return transcript ? <InboxVoiceTranscript transcript={transcript} /> : null;
}

type TimelineEntry =
  | { kind: 'message'; id: string; timestamp: number; item: InboxMessageItem }
  | { kind: 'event'; id: string; timestamp: number; item: InboxConversationEventItem };

function DeliveryStatus({ message }: { message: InboxMessageItem }) {
  const { t } = useTranslation();
  const sentToCustomer =
    message.message_type !== 'incoming' && (message.mode === 'message' || message.mode === 'template');
  if (!sentToCustomer) return null;
  if (message.status === 'failed') {
    return (
      // A light chip: red on the dark outgoing bubble is unreadable.
      <span
        data-testid="message-failed"
        className="inline-flex items-center gap-1 rounded-full bg-[var(--omni-badge-danger-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--omni-danger-dark)]"
      >
        <TriangleAlert className="h-3 w-3" aria-hidden="true" />
        {t('inbox.failedToSend')}
        {message.external_error && <InfoTip text={refusalText(serverText(message.external_error, t), t)} placement="above-end" />}
      </span>
    );
  }
  if (message.message_type !== 'outgoing' || message.mode !== 'message') return null;
  const double = message.status === 'delivered' || message.status === 'read';
  const Tick = double ? CheckCheck : Check;
  return (
    <Tick
      data-testid="message-tick"
      data-tick={double ? 'double' : 'single'}
      role="img"
      aria-label={t(`campaigns.recipient.${double ? message.status : 'sent'}`)}
      className="h-3 w-3"
    />
  );
}

function bubbleClasses(msg: InboxMessageItem): string {
  if (msg.mode === 'whisper') {
    return 'bg-[#FEF3C7] border border-[#F59E0B]/40 text-[#78350F]';
  }
  if (msg.mode === 'note') {
    return 'bg-[#EDE9FE] border border-[#8B5CF6]/40 text-[#4C1D95]';
  }
  if (msg.mode === 'template') {
    return 'bg-emerald-50 border border-emerald-200 text-emerald-950';
  }
  if (msg.message_type === 'incoming') {
    return 'bg-white border border-[var(--omni-border)] text-[var(--omni-text-primary)]';
  }
  return 'bg-[var(--omni-primary)] text-white';
}

/** Closer to the end than this, the view follows a new message. */
const NEAR_END_PX = 80;

export function InboxMessageTimeline() {
  const { t } = useTranslation();
  const scrollContainer = useRef<HTMLDivElement | null>(null);
  const atEnd = useRef(true);
  const shown = useRef<{ id: number | null; last?: number }>({ id: null });
  const me = useAuthStore((s) => s.user?.chatwoot_user_id);

  const { selectedId, activeConversation, messages, events, detailLoading } = useInboxStore(
    useShallow((s) => ({
      selectedId: s.selectedId,
      activeConversation: s.activeConversation,
      messages: s.messages,
      events: s.events,
      detailLoading: s.detailLoading,
    }))
  );

  // A refetch of the open conversation (each new message causes one) keeps the timeline on screen.
  const loadingAnother = detailLoading && activeConversation?.id !== selectedId;

  const timeline = useMemo<TimelineEntry[]>(() => {
    const rows: TimelineEntry[] = [];
    for (const m of messages) {
      rows.push({
        kind: 'message',
        id: `m-${m.id}`,
        timestamp: new Date(m.created_at).getTime(),
        // Whatever the server calls it, a private message never looks sent to the customer.
        item: m.private && m.mode !== 'whisper' ? { ...m, mode: 'note' } : m,
      });
    }
    for (const ev of events) {
      rows.push({
        kind: 'event',
        id: `e-${ev.id}`,
        timestamp: new Date(ev.occurred_at).getTime(),
        item: ev,
      });
    }
    return rows.sort((a, b) => a.timestamp - b.timestamp);
  }, [messages, events]);

  const commentChannel = (activeConversation?.channel.kind ?? '').endsWith('_comments');

  const last = messages[messages.length - 1];
  const mine = last?.message_type === 'outgoing' && last.sender_id === me;

  // A reader of older messages keeps the place, except for another conversation or an own message.
  useEffect(() => {
    const before = shown.current;
    shown.current = { id: selectedId, last: last?.id };
    if (loadingAnother || before.id !== selectedId || (mine && before.last !== last?.id)) atEnd.current = true;
    if (scrollContainer.current && atEnd.current) {
      scrollContainer.current.scrollTop = scrollContainer.current.scrollHeight;
    }
  }, [selectedId, messages.length, loadingAnother, last?.id, mine]);

  return (
    <div
      ref={scrollContainer}
      data-testid="inbox-message-timeline"
      onScroll={(e) => {
        const box = e.currentTarget;
        atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX;
      }}
      className="flex-1 overflow-y-auto px-5 py-4 space-y-3"
    >
      {/* Optional Social Comments context card */}
      {activeConversation && activeConversation.social_comments.length > 0 && (
        <div
          data-testid="social-comments-context"
          className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-2"
        >
          <div className="text-xs font-semibold text-indigo-900">
            {t('inbox.socialCommentsContext')}
          </div>
          {activeConversation.social_post && (
            <SocialPostCard
              key={`${activeConversation.id}-${activeConversation.social_post.post_id}`}
              conversationId={activeConversation.id}
              post={activeConversation.social_post}
            />
          )}
          {activeConversation.social_comments.slice(0, 2).map((sc) => (
            <div
              key={sc.id}
              className="rounded-lg bg-white border border-indigo-100 p-2.5 text-xs"
            >
              <div className="flex items-center justify-between text-[11px] text-[var(--omni-text-muted)] mb-1">
                <bdi className="font-semibold text-[var(--omni-text-primary)]">{sc.author_name}</bdi>
                <span className="uppercase">{sc.platform}</span>
              </div>
              {/* A photo / video comment has no text: never an empty line. */}
              <p dir="auto" className="text-[var(--omni-text-primary)]">
                {(sc.body ?? '').trim() ? sc.body : t('inbox.attachments.mediaComment')}
              </p>
            </div>
          ))}
        </div>
      )}

      {loadingAnother ? (
        <div className="py-10 text-center text-xs text-[var(--omni-text-muted)]">
          {t('common.loading')}
        </div>
      ) : (
        // Another conversation is another log: only what is added to this one is read out.
        <div key={activeConversation?.id} role="log" className="space-y-3">
          {activeConversation?.messages_deleted_at && (
            <p data-testid="messages-deleted" className="text-center text-[11px] text-[var(--omni-text-muted)]">
              {t('messageRetention.deletedHere')}
            </p>
          )}
          {timeline.map((entry, i) => {
            const day = formatDate(entry.timestamp);
            const newDay = i === 0 || day !== formatDate(timeline[i - 1].timestamp);
            return (
              <Fragment key={entry.id}>
                {newDay && (
                  <div data-testid="timeline-day" className="flex justify-center my-2">
                    <span className="px-3 py-1 rounded-full bg-slate-200/70 text-[11px] font-semibold text-slate-700">{day}</span>
                  </div>
                )}
                {entry.kind === 'event' || (entry.kind === 'message' && entry.item.mode === 'activity') ? (
                  <div
                    data-testid={entry.kind === 'event' ? `timeline-event-${entry.item.event_type}` : undefined}
                    className="flex justify-center my-2"
                  >
                    <span className="px-3 py-1 rounded-full bg-slate-200/70 text-[11px] font-medium text-slate-700 inline-flex items-center gap-1.5">
                      <bdi>
                        {entry.kind === 'event'
                          ? conversationEventText(entry.item, t)
                          : entry.item.content}
                      </bdi>
                      <span className="text-[10px] opacity-75">
                        {formatTime(
                          entry.kind === 'event' ? entry.item.occurred_at : entry.item.created_at
                        )}
                      </span>
                    </span>
                  </div>
                ) : (
                  <div
                    data-testid={`message-bubble-${entry.item.mode}`}
                    className={clsx(
                      'flex',
                      entry.item.message_type === 'incoming' ? 'justify-start' : 'justify-end'
                    )}
                  >
                    <div
                      className={clsx(
                        'max-w-[74%] rounded-2xl px-3.5 py-2.5 shadow-2xs',
                        entry.item.message_type === 'incoming' ? 'rounded-ss-sm' : 'rounded-ee-sm',
                        bubbleClasses(entry.item)
                      )}
                    >
                      {(entry.item.mode === 'whisper' ||
                        entry.item.mode === 'note' ||
                        entry.item.mode === 'template') && (
                        <div className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide mb-1 opacity-85">
                          {entry.item.mode === 'whisper' ? (
                            <EyeOff className="h-3 w-3" />
                          ) : entry.item.mode === 'note' ? (
                            <StickyNote className="h-3 w-3" />
                          ) : (
                            <MessageSquareText className="h-3 w-3" />
                          )}
                          <span>{t(`inbox.composerTabs.${entry.item.mode}`)}</span>
                        </div>
                      )}

                      {/* A media-only message (photo / video comment) has no
                          text: show the media, never an empty paragraph. */}
                      {hasCatalogueCard(entry.item) ? (
                        <CatalogueMessageCard message={entry.item} />
                      ) : visibleText(entry.item) !== '' ? (
                        <p dir="auto" className="text-[13px] whitespace-pre-wrap break-words leading-relaxed">
                          <MessageText message={entry.item} />
                        </p>
                      ) : entry.item.attachments.length === 0 && !getMissingAttachment(entry.item) ? (
                        <p
                          data-testid="message-no-content"
                          className="text-[13px] italic leading-relaxed opacity-80"
                        >
                          {t('inbox.attachments.noText')}
                        </p>
                      ) : null}

                      <MissingAttachmentNotice message={entry.item} />

                      {activeConversation?.ad_referral?.message_id === entry.item.id && (
                        <div className="mt-2">
                          <AdReferralCard referral={activeConversation.ad_referral} />
                        </div>
                      )}

                      {entry.item.attachments.length > 0 && (
                        <div
                          className={clsx('space-y-1', visibleText(entry.item) !== '' && 'mt-2')}
                        >
                          {entry.item.attachments.map((att) => (
                            <InboxMessageAttachment
                              key={att.id}
                              attachment={att}
                              commentChannel={commentChannel}
                            />
                          ))}
                        </div>
                      )}

                      <VoiceTranscriptFor message={entry.item} />

                      {entry.item.message_type === 'incoming' && <MessageTranslation message={entry.item} />}

                      <div
                        className={clsx(
                          'mt-1.5 flex flex-wrap items-center justify-end gap-1.5 text-[10.5px]',
                          entry.item.message_type === 'outgoing' && entry.item.mode === 'message'
                            ? 'text-white/80'
                            : 'text-[var(--omni-text-muted)]'
                        )}
                      >
                        <bdi>{entry.item.sender_name}</bdi>
                        <span>·</span>
                        <span>{formatTime(entry.item.created_at)}</span>
                        <DeliveryStatus message={entry.item} />
                      </div>
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
