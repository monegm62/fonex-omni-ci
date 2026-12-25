/**
 * Worker processes that run user code. A worker takes one run at a time and is killed when a run
 * passes a limit. The wall clock is enforced here, outside the process that could be stuck.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CodeError,
  CodeMemoryError,
  CodeSyntaxError,
  CodeThrownError,
  CodeTimeoutError,
  CodeUnavailableError,
} from './errors.js';
import {
  LOG_LINE_CHARS,
  LOG_LINES,
  LOG_TOTAL_CHARS,
  type CallKind,
  type CallReply,
  type HostMessage,
  type Limits,
  type WorkerMessage,
} from './protocol.js';

export const DEFAULT_LIMITS: Limits = {
  memoryMb: 64,
  cpuMs: 1_000,
  wallMs: 5_000,
  rssMb: 256,
  outputBytes: 256 * 1024,
  maxCalls: 20,
  maxDepth: 5,
};

const BWRAP = '/usr/bin/bwrap';
const START_TIMEOUT_MS = 15_000;
const MAX_WAITING = 100;
/** How often a run that found the queue full looks again. */
const RETRY_MS = 50;
/** A worker that sends a longer line than this is not behaving. */
const MAX_LINE_CHARS = 2 * 1024 * 1024;

export type SandboxMode = 'bwrap' | 'local';

export interface Job {
  code: string;
  context: string;
  args: string;
}

export interface JobResult {
  envelope: string;
  logs: string[];
}

/** `over` aborts when the run ends, however it ends. */
export type Answer = (kind: CallKind, name: string, payload: string, over: AbortSignal) => Promise<CallReply>;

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

function command(sandbox: SandboxMode): { argv: string[]; cwd: string } {
  // Run from dist, or from the sources under tsx (development and tests).
  const fromSources = import.meta.url.endsWith('.ts');
  const here = fileURLToPath(new URL('.', import.meta.url));
  const node = [
    process.execPath,
    '--no-node-snapshot',
    '--max-old-space-size=128',
    ...(fromSources ? ['--import', 'tsx'] : []),
    `${here}worker.${fromSources ? 'ts' : 'js'}`,
  ];
  if (sandbox === 'local') return { argv: node, cwd: here };
  return { argv: bwrapArgv(fileURLToPath(new URL('../..', import.meta.url)), node), cwd: '/' };
}

interface Worker {
  child: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
  onMessage: (message: WorkerMessage) => void;
  onExit: () => void;
  stderr: string;
  dead: boolean;
  /** The only workspace this process ever serves. */
  account?: number;
}

export interface PoolOptions {
  sandbox: SandboxMode;
  size: number;
  limits: Limits;
  log: (line: string) => void;
}

export class WorkerPool {
  private readonly idle: Worker[] = [];
  private readonly all = new Set<Worker>();
  private readonly waiting: { account: number; go: () => void }[] = [];
  /** Runs holding a worker, per workspace. */
  private readonly running = new Map<number, number>();
  private total = 0;
  private lastId = 0;
  private closed = false;

  constructor(private readonly options: PoolOptions) {}

  private start(): Worker {
    const { argv, cwd } = command(this.options.sandbox);
    // Nothing of the service's environment reaches the worker; Windows cannot start without this one.
    const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};
    const child = spawn(argv[0], argv.slice(1), { cwd, env: env as NodeJS.ProcessEnv, windowsHide: true });
    let ready!: () => void;
    let failed!: (err: Error) => void;
    const worker: Worker = {
      child,
      ready: new Promise<void>((resolve, reject) => {
        ready = resolve;
        failed = reject;
      }),
      onMessage: () => undefined,
      onExit: () => undefined,
      stderr: '',
      dead: false,
    };
    worker.ready.catch(() => undefined);
    const startTimer = setTimeout(() => this.kill(worker), START_TIMEOUT_MS);

    let buffered = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffered += chunk;
      let end;
      while (!worker.dead && (end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let message: WorkerMessage;
        try {
          message = JSON.parse(line) as WorkerMessage;
        } catch {
          this.options.log('code worker sent a line that is not JSON');
          return this.kill(worker);
        }
        if (message.t === 'ready') {
          clearTimeout(startTimer);
          ready();
        } else worker.onMessage(message);
      }
      if (buffered.length > MAX_LINE_CHARS) this.kill(worker);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      worker.stderr = (worker.stderr + chunk).slice(-4_000);
    });
    // A write to a worker that just died; `exit` reports it.
    child.stdin.on('error', () => undefined);
    const gone = () => {
      clearTimeout(startTimer);
      this.drop(worker);
      failed(new CodeUnavailableError());
      worker.onExit();
    };
    child.once('error', (err) => {
      worker.stderr = err.message;
      gone();
    });
    child.once('close', gone);
    this.all.add(worker);
    return worker;
  }

  private drop(worker: Worker): void {
    worker.dead = true;
    if (!this.all.delete(worker)) return;
    const at = this.idle.indexOf(worker);
    if (at >= 0) this.idle.splice(at, 1);
  }

  private kill(worker: Worker): void {
    worker.child.kill('SIGKILL');
    this.drop(worker);
  }

  private release(worker: Worker): void {
    if (!worker.dead) this.idle.push(worker);
  }

  /** At most half of the workers for one workspace, so one cannot stop the others' flows. */
  private free(account: number): boolean {
    const share = Math.max(1, Math.floor(this.options.size / 2));
    return this.total < this.options.size && (this.running.get(account) ?? 0) < share;
  }

  private take(account: number): void {
    this.total += 1;
    this.running.set(account, (this.running.get(account) ?? 0) + 1);
  }

  /** Waits, in a bounded queue, until this workspace may use a worker. */
  private async turn(account: number): Promise<void> {
    if (this.closed) throw new CodeUnavailableError();
    if (this.free(account)) return this.take(account);
    const busy = () => new CodeUnavailableError('Too much code is running');
    // A full queue is waited for too, within the one wall-clock limit.
    const deadline = Date.now() + this.options.limits.wallMs;
    const full = () =>
      this.waiting.length >= MAX_WAITING ||
      this.waiting.filter((entry) => entry.account === account).length >= MAX_WAITING / 2;
    while (full()) {
      if (Date.now() >= deadline) throw busy();
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      if (this.closed) throw new CodeUnavailableError();
    }
    if (this.free(account)) return this.take(account);
    await new Promise<void>((resolve, reject) => {
      const entry = {
        account,
        go: () => {
          clearTimeout(timer);
          if (this.closed) return reject(new CodeUnavailableError());
          this.take(account);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        reject(busy());
      }, Math.max(0, deadline - Date.now()));
      this.waiting.push(entry);
    });
  }

  private done(account: number): void {
    this.total -= 1;
    const left = this.running.get(account)! - 1;
    if (left) this.running.set(account, left);
    else this.running.delete(account);
    // The first in line whose workspace is under its share.
    const next = this.waiting.findIndex((entry) => this.free(entry.account));
    if (next >= 0) this.waiting.splice(next, 1)[0].go();
  }

  /** A process that has run one workspace's code is never handed to another. */
  private workerFor(account: number): Worker {
    const own = this.idle.findIndex((worker) => worker.account === account);
    if (own >= 0) return this.idle.splice(own, 1)[0];
    // Full: the one that has waited longest makes room. Holding a turn means one is idle.
    if (this.all.size >= this.options.size) this.kill(this.idle[0]);
    const worker = this.start();
    worker.account = account;
    return worker;
  }

  async run(account: number, job: Job, answer: Answer): Promise<JobResult> {
    await this.turn(account);
    try {
      return await this.runOn(this.workerFor(account), job, answer);
    } finally {
      this.done(account);
    }
  }

  private async runOn(worker: Worker, job: Job, answer: Answer): Promise<JobResult> {
    try {
      await worker.ready;
      // It can die between saying ready and getting its run.
      if (worker.dead) throw new CodeUnavailableError();
    } catch (err) {
      throw Object.assign(err as Error, { cause: `code worker did not start: ${worker.stderr}` });
    }
    const id = ++this.lastId;
    const logs: string[] = [];
    let logged = 0;
    let calls = 0;
    const { limits } = this.options;
    const write = (message: HostMessage) => {
      worker.child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    const over = new AbortController();
    return new Promise<JobResult>((resolve, reject) => {
      const fail = (err: CodeError) => {
        err.logs = logs;
        reject(err);
      };
      const end = (recycle: boolean) => {
        clearTimeout(wall);
        over.abort();
        worker.onMessage = () => undefined;
        worker.onExit = () => undefined;
        if (recycle) this.kill(worker);
        else this.release(worker);
      };
      const wall = setTimeout(() => {
        end(true);
        fail(new CodeTimeoutError());
      }, limits.wallMs);

      worker.onExit = () => {
        clearTimeout(wall);
        over.abort();
        this.options.log(`code worker stopped during a run: ${worker.stderr}`);
        fail(/out of memory/i.test(worker.stderr) ? new CodeMemoryError() : new CodeUnavailableError());
      };
      worker.onMessage = (message) => {
        if (message.t === 'ready' || message.id !== id) return;
        if (message.t === 'log') {
          const line = String(message.line).slice(0, LOG_LINE_CHARS);
          if (logs.length < LOG_LINES && logged + line.length <= LOG_TOTAL_CHARS) {
            logs.push(line);
            logged += line.length;
          }
        } else if (message.t === 'call') {
          // The worker counts too; this holds if the code ever gets hold of the worker.
          if (++calls > limits.maxCalls) return;
          const { seq } = message;
          void answer(message.kind, message.name, message.payload, over.signal).then((reply) => {
            if (!worker.dead) write({ t: 'reply', seq, reply });
          });
        } else {
          end(message.recycle);
          if (message.ok) resolve({ envelope: message.envelope, logs });
          else if (message.failure === 'syntax') fail(new CodeSyntaxError(message.message));
          else if (message.failure === 'timeout') fail(new CodeTimeoutError());
          else if (message.failure === 'memory') fail(new CodeMemoryError());
          else fail(new CodeThrownError(message.message));
        }
      };
      write({ t: 'run', id, ...job, limits });
    });
  }

  close(): void {
    this.closed = true;
    for (const worker of [...this.all]) this.kill(worker);
    for (const entry of this.waiting.splice(0)) entry.go();
  }
}
