/** The sandbox container's server and the pool on the other end of its socket. */
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkSandbox } from '../src/code/check.js';
import { CodeMemoryError, CodeTimeoutError, CodeUnavailableError, createCodeRunner, type CodeSandbox } from '../src/code/index.js';
import { workerCommand } from '../src/code/link.js';
import { createSandboxServer, refusal } from '../src/code/sandbox-server.js';
import { resolveAppConfig } from '../src/config.js';

describe('the sandbox container', () => {
  it('runs nobody\'s code with a network, or without a user for each worker', () => {
    expect(refusal(0, ['lo'])).toBeUndefined();
    expect(refusal(0, ['lo', 'eth0'])).toContain('network');
    expect(refusal(1000, ['lo'])).toContain('user');
    expect(refusal(undefined, [])).toContain('user');
  });

  it('is a mode of its own, also in production', () => {
    const config = resolveAppConfig(undefined, { OMNI_FLOWS_SANDBOX: 'container' });
    expect(config).toMatchObject({ sandboxMode: 'container', sandboxSocket: '/run/omni-code/code.sock' });
    expect(resolveAppConfig(undefined, { OMNI_FLOWS_SANDBOX_SOCKET: '/x.sock' }).sandboxSocket).toBe('/x.sock');
  });
});

// Windows has no unix sockets to listen on by path.
describe.skipIf(process.platform === 'win32')('code through the container\'s socket', () => {
  let folder: string;
  let server: Server | undefined;
  let sandbox: CodeSandbox;
  let lines: string[];

  const listen = (maxWorkers?: number) =>
    new Promise<void>((resolve) => {
      server = createSandboxServer({ sameUser: true, maxWorkers });
      server.listen(join(folder, 's'), resolve);
    });
  const workers = () => new Promise<number>((resolve) => server!.getConnections((_err, count) => resolve(count)));

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'code-'));
    lines = [];
    sandbox = createCodeRunner({ sandbox: 'container', socketPath: join(folder, 's'), log: (line) => lines.push(line) });
  });
  afterEach(async () => {
    sandbox.close();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
    server = undefined;
    rmSync(folder, { recursive: true, force: true });
  });

  it('passes the check that the server scripts ask for', async () => {
    await listen();
    expect(await checkSandbox(sandbox)).toEqual([]);
    expect(sandbox.status()).toBe('ok');
  });

  it('answers what the code asks of the service', async () => {
    await listen();
    const acted: unknown[] = [];
    const out = await sandbox.forAccount(1).runAction('log("a"); return await actions.add_label({ name: "x" })', {}, async (name, args) => {
      acted.push([name, args]);
      return { ok: 1 };
    });
    expect(out).toMatchObject({ result: { ok: 1 }, logs: ['a'] });
    expect(acted).toEqual([['add_label', { name: 'x' }]]);
  });

  it('gives each company a process of its own and ends one that passes a limit', async () => {
    await listen();
    const [a, b] = [sandbox.forAccount(1), sandbox.forAccount(2)];
    await Promise.all([a.runAction('return 1', {}), b.runAction('return 1', {})]);
    // The one of the first check went to neither.
    expect(await workers()).toBe(3);
    await expect(a.runAction('while (true) {}', {})).rejects.toThrow(CodeTimeoutError);
    await expect(a.runAction('const all = []; while (true) all.push(new Array(1e6).fill(1))', {})).rejects.toThrow(CodeMemoryError);
    await vi.waitFor(async () => expect(await workers()).toBeLessThanOrEqual(2));
    await expect(a.runAction('return 2', {})).resolves.toMatchObject({ result: 2 });
    await expect(b.runAction('return 3', {})).resolves.toMatchObject({ result: 3 });
  });

  it('runs nothing while the container is away, and goes on once it is there', async () => {
    await expect(sandbox.forAccount(1).runAction('return 1', {})).rejects.toThrow(CodeUnavailableError);
    expect(sandbox.status()).toBe('unavailable');
    expect(lines.join()).toContain('ENOENT');
    await listen();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    await expect(sandbox.forAccount(1).runAction('return 1', {})).resolves.toMatchObject({ result: 1 });
    clock.mockRestore();
  });

  it.each(['null', '7', '"ready"', '[]', '{}', '{"t":"stopped"}', '{"t":"stopped","stderr":5}'])(
    'ends a worker that sends %s, and goes on',
    async (line) => {
      server = createServer((socket) => socket.on('error', () => {}).write(`${line}\n`));
      await new Promise<void>((resolve) => server!.listen(join(folder, 's'), resolve));
      await expect(sandbox.forAccount(1).runAction('return 1', {})).rejects.toThrow(CodeUnavailableError);
      expect(lines.join()).toContain('not a message');
    },
  );

  it('gives the place back at once when a worker leaves a process behind that holds its output', async () => {
    let started = 0;
    // The first worker ends and leaves a child with its stdout; the next is a real one.
    const leaves = `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: 'inherit', detached: true }).unref()`;
    server = createSandboxServer({
      sameUser: true, maxWorkers: 1,
      command: () => (started++ ? workerCommand() : { argv: [process.execPath, '-e', leaves], cwd: folder }),
    });
    await new Promise<void>((resolve) => server!.listen(join(folder, 's'), resolve));
    const worker = () => {
      const socket = connect(join(folder, 's'));
      let heard = '';
      socket.on('error', () => {}).on('data', (chunk) => (heard += chunk.toString()));
      return { socket, heard: () => heard };
    };
    const first = worker();
    await vi.waitFor(() => expect(started).toBe(1));
    // Its output is still held: a second one is let in all the same.
    await vi.waitFor(async () => {
      const next = worker();
      await vi.waitFor(() => expect(next.heard()).toContain('ready'), { timeout: 900 }).finally(() => next.socket.destroy());
    }, { timeout: 2_500 });
    expect(first.heard()).not.toContain('stopped');
    first.socket.destroy();
  }, 10_000);

  it('takes no more workers than it may', async () => {
    await listen(1);
    await sandbox.forAccount(1).runAction('return 1', {}).catch(() => {});
    await expect(sandbox.forAccount(2).runAction('return 1', {})).rejects.toThrow(CodeUnavailableError);
  });
});
