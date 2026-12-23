import { describe, expect, it } from 'vitest';
import {
  NODE_TYPES,
  arrange,
  checkSettings,
  createStep,
  duplicateStep,
  emptyDraft,
  normalizeField,
  outputPorts,
  pruneEdges,
  uuid,
  type Edge,
  type Step,
} from '@/modules/automation-studio/editor/graph';

const at = { x: 0, y: 0 };
const ports = (step: Step) => outputPorts(step).map((p) => p.id);
const edge = (source: string, source_port: string, target = 'x'): Edge => ({ id: uuid(), source, target, source_port });

describe('flow graph rules', () => {
  it('makes unique ids without a secure context', () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const a = uuid();
      expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(uuid()).not.toBe(a);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: original, configurable: true });
    }
  });

  it('adds exactly one Start to an empty draft and leaves an existing one alone', () => {
    const draft = emptyDraft(undefined);
    expect(draft.steps.map((s) => s.type)).toEqual(['start']);
    expect(draft.steps[0].id).not.toBe('start');
    const again = emptyDraft(draft);
    expect(again.steps).toBe(draft.steps);
  });

  it('gives every palette type the settings of the contract', () => {
    expect(NODE_TYPES).toHaveLength(24);
    const keys = Object.fromEntries(NODE_TYPES.map((type) => [type, Object.keys(createStep(type, 'n', at).settings).sort()]));
    const tail = ['failure_messages', 'intents', 'retry_count'];
    const sorted = (...list: string[]) => list.sort();
    expect(keys).toEqual({
      user_input: sorted('question', 'parameter', 'regex', 'error_message', 'retry_count'),
      text: ['responses'],
      random_text: ['variations'],
      condition: sorted('mode', 'rows', 'code'),
      action: sorted('code', 'atomic', 'max_lock_seconds'),
      api: sorted('swagger_url', 'url', 'method', 'query', 'headers', 'body', 'response_parameter'),
      fire: sorted('trigger_key', 'trigger_value'),
      set_variable: sorted('variable', 'value'),
      set_timer: sorted('identifier', 'hours', 'minutes', 'seconds'),
      cancel_timer: ['identifier'],
      initialize_conversation: sorted('create', 'conversation_id', 'customer_id', 'channel_id', 'channel_type'),
      resume_flow: [],
      grouped: sorted('mode', 'flow_id'),
      start_typing: [],
      end_typing: [],
      trigger_agent: sorted('agent_id', 'message', 'response_parameter', 'structured', 'structured_schema'),
      carousel: sorted('cards', ...tail),
      dynamic_carousel: sorted('title', 'subtitle', 'media_url', 'path', 'buttons', 'item_intent', 'item_service', 'item_keys', ...tail),
      quick_replies: sorted('message', 'buttons', ...tail),
      dynamic_quick_reply: sorted('path', 'message', 'button', ...tail),
      interactive_list: sorted('header', 'body', 'footer', 'action_title', 'rows', ...tail),
      dynamic_interactive_list: sorted('header', 'body', 'footer', 'path', 'action_title', 'button', 'item_intent', 'item_service', 'item_keys', ...tail),
      interactive_button: sorted('header_type', 'header_link', 'body', 'footer', 'action_title', 'buttons', ...tail),
      note: sorted('title', 'comment'),
    });
    expect(createStep('note', 'Note', at)).toMatchObject({ width: expect.any(Number), height: expect.any(Number) });
    expect(createStep('action', 'Action', at).settings.max_lock_seconds).toBe(10);
  });

  it('names the output ports of each kind of step', () => {
    expect(ports(createStep('text', 't', at))).toEqual(['out']);
    expect(ports(createStep('note', 'n', at))).toEqual([]);
    expect(ports(createStep('condition', 'c', at))).toEqual(['true', 'false']);
    expect(ports(createStep('user_input', 'u', at))).toEqual(['out', 'failure']);
    expect(ports(createStep('dynamic_carousel', 'd', at))).toEqual(['out', 'failure']);
    expect(ports(createStep('dynamic_quick_reply', 'd', at))).toEqual(['out', 'failure']);
    expect(ports(createStep('dynamic_interactive_list', 'd', at))).toEqual(['out', 'failure']);
    const option = (id: string, extra: object = {}) => ({ id, title: id, description: '', payload: [], ...extra });
    const quick = createStep('quick_replies', 'q', at);
    quick.settings.buttons = [option('a'), option('b')];
    expect(ports(quick)).toEqual(['option:a', 'option:b', 'failure']);
    const list = createStep('interactive_list', 'l', at);
    list.settings.rows = [option('r')];
    expect(ports(list)).toEqual(['option:r', 'failure']);
    const carousel = createStep('carousel', 'c', at);
    carousel.settings.cards = [
      { id: 'card', title: '', subtitle: '', media_url: '', buttons: [option('f', { kind: 'flow', url: '' }), option('u', { kind: 'url', url: 'https://example.com' })] },
    ];
    expect(ports(carousel)).toEqual(['option:f', 'failure']);
  });

  it('drops the edges of ports that no longer exist', () => {
    const step = createStep('quick_replies', 'q', at);
    const [first] = step.settings.buttons as { id: string }[];
    const kept = [edge(step.id, `option:${first.id}`), edge(step.id, 'failure'), edge('other', 'out')];
    expect(pruneEdges(step, [...kept, edge(step.id, 'option:gone')])).toEqual(kept);
    const same = [edge('other', 'out')];
    expect(pruneEdges(step, same)).toBe(same);
  });

  it('duplicates a step with new ids for the step and every option, card and row', () => {
    const step = createStep('carousel', 'c', at);
    step.settings.intents = [{ id: 'i1', text: 'hi' }];
    const copy = duplicateStep(step);
    expect(copy.id).not.toBe(step.id);
    expect(copy.position).not.toEqual(step.position);
    const ids = (s: Step) => JSON.stringify(s.settings).match(/"id":"[^"]*"/g)!;
    expect(ids(copy)).toHaveLength(ids(step).length);
    expect(ids(copy).filter((id) => ids(step).includes(id))).toEqual([]);
    // The typed "Button ID" of a dynamic list is data, not an identity.
    const dynamic = createStep('dynamic_interactive_list', 'd', at);
    dynamic.settings.button = { id: 'sku', title: '', description: '', payload: [] };
    expect((duplicateStep(dynamic).settings.button as { id: string }).id).toBe('sku');
  });

  it('refuses over-long text and out-of-range numbers, and only warns about regex and JSON', () => {
    const carousel = createStep('carousel', 'c', at);
    (carousel.settings.cards as { title: string }[])[0].title = 'x'.repeat(81);
    expect(checkSettings(carousel, 'facebook')).toEqual([{ path: 'cards.0.title', code: 'too_long', blocking: true }]);
    (carousel.settings.cards as { title: string }[])[0].title = 'x'.repeat(80);
    expect(checkSettings(carousel, 'facebook')).toEqual([]);

    const text = createStep('text', 't', at);
    (text.settings.responses as { text: string; delay: number }[])[0].text = 'x'.repeat(1025);
    expect(checkSettings(text, 'whatsapp')[0]).toMatchObject({ path: 'responses.0.text', code: 'too_long' });
    expect(checkSettings(text, 'facebook')).toEqual([]);

    const timer = createStep('set_timer', 't', at);
    timer.settings.minutes = 1.5;
    timer.settings.seconds = -1;
    expect(checkSettings(timer, 'general').map((e) => e.path)).toEqual(['minutes', 'seconds']);

    const input = createStep('user_input', 'u', at);
    input.settings.regex = '(';
    expect(checkSettings(input, 'general')).toEqual([{ path: 'regex', code: 'invalid', blocking: false }]);

    const agent = createStep('trigger_agent', 'a', at);
    agent.settings.structured = true;
    agent.settings.structured_schema = '{';
    expect(checkSettings(agent, 'general')).toEqual([{ path: 'structured_schema', code: 'invalid', blocking: false }]);

    const buttons = createStep('interactive_button', 'b', at);
    buttons.settings.buttons = [1, 2, 3, 4].map((n) => ({ id: String(n), title: '', description: '', payload: [] }));
    expect(checkSettings(buttons, 'whatsapp')).toEqual([{ path: 'buttons', code: 'too_many', blocking: true }]);
  });

  it('reads a problem field however it is written', () => {
    expect(normalizeField('settings.cards[0].buttons[1].title')).toBe('cards.0.buttons.1.title');
    expect(normalizeField('cards.0.title')).toBe('cards.0.title');
    expect(normalizeField(undefined)).toBe('');
  });

  it('arranges steps in columns by distance from Start, loops included', () => {
    const start = createStep('start', 'Start', at);
    const a = createStep('text', 'a', at);
    const b = createStep('condition', 'b', at);
    const c = createStep('text', 'c', at);
    const note = createStep('note', 'Note', { x: 7, y: 9 });
    const edges = [
      edge(start.id, 'out', a.id),
      edge(a.id, 'out', b.id),
      edge(b.id, 'true', c.id),
      edge(b.id, 'false', a.id),
    ];
    const lonely = createStep('text', 'lonely', at);
    const out = arrange([start, a, b, c, note, lonely], edges);
    const x = (s: Step) => out.find((o) => o.id === s.id)!.position.x;
    expect(x(start)).toBeLessThan(x(a));
    expect(x(a)).toBeLessThan(x(b));
    expect(x(b)).toBeLessThan(x(c));
    expect(out.find((o) => o.id === note.id)).toBe(note);
    const spots = out.filter((s) => s.type !== 'note').map((s) => `${s.position.x}:${s.position.y}`);
    expect(new Set(spots).size).toBe(spots.length);
  });
});
