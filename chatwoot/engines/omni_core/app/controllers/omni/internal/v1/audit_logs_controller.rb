# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Writes a service's change to the admin audit log: omni-flows' Flow Studio (Phase 8
      # design item 36) and omni-ai's AI settings, each only its own actions. The actor must
      # belong to the token's workspace. No IP or user agent is kept: the caller is a service.
      class AuditLogsController < BaseController
        ACTIONS = [
          *%w[created updated deleted exported].map { |verb| "flows.category.#{verb}" },
          *%w[created updated deleted draft_saved activated deactivated triggers_updated imported exported
              published version_restored]
            .map { |verb| "flows.flow.#{verb}" },
          *%w[created updated deleted].map { |verb| "flows.table_row.#{verb}" },
          *%w[created updated deleted tested].map { |verb| "flows.function.#{verb}" },
          *%w[created deleted].map { |verb| "flows.api_key.#{verb}" },
          'flows.settings.updated'
        ].freeze
        # omni-ai/app/audit.py writes exactly these (its test reads this list).
        AI_ACTIONS = %w[
          ai.agent.created ai.agent.updated ai.agent.published ai.agent.restored ai.agent.draft_discarded ai.agent.deleted
          ai.skill.created ai.skill.updated ai.skill.deleted
          ai.knowledge_source.created ai.knowledge_source.updated ai.knowledge_source.deleted
          ai.mcp_server.created ai.mcp_server.updated ai.mcp_server.deleted
          ai.custom_tool.created ai.custom_tool.updated ai.custom_tool.deleted
          ai.channel_link.updated ai.channel_link.deleted
          ai.settings.updated ai.transcription_settings.updated
          ai.catalog_enrichment.turned_on ai.catalog_enrichment.turned_off
          ai.cost_limit.warning ai.cost_limit.reached
        ].freeze
        # Omni::AuditLog::ALERTS that omni-ai raises: no person did them.
        AI_NOTICES = AI_ACTIONS.last(2).freeze
        AI_METADATA_KEYS = %w[name fields agent_id].freeze
        TARGET_TYPE = /\Aflows\.[a-z_]{1,32}\z/
        AI_TARGET_TYPE = /\Aai\.[a-z_]{1,32}\z/
        MAX_KEYS = 10
        MAX_TEXT = 200
        MAX_METADATA_BYTES = 2048

        def create
          body = request.request_parameters
          return invalid unless valid?(body)

          log = Omni::AuditLog.record!(
            account_id: service_account_id, actor_user_id: body['actor_user_id'], action: body['action'],
            target_type: body['target_type'], target_id: body['target_id'], metadata: body['metadata']
          )
          render json: { id: log.id }, status: :created
        end

        private

        def allowed_issuers
          %w[omni-flows omni-ai]
        end

        def from_ai?
          service_issuer == 'omni-ai'
        end

        def invalid
          render json: { error: 'unprocessable_entity', message: 'Invalid audit entry' }, status: :unprocessable_entity
        end

        def valid?(body)
          (from_ai? ? AI_ACTIONS : ACTIONS).include?(body['action']) && valid_target?(body) &&
            valid_metadata?(body['metadata']) && valid_actor?(body)
        end

        def valid_actor?(body)
          return false unless body['account_id'] == service_account_id && ::Account.exists?(service_account_id)
          return body['actor_user_id'].nil? if AI_NOTICES.include?(body['action'])

          body['actor_user_id'].is_a?(Integer) &&
            Omni::WorkspaceMembership.exists?(user_id: body['actor_user_id'], account_id: service_account_id)
        end

        def valid_target?(body)
          id = body['target_id']
          (from_ai? ? AI_TARGET_TYPE : TARGET_TYPE).match?(body['target_type'].to_s) &&
            (id.nil? || (id.is_a?(String) && id.length <= 64 && clean?(id)))
        end

        def valid_metadata?(metadata)
          metadata.is_a?(Hash) && metadata.size <= MAX_KEYS && metadata.to_json.bytesize <= MAX_METADATA_BYTES &&
            (!from_ai? || (metadata.keys - AI_METADATA_KEYS).empty?) &&
            metadata.all? { |key, value| clean?(key) && flat?(value) }
        end

        def flat?(value)
          case value
          when String then value.length <= MAX_TEXT && clean?(value)
          when Integer, true, false, nil then true
          else false
          end
        end

        # Postgres cannot store a null character.
        def clean?(text)
          !text.include?("\u0000")
        end
      end
    end
  end
end
