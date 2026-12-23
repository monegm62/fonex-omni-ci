/** The engine's CodeRunner on the service's one sandbox (design 8.6). */
import { CodeError, type ActionResult, type CodeSandbox } from '../code/index.js';
import { StepError, type ActionKey, type CodeInput, type CodeRunner } from './ports.js';

/** `sandbox` is asked for at each run: the engine is built before the app that holds it. */
export function createSandboxRunner(sandbox: () => CodeSandbox): CodeRunner {
  async function logged(input: CodeInput, work: Promise<ActionResult>): Promise<ActionResult> {
    try {
      const done = await work;
      input.log(done.logs);
      return done;
    } catch (err) {
      if (err instanceof CodeError) input.log(err.logs);
      throw err;
    }
  }
  const runner = (input: CodeInput) => sandbox().forAccount(input.accountId);

  return {
    async run(input) {
      const bridge = (name: string, args: unknown) => input.action(name as ActionKey, args as object);
      const { params } = await logged(input, runner(input).runAction(input.code, input.scope, bridge));
      return { params };
    },
    // No actions: a condition only answers.
    async evaluate(input) {
      const { result } = await logged(input, runner(input).runAction(input.code, input.scope));
      // Design 7: the code answers with a boolean; "false" in quotes would otherwise be true.
      if (typeof result !== 'boolean') throw new StepError('A condition must return true or false');
      return result;
    },
  };
}
