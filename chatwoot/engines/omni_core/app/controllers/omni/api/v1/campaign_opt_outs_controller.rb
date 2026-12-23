# frozen_string_literal: true

module Omni
  module Api
    module V1
      class CampaignOptOutsController < BaseController
        ALLOWED_SOURCES = %w[api manual].freeze

        before_action -> { require_role!('admin') }

        def update
          subscribed = cast_subscribed!(params[:subscribed])
          return if performed?

          e164 = normalize_phone!(params[:phone_number])
          return if performed?

          source = ALLOWED_SOURCES.include?(params[:source].to_s) ? params[:source].to_s : 'api'
          apply_opt_out_change!(e164, subscribed, source)
          render json: { subscribed: subscribed, phone_masked: Omni::PhoneHmac.mask(e164) }
        end

        private

        def cast_subscribed!(raw)
          return false if raw == false || raw.to_s == 'false'
          return true if raw == true || raw.to_s == 'true'

          render json: { error: 'unprocessable_entity', message: 'subscribed must be a boolean' }, status: :unprocessable_entity
          nil
        end

        def normalize_phone!(raw_phone)
          setting = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)
          default_country = setting ? setting.resolved_campaign_settings[:default_country] : 'EG'
          e164 = Omni::CampaignPhoneNormalizer.normalize(raw_phone, default_country: default_country)
          return e164 if e164.present?

          render json: { error: 'invalid_phone_number', message: 'A valid phone number is required' }, status: :unprocessable_entity
          nil
        end

        def apply_opt_out_change!(e164, subscribed, source)
          phone_hmac = Omni::PhoneHmac.for_phone(e164)
          if subscribed
            Omni::CampaignOptOut.for_account(current_workspace.id).where(phone_hmac: phone_hmac).destroy_all
          else
            row = Omni::CampaignOptOut.create_with(source: source)
                                      .find_or_create_by!(account_id: current_workspace.id, phone_hmac: phone_hmac)
            # A Meta "resume" removes user_preferences rows only.
            row.update!(source: source) if row.source == 'user_preferences'
            Omni::MarketingConsent.withdraw_for_phone!(account_id: current_workspace.id, phone_hmac: phone_hmac)
          end
          record_audit!(subscribed, source, e164)
        end

        def record_audit!(subscribed, source, e164)
          Omni::AuditLog.record!(
            action: 'campaign.opt_out_updated', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::CampaignOptOut',
            metadata: { subscribed: subscribed, source: source, phone_last4: Omni::PhoneHmac.last4(e164) },
            request: request
          )
        end
      end
    end
  end
end
