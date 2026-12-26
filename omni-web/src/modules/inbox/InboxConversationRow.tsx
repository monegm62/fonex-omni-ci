import { memo } from 'react';
import { Bot, Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { ChannelKind, InboxConversationSummary } from '@/app/api';
import { ChannelKindIcon } from '@/modules/channels/ChannelKindIcon';
import { SlaBadge } from '@/modules/sla/SlaBadge';
import { missingAttachmentFailedKey } from './MissingAttachmentNotice';
import { SentimentChip } from './SentimentChip';
import { WaitingLamp } from './WaitingLamp';

function channelBadgeClass(kind: string): string {
  switch (kind) {
    case 'whatsapp_cloud':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'email':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'messenger':
    case 'facebook_comments':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'instagram_dm':
    case 'instagram_comments':
      return 'bg-pink-50 text-pink-700 border-pink-200';
    default:
      return 'bg-[var(--omni-tint)] text-[var(--omni-primary)] border-[var(--omni-tint-strong)]';
  }
}

function statusPillClass(conv: InboxConversationSummary): string {
  if (conv.is_bot_handled) return 'bg-indigo-50 text-indigo-700';
  if (conv.status === 'snoozed') return 'bg-amber-50 text-amber-700';
  if (conv.status === 'resolved') return 'bg-emerald-50 text-emerald-700';
  return 'bg-gray-100 text-[var(--omni-text-secondary)]';
}

export interface InboxConversationRowProps {
  conv: InboxConversationSummary;
  /** Written by the list, so an unchanged row is not drawn again. */
  age: string;
  selected: boolean;
  onSelect: (id: number) => void;
}

/** One conversation of the list. A live event draws only the rows it changes. */
export const InboxConversationRow = memo(function InboxConversationRow({ conv, age, selected, onSelect }: InboxConversationRowProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid={`conversation-item-${conv.id}`}
      className={clsx(
        'relative w-full text-start ps-[18px] pe-3.5 py-3 transition-colors cursor-pointer block',
        selected
          ? 'bg-[var(--omni-tint-strong)]'
          : 'bg-white hover:bg-[#F8FAFC]'
      )}
      aria-current={selected || undefined}
      onClick={() => onSelect(conv.id)}
    >
      {conv.waiting_since && (
        <WaitingLamp since={conv.waiting_since} fullAt={conv.sla?.answer_due_at ?? conv.sla?.due_at} />
      )}
      <div className="flex items-start gap-2.5">
        <span className="h-9 w-9 rounded-full bg-[var(--omni-primary)]/12 text-[var(--omni-primary)] text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
          {conv.contact?.initials || 'U'}
        </span>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span dir="auto" className="text-[13px] font-semibold text-[var(--omni-text-primary)] truncate">
              {conv.contact?.name || t('inbox.unknownVisitor')}
            </span>
            <span className="text-[11px] text-[var(--omni-text-muted)] shrink-0">
              {age}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 mt-0.5">
            <p dir="auto" className="text-xs text-[var(--omni-text-secondary)] truncate">
              {conv.last_message?.content ||
                (conv.last_message?.missing_attachment_type
                  ? t(missingAttachmentFailedKey(conv.last_message.missing_attachment_type))
                  : t('inbox.noMessagesYet'))}
            </p>
            {conv.unread_count > 0 && (
              <span
                data-testid={`unread-count-${conv.id}`}
                className="min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--omni-primary)] text-white text-[10px] font-bold inline-flex items-center justify-center shrink-0"
              >
                {conv.unread_count}
              </span>
            )}
          </div>

          <div className="flex items-center flex-wrap gap-1.5 mt-2">
            <span
              className={clsx(
                'inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium',
                channelBadgeClass(conv.channel.kind)
              )}
            >
              <ChannelKindIcon kind={conv.channel.kind as ChannelKind} className="h-2.5 w-2.5" />
              <span dir="auto" className="truncate max-w-[96px]">{conv.channel.name}</span>
            </span>

            {(conv.is_bot_handled || conv.status !== 'open') && (
              <span
                className={clsx(
                  'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium',
                  statusPillClass(conv)
                )}
              >
                {conv.is_bot_handled ? (
                  <Bot className="h-2.5 w-2.5" />
                ) : conv.status === 'snoozed' ? (
                  <Clock className="h-2.5 w-2.5" />
                ) : null}
                <span>
                  {conv.is_bot_handled
                    ? t('inbox.statusBot')
                    : t(`inbox.statuses.${conv.status}`)}
                </span>
              </span>
            )}

            {conv.sla && <SlaBadge clock={conv.sla} />}

            <SentimentChip sentiment={conv.sentiment} compact />

            {conv.from_ad && (
              <span data-testid={`from-ad-${conv.id}`} className="px-1.5 py-0.5 rounded border text-[10px] font-medium">
                {t('adSource.ad')}
              </span>
            )}

            {conv.labels.slice(0, 2).map((lbl) => (
              <span
                key={lbl.slug}
                className="inline-flex items-center gap-1 text-[10px] text-[var(--omni-text-secondary)]"
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: lbl.color }}
                />
                <span dir="auto" className="truncate max-w-[68px]">{lbl.title}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
    </button>
  );
});
