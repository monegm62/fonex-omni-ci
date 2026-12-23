/** An engine with a fake clock, seeded random and fakes of everything outside it. */
import { createCodeRunner, type CodeSandbox } from '../../src/code/index.js';
import { Engine, type DispatchInput } from '../../src/engine/engine.js';
import { createSandboxRunner } from '../../src/engine/sandbox-runner.js';
import { CoreError, type ReleaseInput, type AgentCaller, type CodeRunner, type CoreClient, type EngineDeps } from '../../src/engine/ports.js';
import type { Channel, Item } from '../../src/engine/types.js';
import { MemoryStore, type FlowSeed, type TableRow } from './memory-store.js';

export interface WorldOptions {
  flows: FlowSeed[];
  tables?: Record<string, Record<string, TableRow[]>>;
  settings?: Partial<MemoryStore['saved']>;
  channel?: Channel;
  language?: string;
  random?: number[];
  http?: Array<{ status: number; body?: string; headers?: Record<string, string>; error?: string }>;
  agent?: Array<Awaited<ReturnType<AgentCaller['call']>>>;
  /** Answers of the code runner, in order: an object for actions, a boolean for conditions. */
  code?: Array<Record<string, unknown> | boolean | 'throw' | 'handover'>;
  /** The real sandbox, without bubblewrap, instead of `code`; `off` is a service without one. */
  sandbox?: 'local' | 'off';
  /** The workspace's functions: name → body. */
  functions?: Record<string, string>;
}

export const START = new Date('2027-01-01T00:00:00Z');

export function createWorld(options: WorldOptions) {
  const store = new MemoryStore();
  store.flows = options.flows;
  store.clock = () => new Date(now);
  store.tables = options.tables ?? {};
  Object.assign(store.saved, options.settings);

  let now = START.getTime();
  const sent: Array<{ batchId: string; items: Item[]; systemEvent?: string }> = [];
  const seen = new Map<string, string>();
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
  const actions: Array<{ actionId: string; key: string; systemEvent?: string }> = [];
  const logs: string[] = [];
  const wakes: Date[] = [];
  const timerJobs: Array<{ id: number; at: Date }> = [];
  const agentCalls: string[] = [];
  const failures: { messages: Array<CoreError | 'crash-before' | 'crash-after'>; release: CoreError[] } = {
    messages: [],
    release: [],
  };
  const released: ReleaseInput[] = [];
  const releaseJobs: Array<{ id: number; accountId: number }> = [];

  const core: CoreClient = {
    async messages({ batchId, items, systemEvent }) {
      const failure = failures.messages.shift();
      if (failure instanceof CoreError) throw failure;
      if (failure === 'crash-before') throw new Error('crashed before sending');
      // As omni-core does: a batch id is sent once, whatever comes with it again.
      if (!seen.has(batchId)) {
        seen.set(batchId, JSON.stringify(items));
        sent.push({ batchId, items: structuredClone(items), ...(systemEvent && { systemEvent }) });
      }
      if (failure === 'crash-after') throw new Error('crashed after sending');
    },
    async conversation(_accountId, ref) {
      const id = 'conversation_id' in ref ? ref.conversation_id : 900;
      if (id === 404) throw new CoreError(404, 'not_found');
      return {
        conversation_id: id,
        contact_id: 7,
        inbox_id: 8,
        channel: options.channel ?? 'web_chat',
        language: 'en',
        contact: { name: 'Sam' },
      };
    },
    async action({ actionId, key, systemEvent }) {
      actions.push({ actionId, key, ...(systemEvent && { systemEvent }) });
      return {};
    },
    async lookups() {
      return [];
    },
    async release(input) {
      const failure = failures.release.shift();
      if (failure) throw failure;
      released.push(input);
    },
  };

  const code = [...(options.code ?? [])];
  const runner: CodeRunner | undefined = options.code && {
    async run(input) {
      const answer = code.shift();
      if (answer === 'throw') throw new Error('boom');
      if (answer === 'handover') {
        await input.action('handover', {});
        return {};
      }
      return { params: answer as Record<string, unknown> };
    },
    async evaluate() {
      return code.shift() as boolean;
    },
  };
  const sandbox: CodeSandbox | undefined =
    options.sandbox &&
    createCodeRunner({
      sandbox: options.sandbox,
      functions: async (_accountId, name) => {
        const body = options.functions?.[name];
        return body === undefined ? undefined : { params_schema: { type: 'object', properties: { n: { type: 'number' } } }, call_function: body };
      },
    });
  const agentAnswers = [...(options.agent ?? [])];
  const agent: AgentCaller | undefined = options.agent && {
    async call(input) {
      agentCalls.push(input.message);
      return agentAnswers.shift()!;
    },
  };

  const answers = [...(options.http ?? [])];
  const random = [...(options.random ?? [])];
  const held = new Set<string>();
  const deps: EngineDeps = {
    store,
    core,
    runner: sandbox ? createSandboxRunner(() => sandbox) : runner,
    agent,
    locks: {
      ping: async () => {},
      async acquire(key) {
        if (held.has(key)) return null;
        held.add(key);
        return { release: async () => void held.delete(key) };
      },
    },
    scheduler: {
      wake: async (_target, at) => void wakes.push(at),
      timer: async ({ id }, at) => void timerJobs.push({ id, at }),
      release: async (job) => void releaseJobs.push(job),
    },
    http: {
      async request(url, init) {
        calls.push({ url, ...init });
        const answer = answers.shift() ?? { status: 200, body: '' };
        if (answer.error) throw new Error(answer.error);
        return { status: answer.status, body: answer.body ?? '', headers: answer.headers ?? {} };
      },
    },
    now: () => new Date(now),
    random: () => random.shift() ?? 0,
    log: (line) => logs.push(line),
  };
  const engine = new Engine(deps);
  /** The release jobs run as BullMQ would; a failed one stays for the sweeper. */
  const runReleaseJobs = async () => {
    for (const job of releaseJobs.splice(0)) await engine.deliverRelease(job.accountId, job.id).catch(() => {});
  };

  let count = 0;
  const message = (text: string, extra: Partial<DispatchInput> & { payload?: string; id?: string } = {}): DispatchInput => {
    const { payload = null, id = `m${++count}`, ...rest } = extra;
    return {
      accountId: 1,
      conversationId: 100,
      contactId: 7,
      inboxId: 8,
      channel: options.channel ?? 'web_chat',
      inboxChannelId: '3',
      language: options.language ?? 'en',
      message: { id, text, payload, attachments: [] },
      contact: { name: 'Sam' },
      mayStart: true,
      ...rest,
    };
  };

  return {
    store,
    engine,
    deps,
    /** Ends the sandbox's workers. */
    close: () => sandbox?.close(),
    sent,
    calls,
    actions,
    logs,
    wakes,
    timerJobs,
    agentCalls,
    failures,
    released,
    releaseJobs,
    message,
    async say(text: string, extra?: Parameters<typeof message>[1]) {
      const response = await engine.dispatch(message(text, extra));
      await engine.idle();
      await runReleaseJobs();
      return response;
    },
    /** Time passes; what became due is picked up as the jobs and the sweeper would. */
    async advance(seconds: number) {
      now += seconds * 1_000;
      await engine.sweep();
      await engine.idle();
      await runReleaseJobs();
    },
    /** Every text sent, in order; other items as they are. */
    outbound: () => sent.flatMap((b) => b.items.map((i) => (i.kind === 'text' ? i.text : i))),
    /** The audit trail: `id` done, `id?` waiting, `id!` error, `id<` the customer's reply. */
    trail: () =>
      store.state.steps
        .filter((s) => s.event !== 'start')
        .map((s) => s.stepId + (s.event === 'error' ? '!' : s.event === 'reply' ? '<' : s.status === 'PENDING' ? '?' : '')),
    statuses: () => store.runs.map((r) => r.status),
  };
}

export type World = ReturnType<typeof createWorld>;
