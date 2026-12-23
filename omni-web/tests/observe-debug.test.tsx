import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, OmniApiClient } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { readSse } from '@/app/sse';
import { loadCodeEditor } from '@/modules/agentic-ai/codeEditorLoader';
import { SessionChat } from '@/modules/automation-studio/observe/SessionChat';
import { SessionPanel } from '@/modules/automation-studio/observe/SessionPanel';
import { useAuthStore } from '@/stores/auth.store';
import { STEPS } from './observeFixtures';

vi.mock('@/modules/agentic-ai/codeEditorLoader', () => ({ loadCodeEditor: vi.fn() }));

function FakeEditor({ value, onChange, label }: { value: string; onChange: (next: string) => void; label: string }) {
  return <textarea aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />;
}

/** A server stream the test feeds by hand. */
function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  // Waits past the panel's batching of step rows.
  const write = (text: string) =>
    act(async () => {
      controller.enqueue(new TextEncoder().encode(text));
      await new Promise((done) => setTimeout(done, 150));
    });
  return {
    body,
    write,
    send: (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    close: () => act(async () => controller.close()),
    fail: () => act(async () => controller.error(new TypeError('network'))),
  };
}

let api: Record<string, ReturnType<typeof vi.fn>>;
let server: ReturnType<typeof stream>;

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  vi.mocked(loadCodeEditor).mockResolvedValue(FakeEditor);
  server = stream();
  api = {
    startFlowSession: vi.fn().mockImplementation(() => Promise.resolve(server.body)),
    sendFlowSessionMessage: vi.fn().mockResolvedValue(undefined),
  };
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
});
afterEach(() => vi.clearAllMocks());

function open(mode: 'debug' | 'test' = 'debug', beforeStart = vi.fn().mockResolvedValue(true)) {
  const onClose = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <SessionPanel mode={mode} flowId={11} channel="general" beforeStart={beforeStart} onRefused={vi.fn()} onClose={onClose} />
    </I18nextProvider>,
  );
  return { user: userEvent.setup(), onClose, beforeStart, unmount: view.unmount };
}

const button = (name: string) => screen.getByRole('button', { name });
const signal = () => api.startFlowSession.mock.calls[0][2] as AbortSignal;

describe('preview chat', () => {
  const text = (words: string) => ({ from: 'bot' as const, item: { kind: 'text' as const, text: words } });
  const chat = (entries: ReturnType<typeof text>[]) => (
    <I18nextProvider i18n={i18n}>
      <div>
        <SessionChat entries={entries} onSend={null} />
      </div>
    </I18nextProvider>
  );

  it('scrolls to a new message, unless the reader scrolled up', () => {
    const scrolled = vi.fn();
    const native = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    let lastTop = 100;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      // The scrolling box ends at 500.
      return { top: this.textContent === 'one' || this.textContent === 'two' ? lastTop : 0, bottom: 500 } as DOMRect;
    });
    const view = render(chat([text('one')]));
    expect(scrolled).toHaveBeenCalledTimes(1);
    view.rerender(chat([text('one'), text('two')]));
    expect(scrolled).toHaveBeenCalledTimes(2);
    // The message before is now below what is on screen: the reader went up.
    lastTop = 900;
    view.rerender(chat([text('one'), text('two'), text('three')]));
    expect(scrolled).toHaveBeenCalledTimes(2);
    rect.mockRestore();
    Element.prototype.scrollIntoView = native;
  });

  it('leaves a reader who went down to the steps where they are', () => {
    const scrolled = vi.fn();
    const native = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    let lastBottom = 300;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      // The scrolling box runs from 100 to 500.
      return (this.textContent === 'one' ? { top: lastBottom - 40, bottom: lastBottom } : { top: 100, bottom: 500 }) as DOMRect;
    });
    const view = render(chat([text('one')]));
    expect(scrolled).toHaveBeenCalledTimes(1);
    lastBottom = 80;
    view.rerender(chat([text('one'), text('two')]));
    expect(scrolled).toHaveBeenCalledTimes(1);
    rect.mockRestore();
    Element.prototype.scrollIntoView = native;
  });
});

describe('server-sent events', () => {
  it('joins an event split between chunks and skips comments', async () => {
    const parts = [': ping\n\nevent: st', 'ep\ndata: {"a":', '1}\n\ndata: last'];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const part of parts) c.enqueue(new TextEncoder().encode(part));
        c.close();
      },
    });
    const seen: [string, string][] = [];
    await readSse(body, (type, data) => seen.push([type, data]));
    expect(seen).toEqual([
      ['step', '{"a":1}'],
      ['message', 'last'],
    ]);
  });
});

describe('starting a session', () => {
  it('keeps the error body of a refused run', async () => {
    const problems = [{ code: 'required', step_id: 's', field: 'name' }];
    const body = { error: 'invalid_draft', message: 'The draft has problems', problems };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 422 })));
    const api = new OmniApiClient({ getToken: () => 'token', getWorkspaceId: () => null });
    await expect(api.startFlowSession(11, { mode: 'debug', event: null }, new AbortController().signal)).rejects.toMatchObject({
      status: 422,
      message: 'The draft has problems',
      body,
    });
    vi.unstubAllGlobals();
  });
});

describe('Debug Console', () => {
  it('starts with the event data, shows the replies and steps as they arrive, and answers', async () => {
    const { user, beforeStart } = open();
    await user.click(await screen.findByRole('textbox', { name: 'Event data' }));
    await user.paste('{"orderId": 7}');
    await user.click(button('Start'));
    expect(beforeStart).toHaveBeenCalled();
    await waitFor(() => expect(api.startFlowSession).toHaveBeenCalledWith(11, { mode: 'debug', event: { orderId: 7 } }, expect.anything()));
    await server.send('run', { run_id: 'run-1' });
    await server.send('message', { items: [{ kind: 'quick_replies', text: 'Pick one', buttons: [{ title: 'Orders', description: '', payload: 'p1' }] }] });
    for (const row of STEPS.slice(0, 2)) await server.send('step', row);
    expect(screen.getByText('Pick one')).toBeInTheDocument();
    expect(screen.getByTestId('run-step')).toHaveTextContent('Ask order number');

    await user.click(button('Orders'));
    expect(api.sendFlowSessionMessage).toHaveBeenLastCalledWith('run-1', { text: 'Orders', payload: 'p1' });
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'hello{Enter}');
    expect(api.sendFlowSessionMessage).toHaveBeenLastCalledWith('run-1', { text: 'hello', payload: null });
    expect(within(screen.getByRole('log')).getByText('hello')).toBeInTheDocument();

    await server.send('end', { status: 'completed', reason: 'finished', error_type: null, error_message: null });
    await server.close();
    expect(screen.getByText('Completed', { selector: '[data-testid="session-end"] *' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
  });

  it('keeps the focus, and so Escape, when Start is pressed', async () => {
    const { user, onClose } = open();
    await user.click(button('Start'));
    await server.send('run', { run_id: 'run-1' });
    expect(screen.getByRole('complementary')).toHaveFocus();
    await server.send('end', { status: 'completed', reason: 'finished', error_type: null, error_message: null });
    expect(screen.getByRole('complementary')).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('shows why a failed session failed, in plain words', async () => {
    const { user } = open();
    await user.click(button('Start'));
    await server.send('end', { status: 'failed', reason: 'finished', error_type: 'STEP_EXECUTION_ERROR', error_message: 'code_thrown: no stock' });
    expect(screen.getByTestId('session-end')).toHaveTextContent('no stock');
    expect(screen.getByTestId('session-end')).not.toHaveTextContent('code_thrown');
    server = stream();
    await user.click(button('Start'));
    await server.send('end', { status: 'cancelled', reason: 'expired', error_type: null, error_message: 'The debug session ended' });
    expect(screen.getByTestId('session-end')).not.toHaveTextContent('The debug session ended');
  });

  it.each(['debug', 'test'] as const)('says that %s calls the real APIs', (mode) => {
    open(mode);
    expect(screen.getByRole('button', { name: /makes real calls to the APIs/ })).toBeInTheDocument();
  });

  it('refuses event data that is not a JSON object', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('textbox', { name: 'Event data' }));
    await user.paste('[1]');
    await user.click(button('Start'));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a JSON object');
    expect(api.startFlowSession).not.toHaveBeenCalled();
  });

  it('does not start when the flow could not be saved', async () => {
    const { user } = open('debug', vi.fn().mockResolvedValue(false));
    await user.click(button('Start'));
    expect(api.startFlowSession).not.toHaveBeenCalled();
  });

  it.each([
    ['expired', 'Debug session exceeded 30 minutes and was closed'],
    ['aborted', 'Debug session is aborted'],
  ])('says why the session ended: %s', async (reason, text) => {
    const { user } = open();
    await user.click(button('Start'));
    await server.send('end', { status: 'cancelled', reason, error_type: null, error_message: null });
    expect(screen.getByTestId('session-end')).toHaveTextContent(text);
  });

  it.each(['close', 'fail'] as const)('says the connection was interrupted when the stream stops without an end (%s)', async (how) => {
    const { user } = open();
    await user.click(button('Start'));
    await server.send('run', { run_id: 'run-1' });
    await server[how]();
    expect(screen.getByRole('alert')).toHaveTextContent('Your connection was interrupted. Please restart your debug session');
  });

  it('says when the run cannot start', async () => {
    api.startFlowSession.mockRejectedValue(new ApiError(422, 'x', { error: 'invalid_draft' }));
    const { user } = open();
    await user.click(button('Start'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to run flow');
  });

  it('closes the stream when the panel goes, and starting again drops the old session', async () => {
    const { user, unmount } = open();
    await user.click(button('Start'));
    await server.send('run', { run_id: 'run-1' });
    const first = signal();
    server = stream();
    await user.click(button('Start'));
    expect(first.aborted).toBe(true);
    const second = api.startFlowSession.mock.calls[1][2] as AbortSignal;
    unmount();
    expect(second.aborted).toBe(true);
  });

  it('keeps Escape in the event editor and the message box to themselves', async () => {
    const { user, onClose } = open();
    await user.type(await screen.findByRole('textbox', { name: 'Event data' }), '{Escape}');
    await user.click(button('Start'));
    await server.send('run', { run_id: 'run-1' });
    await user.type(screen.getByRole('textbox', { name: 'Message' }), '{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('is closed by its button and by Escape', async () => {
    const { user, onClose } = open();
    await user.click(button('Close'));
    await user.type(screen.getByRole('complementary', { name: 'Debug Console' }), '{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('focus', () => {
  it('moves into the panel and back to the button that opened it', async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Debug</button>
          {open && <SessionPanel mode="debug" flowId={11} channel="general" beforeStart={vi.fn()} onRefused={vi.fn()} onClose={() => setOpen(false)} />}
        </>
      );
    }
    render(
      <I18nextProvider i18n={i18n}>
        <Host />
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    await user.click(button('Debug'));
    expect(screen.getByRole('complementary')).toContainElement(document.activeElement as HTMLElement);
    await user.click(button('Close'));
    expect(button('Debug')).toHaveFocus();
  });
});

describe('Test', () => {
  it('runs the draft in the preview only: no event data, no steps', async () => {
    const { user } = open('test');
    expect(screen.getByRole('complementary', { name: 'Test on Web Chat' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Event data' })).not.toBeInTheDocument();
    await user.click(button('Start'));
    await waitFor(() => expect(api.startFlowSession).toHaveBeenCalledWith(11, { mode: 'test', event: null }, expect.anything()));
    await server.send('step', STEPS[0]);
    await server.send('message', { items: [{ kind: 'text', text: 'Welcome' }] });
    expect(screen.getByText('Welcome')).toBeInTheDocument();
    expect(screen.queryByTestId('run-step')).not.toBeInTheDocument();
  });
});
