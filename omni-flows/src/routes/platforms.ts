import type { FastifyInstance } from 'fastify';
import { FLOW_TYPES, paletteFor, type FlowType } from '../flows/catalogue.js';
import { notFound } from '../http/errors.js';
import type { Guards } from '../http/guards.js';

export function platformRoutes(app: FastifyInstance, guards: Guards): void {
  app.get(
    '/v1/platforms/:type/steps',
    { onRequest: guards.requireWorkspaceRole('supervisor') },
    async (request) => {
      const { type } = request.params as { type: FlowType };
      if (!FLOW_TYPES.includes(type)) throw notFound('Unknown channel type');
      return { items: paletteFor(type) };
    },
  );
}
