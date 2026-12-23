/**
 * The service's one code sandbox: the function routes use it, and the engine must use the same
 * one (`app.codeSandbox`), so the worker limit is the service's and not each caller's.
 */
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/schema.js';
import { dbFunctions } from './db.js';
import { createCodeRunner, type CodeSandbox } from './index.js';

declare module 'fastify' {
  interface FastifyInstance {
    codeSandbox: CodeSandbox;
  }
}

export function attachCodeSandbox(app: FastifyInstance, config: AppConfig, db?: Kysely<Database>): CodeSandbox {
  const sandbox = createCodeRunner({
    sandbox: config.sandboxMode,
    functions: db && dbFunctions(db),
    log: (line) => app.log.error(line),
  });
  app.decorate('codeSandbox', sandbox);
  // Not awaited: a sandbox that does not work must not keep the service from starting.
  app.addHook('onReady', async () => {
    void sandbox.start();
  });
  app.addHook('onClose', async () => sandbox.close());
  return sandbox;
}
