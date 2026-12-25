/** Which flow starts (design 9 rule 4) and the run it starts. */
import { createHash, randomUUID } from 'node:crypto';
import type { FlowType } from '../flows/catalogue.js';
import { indexGraph } from './graph-index.js';
import { matchPhrase } from './match.js';
import type { EngineDeps } from './ports.js';
import type { Store } from './store.js';
import type { Channel, Run, RunContext, TriggerCandidate, TriggerKey } from './types.js';

export const MAX_STARTS_PER_MINUTE = 30;
/** Design 8.7. */
const MAX_WEBHOOK_STARTS_PER_SECOND = 60;

const flowTypeOf = (channel: Channel): FlowType => (channel === 'instagram' ? 'facebook' : channel);

/** The channel's own type before General, then priority, then the oldest live version. */
export function rankFor(channel: Channel | null) {
  const own = channel ? flowTypeOf(channel) : null;
  return (candidates: TriggerCandidate[]): TriggerCandidate[] =>
    candidates
      .filter((c) => !own || c.flowType === own || c.flowType === 'general')
      .sort(
        (a, b) =>
          Number(b.flowType === own) - Number(a.flowType === own) ||
          b.priority - a.priority ||
          a.publishedAt.getTime() - b.publishedAt.getTime() ||
          a.flowId - b.flowId,
      );
}

/** The intent of a message among the workspace's INTENT triggers, when sure enough. */
export async function detectIntent(deps: EngineDeps, accountId: number, text: string): Promise<string | null> {
  const labels = [...new Set((await deps.store.triggers(accountId, 'INTENT')).map((t) => t.value))];
  if (labels.length === 0 || !text.trim()) return null;
  if (!deps.intent) return matchPhrase(text, labels) ?? null;
  const [found, settings] = await Promise.all([
    deps.intent.detect(accountId, text, labels),
    deps.store.settings(accountId),
  ]);
  return found && found.confidence >= settings.intentConfidenceThreshold ? found.label : null;
}

export async function messageTrigger(
  store: Store,
  accountId: number,
  channel: Channel | null,
  inboxChannelId: string,
  intent: string | null,
): Promise<{ candidate: TriggerCandidate; key: TriggerKey; value: string } | undefined> {
  const rank = rankFor(channel);
  if (intent !== null) {
    const [candidate] = rank((await store.triggers(accountId, 'INTENT')).filter((t) => t.value === intent));
    if (candidate) return { candidate, key: 'INTENT', value: intent };
  }
  const all = await store.triggers(accountId, 'NEW_MESSAGE');
  const [candidate] = rank(all.filter((t) => t.value === '' || t.value === inboxChannelId));
  return candidate && { candidate, key: 'NEW_MESSAGE', value: candidate.value };
}

/** The same run id however often a step is repeated, so a child is created once. */
export function childId(runId: string, ordinal: number, n: number): string {
  const h = createHash('sha256').update(`${runId}:${ordinal}:${n}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface NewRun {
  id?: string;
  accountId: number;
  candidate: { flowId: number; versionId: number };
  key: TriggerKey;
  value: string;
  conversationId: number | null;
  contactId: number | null;
  inboxId: number | null;
  context: RunContext;
  parentRunId?: string | null;
  depth?: number;
  systemEvent?: string;
  took?: string;
  sub?: boolean;
}

/** Well inside the 64 KB a run may hold, whatever the script. */
export const MAX_LAST_MESSAGE = 16_000;

export const newContext = (context: Partial<RunContext['context']> = {}): RunContext => ({
  context: {
    lastMessage: '',
    conversationId: null,
    contactId: null,
    channel: null,
    platform: null,
    language: '',
    userInfo: {},
    ...context,
  },
  params: {},
  payload: {},
});

/**
 * A conversation: 30 starts a minute. Without one, per flow: 30 spawned runs a minute and 60
 * webhook runs a second; timers and events are bounded by what makes them.
 */
async function limited(store: Store, input: NewRun, now: Date): Promise<boolean> {
  const { accountId, conversationId, candidate } = input;
  const origin = input.parentRunId ? 'spawned' : input.key === 'WEBHOOK' ? 'webhook' : undefined;
  if (conversationId === null && !origin) return false;
  const webhook = conversationId === null && origin === 'webhook';
  const since = new Date(now.getTime() - (webhook ? 1_000 : 60_000));
  const starts = await store.countStarts(accountId, conversationId, since, candidate.flowId, origin);
  return starts >= (webhook ? MAX_WEBHOOK_STARTS_PER_SECOND : MAX_STARTS_PER_MINUTE);
}

/**
 * Creates the run, or finds it created already. Null when its starts are used up (see `limited`),
 * or the version has no start.
 */
export async function createRun(store: Store, input: NewRun, now: Date): Promise<Run | null> {
  const { accountId, candidate, conversationId } = input;
  if (await limited(store, input, now)) return null;
  const version = await store.version(accountId, candidate.versionId);
  const start = version && indexGraph(version.graph).start;
  if (!start) return null;
  const run: Run = {
    id: input.id ?? randomUUID(),
    accountId,
    flowId: candidate.flowId,
    versionId: candidate.versionId,
    conversationId,
    contactId: input.contactId,
    inboxId: input.inboxId,
    triggerKey: input.key,
    triggerValue: input.value,
    status: 'running',
    waitingStepId: null,
    context: input.context,
    state: {
      cursor: start,
      ...(input.systemEvent && { systemEvent: input.systemEvent }),
      ...(input.took !== undefined && { took: input.took }),
      ...(input.sub && { sub: true }),
    },
    parentRunId: input.parentRunId ?? null,
    depth: input.depth ?? 0,
    executedSteps: 0,
    errorType: null,
    errorMessage: null,
    startedAt: now,
    finishedAt: null,
    wakeAt: null,
    expiresAt: null,
    updatedAt: now,
  };
  return (await store.createRun(run)) ? run : ((await store.getRun(accountId, run.id)) ?? null);
}
