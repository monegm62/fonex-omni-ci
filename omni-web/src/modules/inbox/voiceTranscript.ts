import type { InboxMessageItem } from '@/app/api';

/** A voice note's automatic transcription (Phase 7 voice add-on), stored by
 * omni-core in `content_attributes.omni_transcript`. */
export interface VoiceTranscript {
  status: 'pending' | 'done' | 'failed';
  text: string | null;
  reason: string | null;
}

const STATUSES = new Set(['pending', 'done', 'failed']);

export function voiceTranscriptOf(message: InboxMessageItem): VoiceTranscript | null {
  const raw = message.content_attributes?.omni_transcript;
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.status !== 'string' || !STATUSES.has(value.status)) return null;
  return {
    status: value.status as VoiceTranscript['status'],
    text: typeof value.text === 'string' ? value.text : null,
    reason: typeof value.reason === 'string' ? value.reason : null,
  };
}

/** True when the message text is the transcript itself (the customer typed none). */
export function contentIsTranscript(message: InboxMessageItem, transcript: VoiceTranscript | null) {
  return (
    transcript?.status === 'done' &&
    transcript.text !== null &&
    message.content.trim() === transcript.text.trim()
  );
}
