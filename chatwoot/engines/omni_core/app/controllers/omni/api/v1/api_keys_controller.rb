# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Keys of the public API (Admin only). A key is made and revoked, never changed.
      class ApiKeysController < BaseController
        before_action -> { require_role!('admin') }

        rescue_from(Omni::ApiKey::LimitReachedError) do |e|
          render json: { error: 'limit_reached', message: e.message }, status: :unprocessable_entity
        end

        def create
          key, raw = Omni::ApiKey.issue!(account: current_workspace, user: current_omni_user, **key_attributes)
          audit!('api_key.created', key, { name: key.name, prefix: key.key_prefix, permissions: key.permissions,
                                           allowed_ranges: key.allowed_ranges, expires_at: key.expires_at&.iso8601 })
          render json: { key: Omni::PublicApi::AdminSerializer.key(key), secret: raw }, status: :created
        rescue Date::Error
          render json: { error: 'unprocessable_entity', message: 'The end date is not valid' }, status: :unprocessable_entity
        end

        def destroy
          key = Omni::ApiKey.for_account(current_workspace.id).find(params[:id])
          if key.revoked_at.nil?
            key.update_columns(revoked_at: Time.current, updated_at: Time.current)
            audit!('api_key.revoked', key, { name: key.name, prefix: key.key_prefix })
          end
          head :no_content
        end

        private

        def key_attributes
          given = params.permit(:name, :expires_on, permissions: [], allowed_ranges: [])
          { name: given[:name], permissions: given[:permissions] || [], allowed_ranges: given[:allowed_ranges] || [],
            expires_at: end_of(given[:expires_on].presence) }
        end

        # The key works through that day, by the workspace's clock.
        def end_of(date)
          return unless date

          name = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)&.timezone || Omni::WorkingHours.default_timezone
          Omni::Shift.safe_local_to_utc(TZInfo::Timezone.get(name), Date.iso8601(date), 23, 59, 59, pick: :last)
        end

        def audit!(action, key, metadata)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::ApiKey', target_id: key.id, metadata: metadata, request: request
          )
        end
      end
    end
  end
end
