import { useCallback, useEffect, useRef, useState } from 'react';
import { AiApiError, getAiApi, type AiTask } from '@/app/aiApi';

/** How often a running task is asked for its status. */
export const TASK_POLL_MS = 2000;
/** Failed reads in a row after which the task is reported as failed. */
export const MAX_FAILED_READS = 5;

export function isTaskRunning(task: AiTask | null | undefined): boolean {
  return Boolean(task) && (task?.status === 'queued' || task?.status === 'progress');
}

/**
 * Follows a background task (a source sync): `follow(task)` starts, then `/tasks/{id}` is read
 * every 2 s while it is queued or in progress. `onSettled` runs once when it completes or
 * fails. A 404 (the task is gone) or 5 failed reads in a row end it as failed. Reads are
 * aborted and polling stops on unmount.
 */
export function useTaskProgress(
  onSettled: (task: AiTask) => void,
  intervalMs: number = TASK_POLL_MS
): { task: AiTask | null; follow: (task: AiTask) => void } {
  const [task, setTask] = useState<AiTask | null>(null);
  const onSettledRef = useRef(onSettled);
  const failedReads = useRef(0);

  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  const follow = useCallback((next: AiTask) => {
    failedReads.current = 0;
    setTask(next);
    if (!isTaskRunning(next)) onSettledRef.current(next);
  }, []);

  useEffect(() => {
    if (task === null || !isTaskRunning(task)) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getAiApi()
        .getTask(task.id, controller.signal)
        .then(
          (next) => {
            if (controller.signal.aborted) return;
            failedReads.current = 0;
            setTask(next);
            if (!isTaskRunning(next)) onSettledRef.current(next);
          },
          (err: unknown) => {
            if (controller.signal.aborted) return;
            failedReads.current += 1;
            const gone = err instanceof AiApiError && err.status === 404;
            if (gone || failedReads.current >= MAX_FAILED_READS) {
              const failed: AiTask = { ...task, status: 'failed', error: null };
              setTask(failed);
              onSettledRef.current(failed);
              return;
            }
            // A new object schedules the next read.
            setTask((prev) => (prev ? { ...prev } : prev));
          }
        );
    }, intervalMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [task, intervalMs]);

  return { task, follow };
}
