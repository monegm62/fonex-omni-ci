import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ForbiddenError,
  hasMinimumRole,
  type AuthenticatedActor,
  type JwtVerifier,
  type OmniRole,
} from '../auth.js';
import {
  parseWorkspaceId,
  WorkspaceHttpError,
  type WorkspaceAccessClient,
  type WorkspaceActor,
} from '../workspace.js';

declare module 'fastify' {
  interface FastifyRequest {
    actor?: AuthenticatedActor;
    workspaceActor?: WorkspaceActor;
  }
}

export type Hook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

export interface Guards {
  authenticate: Hook;
  requireRole: (minimumRole: OmniRole) => Hook;
  /** Workspace membership from omni-core; use as `onRequest` so bodies are read after it. */
  requireWorkspaceRole: (minimumRole: OmniRole) => Hook;
}

export function createGuards(verifier: JwtVerifier, workspaces: WorkspaceAccessClient): Guards {
  const deny = (reply: FastifyReply, status: number, error: string, message: string) =>
    reply.code(status).send({ error, message });

  const authenticate: Hook = async (request, reply) => {
    const header = request.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) {
      await deny(reply, 401, 'unauthorized', 'Missing bearer token');
      return;
    }
    try {
      request.actor = await verifier.verify(header.slice(7).trim());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid token';
      if (err instanceof ForbiddenError) {
        await deny(reply, 403, 'forbidden', message);
        return;
      }
      await deny(reply, 401, 'unauthorized', message);
    }
  };

  const requireRole =
    (minimumRole: OmniRole): Hook =>
    async (request, reply) => {
      await authenticate(request, reply);
      if (reply.sent || !request.actor) return;
      if (!hasMinimumRole(request.actor.role, minimumRole)) {
        await deny(reply, 403, 'forbidden', `Requires at least '${minimumRole}' role`);
      }
    };

  const requireWorkspaceRole =
    (minimumRole: OmniRole): Hook =>
    async (request, reply) => {
      await authenticate(request, reply);
      if (reply.sent || !request.actor) return;

      let resolved: WorkspaceActor | null;
      try {
        const workspaceId = parseWorkspaceId(request.headers['x-omni-workspace-id']);
        resolved = await workspaces.resolve(request.actor, workspaceId);
      } catch (err) {
        if (err instanceof WorkspaceHttpError) {
          await deny(reply, err.statusCode, err.errorCode, err.message);
          return;
        }
        throw err;
      }

      if (!resolved) {
        await deny(reply, 403, 'forbidden', 'Access to requested workspace denied');
        return;
      }
      if (!hasMinimumRole(resolved.role, minimumRole)) {
        await deny(reply, 403, 'forbidden', `Requires at least '${minimumRole}' role`);
        return;
      }
      request.workspaceActor = resolved;
    };

  return { authenticate, requireRole, requireWorkspaceRole };
}
