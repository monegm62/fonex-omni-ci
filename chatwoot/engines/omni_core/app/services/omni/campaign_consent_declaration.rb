# frozen_string_literal: true

module Omni
  # "These people agreed", as declared with an audience file. The file keeps it, and the consent records are
  # written only when a campaign is made from that file, so a declaration corrected or withdrawn before then counts.
  module CampaignConsentDeclaration
    class << self
      # The numbers this declaration would newly cover: none with consent on record, none that withdrew since.
      def covers(account_id:, hmacs:, declaration:, active:)
        # A consent given before a withdrawal is older evidence and does not reactivate it; neither does an undated one.
        since = declaration['given_at'].present? ? Time.iso8601(declaration['given_at']) : Time.zone.at(0)
        withdrawn = Omni::MarketingConsent.for_account(account_id)
                                          .where(phone_hmac: hmacs, category: 'MARKETING', withdrawn_at: since..)
                                          .pluck(:phone_hmac).to_set
        hmacs.reject { |hmac| active.include?(hmac) || withdrawn.include?(hmac) }
      end

      # Returns how many records were written. An existing record is left as it is.
      def record!(upload:, declaration:, hmacs:)
        active = Omni::MarketingConsent.for_account(upload.account_id).active
                                       .where(phone_hmac: hmacs, category: 'MARKETING').pluck(:phone_hmac).to_set
        missing = covers(account_id: upload.account_id, hmacs: hmacs, declaration: declaration, active: active)
        return 0 if missing.empty?

        insert!(upload, declaration, missing)
        missing.size
      end

      private

      # Plain insert_all (no unique_by) emits ON CONFLICT DO NOTHING, compatible with partial unique indexes on Postgres.
      def insert!(upload, declaration, hmacs)
        now = Time.current
        Omni::MarketingConsent.insert_all(hmacs.map do |hmac|
          {
            account_id: upload.account_id, phone_hmac: hmac, category: 'MARKETING',
            source: declaration['source'], wording: declaration['wording'], evidence_ref: declaration['evidence_ref'],
            given_at: declaration['given_at'] || upload.created_at, created_by: upload.uploaded_by,
            created_at: now, updated_at: now
          }
        end)
      end
    end
  end
end
