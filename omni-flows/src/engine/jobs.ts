/** Delayed jobs on BullMQ. Postgres holds the truth: a lost job is picked up by the sweeper. */
import { Worker } from 'bullmq';
import { parseRedisUrl, QUEUE_NAMES } from '../queue.js';
import type { Engine } from './engine.js';
import type { Scheduler } from './ports.js';
import type { Target } from './store.js';

interface DelayedQueue {
  add(name: string, data: object, opts: object): Promise<unknown>;
}

const JOB = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: true,
  removeOnFail: { age: 24 * 60 * 60, count: 1_000 },
};

export function createScheduler(
  queues: { delays: DelayedQueue; timers: DelayedQueue; resumes: DelayedQueue },
  now: () => Date = () => new Date(),
): Scheduler {
  // BullMQ refuses ':' in a job id of our own.
  const options = (jobId: string, at: Date) => ({ ...JOB, jobId, delay: Math.max(0, at.getTime() - now().getTime()) });
  return {
    async wake(target, at) {
      const who = 'runId' in target ? `r${target.runId}` : `c${target.conversationId}`;
      await queues.delays.add('wake', target, options(`wake-${target.accountId}-${who}-${at.getTime()}`, at));
    },
    async release({ id, accountId }) {
      // Spent attempts remove the job, so that the sweeper's add is not ignored.
      await queues.resumes.add('release', { id, accountId }, {
        jobId: `release-${accountId}-${id}`,
        attempts: 20,
        backoff: { type: 'fixed', delay: 15_000 },
        removeOnComplete: true,
        removeOnFail: true,
      });
    },
    async timer({ id, accountId }, at) {
      await queues.timers.add('timer', { id, accountId }, options(`timer-${accountId}-${id}-${at.getTime()}`, at));
    },
  };
}

type Runner = Pick<Engine, 'drive' | 'fireTimer' | 'deliverRelease'>;
export const runReleaseJob = (engine: Runner, data: unknown) => {
  const { accountId, id } = data as { accountId: number; id: number };
  return engine.deliverRelease(accountId, id);
};
export const runWakeJob = (engine: Runner, data: unknown) => engine.drive(data as Target);
export const runTimerJob = (engine: Runner, data: unknown) => {
  const { accountId, id } = data as { accountId: number; id: number };
  return engine.fireTimer(accountId, id);
};

export function startWorkers(redisUrl: string, engine: Runner): { close(): Promise<void> } {
  const connection = parseRedisUrl(redisUrl);
  const workers = [
    new Worker(QUEUE_NAMES.delays, (job) => runWakeJob(engine, job.data), { connection, concurrency: 10 }),
    new Worker(QUEUE_NAMES.timers, (job) => runTimerJob(engine, job.data), { connection, concurrency: 10 }),
    new Worker(QUEUE_NAMES.resumes, (job) => runReleaseJob(engine, job.data), { connection, concurrency: 10 }),
  ];
  for (const worker of workers) worker.on('error', () => {});
  return {
    // Waits for jobs in flight; with Redis down that never returns, so the caller sets a limit.
    close: async () => void (await Promise.allSettled(workers.map((w) => w.close()))),
  };
}
