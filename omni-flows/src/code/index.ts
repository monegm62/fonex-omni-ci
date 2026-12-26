/**
 * User code: the Action step, the code mode of Condition, and Functions. It runs in the sandbox
 * of `pool.ts`; this file answers what the code may ask of the host.
 */
import { isObject } from '../flows/catalogue.js';
import { PublicOnlyHttpClient, PublicUrlError } from '../net.js';
import type { SandboxMode } from '../config.js';
import { CodeThrownError, CodeUnavailableError } from './errors.js';
import { DEFAULT_LIMITS, WorkerPool } from './pool.js';
import type { CallKind, CallReply, Limits } from './protocol.js';
import { argumentsError } from './schema.js';

export * from './errors.js';
export { dbFunctions } from './db.js';
export type { SandboxMode } from '../config.js';

const MAX_CONTEXT_CHARS = 512 * 1024;
const MAX_REQUEST_BODY_CHARS = 64 * 1024;
export const MAX_REQUESTS_PER_WORKSPACE = 10;
const RETRY_PROBE_MS = 5_000;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** The run context of design 8.1: `{context, params, config, translate, payload}`; code reads it as `$`. */
export type RunContext = Record<string, unknown>;

export interface ActionResult {
  result: unknown;
  params: Record<string, unknown>;
  logs: string[];
}

/** Does one platform action for `actions.<name>(args)`. */
export type ActionBridge = (name: string, args: unknown) => Promise<unknown>;

export interface CodeRunner {
  /** `code` is the body of an async function. Without `actions` the code has none to call. */
  runAction(code: string, context: RunContext, actions?: ActionBridge): Promise<ActionResult>;
  evaluate(code: string, context: RunContext): Promise<boolean>;
}

/** A function of one workspace, by name. */
export type FunctionSource = (
  accountId: number,
  name: string,
) => Promise<{ params_schema: unknown; call_function: string } | undefined>;

/** `starting`: the probe of the sandbox has not answered yet. Runs wait for it. */
export type SandboxStatus = 'ok' | 'off' | 'starting' | 'unavailable';

export interface CodeSandbox {
  /** Tries the sandbox, once if it works; never rejects. Runs call it themselves. */
  start(): Promise<void>;
  status(): SandboxStatus;
  forAccount(accountId: number): CodeRunner;
  /** Runs one function's code, as `functions.<name>(args)` does. */
  invoke(accountId: number, code: string, args: unknown, context?: RunContext): Promise<ActionResult>;
  close(): void;
}

export interface CodeRunnerOptions {
  sandbox: SandboxMode;
  socketPath?: string;
  functions?: FunctionSource;
  http?: PublicOnlyHttpClient;
  size?: number;
  /** `http()` requests of one workspace at a time. */
  maxRequests?: number;
  limits?: Partial<Limits>;
  log?: (line: string) => void;
}

/** A refusal whose message the code may see. */
class Refused extends Error {}

export function createCodeRunner(options: CodeRunnerOptions): CodeSandbox {
  const http = options.http ?? new PublicOnlyHttpClient();
  const log = options.log ?? ((line: string) => console.error(line));
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const mode = options.sandbox;
  // With `off` no run gets as far as the pool.
  const { socketPath, size = 4, maxRequests = MAX_REQUESTS_PER_WORKSPACE } = options;
  const pool = new WorkerPool({ sandbox: mode === 'off' ? 'local' : mode, socketPath, size, limits, log });
  let status: SandboxStatus = mode === 'off' ? 'off' : mode === 'local' ? 'ok' : 'starting';
  let triedAt = 0;
  let probe: Promise<void> | undefined;
  let closed = false;

  const start = () => {
    // The container may start after this service, or again: it is asked again. bubblewrap does not change.
    if (mode === 'container' && status === 'unavailable' && Date.now() - triedAt > RETRY_PROBE_MS) probe = undefined;
    if (!probe) triedAt = Date.now();
    return (probe ??=
      mode === 'off' || mode === 'local'
        ? Promise.resolve()
        : pool.run(0, { code: 'return 1', context: '{}', args: '{}' }, answer(0)).then(
            () => {
              status = 'ok';
            },
            (err: Error) => {
              status = 'unavailable';
              if (!closed) log(`code sandbox not available: ${String(err.cause ?? err.message)}`);
            },
          ));
  };

  const inFlight = new Map<number, number>();

  async function request(accountId: number, url: string, init: unknown, signal: AbortSignal) {
    const { method = 'GET', headers = {}, body } = (init ?? {}) as Record<string, unknown>;
    const verb = String(method).toUpperCase();
    if (!METHODS.has(verb)) throw new Refused('http(): unsupported method');
    if (typeof headers !== 'object' || headers === null || Object.values(headers).some((v) => typeof v !== 'string')) {
      throw new Refused('http(): headers must be text values');
    }
    const text = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);
    if (text !== undefined && text.length > MAX_REQUEST_BODY_CHARS) throw new Refused('http(): the body is too large');
    const open = inFlight.get(accountId) ?? 0;
    if (open >= maxRequests) throw new Refused('http(): too many requests at once');
    inFlight.set(accountId, open + 1);
    try {
      return await http.request(url, { method: verb, headers: headers as Record<string, string>, body: text, signal });
    } finally {
      const left = inFlight.get(accountId)! - 1;
      if (left) inFlight.set(accountId, left);
      else inFlight.delete(accountId);
    }
  }

  async function act(actions: ActionBridge | undefined, name: string, args: unknown) {
    if (!actions) throw new Refused('This code cannot call actions');
    try {
      return await actions(name, args);
    } catch (err) {
      // The engine's and omni-core's words are for the flow's author; others stay here.
      const { name: kind, message } = err as Error;
      if (kind === 'CoreError' || kind === 'StepError') throw new Refused(message);
      throw err;
    }
  }

  async function lookup(accountId: number, name: string, args: unknown) {
    const fn = await options.functions?.(accountId, name);
    if (!fn) throw new Refused(`Unknown function: ${name.slice(0, 64)}`);
    const problem = argumentsError(fn.params_schema, args);
    if (problem) throw new Refused(problem);
    return { code: fn.call_function, args };
  }

  const answer =
    (accountId: number, actions?: ActionBridge) =>
    async (kind: CallKind, name: string, payload: string, over: AbortSignal): Promise<CallReply> => {
      try {
        const input: unknown = JSON.parse(payload);
        const value =
          kind === 'http'
            ? await request(accountId, name, input, over)
            : kind === 'action'
              ? await act(actions, name, input)
              : await lookup(accountId, name, input);
        return { ok: true, value };
      } catch (err) {
        if (err instanceof Refused || err instanceof PublicUrlError) return { ok: false, message: err.message };
        // The run is over and nobody reads the answer.
        if (over.aborted) return { ok: false, message: 'The request failed' };
        // Database and socket texts stay here.
        log(`code ${kind} call failed: ${(err as Error).name} ${(err as { code?: string }).code ?? ''}`);
        return { ok: false, message: 'The request failed' };
      }
    };

  async function execute(
    accountId: number, code: string, context: RunContext, args: unknown, actions?: ActionBridge,
  ): Promise<ActionResult> {
    const contextJson = JSON.stringify(context);
    const argsJson = JSON.stringify(args ?? {});
    if (contextJson.length + argsJson.length > MAX_CONTEXT_CHARS) {
      throw new CodeThrownError('The context is too large');
    }
    await start();
    if (status !== 'ok') throw new CodeUnavailableError();
    const job = { code, context: contextJson, args: argsJson };
    const { envelope, logs } = await pool.run(accountId, job, answer(accountId, actions)).catch((err: Error) => {
      if (err.cause) log(String(err.cause));
      throw err;
    });
    // The result may be merged into other objects by the caller.
    const out: unknown = JSON.parse(envelope, (key, value: unknown) => (key === '__proto__' ? undefined : value));
    // The code can put a `toJSON` in the way of its own answer.
    if (!isObject(out) || typeof out.ok !== 'boolean') {
      throw Object.assign(new CodeThrownError('The code gave no answer'), { logs });
    }
    if (!out.ok) throw Object.assign(new CodeThrownError(String(out.message ?? '')), { logs });
    return { result: out.result ?? null, params: isObject(out.params) ? out.params : {}, logs };
  }

  return {
    start,
    status: () => status,
    forAccount: (accountId) => ({
      runAction: (code, context, actions) => execute(accountId, code, context, {}, actions),
      evaluate: async (code, context) => Boolean((await execute(accountId, code, context, {})).result),
    }),
    invoke: (accountId, code, args, context = {}) => execute(accountId, code, context, args),
    close: () => {
      closed = true;
      pool.close();
    },
  };
}
