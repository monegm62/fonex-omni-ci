import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { FlowsAuditView } from '@/modules/automation-studio/observe/FlowsAuditView';
import { errorText, formatDuration, platformLabel } from '@/modules/automation-studio/observe/runFormat';
import { groupSteps } from '@/modules/automation-studio/observe/runSteps';
import { StepTimeline } from '@/modules/automation-studio/observe/StepTimeline';
import { useAuthStore } from '@/stores/auth.store';
import { detail, RUN_FAILED, STEPS } from './observeFixtures';

let api: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  api = {
    listFlowRuns: vi.fn().mockResolvedValue({ items: [RUN_FAILED], total: 1, page: 1, per_page: 20 }),
    getFlowRun: vi.fn().mockResolvedValue(detail(RUN_FAILED)),
  };
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
});
afterEach(() => vi.clearAllMocks());

async function inspect() {
  const router = createMemoryRouter([{ path: '/', element: <FlowsAuditView /> }]);
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Inspect Details Order Status' }));
  return { user, drawer: screen.getByRole('dialog', { name: 'Inspect Details' }) };
}

const items = (scope: HTMLElement) => within(scope).findAllByTestId('run-step');

describe('rows of a run as steps', () => {
  it('groups the rows of a step, taking input, output, duration and error from where they are', () => {
    const steps = groupSteps(STEPS);
    expect(steps.map((s) => [s.name, s.state, s.duration])).toEqual([
      ['Ask order number', 'done', 5],
      ['Ask order number', 'done', 12],
      ['Get order', 'done', 1800],
      ['Count items', 'error', 40],
    ]);
    expect(steps[1].input).toEqual({ text: '1042' });
    expect(steps[1].output).toEqual({ parameter: 'order' });
    // An API error is data: the step ended, and still says what went wrong.
    expect(steps[2].error).toEqual({ type: 'API_ERROR', message: 'The server answered 500' });
    expect(steps[3].error).toEqual({ type: 'STEP_EXECUTION_ERROR', message: 'Function find_order does not exist' });
    expect(steps[3].logs).toEqual(['two items']);
  });

  it('no longer calls a step running once the run is over', () => {
    expect(groupSteps([STEPS[0]], 'cancelled').map((s) => s.state)).toEqual(['stopped']);
  });

  it('keeps a step waiting only while nothing came after it and the run goes on', () => {
    const asked = STEPS.slice(0, 2);
    expect(groupSteps(asked).map((s) => s.state)).toEqual(['waiting']);
    expect(groupSteps(asked, 'failed').map((s) => s.state)).toEqual(['stopped']);
    // The engine completes a run whose last step ran another flow without one more row.
    expect(groupSteps(asked, 'completed').map((s) => s.state)).toEqual(['done']);
    // Answered: the same step ran again. A step that ran another flow is left the same way.
    expect(groupSteps(STEPS.slice(0, 3)).map((s) => s.state)).toEqual(['done', 'running']);
  });

  it("keeps one card for a step when another run's row comes in the middle of it", () => {
    const rows = [
      { ...STEPS[0], run_id: 'a' },
      { ...STEPS[5], run_id: 'b' },
      { ...STEPS[1], run_id: 'a', step_status: 'EXCUTED' as const },
    ];
    expect(groupSteps(rows).map((s) => s.state)).toEqual(['done', 'running']);
  });

  it('keeps a step that called a flow waiting while the called run asks and is answered', () => {
    const inRun = (rows: typeof STEPS, run_id: string) => rows.map((row) => ({ ...row, run_id }));
    const parent = inRun([{ ...STEPS[0], step_id: 'call' }, { ...STEPS[1], step_id: 'call' }], 'parent');
    // The same ordinals as the parent's: each run counts its own.
    const asked = inRun(STEPS.slice(0, 2), 'child');
    expect(groupSteps([...parent, ...asked]).map((s) => s.state)).toEqual(['waiting', 'waiting']);
    expect(groupSteps([...parent, ...asked, ...inRun(STEPS.slice(2, 5), 'child')]).map((s) => s.state)).toEqual(['waiting', 'done', 'done']);
    const after = inRun([{ ...STEPS[5], ordinal: 2 }], 'parent');
    expect(groupSteps([...parent, ...asked, ...after]).map((s) => s.state)).toEqual(['done', 'waiting', 'running']);
  });
});

describe('Inspect Details', () => {
  it('shows the steps in order with duration and error, and the details behind their button', async () => {
    const { user, drawer } = await inspect();
    const [, ask, order, count] = await items(drawer);
    expect(api.getFlowRun).toHaveBeenCalledWith(RUN_FAILED.id, 1);
    expect(within(ask).getByText('Ask order number')).toBeInTheDocument();
    expect(within(ask).getByText('12 ms')).toBeInTheDocument();
    expect(within(ask).queryByText(/1042/)).not.toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Show component details Ask order number' }));
    expect(within(ask).getByText(/"text": "1042"/)).toBeInTheDocument();
    await user.click(within(order).getByRole('button', { name: 'Show component details Get order' }));
    // What the server masked stays masked.
    expect(within(order).getByText(/"value": "••••"/)).toBeInTheDocument();
    expect(within(count).getByText(/Step failed/)).toBeInTheDocument();
    expect(within(count).getByText(/Function find_order does not exist/)).toBeInTheDocument();
    expect(within(drawer).getByText('Failed')).toBeInTheDocument();
  });

  it('asks for the next page of a long run and joins a step split between two', async () => {
    api.getFlowRun.mockResolvedValueOnce(detail(RUN_FAILED, STEPS.slice(0, 4), STEPS.length, 1));
    api.getFlowRun.mockResolvedValueOnce(detail(RUN_FAILED, STEPS.slice(4), STEPS.length, 2));
    const { user, drawer } = await inspect();
    expect(await items(drawer)).toHaveLength(2);
    await user.click(within(drawer).getByRole('button', { name: 'Load more' }));
    expect(await items(drawer)).toHaveLength(4);
    expect(api.getFlowRun).toHaveBeenLastCalledWith(RUN_FAILED.id, 2);
    expect(within(drawer).queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('says when the run cannot be read and tries again', async () => {
    api.getFlowRun.mockRejectedValueOnce(new Error('down'));
    const { user, drawer } = await inspect();
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('Failed to get flow run statuses');
    await user.click(within(drawer).getByRole('button', { name: 'Try again' }));
    expect(await items(drawer)).toHaveLength(4);
  });

  it('closes', async () => {
    const { user, drawer } = await inspect();
    await user.click(within(drawer).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('step timeline', () => {
  const show = (rows: typeof STEPS, status?: 'cancelled') => (
    <I18nextProvider i18n={i18n}>
      <StepTimeline rows={rows} status={status} />
    </I18nextProvider>
  );

  it('names step types and errors in plain words, keeping the code for the details', async () => {
    const user = userEvent.setup();
    render(show(STEPS.map((row) => ({ ...row, block_name: '' }))));
    const [, ask, get, count] = screen.getAllByTestId('run-step');
    expect(ask).toHaveTextContent('User Input');
    expect(ask).not.toHaveTextContent('user_input');
    expect(get).toHaveTextContent('API error');
    expect(count).toHaveTextContent('Step failed');
    expect(count).not.toHaveTextContent('STEP_EXECUTION_ERROR');
    await user.click(within(count).getByRole('button', { name: /Show component details/ }));
    expect(count).toHaveTextContent('STEP_EXECUTION_ERROR');
    render(show([{ ...STEPS[6], step_type: 'brand_new', block_name: '', output: { errorType: 'FLOW_FORMAT_ERROR', message: 'x' } }]));
    const last = screen.getAllByTestId('run-step').at(-1)!;
    expect(last).toHaveTextContent('Flow format error');
    expect(last).not.toHaveTextContent('brand_new');
  });

  it('does not write an open step out again when other rows arrive', async () => {
    const user = userEvent.setup();
    const view = render(show(STEPS.slice(2, 5)));
    await user.click(screen.getByRole('button', { name: /Show component details/ }));
    const spy = vi.spyOn(JSON, 'stringify');
    view.rerender(show(STEPS.slice(2)));
    expect(spy.mock.calls.filter(([value]) => value === STEPS[4].output)).toHaveLength(0);
    spy.mockRestore();
  });
});

describe('values as people read them', () => {
  it('never shows 60 seconds, and keeps the name of a platform it does not know', () => {
    const t = i18n.getFixedT('en') as unknown as Parameters<typeof formatDuration>[1];
    expect(formatDuration(119_600, t)).toBe('2 min 0 s');
    expect(formatDuration(59_960, t)).toBe('1 min 0 s');
    expect(platformLabel('telegram' as never, t)).toBe('telegram');
  });
});

describe("what the server says, as the screen says it", () => {
  const t = (lng: string) => i18n.getFixedT(lng) as unknown as Parameters<typeof errorText>[1];

  it('drops the code prefix and translates the messages it knows', () => {
    expect(errorText('code_thrown: no stock', t('en'))).toBe('no stock');
    expect(errorText('The debug session ended', t('ar'))).toBe('انتهت جلسة التصحيح');
    expect(errorText('code_timeout: The code ran for too long', t('ar'))).toBe('استغرق الكود وقتًا أطول من المسموح');
    expect(errorText('The API answered 500', t('ar'))).toBe('ردّت الـ API بالرمز 500');
    expect(errorText('constructor', t('en'))).toBe('constructor');
    // What was wrong stays readable.
    expect(errorText('Invalid arguments: name is required', t('en'))).toContain('name is required');
  });

  it('shows the message of a run only when the run failed', async () => {
    api.getFlowRun.mockResolvedValue({ ...detail(RUN_FAILED, []), status: 'cancelled', error_message: 'The debug session ended' });
    const { drawer } = await inspect();
    expect(await within(drawer).findByText('Cancelled')).toBeInTheDocument();
    expect(within(drawer).queryByText('The debug session ended')).not.toBeInTheDocument();
  });

  it('marks a step that carries an error, though it went on', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <StepTimeline rows={STEPS.slice(5, 8)} />
      </I18nextProvider>,
    );
    const step = screen.getByTestId('run-step');
    expect(step).toHaveTextContent('Completed');
    expect(step.querySelector('.lucide-triangle-alert')).not.toBeNull();
    expect(step.querySelector('.lucide-circle-check, .lucide-check-circle-2')).toBeNull();
  });
});
