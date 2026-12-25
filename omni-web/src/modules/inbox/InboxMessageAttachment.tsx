import { FileText, Paperclip } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { InboxAttachmentItem } from '@/app/api';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';

interface InboxMessageAttachmentProps {
  attachment: InboxAttachmentItem;
  /** The conversation is a social-comment thread (photo / video comments). */
  commentChannel: boolean;
}

/**
 * One attachment of a timeline message. Images are shown inline (with a
 * translated text alternative), a voice note or sound gets a player, and videos get a player plus a link, so a
 * photo / video comment that has no text is still visible; every other
 * file is a download chip. Only URLs that pass safeAttachmentHref are
 * loaded or linked.
 */
export function InboxMessageAttachment({ attachment, commentChannel }: InboxMessageAttachmentProps) {
  const { t } = useTranslation();
  const safeHref = safeAttachmentHref(attachment.data_url);
  const isImage = attachment.file_type === 'image';
  const isVideo = attachment.file_type === 'video';
  const mediaLabel = isImage
    ? t(commentChannel ? 'inbox.attachments.photoComment' : 'inbox.attachments.photo')
    : isVideo
      ? t(commentChannel ? 'inbox.attachments.videoComment' : 'inbox.attachments.video')
      : null;
  const name = attachment.filename || mediaLabel || t('inbox.attachments.file');

  if (safeHref && isImage) {
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="message-attachment-image"
        className="block"
      >
        <img
          src={safeHref}
          alt={mediaLabel ?? name}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="max-h-64 max-w-full rounded-lg object-contain bg-black/5"
        />
      </a>
    );
  }

  if (safeHref && isVideo) {
    return (
      <div data-testid="message-attachment-video" className="space-y-1">
        <video
          controls
          preload="none"
          src={safeHref}
          aria-label={mediaLabel ?? name}
          className="max-h-64 max-w-full rounded-lg bg-black"
        />
        <a
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs underline bg-black/5 hover:bg-black/10 transition-colors"
        >
          <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t('inbox.attachments.openVideo')}</span>
        </a>
      </div>
    );
  }

  if (safeHref && attachment.file_type === 'audio') {
    return (
      <audio
        controls
        preload="metadata"
        src={safeHref}
        aria-label={t('inbox.attachments.audio')}
        data-testid="message-attachment-audio"
        className="block h-10 w-64 max-w-full"
      />
    );
  }

  const icon =
    attachment.file_type === 'file' ? (
      <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    ) : (
      <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    );

  return safeHref ? (
    <a
      href={safeHref}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs bg-black/5 hover:bg-black/10 transition-colors"
    >
      {icon}
      <span className="truncate">{name}</span>
    </a>
  ) : (
    <span className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs bg-black/5 opacity-80">
      {icon}
      <span className="truncate">{name}</span>
    </span>
  );
}
