# frozen_string_literal: true

require 'digest'

module Omni
  # Creates a campaign and its encrypted recipients atomically from a validated
  # audience upload, enforcing idempotency (201/200/409), template checks, and
  # workspace-level opt-out, consent, frequency cap, and cooldown skips in batches.
  class CampaignCreateService
    class ValidationError < Omni::CampaignError; end
    class ConflictError < Omni::CampaignError; end

    def initialize(account:, user:, params:, request: nil)
      @account = account
      @user = user
      @params = params.to_h.stringify_keys
      @request = request
    end

    def call
      idempotency_key = @params['idempotency_key'].to_s.strip
      invalid!('idempotency_key_required', 'idempotency_key is required') if idempotency_key.empty?

      fingerprint = compute_fingerprint
      existing = Omni::Campaign.for_account(@account.id).find_by(idempotency_key: idempotency_key)
      return resolve_existing(existing, fingerprint) if existing

      refused = Omni::InstallationLicence.refusal(:campaigns)
      invalid!(refused.to_s, Omni::InstallationLicence::MESSAGES[refused]) if refused

      campaign, created = create_atomically!(idempotency_key, fingerprint)
      return [campaign, false] unless created

      record_audit!(campaign)
      Omni::CampaignDispatchJob.follow(campaign.id) if campaign.status == 'running'
      [campaign, true]
    rescue ActiveRecord::RecordNotUnique
      replay = Omni::Campaign.for_account(@account.id).find_by!(idempotency_key: idempotency_key)
      resolve_existing(replay, fingerprint)
    end

    private

    def resolve_existing(existing, fingerprint)
      return [existing, false] if existing.request_fingerprint == fingerprint

      raise ConflictError.new('idempotency_key was already used with different parameters', code: 'idempotency_key_reused')
    end

    def compute_fingerprint
      canonical = {
        name: @params['name'].to_s.strip,
        channel_id: @params['channel_id'].to_i,
        template_name: @params['template_name'].to_s.strip,
        language: @params['language'].to_s.strip,
        audience_upload_id: @params['audience_upload_id'].to_i,
        static_params: normalize_static_params.sort.to_h,
        scheduled_at: @params['scheduled_at'].to_s.strip
      }
      Digest::SHA256.hexdigest(JSON.generate(canonical))
    end

    # Returns [campaign, created]. The upload row is locked, so one upload makes one campaign.
    def create_atomically!(idempotency_key, fingerprint)
      cfg = load_and_validate_channel!
      tpl, tpl_meta = load_and_validate_template!(cfg)
      refused = Omni::CampaignTemplateRequirements.problem(tpl_meta, normalize_static_params)
      invalid!(*refused) if refused
      scheduled_at = parse_scheduled_at
      settings = workspace_settings

      ActiveRecord::Base.transaction do
        upload = lock_upload
        # A request with the same key may have used the upload while this one waited for the lock.
        replay = Omni::Campaign.for_account(@account.id).find_by(idempotency_key: idempotency_key)
        next resolve_existing(replay, fingerprint) if replay

        validate_upload!(upload, cfg, tpl_meta)
        [build_campaign!(cfg, tpl, tpl_meta, upload, settings, scheduled_at, idempotency_key, fingerprint), true]
      end
    end

    def build_campaign!(cfg, tpl, tpl_meta, upload, settings, scheduled_at, idempotency_key, fingerprint)
      status = scheduled_at ? 'scheduled' : 'running'
      skipped = Omni::Campaign::SKIP_REASONS.index_with(0).merge((upload.skipped || {}).stringify_keys)
      now = Time.current
      campaign = Omni::Campaign.create!(
        account: @account, channel_config: cfg, inbox: cfg.inbox, creator: @user,
        name: validate_name!, template_name: tpl['name'], template_language: tpl['language'],
        template_category: tpl['category'].to_s.upcase, template_snapshot: tpl,
        parameter_format: tpl_meta[:parameter_format], static_params: normalize_static_params,
        status: status, scheduled_at: scheduled_at, started_at: status == 'running' ? now : nil,
        audience_file_name: upload.file_name, audience_rows: 0, skipped: skipped,
        idempotency_key: idempotency_key, request_fingerprint: fingerprint
      )
      importer = Omni::CampaignRecipientImporter.new(
        campaign: campaign, upload: upload, settings: settings, skipped: skipped, now: now
      )
      inserted = importer.import!
      @consent_recorded = importer.consent_recorded
      campaign.update!(audience_rows: inserted, skipped: skipped)
      upload.destroy!
      campaign
    end

    def validate_name!
      name = @params['name'].to_s.strip
      invalid!('name_invalid', 'Campaign name is required (max 255 characters)') if name.empty? || name.length > 255

      name
    end

    def load_and_validate_channel!
      cfg = Omni::ChannelConfig.for_account(@account.id).find(@params['channel_id'])
      invalid!('channel_not_whatsapp', 'Channel must be a WhatsApp Cloud channel') unless cfg.channel_kind == 'whatsapp_cloud'
      # Before the connection check: lifting a disabled account's restriction is what reconnects it.
      confirmed = ActiveModel::Type::Boolean.new.cast(@params['confirm_restriction_lifted'])
      Omni::CampaignSendGate.confirm_lifted!(cfg, user: @user) if confirmed
      invalid!('channel_disconnected', 'Channel is not connected') if cfg.connection_status == 'disconnected'

      cfg
    end

    def load_and_validate_template!(cfg)
      name = @params['template_name'].to_s.strip
      lang = @params['language'].to_s.strip
      tpl = Array(cfg.inbox.channel.message_templates).find do |item|
        item['name'].to_s == name && item['language'].to_s == lang
      end
      invalid!('template_not_found', 'Template not found on this channel') unless tpl
      invalid!('template_not_approved', 'Template is not approved') unless tpl['status'].to_s.casecmp?('APPROVED')

      category = tpl['category'].to_s.upcase
      invalid!('template_category_not_allowed', 'Authentication templates cannot be used for campaigns') if category == 'AUTHENTICATION'
      unless Omni::Campaign::CATEGORIES.include?(category)
        invalid!('template_category_not_allowed', 'Only MARKETING and UTILITY templates are allowed')
      end

      blocked = Omni::CampaignSendGate.check(config: cfg, template_name: name, language: lang, category: category)
      invalid!(*blocked) if blocked

      [tpl, Omni::WhatsappTemplateSerializer.call(tpl)]
    end

    def lock_upload
      Omni::CampaignAudienceUpload.for_account(@account.id).lock.find_by(id: @params['audience_upload_id'])
    end

    def validate_upload!(upload, cfg, tpl_meta)
      invalid!('upload_not_found', 'Audience upload not found') unless upload
      invalid!('upload_wrong_channel', 'Audience upload belongs to a different channel') unless upload.channel_config_id == cfg.id
      invalid!('upload_expired', 'Audience upload has expired') if upload.expires_at <= Time.current

      needed = tpl_meta[:body_variables].size
      available = [Array(upload.columns).size - 1, 0].max
      return if needed <= available

      invalid!('upload_too_few_columns', "Template requires #{needed} variable columns, upload has #{available}")
    end

    # A zone is required: without one the server's own would be assumed.
    def parse_scheduled_at
      raw = @params['scheduled_at'].to_s.strip
      return nil if raw.empty?

      invalid!('schedule_invalid', 'scheduled_at must carry a time zone') unless raw.match?(/(Z|[+-]\d{2}(:?\d{2})?)\z/i)

      ts = Time.iso8601(raw)
      invalid!('schedule_invalid', 'scheduled_at must be in the future') unless ts.future?

      ts
    rescue ArgumentError
      invalid!('schedule_invalid', 'scheduled_at must be a valid ISO-8601 timestamp')
    end

    def invalid!(code, message)
      raise ValidationError.new(message, code: code)
    end

    def normalize_static_params
      raw = @params['static_params']
      raw.is_a?(Hash) ? raw.stringify_keys : {}
    end

    def workspace_settings
      setting = Omni::WorkspaceSetting.find_by(account_id: @account.id)
      setting ? setting.resolved_campaign_settings : Omni::WorkspaceSetting.new.resolved_campaign_settings
    end

    def record_audit!(campaign)
      Omni::AuditLog.record!(
        action: 'campaign.created', actor_user_id: @user&.id, account_id: @account.id,
        target_type: 'Omni::Campaign', target_id: campaign.id,
        metadata: {
          status: campaign.status, channel_id: campaign.channel_config_id,
          template_name: campaign.template_name, audience_rows: campaign.audience_rows,
          skipped: campaign.skipped, consent_recorded: @consent_recorded.to_i
        },
        request: @request
      )
    end
  end
end
