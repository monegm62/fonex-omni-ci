/**
 * The service, in OMNI_FLOWS_PROCESSES processes behind one port: Node runs the engine on one core, so a
 * second process is a second core. They share nothing but PostgreSQL and Redis, as two services would.
 */
import cluster, { type Worker } from 'node:cluster';
import { processCount, resolveAppConfig } from './config.js';

const PAUSE_MS = 1_000;
const MAX_PAUSE_MS = 30_000;
const MINUTE_MS = 60_000;
/** So many processes that served and died within a minute: the service ends, and Docker shows it. */
const MAX_DEATHS = 5;
/** A little more than service.ts gives itself. */
const STOP_MS = 20_000;

const count = checkedSettings();

if (process.argv.includes('--check')) {
  // `node dist/server.js --check`: may it start with these settings? Nothing else.
} else if (count === 1 || cluster.isWorker) {
  await import('./service.js');
} else {
  superviseProcesses(count);
}

/** A wrong setting ends the service with one line that names it, before any process is started. */
function checkedSettings(): number {
  try {
    resolveAppConfig();
    return processCount();
  } catch (err) {
    console.error(`omni-flows does not start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

function superviseProcesses(processes: number): void {
  const serving = new Set<Worker>();
  let served = false;
  let stopping = false;
  /** Replacements in a row that never served: each waits longer, and the others go on meanwhile. */
  let failed = 0;
  let deaths: number[] = [];
  const say = (worker: Worker, what: string) => console.error(`omni-flows: process ${worker.process.pid} ${what}`);

  const stop = (signal: NodeJS.Signals, exitCode = 0) => {
    if (stopping) return;
    stopping = true;
    process.exitCode = exitCode;
    const all = Object.values(cluster.workers ?? {}).flatMap((worker) => worker ?? []);
    for (const worker of all) worker.process.kill(signal);
    // The parent ends by itself with the last of them.
    setTimeout(() => all.forEach((worker) => worker.process.kill('SIGKILL')), STOP_MS).unref();
  };

  cluster.on('listening', (worker) => {
    serving.add(worker);
    served = true;
    failed = 0;
    say(worker, 'serves');
  });
  cluster.on('exit', (worker, code, signal) => {
    if (stopping) return;
    say(worker, `ended (${signal ?? code})`);
    const now = Date.now();
    deaths = deaths.filter((at) => at > now - MINUTE_MS);
    if (serving.delete(worker)) deaths.push(now);
    else failed++;
    // None has ever served: a setting is wrong. Or they serve and die again and again.
    if (!served || deaths.length >= MAX_DEATHS) return stop('SIGTERM', 1);
    const pause = Math.min(PAUSE_MS * 2 ** Math.max(0, deaths.length + failed - 1), MAX_PAUSE_MS);
    setTimeout(() => void (stopping || cluster.fork()), pause);
  });
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  for (let i = 0; i < processes; i++) cluster.fork();
}
