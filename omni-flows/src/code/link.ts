/** How the pool reaches a worker: a child process, in bubblewrap or not, or one in the sandbox container. */
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const BWRAP = '/usr/bin/bwrap';

export type RunningMode = 'bwrap' | 'local' | 'container';

export interface WorkerLink {
  input: Writable;
  output: Readable;
  /** The sandbox container sends the errors with its last message instead. */
  errors?: Readable;
  kill(): void;
  /** Called once, when the worker is gone or could not be started. */
  onGone(gone: (reason?: string) => void): void;
}

/**
 * The bubblewrap command line: no network, a read-only view of the runtime and the worker, a
 * fresh /tmp, nothing else from the host. Alpine keeps the musl loader in a real /lib.
 */
export function bwrapArgv(appRoot: string, command: string[], bwrap = BWRAP): string[] {
  const app = appRoot.replace(/\/+$/, '');
  const binds = [
    'package.json',
    'dist/code',
    'node_modules/isolated-vm',
    'node_modules/node-gyp-build',
  ].flatMap((path) => ['--ro-bind', `${app}/${path}`, `${app}/${path}`]);
  return [
    bwrap,
    '--die-with-parent',
    '--new-session',
    '--unshare-all',
    '--unshare-user',
    '--disable-userns',
    '--cap-drop', 'ALL',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind-try', '/lib', '/lib',
    '--ro-bind-try', '/lib64', '/lib64',
    ...binds,
    '--proc', '/proc',
    '--dev', '/dev',
    '--size', String(64 * 1024 * 1024),
    '--tmpfs', '/tmp',
    '--hostname', 'sandbox',
    '--chdir', '/tmp',
    '--',
    ...command,
  ];
}

/** The worker process itself, without anything around it. */
export function workerCommand(): { argv: string[]; cwd: string } {
  // Run from dist, or from the sources under tsx (development and tests).
  const fromSources = import.meta.url.endsWith('.ts');
  const here = fileURLToPath(new URL('.', import.meta.url));
  const argv = [
    process.execPath,
    '--no-node-snapshot',
    '--max-old-space-size=128',
    ...(fromSources ? ['--import', 'tsx'] : []),
    `${here}worker.${fromSources ? 'ts' : 'js'}`,
  ];
  return { argv, cwd: here };
}

export function openWorker(sandbox: RunningMode, socketPath: string): WorkerLink {
  return sandbox === 'container' ? throughSocket(socketPath) : asChild(sandbox);
}

function throughSocket(path: string): WorkerLink {
  const socket = connect(path);
  return {
    input: socket,
    output: socket,
    kill: () => void socket.destroy(),
    onGone(gone) {
      let reason: string | undefined;
      socket.once('error', (err) => (reason = err.message));
      socket.once('close', () => gone(reason));
    },
  };
}

function asChild(sandbox: 'bwrap' | 'local'): WorkerLink {
  const { argv: node, cwd: here } = workerCommand();
  const [argv, cwd] =
    sandbox === 'local' ? [node, here] : [bwrapArgv(fileURLToPath(new URL('../..', import.meta.url)), node), '/'];
  // Nothing of the service's environment reaches the worker; Windows cannot start without this one.
  const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};
  const child = spawn(argv[0]!, argv.slice(1), { cwd, env: env as NodeJS.ProcessEnv, windowsHide: true });
  // A write to a worker that just died; `close` reports it.
  child.stdin.on('error', () => undefined);
  return {
    input: child.stdin,
    output: child.stdout,
    errors: child.stderr,
    kill: () => void child.kill('SIGKILL'),
    onGone(gone) {
      child.once('error', (err) => gone(err.message));
      child.once('close', () => gone());
    },
  };
}
