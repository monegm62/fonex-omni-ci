/**
 * Dedicated worker that only keeps time for the agent heartbeat.
 * Browsers throttle timers of hidden pages (Chrome: about once a minute after
 * five minutes hidden), which is as long as the Disconnect Timeout; timers in
 * a dedicated worker are not throttled that way.
 */
interface HeartbeatWorkerScope {
  onmessage: ((ev: MessageEvent<{ intervalMs?: number }>) => void) | null;
  postMessage(message: unknown): void;
}

const scope = self as unknown as HeartbeatWorkerScope;
let timer: ReturnType<typeof setInterval> | null = null;

scope.onmessage = (ev) => {
  if (timer !== null) clearInterval(timer);
  const intervalMs = Number(ev.data?.intervalMs);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    timer = null;
    return;
  }
  timer = setInterval(() => scope.postMessage('tick'), intervalMs);
};
