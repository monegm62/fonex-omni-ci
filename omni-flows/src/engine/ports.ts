/** What the engine needs from the outside. Tests give it fakes of each. */
import type { PublicHttpResponse } from '../net.js';
import type { Store, Target } from './store.js';
import type { Contact, Channel, Item } from './types.js';

export class StepError extends Error {
  constructor(
    message: string,
    readonly errorType: 'STEP_EXECUTION_ERROR' | 'FLOW_FORMAT_ERROR' = 'STEP_EXECUTION_ERROR',
  ) {
    super(message);
    this.name = 'StepError';
  }
}

/** omni-core refused or could not be reached. `status` 0 is no answer at all. */
export class CoreError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`omni-core: ${status} ${code}`);
    this.name = 'CoreError';
  }
  /** Worth sending again with the same batch or action id. */
  get retriable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface CoreConversation {
  conversation_id: number;
  contact_id: number | null;
  inbox_id: number | null;
  channel: Channel;
  language: string;
  contact: Contact;
}

export type ConversationRef =
  | { conversation_id: number }
  | { contact_id: number; inbox_id: number };

export type LookupKind = 'workgroups' | 'agents' | 'channels' | 'labels' | 'templates';
export type ActionKey = 'handover' | 'add_label' | 'create_ticket' | 'send_template' | 'resolve';

export interface ReleaseInput {
  accountId: number;
  conversationId: number;
  runId: string;
  messageId: number | string;
  reason: string;
}

export interface CoreClient {
  /** False for a suspended or closed company: nothing is started or woken for it. */
  active?(accountId: number): Promise<boolean>;
  /** Hands the customer back to omni-core; once per run and message. */
  release(input: ReleaseInput): Promise<void>;
  messages(input: {
    accountId: number; conversationId: number; runId: string; batchId: string; items: Item[];
    /** Lets the run post to a queued (unassigned) or just resolved conversation. */
    systemEvent?: string;
  }): Promise<void>;
  conversation(accountId: number, ref: ConversationRef): Promise<CoreConversation>;
  action(input: {
    accountId: number; conversationId: number; runId: string; actionId: string; key: ActionKey; args: object;
    systemEvent?: string;
  }): Promise<unknown>;
  /** Template ids are their names. */
  lookups(accountId: number, kind: LookupKind): Promise<Array<{ id: number | string; name: string }>>;
}

export interface CodeInput {
  accountId: number;
  runId: string;
  stepId: string;
  code: string;
  /** A copy of what expressions see. */
  scope: Record<string, unknown>;
  atomic: boolean;
  maxLockSeconds: number;
  /** A platform action, done once however often the step is run again. */
  action: (key: ActionKey, args: object) => Promise<unknown>;
  /** What the code said with `log()`, also when it then failed. */
  log: (lines: string[]) => void;
}

/** The sandbox (design 8.6). */
export interface CodeRunner {
  /** `params` are merged into the run's params. */
  run(input: CodeInput): Promise<{ params?: Record<string, unknown> }>;
  evaluate(input: CodeInput): Promise<boolean>;
}

export interface AgentInput {
  accountId: number;
  agentId: number;
  conversationId: number | null;
  message: string;
  schema: string | null;
  runId: string;
  stepId: string;
  /** The number of this execution in the run: a repeat after a crash has the same one. */
  ordinal: number;
  /** What the customer wrote while an approval was waited for. */
  interjection?: string;
  /** The conversation's other runs that have not ended: omni-ai keeps their held calls. */
  liveRuns?: string[];
  /** The event that started the run: omni-ai holds its call to omni-core's rule for such a run. */
  systemEvent?: string;
}

export interface AgentAnswer {
  status: 'replied' | 'handover' | 'awaiting_approval' | 'failed';
  response?: string;
  structured?: unknown;
  ai_run_id?: number | string;
  /** Why it was not answered. */
  error?: string | null;
}

/**
 * omni-ai's route-to-agent (design 8.5). It may be called again for the same run and
 * step (after a crash, or while an approval is pending) and then answers where that one stands.
 */
export interface AgentCaller {
  call(input: AgentInput): Promise<AgentAnswer>;
}

/** Design 8.4: the best of the labels for a text, confidence 0 to 100. */
export interface IntentDetector {
  detect(accountId: number, text: string, labels: string[]): Promise<{ label: string; confidence: number } | null>;
}

export interface Lock {
  release(): Promise<void>;
}
export interface Locks {
  /** Null when somebody else holds it. The holder keeps it until release. */
  acquire(key: string): Promise<Lock | null>;
  /** Rejects, soon, when no lock could be taken at all. */
  ping(): Promise<void>;
}

/** Delayed jobs. Postgres holds the truth; a lost job is found by the sweeper. */
export interface Scheduler {
  wake(target: Target, at: Date): Promise<void>;
  timer(timer: { id: number; accountId: number; identifier: string }, at: Date): Promise<void>;
  /** Retried until omni-core answers. */
  release(release: { id: number; accountId: number }): Promise<void>;
}

export interface HttpCaller {
  request(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<PublicHttpResponse>;
}

export interface EngineDeps {
  store: Store;
  locks: Locks;
  core: CoreClient;
  scheduler: Scheduler;
  http: HttpCaller;
  runner?: CodeRunner;
  agent?: AgentCaller;
  intent?: IntentDetector;
  now?: () => Date;
  random?: () => number;
  log?: (message: string) => void;
}
