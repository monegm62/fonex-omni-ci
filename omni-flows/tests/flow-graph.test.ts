/** S3: the node catalogue, what a Save accepts, and what a publish reports. */
import { describe, expect, it } from 'vitest';
import type { OmniRole } from '../src/auth.js';
import { setupApp } from './helpers/auth.js';
import { createFakeDb, expectTenantScoped, type Responder } from './helpers/fake-db.js';
import { around, edge, graph, step, uid } from './helpers/graph.js';
import { NODE_CASES } from './helpers/nodes.js';

const NOW = new Date('2026-12-22T10:00:00Z');
const flow = {
  id: '7', account_id: '1', category_id: '3', category_name: 'Sales', name: 'Welcome', description: '',
  type: 'general', version_label: '1.0', active: false, source: 'studio',
  draft: {} as object, draft_configurations: {}, draft_configuration_schema: [], draft_translations: {},
  draft_revision: 4, live_version_id: null, last_run_at: null, created_at: NOW, updated_at: NOW,
};
const version = { id: '31', number: 3, version_label: '1.0', published_by: '101', published_at: NOW };

async function studio(draft: object = {}, over: Partial<typeof flow> = {}, respond: Responder = () => undefined) {
  const stored = { ...flow, draft, ...over };
  const fake = createFakeDb((q) => {
    const given = respond(q);
    if (given) return given;
    if (q.sql.includes('max(')) return [{ last: 2 }];
    if (q.sql.startsWith('insert into "omni_flows"."flow_versions"')) return [version];
    if (q.sql.includes('"omni_flows"."flow_triggers"')) return [];
    if (q.sql.includes('"omni_flows"."flows"')) return [stored];
    return [];
  });
  const { app, headersFor, audited } = await setupApp({ db: fake.db });
  const call = async (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object, role: OmniRole = 'admin') =>
    app.inject({ method, url, headers: await headersFor(role, 1), payload });
  const save = (draftBody: unknown) => call('PUT', '/v1/flows/7/draft', { draft_revision: 4, draft: draftBody });
  const publish = () => call('POST', '/v1/flows/7/publish', { draft_revision: 4, activate: false });
  return { ...fake, call, save, publish, audited };
}

const problemsOf = async (draft: object, over: Partial<typeof flow> = {}, respond?: Responder) => {
  const res = await (await studio(draft, over, respond)).publish();
  if (res.statusCode === 201) return [];
  expect(res.statusCode, res.body).toBe(422);
  expect(res.json().error).toBe('flow_format_error');
  return res.json().problems as Array<{ step_id: string | null; field: string; code: string }>;
};

const PALETTE = [
  'user_input', 'text', 'random_text', 'condition', 'action', 'api', 'fire', 'set_variable', 'set_timer',
  'cancel_timer', 'initialize_conversation', 'resume_flow', 'grouped', 'start_typing', 'end_typing',
  'trigger_agent', 'carousel', 'dynamic_carousel', 'quick_replies', 'dynamic_quick_reply',
  'interactive_list', 'dynamic_interactive_list', 'interactive_button', 'note',
];
const WHATSAPP_ONLY = ['interactive_list', 'dynamic_interactive_list', 'interactive_button'];

describe('an Action step that hands over (B2)', () => {
  it('publishes without code, and still needs code without it', async () => {
    expect(await problemsOf(around('action', { handover: true }))).toEqual([]);
    expect(await problemsOf(around('action', { handover: false }))).toEqual([{ step_id: 'n', field: 'code', code: 'required' }]);
  });
});

describe('GET /v1/platforms/{type}/steps', () => {
  it.each([
    ['web_chat', 21], ['facebook', 21], ['whatsapp', 24], ['general', 24],
  ])('%s offers %i nodes in palette order', async (type, count) => {
    const { call, log } = await studio();
    const res = await call('GET', `/v1/platforms/${type}/steps`, undefined, 'supervisor');
    expect(res.statusCode, res.body).toBe(200);
    const types = res.json().items.map((i: { type: string }) => i.type);
    expect(types).toEqual(count === 24 ? PALETTE : PALETTE.filter((t) => !WHATSAPP_ONLY.includes(t)));
    expect(log).toEqual([]);
  });

  it('carries the reference texts and the limits of the channel', async () => {
    const { call } = await studio();
    const items = (await call('GET', '/v1/platforms/whatsapp/steps')).json().items as Array<{
      type: string; name: string; description: string; category: string; limits: Record<string, number>;
    }>;
    const byType = Object.fromEntries(items.map((i) => [i.type, i]));
    expect(byType.random_text).toMatchObject({
      name: 'Random Text', category: 'ACTION',
      description: 'Choose and display a random text from a set of options',
      limits: { 'variations.*.text': 1024, 'variations.*.delay': 15 },
    });
    expect(byType.dynamic_quick_reply.name).toBe('Dynamic QuickReply');
    expect(byType.interactive_button.limits).toMatchObject({ buttons: 3, 'buttons.*.title': 20, body: 1024, retry_count: 10 });
    expect(byType.interactive_list.limits).toMatchObject({ body: 4096, 'rows.*.title': 24, 'rows.*.description': 72 });
    expect(byType.text.limits).not.toHaveProperty('responses.*.id');
  });

  it('refuses an agent and an unknown channel', async () => {
    const { call } = await studio();
    expect((await call('GET', '/v1/platforms/general/steps', undefined, 'agent')).statusCode).toBe(403);
    expect((await call('GET', '/v1/platforms/voice/steps')).statusCode).toBe(404);
  });
});

const typed = Object.entries(NODE_CASES);

describe.each(typed)('node %s', (type, node) => {
  it('saves and publishes when complete, on each of its ports', async () => {
    for (const port of node.ports) {
      const draft = around(type, node.valid, port);
      if (type === 'grouped') {
        draft.steps[1] = step('n', type, node.valid, { steps: [step('gs', 'start'), step('gt', 'end_typing')], edges: [edge('gs', 'gt')] });
      }
      const { save, publish } = await studio(draft);
      const saved = await save(draft);
      expect(saved.statusCode, saved.body).toBe(200);
      const published = await publish();
      expect(published.statusCode, published.body).toBe(201);
    }
  });

  it('saves unfinished', async () => {
    const { save } = await studio();
    expect((await save(graph([step('n', type, {})], []))).statusCode).toBe(200);
  });

  it('refuses a port it does not have', async () => {
    const { save, log } = await studio();
    const wrong = node.ports.includes('out') ? 'true' : 'out';
    const res = await save(around(type, node.valid, wrong));
    expect(res.statusCode, res.body).toBe(422);
    expect(log).toEqual([]);
  });

  it.skipIf(!node.over)('refuses a value past its limit', async () => {
    const { save, log } = await studio();
    const res = await save(around(type, node.over!.settings));
    expect(res.statusCode, res.body).toBe(422);
    expect(log).toEqual([]);
    expect(await problemsOf(around(type, node.over!.settings))).toContainEqual({
      step_id: 'n', field: node.over!.field, code: node.over!.code,
    });
  });
});

describe('save: shape, ids and ports', () => {
  const two = [step('s', 'start'), step('n', 'text')];

  it.each<[string, object]>([
    ['two starts on one canvas', graph([step('a', 'start'), step('b', 'start')], [])],
    ['an edge into start', graph(two, [edge('n', 's')])],
    ['an edge into a note', graph([...two, step('m', 'note')], [edge('n', 'm')])],
    ['an edge out of a note', graph([...two, step('m', 'note')], [edge('m', 'n')])],
    ['two edges from one port', graph([...two, step('t', 'text')], [edge('s', 'n'), edge('s', 't')])],
    ['a repeated edge id', graph([...two, step('t', 'text')], [edge('s', 'n'), { ...edge('n', 't'), id: 's-out-n' }])],
    ['a source_port that is not text', graph(two, [{ ...edge('s', 'n'), source_port: 1 }])],
    ['an edge across canvases', graph([...two, step('g', 'grouped', {}, { steps: [step('in', 'text')], edges: [] })], [edge('n', 'in')])],
    ['steps on a step that is not grouped', graph([step('n', 'text', {}, { steps: [], edges: [] })], [])],
    ['width on a step that is not a note', graph([step('n', 'text', {}, { width: 10 })], [])],
    ['a position that is not a point', graph([step('n', 'text', {}, { position: { x: 'a' } })], [])],
    ['a name that is too long', graph([step('n', 'text', {}, { name: 'x'.repeat(121) })], [])],
    ['settings that are not an object', graph([{ id: 'n', type: 'text', settings: [] }], [])],
    ['a viewport that is not a view', { steps: [], edges: [], viewport: { x: 0, y: 0, zoom: 'a' } }],
    ['a repeated option id', graph([step('n', 'quick_replies', { buttons: [{ id: uid(1) }], failure_messages: [{ id: uid(1) }] })], [])],
    ['an option without an id', graph([step('n', 'quick_replies', { buttons: [{ title: 'a' }] })], [])],
    ['a URL button as a port', graph([step('n', 'carousel', { cards: [{ id: uid(1), buttons: [{ id: uid(2), kind: 'url' }] }] }), step('t', 'text')], [edge('n', 't', `option:${uid(2)}`)])],
  ])('refuses %s', async (_what, draft) => {
    const { save, log } = await studio();
    const res = await save(draft);
    expect(res.statusCode, res.body).toBe(422);
    expect(log).toEqual([]);
  });

  it('counts the characters of a block name, not UTF-16 units', async () => {
    const named = (n: number) => graph([step('n', 'text', {}, { name: '\u{1F600}'.repeat(n) })], []);
    expect((await (await studio()).save(named(120))).statusCode).toBe(200);
    expect((await (await studio()).save(named(121))).json().problems).toEqual([
      { step_id: 'n', field: 'name', code: 'too_long' },
    ]);
  });

  it.each<[string, object]>([
    ['a draft with nothing in it', {}],
    ['empty lists', { steps: [], edges: [] }],
    ['a note with a size', graph([step('m', 'note', { title: 'a', comment: 'b' }, { width: 200, height: 100 })], [])],
  ])('keeps %s working', async (_what, draft) => {
    const { save } = await studio();
    const res = await save(draft);
    expect(res.statusCode, res.body).toBe(200);
  });
});

describe('save errors', () => {
  it('lists every problem in the shape publish uses, so the editor can mark the steps', async () => {
    const { save, log } = await studio();
    const res = await save(
      graph([step('a', 'quick_replies', { header: 'x' }), step('b', 'user_input', { retry_count: 11 })], []),
    );
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({
      error: 'flow_format_error',
      message: 'The header of step a is invalid',
      problems: [
        { step_id: 'a', field: 'header', code: 'invalid' },
        { step_id: 'b', field: 'retry_count', code: 'invalid' },
      ],
    });
    expect(log).toEqual([]);
  });
});

describe('publish checks', () => {
  const problem = (step_id: string | null, field: string, code: string) => ({ step_id, field, code });

  it('needs a start with an edge', async () => {
    expect(await problemsOf({})).toEqual([problem(null, 'start', 'required')]);
    expect(await problemsOf(graph([step('s', 'start')], []))).toEqual([problem('s', 'edges', 'not_connected')]);
  });

  it('reports steps nobody can reach, but not notes', async () => {
    const draft = graph([step('s', 'start'), step('a', 'end_typing'), step('lost', 'end_typing'), step('m', 'note')], [edge('s', 'a')]);
    expect(await problemsOf(draft)).toEqual([problem('lost', 'edges', 'not_reachable')]);
  });

  it.each<[string, Record<string, unknown>, string[]]>([
    ['user_input', {}, ['question', 'parameter']],
    ['text', {}, ['responses']],
    ['text', { responses: [{ id: uid(1), text: ' ' }] }, ['responses.0.text']],
    ['random_text', { variations: [] }, ['variations']],
    ['condition', {}, ['rows']],
    ['condition', { mode: 'code', code: '' }, ['code']],
    ['api', {}, ['url', 'method']],
    ['fire', {}, ['trigger_key', 'trigger_value']],
    ['set_variable', {}, ['variable']],
    ['set_timer', { identifier: 'a' }, ['seconds']],
    ['cancel_timer', {}, ['identifier']],
    ['initialize_conversation', {}, ['conversation_id']],
    ['initialize_conversation', { create: true }, ['customer_id', 'channel_id', 'channel_type']],
    ['grouped', { mode: 'flow' }, ['flow_id']],
    ['trigger_agent', { structured: true }, ['agent_id', 'message', 'structured_schema']],
    ['carousel', { cards: [{ id: uid(1), buttons: [{ id: uid(2), kind: 'url' }] }] }, ['cards.0.title', 'cards.0.buttons.0.title', 'cards.0.buttons.0.url']],
    ['dynamic_carousel', {}, ['title', 'path']],
    ['dynamic_carousel', { title: 't', path: 'p', buttons: [{ id: uid(1), title: 'a', kind: 'url' }] }, ['buttons.0.url']],
    ['quick_replies', {}, ['message', 'buttons']],
    ['dynamic_quick_reply', {}, ['path', 'message', 'button.title']],
    ['interactive_list', {}, ['body', 'action_title', 'rows']],
    ['dynamic_interactive_list', {}, ['body', 'path', 'action_title', 'button.id', 'button.title']],
    ['interactive_button', { header_type: 'image' }, ['body', 'buttons', 'header_link']],
  ])('%s %j needs its fields', async (type, settings, fields) => {
    expect(await problemsOf(around(type, settings))).toEqual(fields.map((f) => problem('n', f, 'required')));
  });

  const regexProblems = (regex: string) => problemsOf(around('user_input', { question: 'q', parameter: 'p', regex }));

  it.each(['a(?=b)', 'a(?!b)', '(?<=a)b', '(?<!a)b', '(a)\\1', '(?<x>a)\\k<x>'])(
    'refuses %s, which a linear-time engine cannot run',
    async (regex) => {
      expect(await regexProblems(regex)).toEqual([problem('n', 'regex', 'invalid')]);
    },
  );

  it.each(['\\(?=', '[(?=]', '(?:a)(?<x>b)', 'a\\\\1', '\\d+\\.[\\]]'])('accepts %s', async (regex) => {
    expect(await regexProblems(regex)).toEqual([]);
  });

  it('asks for a header value that is still the export mask', async () => {
    const headers = [{ id: 'a', key: 'Accept', value: 'json' }, { id: 'b', key: 'Authorization', value: '••••' }];
    const draft = around('api', { url: 'https://example.com', method: 'GET', headers });
    expect(await problemsOf(draft)).toEqual([problem('n', 'headers.1.value', 'required')]);
  });

  it('asks for any other value the export hid, wherever it stands', async () => {
    const body = '{"note": "Bearer ••••"}';
    const headers = [{ id: 'a', key: 'X-Partner', value: 'Bearer ••••' }];
    const draft = around('api', { url: 'https://example.com', method: 'POST', body, headers });
    expect(await problemsOf(draft)).toEqual([problem('n', 'headers.0.value', 'required'), problem('n', 'body', 'required')]);
    expect(await problemsOf(around('action', { code: 'const key = "Bearer ••••"' }))).toEqual([problem('n', 'code', 'required')]);
  });

  it('reads a flow once, however many steps point at it', async () => {
    const group = (id: string) => step(id, 'grouped', { mode: 'flow', flow_id: 9 });
    const draft = graph([step('s', 'start'), group('a'), group('b')], [edge('s', 'a'), edge('a', 'b')]);
    const back = graph([step('g', 'grouped', { mode: 'flow', flow_id: 7 })], []);
    const { publish, log } = await studio(draft, {}, (q) =>
      q.sql.includes('left join "omni_flows"."flow_versions"') ? [{ graph: back }] : undefined,
    );
    expect((await publish()).json().problems).toEqual([problem('a', 'flow_id', 'cycle'), problem('b', 'flow_id', 'cycle')]);
    expect(log.filter((q) => q.sql.includes('left join "omni_flows"."flow_versions"'))).toHaveLength(1);
  });

  it('takes a card URL button that has its url', async () => {
    const button = { id: uid(2), title: 'a', kind: 'url', url: 'https://example.com' };
    const draft = around('carousel', { cards: [{ id: uid(1), title: 'c', buttons: [button] }] });
    expect(await problemsOf(draft)).toEqual([]);
  });

  it('refuses a body on GET', async () => {
    const draft = around('api', { url: 'https://example.com', method: 'GET', body: '{}' });
    expect(await problemsOf(draft)).toEqual([problem('n', 'body', 'not_allowed')]);
  });

  it('checks a regex and a schema without running them', async () => {
    const bad = around('user_input', { question: 'q', parameter: 'p', regex: '(' });
    expect(await problemsOf(bad)).toEqual([problem('n', 'regex', 'invalid')]);
    // Catastrophic if ever matched; compiling it is harmless.
    expect(await problemsOf(around('user_input', { question: 'q', parameter: 'p', regex: '^(a+)+$' }))).toEqual([]);
    const agent = { agent_id: 1, message: 'm', structured: true };
    const deep = '{"not":'.repeat(3_000) + '{}' + '}'.repeat(3_000);
    for (const structured_schema of ['{', '[]', '{"type":"wrong"}', deep]) {
      expect(await problemsOf(around('trigger_agent', { ...agent, structured_schema }))).toEqual([
        problem('n', 'structured_schema', 'invalid'),
      ]);
    }
  });

  it('allows only the node types of the channel, and no engine-only jump', async () => {
    const list = around('interactive_list', NODE_CASES.interactive_list.valid);
    expect(await problemsOf(list, { type: 'web_chat' })).toEqual([problem('n', 'type', 'not_allowed')]);
    expect(await problemsOf(around('jump', {}))).toEqual([problem('n', 'type', 'not_allowed')]);
  });

  it('applies the message limit of the channel', async () => {
    const long = (n: number) => around('text', { responses: [{ id: uid(1), text: 'x'.repeat(n), delay: 0 }] });
    const tooLong = [problem('n', 'responses.0.text', 'too_long')];
    expect(await problemsOf(long(3_000))).toEqual([]);
    expect(await problemsOf(long(1_025), { type: 'whatsapp' })).toEqual(tooLong);
    expect(await problemsOf(long(2_001), { type: 'facebook' })).toEqual(tooLong);
  });

  it('checks the canvas inside a group, only in canvas mode', async () => {
    const inner = { steps: [step('gs', 'start'), step('gt', 'text')], edges: [edge('gs', 'gt')] };
    const group = (mode: string, flow_id: number | null) =>
      graph([step('s', 'start'), step('g', 'grouped', { mode, flow_id }, inner)], [edge('s', 'g')]);
    expect(await problemsOf(group('canvas', null))).toEqual([problem('gt', 'responses', 'required')]);
    const empty = graph([step('s', 'start'), step('g', 'grouped', { mode: 'canvas' })], [edge('s', 'g')]);
    expect(await problemsOf(empty)).toEqual([problem('g', 'start', 'required')]);
    const other: Responder = (q) => (q.sql.includes('left join "omni_flows"."flow_versions"') ? [{ graph: null }] : undefined);
    expect(await problemsOf(group('flow', 9), {}, other)).toEqual([]);
  });

  it('needs a grouped flow of this workspace that does not lead back', async () => {
    const group = (flow_id: number) => graph([step('s', 'start'), step('g', 'grouped', { mode: 'flow', flow_id })], [edge('s', 'g')]);
    const back = group(7);
    expect(await problemsOf(group(7))).toEqual([problem('g', 'flow_id', 'cycle')]);
    const referenced = (graphs: Record<string, object | null>): Responder => (q) => {
      if (!q.sql.includes('left join "omni_flows"."flow_versions"')) return undefined;
      const id = q.params.find((p) => typeof p === 'string') as string;
      return id in graphs ? [{ graph: graphs[id] }] : [];
    };
    expect(await problemsOf(group(9), {}, referenced({}))).toEqual([problem('g', 'flow_id', 'not_found')]);
    expect(await problemsOf(group(9), {}, referenced({ 9: back }))).toEqual([problem('g', 'flow_id', 'cycle')]);
    expect(await problemsOf(group(9), {}, referenced({ 9: group(10), 10: back }))).toEqual([problem('g', 'flow_id', 'cycle')]);
    // A loop that does not pass through this flow ends the walk.
    expect(await problemsOf(group(9), {}, referenced({ 9: group(10), 10: group(9) }))).toEqual([]);

    const { publish, log } = await studio(group(9), {}, referenced({ 9: null }));
    expect((await publish()).statusCode).toBe(201);
    expectTenantScoped(log.filter((q) => !q.sql.includes('pg_advisory_xact_lock')), 1);
  });
});
