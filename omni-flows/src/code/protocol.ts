/** Messages between the pool and a worker: one JSON object per line. */
export interface Limits {
  memoryMb: number;
  cpuMs: number;
  wallMs: number;
  /** Resident memory of the whole worker process. */
  rssMb: number;
  outputBytes: number;
  /** `functions.*` and `http()` calls in one run. */
  maxCalls: number;
  maxDepth: number;
}

export const LOG_LINES = 100;
export const LOG_LINE_CHARS = 2_000;
export const LOG_TOTAL_CHARS = 32 * 1024;

export type CallKind = 'http' | 'function' | 'action';

export type HostMessage =
  | { t: 'run'; id: number; code: string; context: string; args: string; limits: Limits }
  | { t: 'reply'; seq: number; reply: CallReply };

export type CallReply = { ok: true; value: unknown } | { ok: false; message: string };

export type Failure = 'syntax' | 'timeout' | 'memory' | 'thrown';

export type WorkerMessage =
  | { t: 'ready' }
  /** From the sandbox container, last: the worker has ended, with what it wrote to stderr. */
  | { t: 'stopped'; stderr: string }
  | { t: 'log'; id: number; line: string }
  | { t: 'call'; id: number; seq: number; kind: CallKind; name: string; payload: string }
  /** `recycle`: a limit was hit, so this process must not be used again. */
  | ({ t: 'done'; id: number; recycle: boolean } & (
      | { ok: true; envelope: string }
      | { ok: false; failure: Failure; message: string }
    ));
