/** OMNI_FLOWS_PROCESSES: the parent of the service's processes, run as it runs in the container. */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

const freePort = async () => {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  return port;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Windows has no signals to stop a service with.
describe.skipIf(process.platform === 'win32')('several processes', () => {
  let parent: ChildProcess | undefined;
  let said = '';
  let port: number;
  const pids = (what: string) => [...said.matchAll(new RegExp(`process (\\d+) ${what}`, 'g'))].map((m) => Number(m[1]));

  async function start(env: Record<string, string> = {}) {
    said = '';
    port = await freePort();
    parent = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env, NODE_ENV: 'development', PORT: String(port), OMNI_FLOWS_PROCESSES: '2',
        // Nothing answers there: the processes must live without it.
        DATABASE_URL: 'postgres://x:x@127.0.0.1:1/x', REDIS_URL: 'redis://127.0.0.1:1', ...env,
      },
    });
    parent.stderr!.setEncoding('utf8').on('data', (text: string) => (said += text));
  }
  afterEach(() => void parent?.kill('SIGKILL'));

  it('replaces one that dies, after a pause, while the other serves; and all end on SIGTERM', async () => {
    await start();
    await expect.poll(() => pids('serves').length, { timeout: 20_000 }).toBe(2);
    const [first, second] = pids('serves');
    process.kill(first!, 'SIGKILL');
    const died = Date.now();
    await expect.poll(() => pids('ended')).toEqual([first]);
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(503);
    await expect.poll(() => pids('serves').length, { timeout: 20_000 }).toBe(3);
    expect(Date.now() - died).toBeGreaterThan(900);

    const third = pids('serves')[2]!;
    parent!.kill('SIGTERM');
    await once(parent!, 'exit');
    expect(parent!.exitCode).toBe(0);
    expect([second!, third].map(alive)).toEqual([false, false]);
  }, 60_000);

  it('ends itself when its processes keep dying', async () => {
    await start();
    let killed = 0;
    const killer = setInterval(() => {
      for (const pid of pids('serves').slice(killed)) {
        killed++;
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Gone already.
        }
      }
    }, 50);
    const [code] = (await once(parent!, 'exit')) as [number];
    clearInterval(killer);
    expect(code).toBe(1);
    expect(killed).toBeGreaterThanOrEqual(5);
    expect(pids('serves').some(alive)).toBe(false);
  }, 90_000);

  it('does not start with settings that no process can start with', async () => {
    await start({ NODE_ENV: 'production', OMNI_CORE_URL: 'nonsense' });
    const [code] = (await once(parent!, 'exit')) as [number];
    expect(code).toBe(1);
  }, 30_000);
});
