/** The stored rows of a run (several per step) as the steps a person reads. */
import type { FlowRunStatus, FlowRunStep } from '@/app/api';

export interface RunStep {
  key: string;
  runId: string | undefined;
  name: string;
  type: string;
  /** `stopped`: started, and the run ended before the step did. */
  state: 'running' | 'waiting' | 'done' | 'error' | 'stopped';
  /** How many stored rows make it: rows are only ever added. */
  rows: number;
  duration: number | null;
  input: unknown;
  output: unknown;
  logs: string[];
  /** Also set on a step that went on, as an API step does when the server refuses. */
  error: { type: string; message: string } | null;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** `rows` in the server's order; the rows of one step are next to each other. `over`: the run has ended. */
export function groupSteps(rows: FlowRunStep[], status?: FlowRunStatus): RunStep[] {
  const steps: RunStep[] = [];
  for (const [index, row] of rows.entries()) {
    const key = `${row.ordinal}:${row.step_id}`;
    // The last step of this row's run: another run's row may have come in between.
    let step = [...steps].reverse().find((s) => s.runId === row.run_id);
    if (!step || !step.key.startsWith(`${key}:`)) {
      // Something ran after a waiting step of the same run: it got what it waited for.
      // A called run's steps say nothing about the caller, which is still waiting for it.
      for (const before of steps) if (before.runId === row.run_id && before.state === 'waiting') before.state = 'done';
      step = {
        key: `${key}:${index}`,
        runId: row.run_id,
        name: row.block_name ?? '',
        type: row.step_type,
        state: 'running',
        rows: 0,
        duration: null,
        input: null,
        output: null,
        logs: [],
        error: null,
      };
      steps.push(step);
    }
    step.rows += 1;
    step.duration = row.duration_ms ?? step.duration;
    step.input = row.input ?? step.input;
    if (row.event === 'log') {
      const lines = record(row.output).lines;
      step.logs.push(...(Array.isArray(lines) ? lines.map(String) : [JSON.stringify(row.output)]));
    } else if (row.event === 'error') {
      const { errorType, message } = record(row.output);
      step.error = { type: String(errorType ?? ''), message: String(message ?? '') };
      step.state = 'error';
    } else {
      step.output = row.output ?? step.output;
      if (row.event === 'end') step.state = row.step_status === 'PENDING' ? 'waiting' : 'done';
    }
  }
  // A run that completed got everything it waited for, with or without another row.
  if (status && status !== 'running' && status !== 'waiting') {
    const left = status === 'completed' ? 'done' : 'stopped';
    for (const s of steps) if (s.state === 'running' || s.state === 'waiting') s.state = left;
  }
  return steps;
}
