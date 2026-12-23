/** What one step gets and what it asks the engine to do. */
import type { Settings } from '../flows/catalogue.js';
import type { Step } from '../flows/schemas.js';
import type { GraphIndex } from './graph-index.js';
import type { EngineDeps } from './ports.js';
import type { Scope } from './scope.js';
import type { ErrorType, FlowVersion, Next, Outgoing, Run, TriggerCandidate, TriggerKey } from './types.js';

export interface StepContext {
  run: Run;
  step: Step;
  settings: Settings;
  scope: Scope;
  graph: GraphIndex;
  version: FlowVersion;
  deps: EngineDeps;
  /** This execution's number in the run: the base of its batch and action ids. */
  ordinal: number;
  /** Lines user code logged during this step. */
  logs: string[];
  now: Date;
  text: (template: unknown, extra?: Record<string, unknown>) => string;
  /** Triggers that fit the run's channel, best first (design 9 rule 4). */
  rank: (candidates: TriggerCandidate[]) => TriggerCandidate[];
  /** Saves before an outside call, so a crash does not repeat it blindly. True: it was under way. */
  beginCall: () => Promise<boolean>;
  fail: (message: string, errorType?: ErrorType) => Outcome;
}

export interface Spawn {
  candidate: Pick<TriggerCandidate, 'flowId' | 'versionId'>;
  key: TriggerKey;
  value: string;
  /** The parent waits for it and goes on when it completes. */
  child: boolean;
}

export interface Outcome {
  send?: Outgoing[];
  next: Next;
  spawn?: Spawn[];
  /** The run has just got a conversation: go on under that conversation's lock. */
  moved?: boolean;
  /** Extra detail for the step log; never a secret. */
  log?: unknown;
  /** An outside call failed: data for the flow, and an error line in the log. */
  apiError?: string;
}
