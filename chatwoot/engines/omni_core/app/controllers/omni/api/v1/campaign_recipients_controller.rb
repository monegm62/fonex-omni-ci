# frozen_string_literal: true

module Omni
  module Api
    module V1
      class CampaignRecipientsController < BaseController
        before_action -> { require_role!('admin') }

        def destroy_by_number
          e164 = normalize_phone!(params[:phone_number])
          return if performed?

          phone_hmac = Omni::PhoneHmac.for_phone(e164)
          deleted = Omni::CampaignRecipient.for_account(current_workspace.id).where(phone_hmac: phone_hmac).delete_all
          Omni::StoreEvent.where(account_id: current_workspace.id, phone_hmac: phone_hmac).delete_all
          Omni::AuditLog.record!(
            action: 'campaign.recipient_erased', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::CampaignRecipient',
            metadata: { deleted_count: deleted, phone_last4: Omni::PhoneHmac.last4(e164) },
            request: request
          )
          render json: { deleted_count: deleted, phone_masked: Omni::PhoneHmac.mask(e164) }
        end

        private

        def normalize_phone!(raw_phone)
          setting = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)
          default_country = setting ? setting.resolved_campaign_settings[:default_country] : 'EG'
          e164 = Omni::CampaignPhoneNormalizer.normalize(raw_phone, default_country: default_country)
          return e164 if e164.present?

          render json: { error: 'invalid_phone_number', message: 'A valid phone number is required' }, status: :unprocessable_entity
          nil
        end
      end
    end
  end
end
