import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import {
  resolveVoiceAuthConfig,
  VoiceJwtVerifier,
  type AuthenticatedActor,
  type VoiceAuthConfig,
} from './auth.js';

export const SERVICE_NAME = 'omni-voice';
export const SERVICE_VERSION = '0.1.0';

declare module 'fastify' {
  interface FastifyRequest {
    actor?: AuthenticatedActor;
  }
}

export function buildVoiceApp(authConfig?: Partial<VoiceAuthConfig>): FastifyInstance {
  const app = Fastify({ logger: false });
  const pbxTargetMode = process.env.OMNI_VOICE_PBX_MODE ?? 'test-only';

  const verifier = new VoiceJwtVerifier(resolveVoiceAuthConfig(authConfig));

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
      await reply.code(401).send({ error: 'unauthorized', message });
    }
  }

  app.get('/health', async () => ({
    status: 'ok',
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    pbx_mode: pbxTargetMode,
    timestamp: new Date().toISOString(),
  }));

  app.get('/v1/info', { preHandler: authenticate }, async (request) => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: 'omni_voice',
    pbx_mode: pbxTargetMode,
    actor_email: request.actor?.email,
  }));

  return app;
}
