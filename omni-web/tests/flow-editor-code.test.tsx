import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { loadCodeEditor } from '@/modules/agentic-ai/codeEditorLoader';
import { createStep } from '@/modules/automation-studio/editor/graph';
import { NodeDrawer } from '@/modules/automation-studio/editor/NodeDrawer';

vi.mock('@/modules/agentic-ai/codeEditorLoader', () => ({ loadCodeEditor: vi.fn() }));

function FakeEditor({ value, onChange, label }: { value: string; onChange: (next: string) => void; label: string }) {
  return <textarea data-testid="code-editor" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />;
}

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  vi.mocked(loadCodeEditor).mockResolvedValue(FakeEditor);
});

function open(type: string, readOnly = false) {
  const onSave = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <NodeDrawer step={createStep(type, type, { x: 0, y: 0 })} channel="general" flowId={11} readOnly={readOnly} problems={[]} onSave={onSave} onClose={vi.fn()} onStartCanvas={vi.fn()} />
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  const save = () => user.click(screen.getByRole('button', { name: 'Save' }));
  const settings = () => (onSave.mock.calls[0][0] as { settings: Record<string, unknown> }).settings;
  return { user, save, settings };
}

describe('code editing in the flow editor', () => {
  it.each(['action', 'condition'])('%s: the editor writes into the step', async (type) => {
    const { user, save, settings } = open(type);
    if (type === 'condition') {
      expect(screen.queryByRole('button', { name: 'Open in editor' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('checkbox', { name: 'Open in code editor' }));
    }
    await user.click(screen.getByRole('button', { name: 'Open in editor' }));
    const dialog = screen.getByRole('dialog');
    await user.type(await within(dialog).findByTestId('code-editor'), 'return true;');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await save();
    expect(settings().code).toBe('return true;');
  });

  it('closes on Escape, unless the editor used the key', async () => {
    const { user } = open('action');
    await user.click(screen.getByRole('button', { name: 'Open in editor' }));
    const editor = await screen.findByTestId('code-editor');
    const used = (e: Event) => e.preventDefault();
    editor.addEventListener('keydown', used);
    await user.type(editor, '{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    editor.removeEventListener('keydown', used);
    await user.type(editor, '{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the error of the code inside the dialog too', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <NodeDrawer step={createStep('action', 'action', { x: 0, y: 0 })} channel="general" flowId={11} readOnly={false} problems={[{ code: 'required', step_id: 'x', field: 'code' }]} onSave={vi.fn()} onClose={vi.fn()} onStartCanvas={vi.fn()} />
      </I18nextProvider>,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open in editor' }));
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(i18n.t('flowEditor.problem.required'));
  });

  it('cannot be opened on a read-only flow', () => {
    open('action', true);
    expect(screen.getByRole('button', { name: 'Open in editor' })).toBeDisabled();
  });
});

const document = {
  openapi: '3.0.0',
  servers: [{ url: 'https://api.example.test' }],
  paths: {
    '/orders': {
      get: { summary: 'List orders', parameters: [{ name: 'limit', in: 'query', example: 5 }] },
      post: { requestBody: { content: { 'application/json': { example: { id: 1 } } } } },
    },
  },
};

describe('Load From Swagger in the API step', () => {
  const start = async () => {
    const view = open('api');
    await view.user.click(screen.getByRole('checkbox', { name: 'Load From Swagger' }));
    return view;
  };
  const paste = async (user: ReturnType<typeof userEvent.setup>, value: string) => {
    await user.click(screen.getByRole('textbox', { name: 'OpenAPI / Swagger JSON' }));
    await user.paste(value);
  };

  it('fills the step from the operation chosen in a pasted document', async () => {
    const fetching = vi.spyOn(globalThis, 'fetch');
    const { user, save, settings } = await start();
    await paste(user, JSON.stringify(document));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Operation' }), 'post /orders');
    expect(screen.getByRole('textbox', { name: 'URL' })).toHaveValue('https://api.example.test/orders');
    await save();
    expect(settings()).toMatchObject({
      url: 'https://api.example.test/orders',
      method: 'POST',
      query: [],
      headers: [{ key: 'Content-Type', value: 'application/json' }],
      body: '{\n  "id": 1\n}',
      swagger_url: '',
    });
    expect(fetching).not.toHaveBeenCalled();
  });

  it('reads a chosen file and fills the query rows', async () => {
    const { user, save, settings } = await start();
    await user.upload(screen.getByLabelText('Browse'), new File([JSON.stringify(document)], 'api.json', { type: 'application/json' }));
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Operation' }), 'get /orders');
    await save();
    expect(settings()).toMatchObject({ method: 'GET', query: [{ key: 'limit', value: '5' }] });
  });

  it('refuses what is not a document, and what is too large', async () => {
    const { user } = await start();
    await paste(user, 'nope');
    expect(screen.getByRole('alert')).toHaveTextContent('Please select a valid JSON file.');
    const big = new File(['{}'], 'big.json');
    Object.defineProperty(big, 'size', { value: 3 * 1024 * 1024 });
    await user.upload(screen.getByLabelText('Browse'), big);
    expect(screen.getByRole('alert')).toHaveTextContent('The file is larger than 2 MB');
    expect(screen.queryByRole('combobox', { name: 'Operation' })).not.toBeInTheDocument();
  });
});

describe('Swagger loader and what the person typed', () => {
  const load = async (user: ReturnType<typeof userEvent.setup>, source: unknown) => {
    await user.click(screen.getByRole('checkbox', { name: 'Load From Swagger' }));
    await user.click(screen.getByLabelText('OpenAPI / Swagger JSON'));
    await user.paste(JSON.stringify(source));
  };
  const choose = (user: ReturnType<typeof userEvent.setup>, key: string) => user.selectOptions(screen.getByLabelText('Operation'), key);

  it('keeps typed rows the document does not supply, and drops the rows of the operation chosen before', async () => {
    const { user, save, settings } = open('api');
    await user.click(screen.getByRole('button', { name: 'Add New Row Headers' }));
    await user.type(screen.getAllByLabelText('Key 1')[0], 'X-Mine');
    await load(user, document);
    await choose(user, 'get /orders');
    await choose(user, 'post /orders');
    await save();
    expect((settings().query as unknown[]).length).toBe(0);
    expect((settings().headers as { key: string }[]).map((r) => r.key)).toEqual(['Content-Type', 'X-Mine']);
  });

  it('asks before replacing a typed URL', async () => {
    const { user, save, settings } = open('api');
    await user.type(screen.getByLabelText('URL'), 'https://mine.example.test');
    await load(user, document);
    await choose(user, 'get /orders');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('URL')).toHaveValue('https://mine.example.test');
    await choose(user, 'get /orders');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Replace' }));
    await save();
    expect(settings().url).toBe('https://api.example.test/orders');
  });

  it('keeps a typed header value when the document supplies that header empty', async () => {
    const secured = {
      openapi: '3.0.0',
      servers: [{ url: 'https://api.example.test' }],
      paths: { '/me': { get: { parameters: [{ name: 'Authorization', in: 'header', required: true }] } }, '/orders': { get: {} } },
    };
    const { user, save, settings } = open('api');
    await user.click(screen.getByRole('button', { name: 'Add New Row Headers' }));
    await user.type(screen.getAllByLabelText('Key 1')[0], 'authorization');
    await user.type(screen.getAllByLabelText('Value 1')[0], 'Bearer typed');
    await load(user, secured);
    await choose(user, 'get /me');
    // Choosing again must still know the value is the person's own.
    await choose(user, 'get /orders');
    await choose(user, 'get /me');
    await save();
    expect((settings().headers as { key: string; value: string }[]).map((r) => [r.key, r.value])).toEqual([['Authorization', 'Bearer typed']]);
  });

  it('asks before replacing a value typed in a row', async () => {
    const versioned = {
      openapi: '3.0.0',
      servers: [{ url: 'https://api.example.test' }],
      paths: { '/me': { get: { parameters: [{ name: 'X-Version', in: 'header', required: true, schema: { default: '2' } }] } } },
    };
    const { user } = open('api');
    await user.click(screen.getByRole('button', { name: 'Add New Row Headers' }));
    await user.type(screen.getAllByLabelText('Key 1')[0], 'x-version');
    await user.type(screen.getAllByLabelText('Value 1')[0], '1');
    await load(user, versioned);
    await choose(user, 'get /me');
    expect(screen.getByRole('dialog')).toHaveTextContent('Replace what you typed?');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.getAllByLabelText('Value 1')[0]).toHaveValue('1');
  });

  it('marks a URL without a server as not complete', async () => {
    const { user } = open('api');
    await load(user, { openapi: '3.0.0', paths: { '/orders': { get: {} } } });
    await choose(user, 'get /orders');
    expect(screen.getByLabelText('URL')).toHaveValue('/orders');
    expect(screen.getByLabelText('URL')).toHaveAttribute('aria-invalid', 'true');
  });
});
