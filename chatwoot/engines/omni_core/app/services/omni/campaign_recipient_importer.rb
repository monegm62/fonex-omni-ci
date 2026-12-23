# frozen_string_literal: true

module Omni
  # Batched recipient import for CampaignCreateService. Re-applies opt-out,
  # consent, cooldown, and frequency-cap skips using indexed batch queries
  # (never one query per row) and encrypts each recipient's variables.
  class CampaignRecipientImporter
    BATCH_SIZE = 5_000

    attr_reader :consent_recorded

    def initialize(campaign:, upload:, settings:, skipped:, now:)
      @campaign = campaign
      @upload = upload
      # Read once: every read decrypts the whole file.
      @declaration = upload.consent
      @consent_recorded = 0
      @account_id = campaign.account_id
      @settings = settings
      @skipped = skipped
      @now = now
      @needed = Omni::WhatsappTemplateSerializer.call(campaign.template_snapshot || {})[:body_variables].size
    end

    def import!
      total = 0
      Array(@upload.rows).each_slice(BATCH_SIZE) do |batch|
        records = records_for_batch(batch)
        next if records.empty?

        Omni::CampaignRecipient.insert_all(records)
        total += records.size
      end
      total
    end

    private

    def records_for_batch(batch)
      hmacs = batch.map { |entry| entry[1] }.compact.uniq
      opt_outs = Omni::CampaignOptOut.for_account(@account_id).where(phone_hmac: hmacs).pluck(:phone_hmac).to_set
      # Before the consents are read, and never for someone who opted out since the upload.
      if @declaration
        @consent_recorded += Omni::CampaignConsentDeclaration.record!(
          upload: @upload, declaration: @declaration, hmacs: hmacs - opt_outs.to_a
        )
      end
      filters = {
        opt_outs: opt_outs,
        cooldowns: Omni::CampaignCooldown.active_phone_hmacs(account_id: @account_id, hmacs: hmacs, at: @now),
        consents: fetch_consents(hmacs),
        capped: fetch_capped(hmacs)
      }
      batch.filter_map { |e164, hmac, values| build_record(e164, hmac, values, filters) }
    end

    def build_record(e164, hmac, values, filters)
      reason = skip_reason_for(hmac, filters) || blank_value_reason(values)
      if reason
        @skipped[reason] = @skipped[reason].to_i + 1
        return nil
      end

      {
        campaign_id: @campaign.id, account_id: @account_id, phone_e164: e164, phone_hmac: hmac,
        encrypted_variables: Omni::SecretBox.encrypt_json(Array(values)),
        status: 'pending', attempts: 0, created_at: @now, updated_at: @now
      }
    end

    # Meta rejects a message with a parameter missing, and that rejection pauses the whole campaign.
    def blank_value_reason(values)
      'param_invalid' if Array(values).first(@needed).count(&:present?) < @needed
    end

    def skip_reason_for(hmac, filters)
      return 'opted_out' if filters[:opt_outs].include?(hmac)
      return 'no_consent' if @settings[:require_consent] && !filters[:consents].include?(hmac)
      return 'cooldown' if filters[:cooldowns].include?(hmac)
      return 'frequency_cap' if filters[:capped].include?(hmac)

      nil
    end

    def fetch_consents(hmacs)
      return Set.new unless @settings[:require_consent]

      Omni::MarketingConsent.for_account(@account_id).active
                            .where(phone_hmac: hmacs, category: 'MARKETING')
                            .pluck(:phone_hmac).to_set
    end

    def fetch_capped(hmacs)
      return Set.new unless @campaign.template_category == 'MARKETING'

      Omni::CampaignFrequencyCap.capped_phone_hmacs(
        account_id: @account_id, hmacs: hmacs,
        cap: @settings[:frequency_cap], window_days: @settings[:frequency_cap_days]
      )
    end
  end
end
