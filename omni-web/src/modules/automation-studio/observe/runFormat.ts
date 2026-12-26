import type { TFunction } from 'i18next';
import type { FlowRun, FlowRunStatus } from '@/app/api';
import { formatDateTime as reportDateTime } from '@/modules/reports/components/reportFormat';
import { FLOW_CHANNELS, channelLabelKey } from '../automationFormat';

export const RUN_STATUSES: FlowRunStatus[] = ['running', 'waiting', 'completed', 'failed', 'cancelled', 'expired', 'handed_over'];

export const STATUS_TONE = {
  running: 'info',
  waiting: 'warning',
  completed: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  expired: 'neutral',
  handed_over: 'teal',
} as const;

export function formatDuration(ms: number | null | undefined, t: TFunction): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return t('observe.ms', { n: ms });
  // Rounded first, so that neither form ever reads 60 seconds.
  if (ms < 59_950) return t('observe.seconds', { n: (ms / 1000).toFixed(1) });
  const seconds = Math.round(ms / 1000);
  return t('observe.minutes', { m: Math.floor(seconds / 60), s: seconds % 60 });
}

export function platformLabel(platform: FlowRun['platform'], t: TFunction): string {
  if (!platform) return '—';
  if (platform === 'instagram') return 'Instagram';
  return FLOW_CHANNELS.some((c) => c.value === platform) ? t(channelLabelKey(platform)) : platform;
}

const ERROR_KEYS: Record<string, string> = { API_ERROR: 'api', FLOW_FORMAT_ERROR: 'format', SCHEMA_ERROR: 'format' };

/** An error type in plain words; the code itself is only in a step's details. */
export const errorLabel = (type: string, t: TFunction): string => t(`observe.error.${ERROR_KEYS[type] ?? 'step'}`);

/** The engine's fixed messages (omni-flows), by the key that words them. */
const SERVER_MESSAGES = new Map(
  Object.entries({
    'The code ran for too long': 'codeTimeout',
    'The code used too much memory': 'codeMemory',
    'The code sandbox is not available': 'codeUnavailable',
    'Too much code is running': 'codeBusy',
    'The code gave no answer': 'codeNoAnswer',
    'The context is too large': 'tooMuchData',
    'The run holds more than 64 KB of data': 'tooMuchData',
    'The debug session ended': 'sessionEnded',
    'A person holds the conversation': 'personHolds',
    'The customer moved to another flow': 'movedOn',
    'The step failed': 'stepFailed',
    'The step was interrupted too often': 'interrupted',
    'The condition was interrupted and was not repeated': 'interrupted',
    'The action was interrupted and was not repeated': 'interrupted',
    'The flow version is gone': 'versionGone',
    'The next step is missing': 'stepMissing',
    'The step to go to does not exist': 'stepMissing',
    'The flow ran too many steps (is there a loop?)': 'loop',
    'Flows fire each other too deeply': 'tooDeep',
    'Flows call each other too deeply': 'tooDeep',
    'The flow to run has no published version': 'unpublished',
    'The pattern of the question cannot be run': 'badPattern',
    'A condition must return true or false': 'notBoolean',
    'No code runner is available for a condition in code': 'codeUnavailable',
    'No code runner is available for an action': 'codeUnavailable',
    'This run has no conversation': 'noConversation',
    'The conversation was handed over': 'handedOver',
    'The flow handed the conversation over': 'handedOver',
    'The customer asked for a person': 'handedOver',
    'The menu has nothing to show': 'emptyMenu',
    'The conversation was not found': 'noConversation',
    'Initialize Conversation needs numeric ids': 'numericIds',
    'No AI agent service is available': 'agentFailed',
    'The AI agent failed': 'agentFailed',
    'The customer gave no valid answer': 'noValidAnswer',
    'The request timed out': 'requestTimedOut',
    'The request was interrupted and was not sent again': 'interrupted',
    'This run has no conversation to send to': 'noConversation',
    'The AI Agent handed the conversation over': 'handedOver',
    'There is no message for the AI agent': 'agentNoMessage',
    'The AI agent service cannot be reached': 'agentUnreachable',
    'The AI agent is not available': 'agentUnavailable',
    'The AI agent did not answer in time': 'agentTimeout',
    'The structured output schema is not a JSON object': 'badSchema',
    'The reply does not match the structured output schema': 'schemaMismatch',
    'This code cannot call actions': 'noActions',
    'Functions cannot call actions': 'noActions',
    'Functions call each other too deeply': 'functionsTooDeep',
    'Too many function and http calls': 'tooManyCalls',
    'Invalid call': 'invalidCall',
    'The arguments are too large': 'argumentsTooLarge',
    'The result is too large': 'resultTooLarge',
    'The address could not be resolved': 'unresolved',
    'Response exceeded maximum allowed size': 'responseTooLarge',
    'Invalid URL': 'invalidUrl',
    'A value cannot leave its part of the address': 'invalidUrl',
    'Only a configuration value can set the server of the address': 'invalidUrl',
    'URL must use https': 'httpsOnly',
    'Unsupported URL scheme': 'httpsOnly',
    'The address is not a public address': 'privateAddress',
    'The company is suspended': 'companySuspended',
  }),
);

/** The messages that carry a detail: how they start, the key, and what of the detail is shown. */
const SERVER_PATTERNS: [RegExp, string][] = [
  [/^The API answered (\d+)$/, 'apiStatus'],
  // The detail here is a code.
  [/^The message was not sent\b/, 'notSent'],
  [/^The request failed\b/, 'requestFailed'],
  [/^The flow it ran\b/, 'flowFailed'],
  [/^omni-core: /, 'serviceError'],
  [/^The event (.+) closed it$/, 'closedByEvent'],
  [/^The AI agent service answered (.+)$/, 'agentAnswered'],
  [/^More than (.+) runs a minute in one conversation$/, 'tooManyRuns'],
  [/^Unknown step type: (.+)$/, 'unknownStep'],
  [/^Unknown action: (.+)$/, 'unknownAction'],
  [/^Unknown function: (.+)$/, 'unknownFunction'],
  [/^Invalid variable name: (.+)$/, 'badVariable'],
  [/^Invalid schema: (.+)$/s, 'invalidSchema'],
  [/^Invalid arguments: (.+)$/s, 'badArguments'],
];

function known(text: string, t: TFunction): string | undefined {
  const key = SERVER_MESSAGES.get(text);
  if (key) return t(`observe.serverMessage.${key}`);
  for (const [pattern, name] of SERVER_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return t(`observe.serverMessage.${name}`, { value: match[1] });
  }
  return undefined;
}

/** A server's error message for the screen: without the code's prefix, in the reader's language when known. */
export function errorText(message: string, t: TFunction): string {
  const text = message.replace(/^code_[a-z_]+: /, '');
  const whole = known(text, t);
  if (whole) return whole;
  // A function called from code puts its name before what went wrong in it.
  const [, name, rest] = /^([\w.-]+): (.+)$/s.exec(text) ?? [];
  const inner = rest ? known(rest, t) : undefined;
  return inner ? `${name}: ${inner}` : text;
}

/** The reports' short form, in the reader's own time zone. */
export const formatDateTime = (iso: string): string => reportDateTime(iso, Intl.DateTimeFormat().resolvedOptions().timeZone);
