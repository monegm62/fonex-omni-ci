import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import {
  ForbiddenError,
  hasMinimumRole,
  JwtVerifier,
  resolveAuthConfig,
  type AuthConfig,
  type AuthenticatedActor,
  type OmniRole,
} from './auth.js';

export const SERVICE_NAME = 'omni-flows';
export const SERVICE_VERSION = '0.1.0';

declare module 'fastify' {
  interface FastifyRequest {
    actor?: AuthenticatedActor;
  }
}

export function buildApp(authConfig?: Partial<AuthConfig>): FastifyInstance {
  const app = Fastify({ logger: false });
  const verifier = new JwtVerifier(resolveAuthConfig(authConfig));

  async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) {
      await reply.code(401).send({ error: 'unauthorized', message: 'Missing bearer token' });
      return;
    }
    try {
      request.actor = await verifier.verify(header.slice(7).trim());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid token';
      if (err instanceof ForbiddenError) {
        await reply.code(403).send({ error: 'forbidden', message });
        return;
      }
      await reply.code(401).send({ error: 'unauthorized', message });
    }
  }

  function requireRole(minimumRole: OmniRole) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      await authenticate(request, reply);
      if (reply.sent || !request.actor) return;
      if (!hasMinimumRole(request.actor.role, minimumRole)) {
        await reply.code(403).send({
          error: 'forbidden',
          message: `Requires at least '${minimumRole}' role`,
        });
      }
    };
  }

  app.get('/health', async () => ({
    status: 'ok',
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    timestamp: new Date().toISOString(),
  }));

  app.get('/v1/info', { preHandler: authenticate }, async (request) => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: 'omni_flows',
    actor_email: request.actor?.email,
    actor_role: request.actor?.role,
  }));

  app.get('/v1/admin/status', { preHandler: requireRole('admin') }, async (request) => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: 'omni_flows',
    actor_role: request.actor?.role,
  }));

  return app;
}
