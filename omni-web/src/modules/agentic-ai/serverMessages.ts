/** What omni-ai refuses, by its code (`omni-ai/app/error_codes.json`). Its English text is only for API clients. */
import type { TFunction } from 'i18next';
import { AiApiError, type Coded, type RunError } from '@/app/aiApi';
import { ApiError } from '@/app/api';

/** Codes whose words already stand in another place; every other code has its own under `agenticAi.errors`. */
export const ERROR_KEYS: Record<string, string> = {
  not_found: 'flowEditor.problem.not_found',
  invalid_request: 'agenticAi.common.saveFailed',
  agent_not_found: 'agenticAi.agents.notFound',
  skill_not_found: 'agenticAi.skills.notFound',
  conversation_not_found: 'observe.serverMessage.noConversation',
  own_sub_agent: 'agenticAi.agents.form.errors.selfSubAgent',
  sub_agent_loop: 'agenticAi.agents.form.errors.teamLoop',
  unknown_agents: 'agenticAi.agents.form.errors.unknownAgents',
  unknown_skills: 'agenticAi.agents.form.errors.unknownSkills',
  unknown_sources: 'agenticAi.agents.form.errors.unknownSources',
  unknown_tools: 'agenticAi.agents.form.errors.unknownTools',
  no_agent_connected: 'agenticAi.aiChannels.noAgent',
  pending_approval: 'agenticAi.testConsole.approval.pendingFirst',
  call_decided: 'inbox.approval.decided',
  call_expired: 'inbox.approval.expired',
  call_running: 'inbox.approval.running',
  call_unfinished: 'inbox.approval.unfinished',
  conversation_closed: 'inbox.approval.closed',
  agent_inactive: 'inbox.approval.inactive',
  agent_failed: 'observe.serverMessage.agentFailed',
  suggestion_running: 'inbox.assist.reasons.busy',
  file_no_rows: 'agenticAi.knowledgeBase.server.noDataRows',
  file_format: 'agenticAi.knowledgeBase.server.unsupportedSpreadsheet',
  file_type: 'agenticAi.knowledgeBase.form.errors.supportedFiles',
  file_too_large: 'agenticAi.knowledgeBase.server.tooLarge',
  file_unpacked_too_large: 'agenticAi.knowledgeBase.server.unpackedTooLarge',
  file_too_heavy: 'agenticAi.knowledgeBase.server.tooHeavy',
  request_too_large: 'agenticAi.knowledgeBase.server.bodyTooLarge',
  columns_fixed: 'agenticAi.knowledgeBase.columns.fixedOnManage',
  search_column_required: 'agenticAi.knowledgeBase.form.errors.searchRequired',
  source_syncing: 'agenticAi.knowledgeBase.server.alreadySyncing',
  source_syncs_from_store: 'agenticAi.knowledgeBase.server.syncsFromStore',
  sync_cooldown: 'agenticAi.knowledgeBase.manage.cooldown',
  sync_failed: 'agenticAi.knowledgeBase.syncFailed',
  address_unresolved: 'agenticAi.knowledgeBase.server.unresolved',
  address_not_https: 'observe.serverMessage.httpsOnly',
  products_json_url: 'agenticAi.knowledgeBase.store.errors.productsJson',
  store_view: 'agenticAi.knowledgeBase.store.errors.invalidStoreView',
  store_refused_catalogue: 'agenticAi.knowledgeBase.server.publicCatalogueRefused',
  store_redirects: 'agenticAi.knowledgeBase.server.redirects',
  website_url: 'agenticAi.knowledgeBase.website.urlInvalid',
  mcp_syncing: 'agenticAi.mcps.alreadySyncing',
  url_required: 'agenticAi.mcps.form.errors.urlRequired',
  url_invalid: 'agenticAi.mcps.form.errors.invalidUrl',
  duplicate_name: 'agenticAi.mcps.form.errors.duplicate',
  header_names_unique: 'agenticAi.mcps.form.errors.unique',
  header_value_required: 'agenticAi.mcps.form.errors.valueRequired',
  name_required: 'agenticAi.customTools.form.errors.nameRequired',
  tool_name_rule: 'agenticAi.customTools.form.nameRule',
  description_too_long: 'agenticAi.customTools.form.errors.descriptionTooLong',
  language_required: 'agenticAi.customTools.form.errors.languageRequired',
  javascript_unavailable: 'agenticAi.customTools.form.errors.javascript',
  source_required: 'agenticAi.customTools.form.errors.sourceRequired',
  entry_required: 'agenticAi.customTools.form.errors.entryRequired',
  code_syntax: 'agenticAi.customTools.form.errors.syntax',
  pick_entry: 'agenticAi.customTools.form.errors.pickEntry',
  no_parameters: 'agenticAi.customTools.form.errors.noParameters',
  last_good_parameters: 'agenticAi.customTools.form.errors.lastGoodParameters',
  last_good_functions: 'agenticAi.customTools.form.errors.lastGoodFunctions',
  unsupported_type: 'agenticAi.customTools.form.errors.unsupportedType',
  secrets_unique: 'agenticAi.customTools.form.errors.secretsUnique',
  value_required: 'agenticAi.customTools.form.errors.valueRequired',
  tool_unsaved: 'agenticAi.customTools.test.unsaved',
  bad_arguments: 'agenticAi.customTools.test.invalidArguments',
  critical_flags_pending: 'evaluations.releaseBlockedToast',
  date_order: 'reports.filters.errorDateOrder',
  provider_error: 'inbox.assist.reasons.provider_error',
  run_time_limit: 'agenticAi.analytics.handoverReasonCodes.time',
  cost_cap: 'agenticAi.analytics.handoverReasonCodes.cost_cap',
  too_many_model_calls: 'agenticAi.analytics.handoverReasonCodes.model_call_cap',
  too_many_steps: 'agenticAi.analytics.handoverReasonCodes.iteration_cap',
  empty_answer: 'agenticAi.analytics.handoverReasonCodes.empty_answer',
  tool_failures: 'agenticAi.analytics.handoverReasonCodes.tool_failures',
  asked_for_person: 'metaSafety.server.asked_for_person',
  agent_handover: 'agenticAi.analytics.handoverReasonCodes.agent_handover',
  internal_error: 'agenticAi.analytics.handoverReasonCodes.internal_error',
  unknown_placeholder: 'agenticAi.analytics.handoverReasonCodes.unknown_placeholder',
  run_stopped: 'agenticAi.testConsole.announce.stopped',
  company_inactive: 'observe.serverMessage.companySuspended',
};

/** The words of a code in the UI language; a sentence without one (a provider's own answer) as it was sent. */
export function sayCoded(t: TFunction, said: Coded): string {
  if (!said.code) return said.text ?? '';
  return t(ERROR_KEYS[said.code] ?? `agenticAi.errors.${said.code}`, { ...said.values, defaultValue: said.text ?? '' });
}

/** Why the server refused, for a toast that already says what failed; nothing for another error. */
export function refusalOf(t: TFunction, err: unknown): string | undefined {
  if (err instanceof AiApiError) return sayCoded(t, { text: err.message, code: err.code, values: err.values });
  return err instanceof ApiError ? err.message : undefined;
}

/** Why a task or a run ended, in the UI language; nothing when it did not say. */
export function runErrorText(t: TFunction, run: RunError): string | undefined {
  return sayCoded(t, { text: run.error, code: run.error_code, values: run.error_values }) || undefined;
}

/** A refusal in the UI language; `fallbackKey` for an error that is not the server's. */
export function sayServerError(t: TFunction, err: unknown, fallbackKey: string): string {
  return refusalOf(t, err) || t(fallbackKey);
}
