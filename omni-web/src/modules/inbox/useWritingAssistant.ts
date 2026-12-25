import { useCallback, useEffect, useRef, useState } from 'react';
import { getAiApi, type WritingResponse } from '@/app/aiApi';
import { useAuthStore } from '@/stores/auth.store';

const STATUS_TTL_MS = 60_000;
const statusCache = new Map<number, { enabled: Promise<boolean>; at: number }>();

/** Tests and sign-out start without a remembered switch. */
export function resetWritingStatusCache(): void {
  statusCache.clear();
}

/** The workspace switch, asked once for every button on screen. A failed check means Off. */
export function useWritingEnabled(): boolean {
  const workspace = useAuthStore((s) => s.activeWorkspace?.id ?? 0);
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let current = true;
    let cached = statusCache.get(workspace);
    if (!cached || Date.now() - cached.at >= STATUS_TTL_MS) {
      const asked = Promise.resolve()
        .then(() => getAiApi().writingStatus())
        .then((res) => res.enabled === true)
        .catch(() => false);
      cached = { enabled: asked, at: Date.now() };
      statusCache.set(workspace, cached);
    }
    void cached.enabled.then((value) => current && setEnabled(value));
    return () => {
      current = false;
    };
  }, [workspace]);
  return enabled;
}

/** One request at a time, cancellable; an answer after cancel or unmount is dropped. */
export function useWritingRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const run = useCallback(async (path: 'draft' | 'translate' | 'summary', body: Record<string, unknown>) => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setError(null);
    let res: WritingResponse;
    try {
      res = await getAiApi().writingHelp(path, body, controller.signal);
    } catch {
      res = { status: 'unavailable', reason: 'error' };
    }
    if (controller.signal.aborted) return null;
    setBusy(false);
    if (res.status === 'ok') return res.text;
    setError(res.reason);
    return null;
  }, []);

  const cancel = useCallback(() => {
    running.current?.abort();
    setBusy(false);
  }, []);

  return { busy, error, setError, run, cancel };
}

/** Arabic is read in English, anything else in Arabic: a message never goes into its own language. */
export function translationTarget(content: string): 'ar' | 'en' {
  return /[\u0600-\u06FF]/.test(content) ? 'en' : 'ar';
}
