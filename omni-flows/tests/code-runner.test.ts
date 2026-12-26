import { afterAll, describe, expect, it } from 'vitest';
import {
  CodeMemoryError,
  CodeSyntaxError,
  CodeThrownError,
  CodeTimeoutError,
  createCodeRunner,
  type FunctionSource,
} from '../src/code/index.js';

const functions: Record<string, { params_schema: object; call_function: string }> = {
  double: {
    params_schema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
    call_function: 'log("doubling"); return args.n * 2;',
  },
  twice: { params_schema: { type: 'object', properties: {} }, call_function: 'return functions.double({ n: 4 });' },
  forever: { params_schema: { type: 'object', properties: {} }, call_function: 'return functions.forever({});' },
};
const source: FunctionSource = async (accountId, name) =>
  accountId === 1 && Object.hasOwn(functions, name) ? functions[name] : undefined;

const pool = createCodeRunner({ sandbox: 'local', size: 2, functions: source });
const runner = pool.forAccount(1);
afterAll(() => pool.close());

describe('runAction', () => {
  it('answers with the result, the changed params and the log lines', async () => {
    const out = await runner.runAction('$.params.total = $.params.a + 1; log("sum", { a: 1 }); return "ok";', {
      params: { a: 2 },
    });
    expect(out).toEqual({ result: 'ok', params: { a: 2, total: 3 }, logs: ['sum {"a":1}'] });
  });

  it('gives no result as null and keeps the context read-only apart from params', async () => {
    const context = { context: { channel: 'web_chat' }, params: {} };
    await expect(runner.runAction('$.context.channel = "x";', context)).rejects.toThrow(CodeThrownError);
    const out = await runner.runAction('$.params.seen = $.context.channel;', context);
    expect(out).toMatchObject({ result: null, params: { seen: 'web_chat' } });
    expect(context.params).toEqual({});
  });

  it('tells a syntax error from a thrown one, and keeps the log of a failed run', async () => {
    await expect(runner.runAction('return (;', {})).rejects.toThrow(CodeSyntaxError);
    const failed = await runner.runAction('log("before"); JSON.parse("{");', {}).catch((e) => e);
    expect(failed).toBeInstanceOf(CodeThrownError);
    expect(failed.logs).toEqual(['before']);
    await expect(runner.runAction('throw new Error("no stock")', {})).rejects.toThrow('no stock');
  });

  it('calls another function of the workspace, with checked arguments', async () => {
    const out = await runner.runAction('return (await functions.twice()) + (await functions.double({ n: 1 }));', {});
    expect(out.result).toBe(10);
    expect(out.logs).toEqual(['doubling', 'doubling']);
    await expect(runner.runAction('await functions.double({ n: "1" })', {})).rejects.toThrow('Invalid arguments');
    await expect(runner.runAction('await functions.nothing()', {})).rejects.toThrow('Unknown function');
    await expect(pool.forAccount(2).runAction('await functions.double({ n: 1 })', {})).rejects.toThrow(
      'Unknown function',
    );
  });

  it('stops functions that call themselves', async () => {
    await expect(runner.runAction('await functions.forever()', {})).rejects.toThrow('too deeply');
  });
});

describe('evaluate', () => {
  it('answers true or false', async () => {
    await expect(runner.evaluate('return $.params.n > 1', { params: { n: 2 } })).resolves.toBe(true);
    await expect(runner.evaluate('return 0', {})).resolves.toBe(false);
  });
});

// Real wall-clock limits on a busy machine: more than vitest's 5 s.
describe('typed limits', { timeout: 20_000 }, () => {
  it('stops a busy loop, also after an await', async () => {
    await expect(runner.runAction('while (true) {}', {})).rejects.toThrow(CodeTimeoutError);
    await expect(runner.runAction('await null; while (true) {}', {})).rejects.toThrow(CodeTimeoutError);
    await expect(runner.evaluate('return true', {})).resolves.toBe(true);
  });

  it('stops a memory bomb', async () => {
    // On a slow machine the second of processor time can end before the memory is full.
    const patient = createCodeRunner({ sandbox: 'local', size: 1, functions: source, limits: { cpuMs: 15_000, wallMs: 18_000 } });
    try {
      const own = patient.forAccount(1);
      await expect(own.runAction('const a = []; while (true) a.push(new Array(100000).fill("x"));', {})).rejects.toThrow(
        CodeMemoryError,
      );
      await expect(own.evaluate('return true', {})).resolves.toBe(true);
    } finally {
      await patient.close();
    }
  });
});
