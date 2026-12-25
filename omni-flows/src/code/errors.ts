/** What can go wrong with user code. `logs` holds what the code logged before it failed. */
export type CodeErrorCode =
  | 'code_syntax'
  | 'code_timeout'
  | 'code_memory'
  | 'code_thrown'
  | 'code_unavailable';

export class CodeError extends Error {
  logs: string[] = [];
  constructor(
    readonly code: CodeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class CodeSyntaxError extends CodeError {
  constructor(message: string) {
    super('code_syntax', message);
  }
}
export class CodeTimeoutError extends CodeError {
  constructor(message = 'The code ran for too long') {
    super('code_timeout', message);
  }
}
export class CodeMemoryError extends CodeError {
  constructor(message = 'The code used too much memory') {
    super('code_memory', message);
  }
}
export class CodeThrownError extends CodeError {
  constructor(message: string) {
    super('code_thrown', message);
  }
}
/** Not the code's fault: no sandbox, or every worker is busy. */
export class CodeUnavailableError extends CodeError {
  constructor(message = 'The code sandbox is not available') {
    super('code_unavailable', message);
  }
}
