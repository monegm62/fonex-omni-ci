/**
 * A sandbox worker process: runs user code in isolated-vm, one run at a time, each in a fresh
 * isolate. It has no network and no database: `http()` and function lookups are answered by the
 * pool. Start it with `--no-node-snapshot`. Keep imports type-only apart from packages, so the
 * sandbox needs to see only this file.
 */
import ivm from 'isolated-vm';
import { createInterface } from 'node:readline';
import type { CallKind, CallReply, Failure, HostMessage, WorkerMessage } from './protocol.js';

type Run = Extract<HostMessage, { t: 'run' }>;

const MAX_PAYLOAD_CHARS = 64 * 1024;

/** Runs inside the isolate before any user code, so it keeps its own copies of the built-ins. */
const BOOTSTRAP = `
// Not part of what user code gets (design 8.6); wasm memory would also sit outside the heap limit.
delete globalThis.WebAssembly; delete globalThis.SharedArrayBuffer; delete globalThis.Atomics;
const call = $0, emit = $1;
// The reference to the host stays in this closure; no other code can reach it.
const send = call.apply.bind(call);
const options = { arguments: { copy: true }, result: { promise: true, copy: true } };
const { parse, stringify } = JSON;
const { freeze, values, create } = Object;
const Str = String, Err = Error, Prox = Proxy;
const show = (v) => {
  if (typeof v === 'string') return v;
  try { return stringify(v) ?? Str(v); } catch { return '[unprintable]'; }
};
// Stop crossing to the host once it would drop the line anyway.
let lines = 0;
const log = (...parts) => { if (lines++ < 100) emit(parts.map(show).join(' ').slice(0, 2000)); };
const ask = async (kind, name, payload) => {
  const reply = parse(await send(undefined, [kind, Str(name), stringify(payload ?? null)], options));
  if (!reply.ok) throw new Err(reply.message);
  return reply.value;
};
const http = (url, init) => ask('http', url, init);
const functions = new Prox(create(null), {
  get: (_target, name) =>
    typeof name === 'string' && name !== 'then' ? (args) => ask('function', name, args ?? {}) : undefined,
});
// The platform actions of design 8.6; the host decides whether this run has any.
const actions = new Prox(create(null), {
  get: (_target, name) =>
    typeof name === 'string' && name !== 'then' ? (args) => ask('action', name, args ?? {}) : undefined,
});
const deep = (v) => {
  if (v !== null && typeof v === 'object') { values(v).forEach(deep); freeze(v); }
  return v;
};
return async (fn, contextJson, argsJson) => {
  try {
    const $ = parse(contextJson);
    const params = $.params !== null && typeof $.params === 'object' ? $.params : {};
    for (const key in $) if (key !== 'params') deep($[key]);
    $.params = params;
    freeze($);
    const result = await fn($, deep(parse(argsJson)), functions, log, http, actions);
    return stringify({ ok: true, result: result === undefined ? null : result, params });
  } catch (e) {
    let message;
    try { message = Str(e?.message ?? e); } catch { message = 'Unknown error'; }
    return stringify({ ok: false, message: message.slice(0, 2000) });
  }
};
`;

const wrap = (code: string) =>
  `(async function ($, args, functions, log, http, actions) {'use strict';\n${code}\n})`;

type Outcome = { ok: true; envelope: string } | { ok: false; failure: Failure; message: string };

const send = (message: WorkerMessage) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

const replies = new Map<number, (reply: CallReply) => void>();
let lastSeq = 0;

async function run(job: Run): Promise<void> {
  const { id, limits } = job;
  const live = new Set<ivm.Isolate>();
  let spentNs = 0n;
  let calls = 0;
  let finished = false;

  const finish = (outcome: Outcome, recycle: boolean) => {
    if (finished) return;
    finished = true;
    clearInterval(watch);
    replies.clear(); // calls nobody waits for any more
    send({ t: 'done', id, recycle, ...outcome });
    // A recycled process is killed by the pool; disposing a stuck isolate could block it.
    if (!recycle) for (const isolate of live) if (!isolate.isDisposed) isolate.dispose();
  };
  const overLimit = (failure: 'timeout' | 'memory') =>
    finish({ ok: false, failure, message: '' }, true);

  // isolated-vm's own timeout covers one synchronous entry, not what runs after an await.
  const watch = setInterval(() => {
    let cpu = spentNs;
    for (const isolate of live) if (!isolate.isDisposed) cpu += isolate.cpuTime;
    if (cpu > BigInt(limits.cpuMs) * 1_000_000n) overLimit('timeout');
    else if (process.memoryUsage.rss() > limits.rssMb * 1024 * 1024) overLimit('memory');
  }, 20);

  const ask = (kind: CallKind, name: string, payload: string) =>
    new Promise<CallReply>((resolve) => {
      const seq = ++lastSeq;
      replies.set(seq, resolve);
      send({ t: 'call', id, seq, kind, name, payload });
    });

  async function answer(kind: unknown, name: unknown, payload: unknown, depth: number): Promise<CallReply> {
    if ((kind !== 'http' && kind !== 'function' && kind !== 'action') || typeof name !== 'string' || typeof payload !== 'string') {
      return { ok: false, message: 'Invalid call' };
    }
    if (++calls > limits.maxCalls) return { ok: false, message: 'Too many function and http calls' };
    if (name.length > 4_096 || payload.length > MAX_PAYLOAD_CHARS) {
      return { ok: false, message: 'The arguments are too large' };
    }
    if (kind === 'http') return ask(kind, name, payload);
    // Only the step's own code acts: a function may also be run by an AI agent.
    if (kind === 'action') {
      return depth === 0 ? ask(kind, name, payload) : { ok: false, message: 'Functions cannot call actions' };
    }
    if (depth >= limits.maxDepth) {
      return { ok: false, message: 'Functions call each other too deeply' };
    }
    const found = await ask(kind, name, payload);
    if (!found.ok) return found;
    const fn = found.value as { code: string; args: unknown };
    const outcome = await execute(fn.code, JSON.stringify(fn.args), depth + 1);
    if (!outcome.ok) return { ok: false, message: `${name}: ${outcome.message}` };
    const inner = JSON.parse(outcome.envelope) as { ok?: unknown; result?: unknown; message?: string } | null;
    // The code can put a `toJSON` in the way of its own answer.
    if (typeof inner?.ok !== 'boolean') return { ok: false, message: `${name}: The code gave no answer` };
    return inner.ok ? { ok: true, value: inner.result } : { ok: false, message: inner.message ?? '' };
  }

  async function execute(code: string, args: string, depth: number): Promise<Outcome> {
    const isolate = new ivm.Isolate({
      memoryLimit: limits.memoryMb,
      onCatastrophicError: () => overLimit('memory'),
    });
    live.add(isolate);
    try {
      const context = await isolate.createContext();
      const runner = (await context.evalClosure(
        BOOTSTRAP,
        [
          new ivm.Reference(async (kind: unknown, name: unknown, payload: unknown) =>
            JSON.stringify(await answer(kind, name, payload, depth)),
          ),
          new ivm.Callback((line: unknown) => {
            if (finished || typeof line !== 'string') return;
            send({ t: 'log', id, line });
          }),
        ],
        { result: { reference: true } },
      )) as ivm.Reference;
      let script: ivm.Script;
      try {
        script = await isolate.compileScript(wrap(code), { filename: 'code.js' });
      } catch (err) {
        if (isolate.isDisposed) throw err;
        return { ok: false, failure: 'syntax', message: (err as Error).message };
      }
      const userFn = (await script.run(context, { reference: true })) as ivm.Reference;
      const envelope = (await runner.apply(undefined, [userFn.derefInto(), job.context, args], {
        result: { promise: true, copy: true },
      })) as unknown;
      if (typeof envelope !== 'string') {
        return { ok: false, failure: 'thrown', message: 'The code gave no answer' };
      }
      if (Buffer.byteLength(envelope) > limits.outputBytes) {
        return { ok: false, failure: 'thrown', message: 'The result is too large' };
      }
      return { ok: true, envelope };
    } catch (err) {
      const message = String((err as Error)?.message ?? err).slice(0, 2_000);
      const memory = isolate.isDisposed || /memory limit|allocation failed/i.test(message);
      if (memory) overLimit('memory');
      return { ok: false, failure: memory ? 'memory' : 'thrown', message };
    } finally {
      if (!finished) {
        if (!isolate.isDisposed) spentNs += isolate.cpuTime;
        live.delete(isolate);
        if (!isolate.isDisposed) isolate.dispose();
      }
    }
  }

  const outcome = await execute(job.code, job.args, 0);
  // An array buffer that did not fit is catchable inside the isolate.
  const full = outcome.ok && /^\{"ok":false,"message":"Array buffer allocation failed/.test(outcome.envelope);
  if (full) return overLimit('memory');
  finish(outcome, process.memoryUsage.rss() > (limits.rssMb * 1024 * 1024) / 2);
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    const message = JSON.parse(line) as HostMessage;
    if (message.t === 'run') {
      void run(message);
      return;
    }
    replies.get(message.seq)?.(message.reply);
    replies.delete(message.seq);
  })
  // The pool is gone.
  .on('close', () => process.exit(0));

send({ t: 'ready' });
