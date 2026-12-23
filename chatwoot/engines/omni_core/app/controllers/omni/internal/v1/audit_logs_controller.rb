# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Writes a Flow Studio change to the admin audit log (Phase 8 design item 36). omni-flows
      # only; the actor must belong to the token's workspace. No IP or user agent is kept: the
      # caller is a service.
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
        TARGET_TYPE = /\Aflows\.[a-z_]{1,32}\z/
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
          %w[omni-flows]
        end

        def invalid
          render json: { error: 'unprocessable_entity', message: 'Invalid audit entry' }, status: :unprocessable_entity
        end

        def valid?(body)
          ACTIONS.include?(body['action']) && valid_target?(body) && valid_metadata?(body['metadata']) && valid_actor?(body)
        end

        def valid_actor?(body)
          body['account_id'] == service_account_id && ::Account.exists?(service_account_id) &&
            body['actor_user_id'].is_a?(Integer) &&
            Omni::WorkspaceMembership.exists?(user_id: body['actor_user_id'], account_id: service_account_id)
        end

        def valid_target?(body)
          id = body['target_id']
          TARGET_TYPE.match?(body['target_type'].to_s) && (id.nil? || (id.is_a?(String) && id.length <= 64 && clean?(id)))
        end

        def valid_metadata?(metadata)
          metadata.is_a?(Hash) && metadata.size <= MAX_KEYS && metadata.to_json.bytesize <= MAX_METADATA_BYTES &&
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
