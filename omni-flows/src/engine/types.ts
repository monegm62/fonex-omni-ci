/** The engine's words: what a run is, what a step asks for, and the wire types of the contract. */
import type { FlowType } from '../flows/catalogue.js';
import type { Graph } from '../flows/schemas.js';
import type { OfferedOption } from './match.js';

export type Channel = 'web_chat' | 'facebook' | 'instagram' | 'whatsapp';
export type ErrorType = 'STEP_EXECUTION_ERROR' | 'API_ERROR' | 'FLOW_FORMAT_ERROR';
export type RunStatus =
  | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'expired' | 'handed_over';
export type EndStatus = Exclude<RunStatus, 'running' | 'waiting'>;
export type TriggerKey =
  | 'INTENT' | 'NEW_MESSAGE' | 'SYSTEM_EVENT' | 'REMINDER_EXPIRATION' | 'RUN_FLOW' | 'WEBHOOK'
  | 'EXECUTE_FLOW' | 'RESUME_FLOWS';

export interface Button { title: string; description: string; payload: string; url?: string }
export interface Card { title: string; subtitle: string; media_url: string; buttons: Button[] }
export type Item =
  | { kind: 'text'; text: string }
  | { kind: 'typing'; on: boolean }
  | { kind: 'quick_replies'; text: string; buttons: Button[] }
  | { kind: 'cards'; cards: Card[] }
  | { kind: 'list'; header: string; body: string; footer: string; action_title: string; rows: Button[] }
  | {
      kind: 'buttons';
      header: { type: string; text?: string; link?: string } | null;
      body: string;
      footer: string;
      buttons: Button[];
    };
/** One item and the seconds to wait before it. */
export interface Outgoing { delay: number; item: Item }

export interface Contact { name?: string; email?: string; phone?: string; city?: string; gender?: string; ad_id?: string; ad_title?: string; ad_source?: string }
export interface InboundMessage {
  id: string;
  text: string;
  payload: string | null;
  attachments: Array<{ type: string; url: string }>;
}

/** What flows read as `{{context.*}}`, `{{params.*}}` and `{{payload.*}}`. */
export interface RunContext {
  context: {
    lastMessage: string;
    conversationId: number | null;
    contactId: number | null;
    channel: Channel | null;
    platform: Channel | null;
    language: string;
    userInfo: Contact;
  };
  params: Record<string, unknown>;
  payload: unknown;
}

/** What happens after a step's messages have left. */
export type Next =
  | { kind: 'port'; port: string }
  | { kind: 'goto'; stepId: string }
  /** The customer's next message (or an agent's answer) resumes this same step. */
  | { kind: 'wait'; for: 'customer' | 'agent' }
  | { kind: 'child'; childId: string }
  | { kind: 'end'; status: EndStatus; errorType?: ErrorType; message?: string };

export interface RunState {
  cursor: string | null;
  /** The customer message this run took last: it is owed an answer. */
  took?: string;
  /** A called flow: its parent answers for it. */
  sub?: boolean;
  /** Expired while the customer was not the one awaited. */
  unanswered?: boolean;
  /** Sent with messages and actions; omni-core decides what it opens. */
  systemEvent?: string;
  /** Saved before anything is sent, so a crash sends the same batch ids again. */
  pending?: { chunks: Outgoing[]; part: number; slept: boolean; attempts: number; next: Next };
  wait?: { for: 'customer' | 'agent' } | { for: 'child'; childId: string };
  offered?: OfferedOption[];
  tries?: number;
  input?: InboundMessage;
  /** A Trigger Agent waiting for an approval: it asks again under the number it first asked with. */
  agentCall?: number;
  /** What the customer wrote while that wait ran, for omni-ai to read once. */
  interjection?: string;
  /** When that wait ends, kept while the agent is asked again. */
  approvalBy?: string;
  /** Number of the step whose outside call is under way. */
  calling?: number;
  /** Starts of the current step that never reached a save. */
  crashes?: number;
}

export interface Run {
  id: string;
  accountId: number;
  flowId: number;
  versionId: number;
  conversationId: number | null;
  contactId: number | null;
  inboxId: number | null;
  triggerKey: TriggerKey;
  triggerValue: string;
  status: RunStatus;
  waitingStepId: string | null;
  context: RunContext;
  state: RunState;
  parentRunId: string | null;
  depth: number;
  executedSteps: number;
  errorType: ErrorType | null;
  errorMessage: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  wakeAt: Date | null;
  expiresAt: Date | null;
  updatedAt: Date;
  /** Absent: live. Set when the run is created, never changed. */
  mode?: 'live' | 'debug' | 'test';
}

export interface FlowVersion {
  id: number;
  flowId: number;
  flowType: FlowType;
  graph: Graph;
  configurations: Record<string, unknown>;
  configurationSchema: Array<{ key: string; type: string }>;
  translations: Record<string, Record<string, string>>;
}

export interface TriggerCandidate {
  flowId: number;
  flowType: FlowType;
  value: string;
  priority: number;
  versionId: number;
  publishedAt: Date;
}

export interface StepLog {
  runId: string;
  accountId: number;
  ordinal: number;
  stepId: string;
  stepType: string;
  blockName: string;
  event: 'start' | 'execution' | 'end' | 'error' | 'reply' | 'log';
  status: 'NEW' | 'PENDING' | 'EXCUTED';
  input?: unknown;
  output?: unknown;
  durationMs?: number;
}
