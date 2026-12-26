class Webhooks::WhatsappController < ActionController::API
  include MetaTokenVerifyConcern
  include WhatsappPayloadSignatureVerification

  before_action :verify_meta_signature!, only: :process_payload
  before_action :verify_webhook_token!, only: :process_payload

  def process_payload
    if inactive_whatsapp_number?
      Rails.logger.warn("Rejected webhook for inactive WhatsApp number: #{url_phone_number}")
      render json: { error: 'Inactive WhatsApp number' }, status: :unprocessable_entity
      return
    end

    return head :ok if tracking_events_only?

    # Fonex Omni: messages and STOP answers go before reports.
    queue = Omni::WebhookJobs.reports_queue(params[:entry]) if delivery_reports_only?
    job = queue ? Webhooks::WhatsappEventsJob.set(queue: queue) : Webhooks::WhatsappEventsJob
    job.perform_later(events_job_params)
    head :ok
  end

  private

  def events_job_params
    job_params = meta_payload.except(:webhook_token, :omni_verified_channel_ids).merge(phone_number: url_phone_number)
    channel_ids = verified_account_channel_ids
    job_params[:omni_verified_channel_ids] = channel_ids if channel_ids
    job_params
  end

  # From the path only: a number in the query string is a stranger's choice.
  def url_phone_number
    request.path_parameters[:phone_number]
  end

  def delivery_reports_only?
    values = Array(meta_payload[:entry]).flat_map { |entry| Array(entry[:changes]) }.map { |change| change[:value] }
    values.present? && values.all? { |value| value.respond_to?(:key?) && value.key?(:statuses) && !value.key?(:messages) }
  end

  def tracking_events_only?
    return false unless meta_payload[:object] == 'whatsapp_business_account'

    changes = meta_payload.fetch(:entry, []).flat_map { |entry| entry.fetch(:changes, []) }
    changes.present? && changes.all? { |change| change[:field] == 'tracking_events' }
  end

  def valid_token?(token)
    return false if token.blank?
    if url_phone_number.blank?
      valid = valid_app_level_verify_token?(token)
      Omni::WhatsappAppWebhook.verified!(valid == true ? nil : valid) if valid
      return valid.present?
    end

    channel = Channel::Whatsapp.find_by(phone_number: url_phone_number)
    whatsapp_webhook_verify_token = channel.provider_config['webhook_verify_token'] if channel.present?
    token == whatsapp_webhook_verify_token if whatsapp_webhook_verify_token.present?
  end

  # The channel whose token it is, or true for the installation's own.
  def valid_app_level_verify_token?(token)
    global_token = GlobalConfigService.load('WHATSAPP_WEBHOOK_VERIFY_TOKEN', nil).to_s
    return true if secure_token_match?(global_token, token.to_s)

    Channel::Whatsapp.where(provider: 'whatsapp_cloud').find_each do |ch|
      return ch if secure_token_match?(ch.provider_config['webhook_verify_token'].to_s, token.to_s)
    end
    false
  end

  def secure_token_match?(expected, provided)
    expected.present? && expected.bytesize == provided.bytesize && ActiveSupport::SecurityUtils.secure_compare(expected, provided)
  end

  def whatsapp_channel
    @whatsapp_channel ||= whatsapp_business_payload_channel || Channel::Whatsapp.find_by(phone_number: url_phone_number)
  end

  def meta_signature_verification_required?
    return true if whatsapp_channel.blank? || whatsapp_channel.provider == 'whatsapp_cloud'

    !confined_to_channel?(whatsapp_channel)
  end

  # A channel without an app secret gets no exception: an unsigned post could forge customer messages.
  def verify_meta_signature!
    super
    return unless performed?

    Rails.logger.warn("[WHATSAPP] Rejected webhook without a valid signature channel_id=#{whatsapp_channel&.id}")
  end

  def verify_webhook_token!
    return unless whatsapp_channel&.provider == 'default'

    expected_token = whatsapp_channel.provider_config['webhook_token']
    if expected_token.blank?
      Rails.logger.warn("[WHATSAPP] Accepted webhook without a webhook token for channel #{whatsapp_channel.id}")
      return
    end

    head :unauthorized unless ActiveSupport::SecurityUtils.secure_compare(params[:webhook_token].to_s, expected_token)
  end

  def whatsapp_business_payload_channel
    change = payload_entries&.first&.[](:changes)&.first
    metadata = change && change_metadata(change)
    metadata_channel(metadata) if metadata
  end

  def inactive_whatsapp_number?
    phone_number = url_phone_number
    return false if phone_number.blank?

    inactive_numbers = GlobalConfig.get_value('INACTIVE_WHATSAPP_NUMBERS').to_s
    return false if inactive_numbers.blank?

    inactive_numbers_array = inactive_numbers.split(',').map(&:strip)
    inactive_numbers_array.include?(phone_number)
  end
end
