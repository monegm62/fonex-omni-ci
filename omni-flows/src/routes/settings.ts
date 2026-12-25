import type { FastifyInstance } from 'fastify';
import type { AutomationSettingsRepository } from '../db/repositories.js';
import type { Audit } from '../audit.js';
import type { Guards } from '../http/guards.js';

const DEFAULT_INTENT_THRESHOLD = 40;
const DEFAULT_HANDOVER_TIMEOUT_SEC = 0;
/** omni-core takes no longer a Handover Timeout than a day. */
const MAX_HANDOVER_TIMEOUT_SEC = 86_400;

export function settingsRoutes(
  app: FastifyInstance,
  guards: Guards,
  audit: Audit,
  settingsRepo: AutomationSettingsRepository,
): void {
  app.get('/v1/settings', { onRequest: guards.requireWorkspaceRole('admin') }, async (request) => {
    const accountId = request.workspaceActor!.accountId;
    const existing = await settingsRepo.getByAccount(accountId);
    return {
      account_id: accountId,
      intent_confidence_threshold: existing?.intentConfidenceThreshold ?? DEFAULT_INTENT_THRESHOLD,
      handover_timeout_sec: existing?.handoverTimeoutSec ?? DEFAULT_HANDOVER_TIMEOUT_SEC,
      language_detection: existing?.languageDetection ?? false,
    };
  });

  app.put('/v1/settings', { onRequest: guards.requireWorkspaceRole('admin') }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const threshold = body['intent_confidence_threshold'];
    const handoverTimeout = body['handover_timeout_sec'];
    const languageDetection = body['language_detection'];

    if (
      typeof threshold !== 'number' ||
      !Number.isInteger(threshold) ||
      threshold < 0 ||
      threshold > 100
    ) {
      return reply.code(422).send({
        error: 'unprocessable_entity',
        message: 'intent_confidence_threshold must be an integer between 0 and 100',
      });
    }
    if (
      typeof handoverTimeout !== 'number' ||
      !Number.isInteger(handoverTimeout) ||
      handoverTimeout < 0 ||
      handoverTimeout > MAX_HANDOVER_TIMEOUT_SEC
    ) {
      return reply.code(422).send({
        error: 'unprocessable_entity',
        message: `handover_timeout_sec must be an integer between 0 and ${MAX_HANDOVER_TIMEOUT_SEC}`,
      });
    }
    if (typeof languageDetection !== 'boolean') {
      return reply.code(422).send({
        error: 'unprocessable_entity',
        message: 'language_detection must be a boolean',
      });
    }

    const accountId = request.workspaceActor!.accountId;
    const saved = await settingsRepo.upsert({
      accountId,
      intentConfidenceThreshold: threshold,
      handoverTimeoutSec: handoverTimeout,
      languageDetection,
    });
    await audit(request, 'flows.settings.updated', 'flows.settings', null);
    return {
      account_id: saved.accountId,
      intent_confidence_threshold: saved.intentConfidenceThreshold,
      handover_timeout_sec: saved.handoverTimeoutSec,
      language_detection: saved.languageDetection,
    };
  });
}
