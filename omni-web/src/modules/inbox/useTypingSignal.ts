import { useCallback, useEffect, useRef } from 'react';
import { useAuthStore } from '@/stores/auth.store';
import type { ComposerMode } from '@/modules/inbox/InboxComposer';

/** "Still typing" is repeated at most this often; readers forget it a little later
 * (TYPING_EXPIRES_MS in the inbox store). */
export const TYPING_REPEAT_MS = 4_000;
const IDLE_MS = 5_000;

/**
 * Tells the colleagues who can open this conversation that this person is writing. A lost
 * signal does no harm (it expires on its own), so failures are not shown.
 */
export function useTypingSignal(conversationId: number, mode: ComposerMode) {
  const lastSent = useRef(0);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);

  const send = useCallback(
    (typing: boolean) => {
      useAuthStore
        .getState()
        .api.signalTyping(conversationId, { typing, mode })
        .catch(() => undefined);
    },
    [conversationId, mode]
  );

  const stop = useCallback(() => {
    if (idle.current) clearTimeout(idle.current);
    idle.current = null;
    if (lastSent.current === 0) return;
    lastSent.current = 0;
    send(false);
  }, [send]);

  const typed = useCallback(
    (text: string) => {
      if (!text.trim()) {
        stop();
        return;
      }
      const now = Date.now();
      if (now - lastSent.current >= TYPING_REPEAT_MS) {
        lastSent.current = now;
        send(true);
      }
      if (idle.current) clearTimeout(idle.current);
      idle.current = setTimeout(stop, IDLE_MS);
    },
    [send, stop]
  );

  // Leaving the conversation or changing the tab ends it.
  useEffect(() => stop, [stop]);

  return { typed, stop };
}
