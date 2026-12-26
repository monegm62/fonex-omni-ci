/**
 * The code sandbox as a container of its own (OMNI_FLOWS_SANDBOX=container): it has no network and no secret,
 * and is reached only through a unix socket in a folder shared with omni-flows. A connection is one worker
 * process, and closing it kills the worker. Every worker runs as a user of its own, so that code that breaks out
 * of its isolate can neither read nor stop another company's worker, nor this process.
 *
 *   node dist/code/sandbox-server.js <socket>
 */
import { spawn } from 'node:child_process';
import { chmodSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { workerCommand } from './link.js';
import type { WorkerMessage } from './protocol.js';

const FIRST_USER = 20_000;
const USERS = 40_000;
const MAX_WORKERS = 32;
const STDERR_CHARS = 4_000;

export interface SandboxServerOptions {
  /** Workers run as this process's own user: tests only. */
  sameUser?: boolean;
  maxWorkers?: number;
  /** Tests start something else than a worker. */
  command?: typeof workerCommand;
}

/** Why this process must not run other people's code, or nothing. */
export function refusal(uid: number | undefined, interfaces: string[]): string | undefined {
  if (uid !== 0) return 'it needs the right to give every worker its own user (start it as root without other rights)';
  if (interfaces.some((name) => name !== 'lo')) return 'this container has a network';
  return undefined;
}

/** Ends what a worker left behind, which its own end does not. */
function killUser(uid: number): void {
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      // Not the owner of the folder, which a process can change.
      const real = /^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
      if (Number(real) === uid) process.kill(Number(pid), 'SIGKILL');
    } catch {
      // It has ended meanwhile.
    }
  }
}

export function createSandboxServer({
  sameUser = false, maxWorkers = MAX_WORKERS, command = workerCommand,
}: SandboxServerOptions = {}): Server {
  let last = 0;
  let live = 0;
  return createServer((socket: Socket) => {
    socket.on('error', () => {}); // `close` follows.
    if (live >= maxWorkers) return void socket.destroy();
    live += 1;
    // The oldest user first: whoever had it is gone for thousands of workers.
    const uid = FIRST_USER + (last++ % USERS);
    const { argv, cwd } = command();
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env: {}, ...(sameUser ? {} : { uid, gid: uid }) });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-STDERR_CHARS)));
    child.stdin.on('error', () => {});
    socket.pipe(child.stdin);
    child.stdout.pipe(socket, { end: false });
    child.once('error', (err) => (stderr = err.message));
    // At once: what the worker left behind can hold its output open, and then `close` never comes.
    let freed = false;
    const free = () => {
      if (freed) return;
      freed = true;
      live -= 1;
      if (!sameUser) killUser(uid);
    };
    child.once('exit', free);
    child.once('close', () => {
      free(); // It could not be started at all.
      if (!socket.destroyed) socket.end(`\n${JSON.stringify({ t: 'stopped', stderr } satisfies WorkerMessage)}\n`);
    });
    socket.once('close', () => child.kill('SIGKILL'));
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2] ?? '/run/omni-code/code.sock';
  const reason = refusal(process.getuid?.(), Object.keys(networkInterfaces()));
  if (reason) {
    console.error(`code sandbox: not started, ${reason}`);
    process.exit(1);
  }
  rmSync(path, { force: true }); // Of a container that was stopped.
  const server = createSandboxServer();
  server.listen(path, () => {
    // Its group is omni-flows' own (the compose file); the workers are in no group that may.
    chmodSync(path, 0o660);
    console.log(`code sandbox: ready (${fileURLToPath(import.meta.url)})`);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));
}
