# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Outgoing webhooks (Admin only). The signing secret is in the answer of `create` and `rotate_secret`, and nowhere else.
      class WebhookEndpointsController < BaseController
        LOG_PAGE = 50
        TEST_PAUSE = 5

        before_action -> { require_role!('admin') }

        rescue_from(Omni::WebhookClient::RefusedError) do |e|
          render json: { error: e.code, message: 'The address must be a public https address' }, status: :unprocessable_entity
        end

        def create
          webhook = webhooks.new(account: current_workspace, created_by_user_id: current_omni_user.id, **given)
          secret = webhook.new_secret
          check!(webhook)
          # The lock keeps two Admins from both adding the last one. The address was looked up before it.
          room = Omni::WorkspaceSetting.find_or_create_by!(account_id: current_workspace.id).with_lock do
            webhooks.count < Omni::WebhookEndpoint::MAX_PER_WORKSPACE && webhook.save!
          end
          return refuse('limit_reached') unless room

          audit!('webhook.created', webhook, { host: webhook.host, events: webhook.events })
          render json: { webhook: serialize(webhook), secret: secret }, status: :created
        end

        # url, events, and `paused` to stop it or start it again.
        def update
          webhook = find_webhook
          webhook.assign_attributes(given)
          check!(webhook)
          webhook.save!
          change_pause(webhook)
          audit!('webhook.updated', webhook,
                 { host: webhook.host, events: webhook.events, paused: webhook.paused_at.present? })
          render json: { webhook: serialize(webhook) }
        end

        def destroy
          webhook = find_webhook
          webhook.remove!
          audit!('webhook.deleted', webhook, { host: webhook.host })
          head :no_content
        end

        def rotate_secret
          webhook = find_webhook
          secret = webhook.new_secret
          webhook.save!
          audit!('webhook.secret_rotated', webhook, { host: webhook.host })
          render json: { webhook: serialize(webhook), secret: secret }
        end

        def test
          return refuse('switched_off') unless Omni::WebhookEndpoint.switched_on.exists?(id: params[:id])

          webhook = find_webhook
          # One at a time in the workspace: the button is not a way to flood somebody's server.
          free = ::Redis::Alfred.set("omni:webhook:test:#{current_workspace.id}", '1', nx: true, ex: TEST_PAUSE)
          return refuse('test_running') unless free

          delivery = Omni::WebhookDelivery.record!(webhook, Omni::WebhookDelivery::TEST_EVENT, { message: 'This is a test event' })
          Omni::WebhookDeliveryJob.perform_later(current_workspace.id, delivery.id)
          audit!('webhook.tested', webhook, { host: webhook.host })
          render json: { delivery: Omni::PublicApi::AdminSerializer.delivery(delivery) }, status: :accepted
        end

        def deliveries
          rows = find_webhook.deliveries.order(id: :desc).limit(LOG_PAGE + 1)
          rows = rows.where(id: ...params[:before].to_i) if params[:before].present?
          rows = rows.to_a
          shown = rows.first(LOG_PAGE).map { |row| Omni::PublicApi::AdminSerializer.delivery(row) }
          render json: { deliveries: shown, more: rows.size > LOG_PAGE }
        end

        private

        def webhooks
          Omni::WebhookEndpoint.for_account(current_workspace.id)
        end

        def find_webhook
          webhooks.find(params[:id])
        end

        def given
          params.permit(:url, events: []).to_h.symbolize_keys
        end

        def check!(webhook)
          webhook.validate!
          Omni::WebhookClient.resolve!(webhook.url) if webhook.url_changed?
        end

        def change_pause(webhook)
          return unless params.key?(:paused)

          paused = ActiveModel::Type::Boolean.new.cast(params[:paused]) == true
          return if paused == webhook.paused_at.present?

          paused ? webhook.pause!('manual') : webhook.resume!
        end

        def serialize(webhook)
          Omni::PublicApi::AdminSerializer.webhook(webhook)
        end

        def refuse(code)
          render json: { error: code, message: code.humanize }, status: :unprocessable_entity
        end

        def audit!(action, webhook, metadata)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::WebhookEndpoint', target_id: webhook.id, metadata: metadata, request: request
          )
        end
      end
    end
  end
end
