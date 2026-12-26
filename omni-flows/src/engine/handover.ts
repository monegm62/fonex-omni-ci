import type { StepContext } from './step-context.js';

/** Asks omni-core to give the conversation to people. A refusal goes up to the runner. */
export async function requestHandover({ run, deps }: StepContext, ordinal: number, note: string): Promise<void> {
  if (run.conversationId === null) return;
  await deps.core.action({
    accountId: run.accountId,
    conversationId: run.conversationId,
    runId: run.id,
    actionId: `${run.id}:${ordinal}:agent`,
    key: 'handover',
    args: { note },
    systemEvent: run.state.systemEvent,
  });
}
