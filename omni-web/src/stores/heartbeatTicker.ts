/**
 * Calls `onTick` every `intervalMs` and returns a stop function.
 * Uses a dedicated worker when the browser has one, so the heartbeat keeps
 * its pace while the tab is hidden; falls back to a page timer otherwise.
 */
export function startHeartbeatTicker(intervalMs: number, onTick: () => void): () => void {
  if (typeof Worker !== 'undefined') {
    try {
      const worker = new Worker(new URL('./heartbeat.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = () => onTick();
      worker.postMessage({ intervalMs });
      return () => {
        worker.onmessage = null;
        worker.terminate();
      };
    } catch {
      // Worker blocked (e.g. by a policy): use a page timer instead.
    }
  }
  const timer = setInterval(onTick, intervalMs);
  return () => clearInterval(timer);
}
