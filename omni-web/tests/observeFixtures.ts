/** The S7 contract as data: the Vitest tests and the Playwright mock answer with these. */
import type { FlowRun, FlowRunDetail, FlowRunStep } from '../src/app/api';

const AT = '2026-12-22T09:00:00.000Z';

export const RUN_OK: FlowRun = {
  id: '6f1a2c10-0000-4000-8000-000000000001',
  flow_id: 11,
  flow_name: 'Welcome Flow',
  conversation_id: 501,
  platform: 'web_chat',
  status: 'completed',
  executed_steps: 3,
  duration_ms: 2350,
  error_type: null,
  error_message: null,
  started_at: AT,
  finished_at: '2026-12-22T09:00:02.350Z',
};

export const RUN_FAILED: FlowRun = {
  ...RUN_OK,
  id: '6f1a2c10-0000-4000-8000-000000000002',
  flow_name: 'Order Status',
  flow_id: 12,
  conversation_id: null,
  platform: 'whatsapp',
  status: 'failed',
  executed_steps: 2,
  duration_ms: 125_000,
  error_type: 'STEP_EXECUTION_ERROR',
  error_message: 'Function find_order does not exist',
};

const step = (ordinal: number, name: string, type: string, event: FlowRunStep['event'], extra: Partial<FlowRunStep> = {}): FlowRunStep => ({
  ordinal,
  step_id: `step-${ordinal}`,
  step_type: type,
  block_name: name,
  event,
  step_status: event === 'start' ? 'NEW' : 'EXCUTED',
  input: null,
  output: null,
  duration_ms: null,
  created_at: AT,
  ...extra,
});

/**
 * As the engine records it (backend `trail()`: ask?, ask<, ask): a step that waits ends PENDING,
 * and the customer's reply runs the same step again under the next ordinal.
 */
export const STEPS: FlowRunStep[] = [
  step(1, 'Ask order number', 'user_input', 'start'),
  step(1, 'Ask order number', 'user_input', 'end', { step_status: 'PENDING', output: { items: [{ kind: 'text', text: 'Which order?' }] }, duration_ms: 5 }),
  step(2, 'Ask order number', 'user_input', 'start', { step_id: 'step-1' }),
  step(2, 'Ask order number', 'user_input', 'reply', { step_id: 'step-1', input: { text: '1042' } }),
  step(2, 'Ask order number', 'user_input', 'end', { step_id: 'step-1', output: { parameter: 'order' }, duration_ms: 12 }),
  step(3, 'Get order', 'api', 'start'),
  step(3, 'Get order', 'api', 'error', { output: { errorType: 'API_ERROR', message: 'The server answered 500' } }),
  step(3, 'Get order', 'api', 'end', {
    output: { method: 'GET', url: 'https://api.example.test/orders', headers: [{ key: 'Authorization', value: '••••' }] },
    duration_ms: 1800,
  }),
  step(4, 'Count items', 'action', 'start'),
  step(4, 'Count items', 'action', 'log', { output: { lines: ['two items'] } }),
  step(4, 'Count items', 'action', 'error', {
    output: { message: 'Function find_order does not exist', errorType: 'STEP_EXECUTION_ERROR' },
    duration_ms: 40,
  }),
];

export const detail = (run: FlowRun, steps: FlowRunStep[] = STEPS, total = steps.length, page = 1): FlowRunDetail => ({
  ...run,
  steps,
  steps_total: total,
  steps_page: page,
  steps_per_page: 200,
});
