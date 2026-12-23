import { getAiApi, type AiEvalRun } from '@/app/aiApi';

export const RUN_POLL_MS = 2000;
/** Failed reads in a row that are waited out before giving up. */
const MAX_FAILURES = 3;

export const isActiveRun = (status: string): boolean => status === 'queued' || status === 'running';

export const waitRunPoll = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, RUN_POLL_MS));

/** Reads a run every two seconds until it ends; null once `stale` answers true. */
export async function pollEvalRun(
  agentId: number,
  runId: number,
  stale: () => boolean,
  onRun?: (run: AiEvalRun) => void
): Promise<AiEvalRun | null> {
  let failures = 0;
  for (;;) {
    try {
      const run = await getAiApi().getEvalRun(agentId, runId);
      if (stale()) return null;
      failures = 0;
      onRun?.(run);
      if (!isActiveRun(run.status)) return run;
    } catch (err) {
      if (stale()) return null;
      if (++failures > MAX_FAILURES) throw err;
    }
    await waitRunPoll();
    if (stale()) return null;
  }
}
