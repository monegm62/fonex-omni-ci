import { useId, useState } from 'react';
import { AudioLines, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { VoiceTranscript } from '@/modules/inbox/voiceTranscript';

const KNOWN_REASONS = new Set([
  'disabled',
  'privacy_blocked',
  'cloud_cap_reached',
  'engine_unavailable',
  'too_long',
  'too_large',
  'unknown_length',
  'no_speech',
  'engine_rejected',
  'engine_error',
  'service_unavailable',
  'timed_out',
]);
// Longer than about three lines of a bubble: offer "Show more".
const COLLAPSE_AFTER_CHARS = 160;

/** The automatic transcription under a voice note: pending, done (collapsed
 * to three lines with Show more / Show less) or failed with its reason. */
export function InboxVoiceTranscript({ transcript }: { transcript: VoiceTranscript }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const textId = useId();

  if (transcript.status === 'pending') {
    return (
      <p
        data-testid="voice-transcript"
        aria-live="polite"
        className="mt-1.5 flex items-center gap-1.5 text-xs opacity-85"
      >
        <LoaderCircle
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
        />
        {t('inbox.voiceTranscript.pending')}
      </p>
    );
  }

  if (transcript.status === 'failed' || !transcript.text) {
    const reason =
      transcript.reason && KNOWN_REASONS.has(transcript.reason) ? transcript.reason : 'engine_error';
    return (
      <p data-testid="voice-transcript" aria-live="polite" className="mt-1.5 text-xs italic opacity-85">
        {t('inbox.voiceTranscript.failed', {
          reason: t(`inbox.voiceTranscript.reasons.${reason}`),
        })}
      </p>
    );
  }

  const collapsible = transcript.text.length > COLLAPSE_AFTER_CHARS;
  return (
    <div data-testid="voice-transcript" aria-live="polite" className="mt-1.5">
      <p className="mb-0.5 flex items-center gap-1 text-[11px] font-semibold opacity-85">
        <AudioLines aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        {t('inbox.voiceTranscript.label')}
      </p>
      <p
        id={textId}
        dir="auto"
        data-testid="voice-transcript-text"
        className={clsx(
          'text-[13px] whitespace-pre-wrap break-words leading-relaxed',
          collapsible && !expanded && 'line-clamp-3'
        )}
      >
        {transcript.text}
      </p>
      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={textId}
          onClick={() => setExpanded((open) => !open)}
          className="mt-0.5 min-h-6 rounded text-xs font-semibold underline underline-offset-2 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        >
          {expanded ? t('inbox.voiceTranscript.showLess') : t('inbox.voiceTranscript.showMore')}
        </button>
      )}
    </div>
  );
}
