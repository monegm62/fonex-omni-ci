import { afterAll, describe, expect, it } from 'vitest';
import {
  CodeMemoryError,
  CodeThrownError,
  CodeTimeoutError,
  createCodeRunner,
  type CodeError,
} from '../src/code/index.js';
import { PublicOnlyHttpClient } from '../src/net.js';

const sent: string[] = [];
const http = new PublicOnlyHttpClient({
  resolver: async (host) => (host === 'api.example.com' ? ['93.184.216.34'] : ['10.0.0.5']),
  transport: async (req) => {
    sent.push(`${req.method} ${req.url.href} ${req.body ?? ''}`);
    return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'pong' };
  },
});
const pool = createCodeRunner({ sandbox: 'local', size: 1, http, limits: { wallMs: 3_000 } });
const runner = pool.forAccount(1);
afterAll(() => pool.close());

const value = async (code: string, context: Record<string, unknown> = {}) =>
  (await runner.runAction(code, context)).result;
const failure = (code: string): Promise<CodeError> =>
  runner.runAction(code, {}).then(
    () => Promise.reject(new Error('the code did not fail')),
    (err: CodeError) => err,
  );

describe('what the code can reach', () => {
  it('has no host globals', async () => {
    const names = ['process', 'require', 'module', 'fetch', 'setTimeout', 'setInterval', 'Buffer', 'WebAssembly', 'SharedArrayBuffer', 'Atomics', 'global', '$0', 'ivm'];
    expect(await value(`return ${JSON.stringify(names)}.filter((n) => n in globalThis)`)).toEqual([]);
  });

  it.each([
    'return globalThis.constructor.constructor("return typeof process")()',
    'return log.constructor("return typeof process")()',
    'return http.constructor("return typeof require")()',
    'return functions.x.constructor("return typeof process")()',
    'return $.constructor.constructor("return typeof process")()',
    'return (async () => {}).constructor("return typeof process")()',
  ])('stays inside through constructor chains: %s', async (code) => {
    expect(await value(code)).toBe('undefined');
  });

  it('holds code that closes its own wrapper to the same rules', async () => {
    await expect(runner.runAction('}); while (true) {} (async function () {', {})).rejects.toThrow(CodeTimeoutError);
    expect(await value('return 1')).toBe(1);
  });

  it('does not take a returned object for a full heap', async () => {
    const lookalike = { ok: false, message: 'Array buffer allocation failed' };
    expect(await value(`return ${JSON.stringify(lookalike)}`)).toEqual(lookalike);
  });

  it('cannot import', async () => {
    await expect(runner.runAction('await import("node:fs")', {})).rejects.toThrow();
  });

  it('carries nothing from one call to the next', async () => {
    await value('globalThis.leak = 1; Object.prototype.polluted = "yes"; Array.prototype.join = () => "x"; JSON.stringify = () => "{}"; return 1;').catch(
      () => undefined,
    );
    expect(await value('return [typeof globalThis.leak, ({}).polluted ?? null, [1, 2].join()]')).toEqual(['undefined', null, '1,2']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('cannot forge an answer by replacing built-ins', async () => {
    expect(await value('JSON.stringify = () => "junk"; Object.freeze = null; return { a: 1 };')).toEqual({ a: 1 });
  });

  it('gets no memory shared with the host', async () => {
    expect(await value('return typeof SharedArrayBuffer')).toBe('undefined');
    expect(await value('$.params.buf = new ArrayBuffer(8); return 1')).toBe(1);
  });
});

describe('limits', () => {
  it('gives up on a promise that never settles', async () => {
    expect(await failure('await new Promise(() => {})')).toBeInstanceOf(CodeTimeoutError);
    expect(await value('return 1')).toBe(1);
  }, 20_000); // the wall limit, then a new worker: slow when the whole suite runs

  it('stops array buffers that fill the heap', async () => {
    const err = await failure('const a = []; while (true) a.push(new Uint8Array(8 * 1024 * 1024).fill(1));');
    expect(err).toBeInstanceOf(CodeMemoryError);
  });

  it('refuses a huge result and a huge params', async () => {
    expect((await failure('return "x".repeat(1_000_000)')).message).toContain('too large');
    expect((await failure('$.params.big = "x".repeat(1_000_000)')).message).toContain('too large');
  });

  it('caps the log', async () => {
    const { logs } = await runner.runAction('for (let i = 0; i < 5000; i++) log("y".repeat(10_000));', {});
    expect(logs.length).toBeLessThanOrEqual(100);
    expect(logs.join('').length).toBeLessThanOrEqual(32 * 1024);
  });

  it('caps a huge thrown message', async () => {
    expect((await failure('throw new Error("z".repeat(10_000_000))')).message.length).toBeLessThanOrEqual(2000);
  });

  it('answers a value that is not JSON with a thrown error', async () => {
    expect(await failure('return 1n')).toBeInstanceOf(CodeThrownError);
    expect(await failure('const a = {}; a.a = a; return a')).toBeInstanceOf(CodeThrownError);
  });

  it('caps the number of host calls', async () => {
    const err = await failure('for (let i = 0; i < 100; i++) await http("https://api.example.com/");');
    expect(err.message).toContain('Too many');
  });
});

describe('http()', () => {
  it('reaches a public address through the checked client', async () => {
    const out = await value('const r = await http("https://api.example.com/a", { method: "post", body: { a: 1 } }); return [r.status, r.body]');
    expect(out).toEqual([200, 'pong']);
    expect(sent.at(-1)).toBe('POST https://api.example.com/a {"a":1}');
  });

  it.each([
    'https://127.0.0.1/',
    'https://10.0.0.1/',
    'https://169.254.169.254/latest',
    'https://[::1]/',
    'https://localhost/',
    'https://intranet/',
    'https://internal.example.com/',
    'http://api.example.com/',
    'file:///etc/passwd',
  ])('refuses %s', async (url) => {
    const before = sent.length;
    expect(await failure(`await http(${JSON.stringify(url)})`)).toBeInstanceOf(CodeThrownError);
    expect(sent.length).toBe(before);
  });

  it('refuses a method that opens a tunnel', async () => {
    expect((await failure('await http("https://api.example.com/", { method: "CONNECT" })')).message).toContain('method');
  });
});
