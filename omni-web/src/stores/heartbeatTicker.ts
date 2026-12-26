/**
 * Calls `onTick` every `intervalMs` and returns a stop function.
 * Uses a dedicated worker when the browser has one, so the heartbeat keeps
 * its pace while the tab is hidden; falls back to a page timer otherwise,
 * including when the worker is created but then fails to load or run.
 */
export function startHeartbeatTicker(intervalMs: number, onTick: () => void): () => void {
  let pageTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  const startPageTimer = () => {
    if (!stopped && pageTimer === null) pageTimer = setInterval(onTick, intervalMs);
  };

  let worker: Worker | null = null;
  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./heartbeat.worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      // Worker blocked (e.g. by a policy): use a page timer instead.
      worker = null;
    }
  }

  const stopWorker = () => {
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = null;
  };

  if (worker) {
    worker.onmessage = () => onTick();
    // A script that cannot load (CSP, 404) is reported here, not thrown above.
    worker.onerror = () => {
      stopWorker();
      startPageTimer();
    };
    worker.postMessage({ intervalMs });
  } else {
    startPageTimer();
  }

  return () => {
    stopped = true;
    stopWorker();
    if (pageTimer !== null) clearInterval(pageTimer);
    pageTimer = null;
  };
}
