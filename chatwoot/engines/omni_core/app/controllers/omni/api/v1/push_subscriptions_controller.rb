# frozen_string_literal: true

require 'digest'

module Omni
  module Api
    module V1
      # Reuses Chatwoot's NotificationSubscription (browser_push, with built-in SSRF endpoint allowlist)
      # and VapidService so Chatwoot's Notification::PushNotificationService delivers Web Push natively (🟡 5).
      class PushSubscriptionsController < BaseController
        def vapid_key
          render json: { public_key: ::VapidService.public_key }
        end

        def create
          endpoint, p256dh, auth = extract_subscription_fields
          return render_missing_fields if endpoint.blank? || p256dh.blank? || auth.blank?

          identifier = Digest::SHA256.hexdigest(endpoint)
          return render_foreign_subscription if foreign_subscription?(identifier)

          sub = upsert_user_subscription!(identifier, endpoint, p256dh, auth)
          enable_browser_push_flags!
          render json: {
            subscription: { id: sub.id, identifier: sub.identifier, subscription_type: sub.subscription_type }
          }, status: :created
        end

        def destroy
          rel = current_omni_user.notification_subscriptions.where(subscription_type: :browser_push)
          rel = rel.where(identifier: Digest::SHA256.hexdigest(params[:endpoint].to_s.strip)) if params[:endpoint].present?
          rel.destroy_all
          head :no_content
        end

        private

        def extract_subscription_fields
          [
            params[:endpoint].to_s.strip,
            params.dig(:keys, :p256dh).presence || params[:p256dh].to_s,
            params.dig(:keys, :auth).presence || params[:auth].to_s
          ]
        end

        def render_missing_fields
          render json: { error: 'unprocessable_entity', message: 'endpoint, p256dh, and auth are required' },
                 status: :unprocessable_entity
        end

        # Prevent taking over another user's browser push subscription (🟠 5).
        def foreign_subscription?(identifier)
          existing = ::NotificationSubscription.find_by(identifier: identifier)
          existing.present? && existing.user_id != current_omni_user.id
        end

        def render_foreign_subscription
          render json: { error: 'forbidden', message: 'Push subscription belongs to another user' },
                 status: :forbidden
        end

        def upsert_user_subscription!(identifier, endpoint, p256dh, auth)
          sub = current_omni_user.notification_subscriptions.find_or_initialize_by(identifier: identifier)
          sub.assign_attributes(
            subscription_type: :browser_push,
            subscription_attributes: { 'endpoint' => endpoint, 'p256dh' => p256dh, 'auth' => auth }
          )
          sub.save!
          sub
        end

        def enable_browser_push_flags!
          setting = ::NotificationSetting.find_or_create_by!(account: current_workspace, user: current_omni_user)
          setting.push_conversation_assignment = true
          setting.push_assigned_conversation_new_message = true
          setting.push_conversation_mention = true
          setting.save!
        end
      end
    end
  end
end
