/** Everything the engine keeps. Postgres in production, memory in the replay tests. */
import type { Channel, Contact, FlowVersion, InboundMessage, Run, StepLog, TriggerCandidate, TriggerKey } from './types.js';

export interface DispatchResponse {
  status: 'handled' | 'not_handled';
  run_id?: string;
}

export interface InboxBody {
  message?: InboundMessage;
  mayStart?: boolean;
  contactId?: number | null;
  inboxId?: number | null;
  inboxChannelId?: string;
  channel?: Channel | null;
  language?: string;
  /** For a run that is waiting already; absent: it keeps its own. */
  replyLanguage?: string;
  contact?: Contact;
}

export interface InboxEntry {
  id: number;
  accountId: number;
  kind: 'message' | 'event';
  externalId: string;
  conversationId: number | null;
  body: InboxBody;
  response: DispatchResponse | null;
  done: boolean;
}

export interface Settings {
  intentConfidenceThreshold: number;
  languageDetection: boolean;
}

export interface TimerRecord {
  id: number;
  accountId: number;
  conversationId: number | null;
  runId: string | null;
  identifier: string;
  firesAt: Date;
}

/** A conversation to drive, or a single run that has none. */
export type Target =
  | { accountId: number; conversationId: number }
  | { accountId: number; runId: string };

export interface RunSummary {
  id: string;
  flow_id: number;
  flow_name: string;
  status: Run['status'];
  started_at: Date;
  finished_at: Date | null;
  executed_steps: number;
  error_type: Run['errorType'];
}

/** omni-core has to be told that a run leaves a customer's message unanswered. */
export interface Release {
  id: number;
  accountId: number;
  conversationId: number;
  runId: string;
  messageId: string;
  reason: 'failed' | 'expired' | 'not_taken';
}

export interface Store {
  /** Once per run and message: undefined when it is there already. */
  addRelease(release: Omit<Release, 'id'>): Promise<number | undefined>;
  pendingRelease(accountId: number, id: number): Promise<Release | undefined>;
  /** Unanswered for so long that their job may be lost, across workspaces. */
  stuckReleases(createdBefore: Date): Promise<Release[]>;
  releaseDone(accountId: number, id: number): Promise<void>;
  /** Retention: the inbox and answered releases older than this go. */
  purge(before: Date): Promise<void>;

  /** One transaction, taking turns with every other holder of the same key. */
  exclusive<T>(key: string, work: (tx: Store) => Promise<T>): Promise<T>;

  addInbox(entry: Omit<InboxEntry, 'id' | 'response' | 'done'>): Promise<InboxEntry & { duplicate: boolean }>;
  answerInbox(accountId: number, id: number, response: DispatchResponse | null, done: boolean): Promise<void>;
  nextInbox(accountId: number, conversationId: number): Promise<InboxEntry | undefined>;

  /** False when a run with this id exists already. */
  createRun(run: Run): Promise<boolean>;
  getRun(accountId: number, id: string): Promise<Run | undefined>;
  /** Running and waiting runs of a conversation, oldest first. */
  activeRuns(accountId: number, conversationId: number): Promise<Run[]>;
  /**
   * Runs of the conversation started since then. Without one: the flow's runs that have none and
   * are of that origin (spawned by a run, or started by a webhook).
   */
  countStarts(
    accountId: number, conversationId: number | null, since: Date, flowId?: number, origin?: 'spawned' | 'webhook',
  ): Promise<number>;
  nextFence(): Promise<number>;
  /**
   * Takes a conversation's active runs, or the named runs, for one activation: older holders can
   * no longer write them. To be called before they are read.
   */
  claim(accountId: number, which: number | string[], fence: number): Promise<void>;
  /** False when a newer activation holds the run. */
  saveRun(run: Run, fence: number): Promise<boolean>;
  addSteps(steps: StepLog[]): Promise<void>;
  conversationRuns(accountId: number, conversationId: number): Promise<RunSummary[]>;

  version(accountId: number, versionId: number): Promise<FlowVersion | undefined>;
  liveVersion(accountId: number, flowId: number): Promise<FlowVersion | undefined>;
  /** Triggers of active flows that have a live version. */
  triggers(accountId: number, key: TriggerKey): Promise<TriggerCandidate[]>;
  /** Of each table at most one row more than MAX_TABLE_ROWS, so that the caller can tell. */
  tableRows(accountId: number, flowId: number, keys: string[], now: Date): Promise<Record<string, unknown[]>>;
  settings(accountId: number): Promise<Settings>;
  touchFlow(accountId: number, flowId: number, at: Date): Promise<void>;

  /** Replaces the pending timer of the same name. */
  setTimer(timer: Omit<TimerRecord, 'id'>): Promise<TimerRecord>;
  cancelTimer(accountId: number, conversationId: number | null, runId: string, identifier: string): Promise<void>;
  /** Marks a due, pending timer fired; undefined when there is none. */
  fireTimer(accountId: number, id: number, now: Date): Promise<TimerRecord | undefined>;
  /** All of them, or a batch of those due by then. */
  pendingTimers(dueBy?: Date): Promise<TimerRecord[]>;

  /** Work a crash or a lost job may have left behind, across workspaces. */
  stalled(now: Date, staleBefore: Date): Promise<Target[]>;
}
