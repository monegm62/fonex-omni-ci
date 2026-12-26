import type { FastifyInstance } from 'fastify';

/** An expected refusal, answered as `{error, message}`. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly errorCode: string,
    message: string,
  ) {
    super(message);
  }
}

/** A flow that cannot be saved or published; the editor marks each problem's step. */
export class FlowFormatError extends HttpError {
  constructor(
    readonly problems: object[],
    message = 'The flow has problems',
  ) {
    super(422, 'flow_format_error', message);
  }
}

export const notFound = (message: string) => new HttpError(404, 'not_found', message);
export const conflict = (message: string) => new HttpError(409, 'conflict', message);
export const invalid = (message: string, code = 'unprocessable_entity') => new HttpError(422, code, message);

const CLIENT_ERRORS: Record<number, string> = {
  400: 'bad_request',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
};

/** Database text never leaves the service: unexpected errors get a generic answer. */
export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: 'not_found', message: 'Route not found' }),
  );

  app.setErrorHandler((error, request, reply) => {
    const err = error as Error & { code?: string; statusCode?: number; validation?: unknown };
    if (err instanceof HttpError) {
      const problems = err instanceof FlowFormatError ? { problems: err.problems } : {};
      return reply.code(err.statusCode).send({ error: err.errorCode, message: err.message, ...problems });
    }
    if (err.validation) {
      return reply.code(422).send({ error: 'unprocessable_entity', message: err.message });
    }
    // Two writers past the same check (unique) or a row that is still referenced.
    if (err.code === '23505' || err.code === '23503') {
      return reply
        .code(409)
        .send({ error: 'conflict', message: 'The change conflicts with existing data' });
    }
    // A check constraint: values that are each fine but not together.
    if (err.code === '23514') {
      return reply
        .code(422)
        .send({ error: 'unprocessable_entity', message: 'The values are not consistent' });
    }
    const status = err.statusCode ?? 500;
    if (status < 500) {
      return reply
        .code(status)
        .send({ error: CLIENT_ERRORS[status] ?? 'bad_request', message: err.message });
    }
    request.log.error({ err }, 'request failed');
    return reply.code(500).send({ error: 'internal_error', message: 'Internal server error' });
  });
}

/** Only what cannot carry tokens, bodies or row values. */
export const logSerializers = {
  req: (request: { method: string; url: string }) => ({
    method: request.method,
    url: request.url.split('?')[0],
  }),
  res: (reply: { statusCode: number }) => ({ statusCode: reply.statusCode }),
  err: (err: Error & { code?: string }) => ({
    type: err.name,
    code: err.code,
    // Frames only: the message line can quote row values.
    stack: (err.stack ?? '')
      .split('\n')
      .filter((line) => line.startsWith('    at '))
      .join('\n'),
    message: '',
  }),
};
