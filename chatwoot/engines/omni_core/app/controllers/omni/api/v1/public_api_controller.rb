# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The page "API and webhooks" (Admin only): the switch, the keys, the webhooks and the contract.
      class PublicApiController < BaseController
        # Revoked and expired keys stay on the page for a while: who had one, and when it was last used.
        SHOWN_KEYS = 100

        before_action -> { require_role!('admin') }

        def show
          render json: payload
        end

        def update_settings
          setting = Omni::WorkspaceSetting.find_or_create_by!(account_id: current_workspace.id)
          enabled = ActiveModel::Type::Boolean.new.cast(params[:enabled]) == true
          if enabled != setting.public_api_enabled
            Omni::PublicApi.switch!(setting, enabled)
            Omni::AuditLog.record!(
              action: 'workspace.public_api_updated', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
              target_type: 'Omni::WorkspaceSetting', target_id: setting.id, metadata: { from: !enabled, to: enabled }, request: request
            )
          end
          render json: payload
        end

        def openapi
          render json: Omni::PublicApi::Contract.document
        end

        private

        def payload
          keys = Omni::ApiKey.for_account(current_workspace.id).order(id: :desc).limit(SHOWN_KEYS).to_a
          creators = ::User.where(id: keys.map(&:created_by_user_id)).pluck(:id, :name).to_h
          webhooks = Omni::WebhookEndpoint.for_account(current_workspace.id).order(:id)
          {
            enabled: Omni::WorkspaceSetting.exists?(account_id: current_workspace.id, public_api_enabled: true),
            keys: keys.map { |key| Omni::PublicApi::AdminSerializer.key(key, creators) },
            webhooks: webhooks.map { |webhook| Omni::PublicApi::AdminSerializer.webhook(webhook) },
            permissions: Omni::ApiKey::PERMISSIONS, events: Omni::WebhookEndpoint::EVENTS
          }
        end
      end
    end
  end
end
