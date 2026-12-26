import type { AiCarouselCard, RunError, TestConsoleEvent, TestRunStatus } from '@/app/aiApi';

export type OutcomeStatus = TestRunStatus | 'stopped';

/** One row of the Test Console conversation, in arrival order. */
export type TranscriptItem =
  | { kind: 'user'; id: number; text: string }
  | {
      kind: 'tool';
      id: number;
      name: string;
      args: unknown;
      result: { ok: boolean; excerpt: string } | null;
    }
  | { kind: 'agent'; id: number; text: string }
  | { kind: 'carousel'; id: number; cards: AiCarouselCard[] }
  | {
      /** A HITL call waiting for a reviewer (`decision` null) or decided. */
      kind: 'approval';
      id: number;
      approvalId: number;
      sessionId: number;
      tool: string;
      /** Null for a built-in tool (the product's own server). */
      server: string | null;
      args: unknown;
      decision: 'approve' | 'reject' | null;
    }
  | (RunError & {
      kind: 'outcome';
      id: number;
      status: OutcomeStatus;
      inputTokens: number | null;
      outputTokens: number | null;
      /** The workgroup a handover goes to. */
      workgroup?: string | null;
    });

/** The approval still waiting for a decision, if any. */
export function pendingApproval(items: TranscriptItem[]): Extract<TranscriptItem, { kind: 'approval' }> | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'approval' && item.decision === null) return item;
  }
  return null;
}

/**
 * Folds one streamed run event into the transcript: a tool call opens a card, its result
 * closes the latest open card of the same tool, a HITL pause adds an approval card, and `done`
 * adds the reply (and its carousel) and the outcome. A run waiting for approval has no outcome
 * yet: the decision's run ends it.
 */
export function applyConsoleEvent(
  items: TranscriptItem[],
  event: TestConsoleEvent,
  nextId: () => number
): TranscriptItem[] {
  switch (event.type) {
    case 'run_started':
      return items;
    case 'tool_call':
      return [...items, { kind: 'tool', id: nextId(), name: event.name, args: event.arguments, result: null }];
    case 'tool_result': {
      const result = { ok: event.ok, excerpt: event.excerpt };
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const item = items[i];
        if (item.kind === 'tool' && item.name === event.name && item.result === null) {
          const next = items.slice();
          next[i] = { ...item, result };
          return next;
        }
      }
      return [...items, { kind: 'tool', id: nextId(), name: event.name, args: null, result }];
    }
    case 'approval_required':
      return [
        ...items,
        {
          kind: 'approval',
          id: nextId(),
          approvalId: event.approvalId,
          sessionId: event.sessionId,
          tool: event.tool,
          server: event.server,
          args: event.arguments,
          decision: null,
        },
      ];
    case 'done': {
      if (event.status === 'awaiting_approval') return items;
      const next = items.slice();
      if (event.reply.trim()) next.push({ kind: 'agent', id: nextId(), text: event.reply });
      if (event.cards && event.cards.length > 0) next.push({ kind: 'carousel', id: nextId(), cards: event.cards });
      next.push({
        kind: 'outcome',
        id: nextId(),
        status: event.status,
        error: event.error,
        error_code: event.error_code,
        error_values: event.error_values,
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        workgroup: event.workgroup ?? null,
      });
      return next;
    }
    default:
      return items;
  }
}

/** Pretty JSON for a tool card's arguments (`{}` stays compact). */
export function formatArguments(args: unknown): string {
  if (args === null || args === undefined) return '';
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}
