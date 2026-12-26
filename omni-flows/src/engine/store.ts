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

export interface StartLimit {
  max: number;
  since: Date;
  origin?: 'spawned' | 'webhook';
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

/** What a message has to know before anything is decided. */
export interface Arrival {
  settings: Settings;
  intents: TriggerCandidate[];
  newMessage: TriggerCandidate[];
  /** The conversation has a run that has not ended or expired. */
  busy: boolean;
}

/** A conversation as one activation finds it. */
export interface Taken {
  fence: number;
  /** Running and waiting runs, oldest first. */
  runs: Run[];
  /** The oldest message nobody has read. */
  next?: InboxEntry;
  /** The run that is due and whose start this call has counted in `state.crashes`. */
  counted?: string;
}

/** What is written together with a run. */
export interface Along {
  steps?: StepLog[];
  /** Also notes when its flow last ran. */
  touch?: boolean;
}

/**
 * The methods with a longer comment are one statement where a message used to need several: what a
 * message costs is above all its number of statements (docs/phase-8-s8-report.md, Load).
 */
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

  /** Settings, triggers and whether a run is under way, for a message that has just arrived. */
  arrival(accountId: number, conversationId: number, now: Date): Promise<Arrival>;
  /** Under the conversation's `exclusive`: records the message and reads what it finds there. */
  receive(entry: Omit<InboxEntry, 'id' | 'response' | 'done'> & { conversationId: number }): Promise<{
    entry: InboxEntry & { duplicate: boolean };
    active: Run[];
    oldest: InboxEntry;
  }>;
  /**
   * Takes a conversation's active runs for one activation, as `claim` does, and reads them with the
   * oldest unread message. Without a fence it draws one. The start of the run that is due is counted
   * here, before it runs; only for runs this call takes, so once an activation.
   */
  take(accountId: number, conversationId: number, fence: number | null, now: Date): Promise<Taken>;
  /**
   * Gives the message to the run that waits for it: saves the run and marks the message read, both or
   * neither. False when the run no longer waits, a newer activation holds it, or the message was read.
   */
  resume(run: Run, inboxId: number, fence: number, now: Date): Promise<boolean>;
  /** Whether an activation has something to do now: a due run, or an unread message and nobody running. */
  hasWork(accountId: number, conversationId: number, now: Date): Promise<boolean>;

  /**
   * False when a run with this id exists already, or when as many runs as `limit` allows have started
   * since then in its conversation. Without one: runs of its flow that have none and are of that
   * origin (spawned by a run, or started by a webhook).
   */
  createRun(run: Run, limit?: StartLimit): Promise<boolean>;
  getRun(accountId: number, id: string): Promise<Run | undefined>;
  /** Running and waiting runs of a conversation, oldest first. */
  activeRuns(accountId: number, conversationId: number): Promise<Run[]>;
  nextFence(): Promise<number>;
  /**
   * Takes a conversation's active runs, or the named runs, for one activation: older holders can
   * no longer write them. To be called before they are read.
   */
  claim(accountId: number, which: number | string[], fence: number): Promise<void>;
  /** False when a newer activation holds the run; then nothing that goes along is written either. */
  saveRun(run: Run, fence: number, along?: Along): Promise<boolean>;
  conversationRuns(accountId: number, conversationId: number): Promise<RunSummary[]>;

  version(accountId: number, versionId: number): Promise<FlowVersion | undefined>;
  liveVersion(accountId: number, flowId: number): Promise<FlowVersion | undefined>;
  /** Triggers of active flows that have a live version. */
  triggers(accountId: number, key: TriggerKey): Promise<TriggerCandidate[]>;
  /** Of each table at most one row more than MAX_TABLE_ROWS, so that the caller can tell. */
  tableRows(accountId: number, flowId: number, keys: string[], now: Date): Promise<Record<string, unknown[]>>;
  settings(accountId: number): Promise<Settings>;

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
