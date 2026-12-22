# frozen_string_literal: true

module Omni
  # Parses, normalizes, deduplicates, filters against opt-outs and consent,
  # and persists an encrypted CampaignAudienceUpload (24h TTL).
  class CampaignAudienceService
    BATCH_SIZE = 5_000
    SKIP_KEYS = Omni::Campaign::SKIP_REASONS

    def initialize(account:, user:, channel_config:, file:, consent: nil, request: nil)
      @account = account
      @user = user
      @channel_config = channel_config
      @file = file
      @consent = normalize_consent(consent)
      @request = request
    end

    def call
      validate_channel!
      path, original_name = extract_file_info!
      settings = workspace_settings
      @skipped = SKIP_KEYS.index_with(0)
      @seen_hmacs = Set.new
      @valid_rows = []
      @first_row = nil
      @consent_recorded = 0

      # One transaction: a file rejected half way must not leave consent rows behind.
      upload = ApplicationRecord.transaction { import!(path, original_name, settings) }
      serialize_upload(upload)
    end

    private

    def import!(path, original_name, settings)
      buffer = []
      meta = Omni::CampaignCsvParser.stream(path: path, original_filename: original_name) do |row|
        candidate = process_row(row, settings[:default_country])
        next unless candidate

        buffer << candidate
        flush_batch!(buffer, settings[:require_consent]) if buffer.size >= BATCH_SIZE
      end
      flush_batch!(buffer, settings[:require_consent]) if buffer.any?

      persist_upload!(meta).tap { |upload| record_audit!(upload) }
    end

    def validate_channel!
      return if @channel_config.channel_kind == 'whatsapp_cloud'

      raise Omni::CampaignCsvParser::Error.new('only_whatsapp', 'Audience uploads apply to WhatsApp Cloud channels only')
    end

    def extract_file_info!
      unless @file.respond_to?(:path) || @file.respond_to?(:tempfile)
        raise Omni::CampaignCsvParser::Error.new('empty_file', 'CSV file is required')
      end

      path = @file.respond_to?(:tempfile) ? @file.tempfile.path : @file.path
      original_name = @file.respond_to?(:original_filename) ? @file.original_filename.to_s : File.basename(path.to_s)
      [path, original_name]
    end

    def workspace_settings
      setting = Omni::WorkspaceSetting.find_by(account_id: @account.id)
      setting ? setting.resolved_campaign_settings : Omni::WorkspaceSetting.new.resolved_campaign_settings
    end

    def normalize_consent(raw)
      return nil if raw.blank?

      hash = raw.is_a?(String) ? JSON.parse(raw) : raw
      raise Omni::CampaignCsvParser::Error.new('invalid_consent', 'Invalid consent payload') unless hash.is_a?(Hash)

      hash = hash.stringify_keys
      source = hash['source'].to_s.strip
      raise Omni::CampaignCsvParser::Error.new('invalid_consent', 'Consent source is required') if source.empty? || source.length > 64

      given_at = Time.iso8601(hash['given_at'].to_s) if hash['given_at'].present?
      raise Omni::CampaignCsvParser::Error.new('invalid_consent', 'Consent date is in the future') if given_at&.future?

      {
        source: source,
        wording: hash['wording'].to_s.presence,
        evidence_ref: hash['evidence_ref'].to_s.presence,
        given_at: given_at
      }
    rescue JSON::ParserError, ArgumentError
      raise Omni::CampaignCsvParser::Error.new('invalid_consent', 'Invalid consent payload')
    end

    def process_row(row, default_country)
      e164 = Omni::CampaignPhoneNormalizer.normalize(row.first, default_country: default_country)
      if e164.nil?
        @skipped['invalid'] += 1
        return nil
      end

      hmac = Omni::PhoneHmac.for_phone(e164)
      unless @seen_hmacs.add?(hmac)
        @skipped['duplicate'] += 1
        return nil
      end

      values = Array(row[1..]).map(&:to_s)
      unless Omni::CampaignParamValidator.valid_body_values?(values)
        @skipped['param_invalid'] += 1
        return nil
      end

      [e164, hmac, values]
    end

    def flush_batch!(buffer, require_consent)
      hmacs = buffer.map { |entry| entry[1] }
      opted_out = Omni::CampaignOptOut.for_account(@account.id).where(phone_hmac: hmacs).pluck(:phone_hmac).to_set
      candidates = buffer.reject do |entry|
        next false unless opted_out.include?(entry[1])

        @skipped['opted_out'] += 1
        true
      end
      buffer.clear
      return if candidates.empty?

      active_consents = fetch_and_record_consents(candidates.map { |entry| entry[1] })
      candidates.each do |e164, hmac, values|
        if require_consent && !active_consents.include?(hmac)
          @skipped['no_consent'] += 1
          next
        end

        @first_row ||= { 'phone_masked' => Omni::PhoneHmac.mask(e164), 'values' => values }
        @valid_rows << [e164, hmac, values]
      end
    end

    def fetch_and_record_consents(hmacs)
      active = Omni::MarketingConsent.for_account(@account.id).active
                                     .where(phone_hmac: hmacs, category: 'MARKETING')
                                     .pluck(:phone_hmac).to_set
      return active unless @consent

      now = Time.current
      # A consent given before a withdrawal is older evidence and does not reactivate it; neither does an undated one.
      since = @consent[:given_at] || Time.zone.at(0)
      withdrawn = Omni::MarketingConsent.for_account(@account.id)
                                        .where(phone_hmac: hmacs, category: 'MARKETING', withdrawn_at: since..)
                                        .pluck(:phone_hmac).to_set
      missing = hmacs.reject { |hmac| active.include?(hmac) || withdrawn.include?(hmac) }
      return active if missing.empty?

      insert_consents!(missing, now)
      active.merge(missing)
    end

    # Plain insert_all (no unique_by) emits ON CONFLICT DO NOTHING, compatible with partial unique indexes on Postgres.
    def insert_consents!(missing_hmacs, now)
      records = missing_hmacs.map do |hmac|
        {
          account_id: @account.id, phone_hmac: hmac, category: 'MARKETING',
          source: @consent[:source], wording: @consent[:wording], evidence_ref: @consent[:evidence_ref],
          given_at: @consent[:given_at] || now, created_by: @user&.id, created_at: now, updated_at: now
        }
      end
      Omni::MarketingConsent.insert_all(records)
      @consent_recorded += records.size
    end

    def persist_upload!(meta)
      Omni::CampaignAudienceUpload.create!(
        account: @account, channel_config: @channel_config, uploaded_by: @user&.id,
        file_name: meta[:file_name], columns: meta[:columns],
        rows: @valid_rows, row_count: meta[:row_count], valid_count: @valid_rows.size,
        skipped: @skipped, first_row_preview: @first_row,
        expires_at: Omni::CampaignAudienceUpload::TTL.from_now
      )
    end

    def record_audit!(upload)
      Omni::AuditLog.record!(
        action: 'campaign.audience_uploaded', actor_user_id: @user&.id, account_id: @account.id,
        target_type: 'Omni::CampaignAudienceUpload', target_id: upload.id,
        metadata: {
          file_name: upload.file_name, channel_id: @channel_config.id,
          row_count: upload.row_count, valid_count: upload.valid_count,
          skipped: upload.skipped, consent_recorded: @consent_recorded
        },
        request: @request
      )
    end

    def serialize_upload(upload)
      {
        id: upload.id, file_name: upload.file_name, columns: upload.columns,
        row_count: upload.row_count, valid_count: upload.valid_count,
        skipped: upload.skipped, first_row: @first_row
      }
    end
  end
end
