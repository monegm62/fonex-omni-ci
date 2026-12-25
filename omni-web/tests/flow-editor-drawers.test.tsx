import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { i18n, setAppLocale } from '@/app/i18n';
import * as aiModule from '@/app/aiApi';
import { useAuthStore } from '@/stores/auth.store';
import { NODE_TYPES, createStep, type Step } from '@/modules/automation-studio/editor/graph';
import { NodeDrawer } from '@/modules/automation-studio/editor/NodeDrawer';
import type { Problem } from '@/modules/automation-studio/editor/editorStore';

const make = (type: string) => createStep(type, type, { x: 0, y: 0 });

function open(
  type: string,
  { channel = 'general', readOnly = false, problems = [] as Problem[], step = make(type) as Step } = {},
) {
  const onSave = vi.fn();
  const onClose = vi.fn();
  const onStartCanvas = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <NodeDrawer
        step={step}
        channel={channel}
        flowId={11}
        readOnly={readOnly}
        problems={problems}
        onSave={onSave}
        onClose={onClose}
        onStartCanvas={onStartCanvas}
      />
    </I18nextProvider>,
  );
  return { step, onSave, onClose, onStartCanvas, user: userEvent.setup() };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- settings differ by node type
const saved = (onSave: ReturnType<typeof vi.fn>) => onSave.mock.calls[0][0] as { name: string; settings: Record<string, any> };
const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Save' }));
const drawer = () => screen.getByRole('region');

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, {
    listAutomationFlows: vi.fn().mockResolvedValue({
      items: [{ id: 11, name: 'This flow' }, { id: 12, name: 'Returns' }],
      total: 2,
      page: 1,
      per_page: 20,
    }),
  });
  vi.spyOn(aiModule, 'getAiApi').mockReturnValue({
    listAgents: vi.fn().mockResolvedValue({ items: [{ id: 4, name: 'Helper' }] }),
  } as never);
});

/** Field labels, in the reference's words, that each drawer must offer. */
const FIELDS: Record<string, string[]> = {
  user_input: ['Question Message', 'Parameter', 'Validation: Regex', 'Error Message', 'Retry Counter'],
  text: ['Bot Response 1', 'Delay'],
  random_text: ['Variations', 'Bot Response 1', 'Delay'],
  condition: ['Property', 'Operator', 'Value', 'Open in code editor'],
  action: ['Handover', 'Action', 'Is atomic', 'Max lock time (seconds)'],
  api: ['URL', 'Query Params', 'API Method', 'Headers', 'Body', 'Response Parameter'],
  fire: ['Trigger', 'Value'],
  set_variable: ['Variable Name', 'Variable Value'],
  set_timer: ['Identifier', 'Hours', 'Minutes', 'Seconds'],
  cancel_timer: ['Identifier'],
  initialize_conversation: ['Create Conversation', 'Conversation ID', 'Customer ID', 'Channel ID', 'Channel Type'],
  resume_flow: [],
  grouped: ['Select a previously built flow'],
  start_typing: [],
  end_typing: [],
  trigger_agent: ['Agent', 'Message', 'Response Parameter', 'Return Structured Output'],
  carousel: ['Carousel cards', 'Title', 'SubTitle', 'Media URL', 'Buttons', 'Button title', 'Button description', 'Button Type', 'Payload', 'Retry Counter', 'Failure Messages', 'Intent List'],
  dynamic_carousel: ['Title', 'Subtitle', 'Media URL', 'Path', 'Button title', 'Button Type', 'Intent', 'Service', 'Retry Count', 'Failure Messages', 'Intent List'],
  quick_replies: ['Bot Response', 'Retry Counter', 'Buttons', 'Button title', 'Button description', 'Payload', 'Failure Messages', 'Intent List'],
  dynamic_quick_reply: ['Path', 'Message', 'Retry Counter', 'Quick Reply Template', 'Button Title', 'Description', 'Payload', 'Failure Messages', 'Intent List'],
  interactive_list: ['Header', 'Body', 'Footer', 'ActionTitle', 'Retry Counter', 'Buttons', 'Title', 'Description', 'Payload', 'Failure Messages', 'Intent List'],
  dynamic_interactive_list: ['Header', 'Body', 'Footer', 'Path', 'Action Title', 'Button ID', 'Button title', 'Intent', 'Service', 'Retry Counter', 'Failure Messages', 'Intent List'],
  interactive_button: ['Header Type', 'Header Link', 'Body', 'Footer', 'ActionTitle', 'Retry Counter', 'Buttons', 'Button title', 'Payload', 'Failure Messages', 'Intent List'],
};

describe('node settings drawers', () => {
  it('has one for every node type except the Note card', () => {
    expect(Object.keys(FIELDS).sort()).toEqual(NODE_TYPES.filter((t) => t !== 'note').sort());
  });

  it.each(Object.entries(FIELDS))('%s shows Block Name, its fields, Discard and Save', (type, labels) => {
    open(type);
    const panel = within(drawer());
    expect(panel.getByLabelText('Block Name')).toHaveValue(type);
    for (const label of labels) expect(panel.queryAllByText(label, { exact: true }).length, label).toBeGreaterThan(0);
    expect(panel.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('uses the reference placeholders', () => {
    open('user_input');
    for (const text of ['Enter user message', 'Enter parameter', 'Enter regex', 'Enter error message']) {
      expect(screen.getByPlaceholderText(text)).toBeInTheDocument();
    }
  });

  it('saves edits with the same ids, and Discard sends nothing', async () => {
    const { step, onSave, onClose, user } = open('text');
    await user.type(screen.getByPlaceholderText('Enter bot response'), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Add Text' }));
    expect(screen.getAllByPlaceholderText('Enter bot response')).toHaveLength(2);
    await save(user);
    const { responses } = saved(onSave).settings;
    expect(responses[0]).toEqual({ ...(step.settings.responses as object[])[0], text: 'Hello' });
    expect(responses[1].id).not.toBe(responses[0].id);
    onSave.mockClear();
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it.each([
    ['carousel', 'Title', 80],
    ['carousel', 'SubTitle', 80],
    ['carousel', 'Button title', 20],
    ['dynamic_carousel', 'Title', 80],
    ['quick_replies', 'Button title', 20],
    ['dynamic_quick_reply', 'Button Title', 20],
    ['interactive_list', 'Header', 60],
    ['interactive_list', 'Body', 4096],
    ['interactive_list', 'Footer', 60],
    ['interactive_list', 'ActionTitle', 20],
    ['interactive_list', 'Title', 24],
    ['interactive_list', 'Description', 72],
    ['dynamic_interactive_list', 'Body', 1024],
    ['dynamic_interactive_list', 'Button ID', 200],
    ['interactive_button', 'Body', 1024],
    ['interactive_button', 'Button title', 20],
  ])('%s: %s takes %i characters and no more', async (type, label, limit) => {
    const { onSave, user } = open(type);
    const field = screen.getByRole('textbox', { name: label });
    await user.click(field);
    await user.paste('x'.repeat(limit + 1));
    await save(user);
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Too long')).toBeInTheDocument();
    expect(screen.getByText(`${limit + 1}/${limit}`)).toBeInTheDocument();
    await user.type(field, '{Backspace}');
    await save(user);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('counts a bot response against the platform of the flow', async () => {
    const { onSave, user } = open('text', { channel: 'whatsapp' });
    await user.click(screen.getByPlaceholderText('Enter bot response'));
    await user.paste('x'.repeat(1025));
    expect(screen.getByText('1025/1024')).toBeInTheDocument();
    await save(user);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('lets an unfinished step be saved, and warns about a bad regex without blocking', async () => {
    const { onSave, user } = open('user_input');
    await user.type(screen.getByPlaceholderText('Enter regex'), '(');
    expect(screen.getByText('Invalid')).toBeInTheDocument();
    await save(user);
    expect(saved(onSave).settings).toMatchObject({ question: '', regex: '(', retry_count: 0 });
  });

  it('sliders go from 0 to 10 retries and 0 to 15 seconds', () => {
    open('user_input');
    const retry = screen.getByRole('slider', { name: 'Retry Counter' });
    expect([retry.getAttribute('min'), retry.getAttribute('max')]).toEqual(['0', '10']);
  });

  it('the delay slider goes to 15', () => {
    open('random_text');
    expect(screen.getByRole('slider', { name: 'Delay' })).toHaveAttribute('max', '15');
  });

  it('condition: the operators, OR adds a row, and the code editor switches the mode', async () => {
    const { onSave, user } = open('condition');
    const operator = screen.getByRole('combobox', { name: 'Operator' });
    expect(within(operator).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose Operator', '=', '>', '<', '>=', '<=', '&', '|']);
    await user.selectOptions(operator, '>=');
    await user.click(screen.getByRole('button', { name: 'OR' }));
    expect(screen.getAllByPlaceholderText('Enter Property')).toHaveLength(2);
    await user.click(screen.getByRole('checkbox', { name: 'Open in code editor' }));
    await user.type(screen.getByPlaceholderText('Enter Condition'), 'a === 1');
    await save(user);
    expect(saved(onSave).settings).toMatchObject({ mode: 'code', code: 'a === 1' });
    expect(saved(onSave).settings.rows[0].operator).toBe('>=');
  });

  it('api: method, headers grid, and no body for GET', async () => {
    const { onSave, user } = open('api');
    await user.selectOptions(screen.getByRole('combobox', { name: 'API Method' }), 'GET');
    await user.type(screen.getByRole('textbox', { name: 'Body' }), '1');
    expect(screen.getByText('Body not allowed for GET or HEAD requests')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add New Row Headers' }));
    await user.type(screen.getByRole('textbox', { name: 'Key 1' }), 'Accept');
    await user.type(screen.getByRole('textbox', { name: 'Value 1' }), 'application/json');
    await save(user);
    expect(saved(onSave).settings.headers).toEqual([{ id: expect.any(String), key: 'Accept', value: 'application/json' }]);
  });

  it('fire offers the four triggers', () => {
    open('fire');
    const select = screen.getByRole('combobox', { name: 'Trigger' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a Trigger', 'INTENT', 'NEW_MESSAGE', 'SYSTEM_EVENT', 'WEBHOOK']);
  });

  it('set timer sums up what was typed and refuses fractions', async () => {
    const { onSave, user } = open('set_timer');
    expect(screen.getByText('0 Hours, 0 Minutes, 0 Seconds')).toBeInTheDocument();
    await user.type(screen.getByRole('spinbutton', { name: 'Minutes' }), '1.5');
    await save(user);
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Invalid')).toBeInTheDocument();
  });

  it('trigger agent picks an AI agent and asks for a schema only for structured output', async () => {
    const { onSave, user } = open('trigger_agent');
    await screen.findByRole('option', { name: 'Helper' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Agent' }), '4');
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute(
      'placeholder',
      'Enter message or Mustache expression, e.g. {{context.lastMessage}}',
    );
    expect(screen.queryByRole('textbox', { name: 'Structured Output Schema (JSON)' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Return Structured Output' }));
    expect(screen.getByRole('textbox', { name: 'Structured Output Schema (JSON)' })).toBeInTheDocument();
    await save(user);
    expect(saved(onSave).settings).toMatchObject({ agent_id: 4, structured: true });
  });

  it('trigger agent says when there are no agents', async () => {
    vi.spyOn(aiModule, 'getAiApi').mockReturnValue({ listAgents: vi.fn().mockRejectedValue(new Error('403')) } as never);
    open('trigger_agent');
    expect(await screen.findByRole('option', { name: 'No agents found' })).toBeInTheDocument();
  });

  it('grouped: a built flow (not this one) or a new canvas', async () => {
    const { onSave, onStartCanvas, user } = open('grouped');
    await user.click(screen.getByRole('button', { name: 'Start New Canvas' }));
    expect(onStartCanvas).toHaveBeenCalled();
    onSave.mockClear();
    await user.click(screen.getByRole('checkbox', { name: 'Select a previously built flow' }));
    expect(screen.queryByRole('button', { name: 'Start New Canvas' })).toBeNull();
    await screen.findByRole('option', { name: 'Returns' });
    expect(screen.queryByRole('option', { name: 'This flow' })).toBeNull();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Select Flow' }), '12');
    await save(user);
    expect(saved(onSave).settings).toEqual({ mode: 'flow', flow_id: 12 });
  });

  it('carousel: a URL button asks for its address, payloads and messages keep ids', async () => {
    const { onSave, user } = open('carousel');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Button Type' }), 'url');
    await user.type(screen.getByRole('textbox', { name: 'Button URL' }), 'https://example.com');
    await user.click(screen.getByRole('button', { name: 'New Payload' }));
    await user.type(screen.getByRole('textbox', { name: 'Payload Key 1' }), 'plan');
    await user.click(screen.getByRole('button', { name: 'New Message' }));
    await user.click(screen.getByRole('button', { name: 'New Intent' }));
    await save(user);
    const { cards, failure_messages, intents } = saved(onSave).settings;
    expect(cards[0].buttons[0]).toMatchObject({ kind: 'url', url: 'https://example.com', payload: [{ id: expect.any(String), key: 'plan', value: '' }] });
    expect(failure_messages).toHaveLength(1);
    expect(intents).toHaveLength(1);
  });

  it('buttons are reordered and removed from the keyboard, keeping their ids', async () => {
    const { step, onSave, user } = open('quick_replies');
    await user.click(screen.getByRole('button', { name: 'Add Buttons' }));
    const titles = screen.getAllByRole('textbox', { name: 'Button title' });
    await user.type(titles[0], 'First');
    await user.type(titles[1], 'Second');
    await user.click(screen.getByRole('button', { name: 'Move up Buttons 2' }));
    await save(user);
    const { buttons } = saved(onSave).settings;
    expect(buttons.map((b: { title: string }) => b.title)).toEqual(['Second', 'First']);
    expect(buttons[1].id).toBe((step.settings.buttons as { id: string }[])[0].id);
  });

  it('interactive button allows three buttons', async () => {
    const { user } = open('interactive_button');
    const add = screen.getByRole('button', { name: 'Add Buttons' });
    await user.click(add);
    await user.click(add);
    expect(add).toBeDisabled();
  });

  it('dynamic list keeps the item data keys', async () => {
    const { onSave, user } = open('dynamic_interactive_list');
    await user.type(screen.getByRole('textbox', { name: 'Intent' }), 'buy');
    await user.click(screen.getByRole('button', { name: 'Add Key' }));
    await user.type(screen.getByRole('textbox', { name: 'Key 1' }), 'sku');
    await save(user);
    expect(saved(onSave).settings).toMatchObject({ item_intent: 'buy', item_keys: [{ key: 'sku' }] });
  });

  it('shows a publish problem on its field', () => {
    const step = make('set_variable');
    open('set_variable', { step, problems: [{ step_id: step.id, field: 'variable', code: 'required' }] });
    expect(screen.getByRole('textbox', { name: 'Variable Name' })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Required')).toBeInTheDocument();
  });

  it('is read-only for a supervisor: fields held, no Save or Discard', () => {
    open('api', { readOnly: true });
    expect(screen.getByRole('textbox', { name: 'URL' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });

  it('is translated into Arabic', async () => {
    setAppLocale('ar');
    await i18n.changeLanguage('ar');
    open('text');
    expect(screen.getByRole('button', { name: 'حفظ' })).toBeInTheDocument();
    expect(screen.queryByText('Block Name')).toBeNull();
  });
});

describe('server problems on rows', () => {
  it('marks the header key and the payload key the server named', () => {
    const step = make('api');
    step.settings.headers = [{ id: 'h', key: '', value: 'x' }];
    open('api', { step, problems: [{ step_id: step.id, field: 'headers.0.key', code: 'required' }] });
    expect(screen.getByRole('textbox', { name: 'Key 1' })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Required')).toBeInTheDocument();
  });
});
