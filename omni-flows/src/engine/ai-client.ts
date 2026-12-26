/** omni-ai's side of the wire contract: the Trigger Agent (design 8.5) and intents (design 8.4). */
import { argumentsError, schemaError } from '../code/schema.js';
import { issueServiceToken } from '../service-token.js';
import type { CoreFetcher } from './core-client.js';
import { matchPhrase, normalize } from './match.js';
import { StepError, type AgentAnswer, type AgentCaller, type IntentDetector } from './ports.js';
import { cut } from './values.js';

/** omni-ai gives a run 50 seconds; this is that plus its own bookkeeping. */
const AGENT_DEADLINE_MS = 75_000;
const POLL_MS = 2_000;
/** omni-ai's limit on the message. */
const MAX_MESSAGE = 20_000;
/** omni-ai's 409 for a run of the same id that has not finished; the words for one from before it sent codes. */
const stillRunning = (body: Record<string, unknown>) =>
  body['code'] === 'call_running' || (body['code'] === undefined && /still running/.test(String(body['detail'])));
const STATUSES = new Set(['replied', 'handover', 'awaiting_approval', 'failed']);

export interface AiClientOptions {
  omniAiUrl: string;
  secret: string;
  fetcher?: CoreFetcher;
  pollMs?: number;
  deadlineMs?: number;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** One signed call. Rejects only when omni-ai cannot be reached in time. */
async function post(options: AiClientOptions, path: string, accountId: number, body: object, timeoutMs: number) {
  const token = await issueServiceToken(options.secret, { audience: 'omni-ai', accountId });
  const response = await (options.fetcher ?? fetch)(options.omniAiUrl.replace(/\/+$/, '') + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
  });
  return { status: response.status, body: record(await response.json().catch(() => null)) };
}

function parsedSchema(schema: string): object {
  try {
    const value: unknown = JSON.parse(schema);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
  } catch {
    // Said below.
  }
  throw new StepError('The structured output schema is not a JSON object', 'FLOW_FORMAT_ERROR');
}

/**
 * The run's id in omni-ai is the run and the number of this step: a step repeated after a crash
 * gets the answer it had, and the next Trigger Agent of the same run gets its own.
 */
export function createAgentCaller(options: AiClientOptions): AgentCaller {
  const { pollMs = POLL_MS, deadlineMs = AGENT_DEADLINE_MS } = options;
  return {
    async call(input) {
      const schema = input.schema === null ? null : parsedSchema(input.schema);
      if (!input.message.trim()) throw new StepError('There is no message for the AI agent');
      const body = {
        account_id: input.accountId,
        agent_id: input.agentId,
        conversation_id: input.conversationId,
        message: cut(input.message, MAX_MESSAGE),
        structured_output_schema: schema,
        flow_run_id: `${input.runId}:${input.ordinal}`,
        ...(input.liveRuns?.length && { live_runs: input.liveRuns }),
        ...(input.systemEvent && { system_event: input.systemEvent }),
        ...(input.interjection?.trim() && { customer_message: cut(input.interjection, MAX_MESSAGE) }),
      };
      const until = Date.now() + deadlineMs;
      while (Date.now() < until) {
        const answer = await post(options, '/v1/runtime/route-to-agent', input.accountId, body, until - Date.now())
          .catch(() => {
            throw new StepError('The AI agent service cannot be reached');
          });
        if (answer.status === 409 && stillRunning(answer.body)) {
          await new Promise((resolve) => setTimeout(resolve, pollMs));
          continue;
        }
        if (answer.status === 404 || answer.status === 409) throw new StepError('The AI agent is not available');
        if (answer.status !== 200 || !STATUSES.has(String(answer.body['status']))) {
          throw new StepError(`The AI agent service answered ${answer.status}`);
        }
        const result = answer.body as unknown as AgentAnswer;
        // omni-ai has checked it. Checked again here when it uses only what is safe to run in this
        // process (no user regular expressions).
        const checkable = schema !== null && schemaError(schema) === null;
        if (result.status === 'replied' && checkable && argumentsError(schema, result.structured) !== null) {
          throw new StepError('The reply does not match the structured output schema');
        }
        return result;
      }
      throw new StepError('The AI agent did not answer in time');
    },
  };
}

/** omni-core gives a dispatch two seconds, and the intent is asked inside it. */
const INTENT_DEADLINE_MS = 1_200;
/** omni-ai's limits on a classification. */
const MAX_INTENT_TEXT = 4_000;
const MAX_LABELS = 100;

/**
 * Which intent a message has (design 8.4). The workspace's model answers; without one, over its
 * cost cap or too slow, the normalised phrase match does (100 or nothing). Never rejects.
 */
export function createIntentDetector(options: AiClientOptions): IntentDetector {
  const { deadlineMs = INTENT_DEADLINE_MS } = options;
  return {
    async detect(accountId, text, labels) {
      const sure = (label: string | undefined) => (label === undefined ? null : { label, confidence: 100 });
      // Words that are an intent already need no model.
      const said = normalize(text);
      const exact = labels.find((label) => normalize(label) === said);
      if (said && exact !== undefined) return sure(exact);
      const body = { account_id: accountId, text: cut(text, MAX_INTENT_TEXT), labels: labels.slice(0, MAX_LABELS) };
      try {
        const answer = await post(options, '/v1/runtime/classify-intent', accountId, body, deadlineMs);
        const { available, label, confidence } = answer.body;
        if (answer.status === 200 && available === true) {
          if (label === null) return null;
          if (typeof label === 'string' && labels.includes(label) && typeof confidence === 'number') {
            return { label, confidence };
          }
        }
      } catch {
        // The phrase match below answers.
      }
      return sure(matchPhrase(text, labels));
    },
  };
}
