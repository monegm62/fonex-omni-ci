/**
 * Whether this service's code sandbox works and keeps code in: `node dist/code/check.js` inside the omni-flows
 * container. deploy/production-check.sh and deploy/tests/code-sandbox.sh ask it. Exits 0 when all is well.
 */
import { pathToFileURL } from 'node:url';
import { resolveAppConfig } from '../config.js';
import { createCodeRunner, type CodeSandbox } from './index.js';

export async function checkSandbox(sandbox: CodeSandbox): Promise<string[]> {
  const problems: string[] = [];
  await sandbox.start();
  if (sandbox.status() !== 'ok') return [`the sandbox does not run code (${sandbox.status()})`];
  const one = await sandbox.forAccount(1).runAction('return $.payload.n + 1', { payload: { n: 41 } });
  if (one.result !== 42) problems.push('the code gave a wrong result');
  const reach = 'return [typeof process, typeof require, typeof fetch, typeof WebAssembly].join()';
  const seen = await sandbox.forAccount(2).runAction(reach, {});
  if (seen.result !== 'undefined,undefined,undefined,undefined') problems.push('the code sees more than it should');
  const endless = await sandbox.forAccount(1).runAction('while (true) {}', {}).then(
    () => 'finished',
    (err: { code?: string }) => err.code,
  );
  if (endless !== 'code_timeout') problems.push(`code without an end was not stopped (${endless})`);
  return problems;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { sandboxMode, sandboxSocket } = resolveAppConfig();
  const sandbox = createCodeRunner({ sandbox: sandboxMode, socketPath: sandboxSocket });
  const problems = await checkSandbox(sandbox).catch((err: Error) => [err.message]);
  sandbox.close();
  console.log(problems.length ? problems.join('\n') : `the code sandbox works (${sandboxMode})`);
  process.exit(problems.length ? 1 : 0);
}
