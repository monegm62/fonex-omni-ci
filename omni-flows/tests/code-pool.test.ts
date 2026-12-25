import { describe, expect, it } from 'vitest';
import { CodeUnavailableError, createCodeRunner } from '../src/code/index.js';
import { bwrapArgv } from '../src/code/pool.js';

describe('the bubblewrap command line', () => {
  const argv = bwrapArgv('/app/', ['/usr/local/bin/node', '/app/dist/code/worker.js'], '/usr/bin/bwrap');
  const text = argv.join(' ');

  it('shares no network and nothing writable from the host', () => {
    expect(argv[0]).toBe('/usr/bin/bwrap');
    expect(text).toContain('--unshare-all');
    expect(text).toContain('--disable-userns');
    expect(text).toContain('--cap-drop ALL');
    expect(argv).not.toContain('--share-net');
    expect(argv).not.toContain('--bind');
  });

  it('shows only the runtime and the worker, not the rest of the service', () => {
    const sources = argv.flatMap((arg, i) => (arg.startsWith('--ro-bind') ? [argv[i + 1]] : []));
    expect(sources).toEqual([
      '/usr',
      '/lib',
      '/lib64',
      '/app/package.json',
      '/app/dist/code',
      '/app/node_modules/isolated-vm',
      '/app/node_modules/node-gyp-build',
    ]);
    expect(argv.slice(argv.indexOf('--') + 1)).toEqual(['/usr/local/bin/node', '/app/dist/code/worker.js']);
  });
});

describe('the pool', () => {
  // This machine has no bubblewrap, which is exactly the case that must not run anything.
  it.skipIf(process.platform === 'linux')('runs nothing when bubblewrap is missing', async () => {
    const lines: string[] = [];
    const pool = createCodeRunner({ sandbox: 'bwrap', log: (line) => lines.push(line) });
    await expect(pool.forAccount(1).evaluate('return true', {})).rejects.toThrow(CodeUnavailableError);
    expect(lines.join()).toContain('did not start');
    pool.close();
  });

  it('lets runs wait for a free worker', async () => {
    const pool = createCodeRunner({ sandbox: 'local', size: 1 });
    const runner = pool.forAccount(1);
    const out = await Promise.all([1, 2, 3].map((n) => runner.runAction(`return ${n}`, {})));
    expect(out.map((o) => o.result)).toEqual([1, 2, 3]);
    pool.close();
    await expect(runner.evaluate('return true', {})).rejects.toThrow(CodeUnavailableError);
  });

  it('ends a function call that nobody awaited with its run', async () => {
    const pool = createCodeRunner({
      sandbox: 'local',
      size: 1,
      functions: async () => ({ params_schema: { type: 'object', properties: {} }, call_function: 'while (true) {}' }),
    });
    const runner = pool.forAccount(1);
    await expect(runner.runAction('functions.busy(); return 1', {})).resolves.toMatchObject({ result: 1 });
    await expect(runner.runAction('return 2', {})).resolves.toMatchObject({ result: 2 });
    pool.close();
  });

  it('keeps database texts from the code', async () => {
    const lines: string[] = [];
    const pool = createCodeRunner({
      sandbox: 'local',
      log: (line) => lines.push(line),
      functions: async () => {
        throw new Error('relation "secret_table" does not exist');
      },
    });
    const failed = await pool.forAccount(1).runAction('await functions.a()', {}).catch((e) => e);
    expect(failed.message).toBe('The request failed');
    expect(lines.join()).not.toContain('secret_table');
    pool.close();
  });

  it('drops a __proto__ key the code returns', async () => {
    const pool = createCodeRunner({ sandbox: 'local' });
    const out = await pool.forAccount(1).runAction('return JSON.parse(\'{"__proto__": {"a": 1}, "b": 2}\')', {});
    expect(Object.keys(out.result as object)).toEqual(['b']);
    pool.close();
  });
});
