class Whatsapp::Providers::WhatsappCloudService < Whatsapp::Providers::BaseService
  def send_message(phone_number, message)
    @message = message

    if message.attachments.present?
      send_attachment_message(phone_number, message)
    elsif message.content_type == 'input_select'
      send_interactive_text_message(phone_number, message)
    else
      send_text_message(phone_number, message)
    end
  end

  def send_template(phone_number, template_info, message)
    template_body = template_body_parameters(template_info)

    request_body = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual', # Only individual messages supported (not group messages)
      # BSUID -> `recipient`; phone number -> `to` (see recipient_params in the base provider).
      **recipient_params(phone_number),
      type: 'template',
      template: template_body
    }

    # Fonex Omni: Omni::WhatsappMarketingRoute chooses the address of a marketing template.
    marketing = Omni::MarketingOptOutGuard.marketing_template?(whatsapp_channel, template_info[:name], template_info[:lang_code])
    response = post_message(message, request_body, marketing: marketing)

    process_response(response, message)
  end

  def sync_templates
    # ensuring that channels with wrong provider config wouldn't keep trying to sync templates
    whatsapp_channel.mark_message_templates_updated
    return if (templates = fetch_whatsapp_templates).blank?

    before = whatsapp_channel.message_templates
    # update_columns skips touch, so bump the cache key ourselves; only if templates changed
    whatsapp_channel.account.update_cache_key('inbox') if templates != before
    # rubocop:disable Rails/SkipsModelValidations
    whatsapp_channel.update_columns(message_templates: templates, message_templates_last_updated: Time.current)
    # rubocop:enable Rails/SkipsModelValidations
    Omni::StoreEvents::TemplateAlert.check!(whatsapp_channel, before, templates)
    true
  end

  # Fonex Omni: nil when any page failed. Part of the list is never taken for the whole: a template missing
  # from it pauses its campaigns.
  def fetch_whatsapp_templates(after: nil)
    options = { headers: { 'Authorization' => "Bearer #{whatsapp_channel.template_access_token}" } }
    # Fonex Omni: Meta's own page size is smaller, and every page counts against its hourly limit.
    options[:query] = { limit: 250, after: after }.compact_blank
    response = HTTParty.get("#{business_account_path}/message_templates", options)
    unless response.success?
      Rails.logger.warn "[WHATSAPP] Template sync failed for account #{whatsapp_channel.account_id} " \
                        "inbox #{whatsapp_channel.inbox&.id}: #{response.code} #{error_message(response)}"
      return
    end

    next_cursor = response.dig('paging', 'cursors', 'after')

    return response['data'] if next_cursor.blank?

    rest = fetch_whatsapp_templates(after: next_cursor)
    response['data'] + rest if rest
  end

  def validate_provider_config?
    config = whatsapp_channel.provider_config
    response = HTTParty.get("#{business_account_path}/message_templates?access_token=#{config['api_key']}")
    return log_transfer_failure('waba_or_token_check', response) unless response.success?
    # The templates check only proves the WABA/token pair, so verify the phone_number_id belongs to this WABA when it changes.
    return true unless whatsapp_channel.provider_config_changed?

    phone_response = HTTParty.get("#{business_account_path}/phone_numbers?fields=id&limit=100&access_token=#{config['api_key']}")
    ids = phone_response.parsed_response.is_a?(Hash) ? Array(phone_response.parsed_response['data']) : []
    return true if phone_response.success? && ids.any? { |number| number['id'] == config['phone_number_id'].to_s }

    log_transfer_failure('phone_number_id_check', phone_response)
  end

  def api_headers
    { 'Authorization' => "Bearer #{whatsapp_channel.provider_config['api_key']}", 'Content-Type' => 'application/json' }
  end

  def create_csat_template(template_config)
    csat_template_service.create_template(template_config)
  end

  def delete_csat_template(template_name = nil)
    template_name ||= CsatTemplateNameService.csat_template_name(whatsapp_channel.inbox.id)
    csat_template_service.delete_template(template_name)
  end

  def get_template_status(template_name)
    csat_template_service.get_template_status(template_name)
  end

  def media_url(media_id)
    "#{api_base_path}/#{MetaGraph.version}/#{media_id}"
  end

  private

  # Only saves dropping the embedded_signup source marker are transfer attempts; creation/rotation failures are setup errors. Returns false.
  def log_transfer_failure(check, response)
    return false unless whatsapp_channel.embedded_to_manual_transfer_pending?

    error_message = response.parsed_response.is_a?(Hash) ? response.parsed_response.dig('error', 'message') : nil
    Rails.logger.warn("[WHATSAPP_EMBEDDED_TO_MANUAL] failure account_id=#{whatsapp_channel.account_id} channel_id=#{whatsapp_channel.id} " \
                      "check=#{check} http_status=#{response.code} meta_error=#{error_message}")
    false
  end

  def csat_template_service
    @csat_template_service ||= Whatsapp::CsatTemplateService.new(whatsapp_channel)
  end

  def api_base_path
    ENV.fetch('WHATSAPP_CLOUD_BASE_URL', 'https://graph.facebook.com')
  end

  def phone_id_path
    "#{api_base_path}/#{MetaGraph.version}/#{whatsapp_channel.provider_config['phone_number_id']}"
  end

  def business_account_path
    "#{api_base_path}/#{MetaGraph.version}/#{whatsapp_channel.provider_config['business_account_id']}"
  end

  def send_text_message(phone_number, message)
    response = post_message(message, {
      messaging_product: 'whatsapp',
      context: whatsapp_reply_context(message),
      **recipient_params(phone_number),
      text: { body: message.outgoing_content },
      type: 'text'
    })

    process_response(response, message)
  end

  def send_attachment_message(phone_number, message)
    attachment = message.attachments.first
    normalize_opus_content_type(attachment)
    type = %w[image audio video].include?(attachment.file_type) ? attachment.file_type : 'document'
    type_content = build_attachment_content(type, attachment, message)
    response = post_message(message, {
      :messaging_product => 'whatsapp',
      :context => whatsapp_reply_context(message),
      **recipient_params(phone_number),
      'type' => type,
      type.to_s => type_content
    })

    process_response(response, message)
  end

  # Fonex Omni: every send, with a time limit, and with our own id for the report of one whose answer
  # never came (Whatsapp::IncomingMessageBaseService#find_unanswered_message).
  def post_message(message, body, marketing: false)
    body = body.merge(biz_opaque_callback_data: "omni-msg:#{message.id}") if message&.id
    Omni::WhatsappMarketingRoute.deliver(channel: whatsapp_channel, body: body, marketing: marketing) do |address, sent|
      HTTParty.post("#{phone_id_path}/#{address}", headers: api_headers, body: sent.to_json, **Omni::MetaReplyDelivery::TIMEOUTS)
    end
  end

  def error_message(response)
    # https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/#sample-response
    response.parsed_response.dig('error', 'message') if response.parsed_response.is_a?(Hash)
  end

  def voice_message?(type, attachment)
    type == 'audio' && attachment.meta&.dig('is_voice_message') && attachment.file.content_type == 'audio/ogg'
  end

  # Marcel gem may re-detect OGG/Opus files as audio/opus after ActiveStorage
  # blob attachment, but WhatsApp Cloud API requires audio/ogg content type
  # for voice messages. Normalize so the download URL serves the correct
  # Content-Type header. No-op when the frontend already uploads as audio/ogg.
  def normalize_opus_content_type(attachment)
    return unless attachment.file.attached?

    blob = attachment.file.blob
    return unless blob.content_type == 'audio/opus'

    return if blob.update(content_type: 'audio/ogg')

    Rails.logger.error("Failed to normalize blob #{blob.id} content_type from audio/opus to audio/ogg")
  end

  def build_attachment_content(type, attachment, message)
    # Referencing uploaded media by id avoids Meta's fwdproxy download, which is rate limited per ASN (error 131053).
    type_content = Whatsapp::MediaUploadService.new(whatsapp_channel, attachment).perform || { 'link' => attachment.download_url }
    type_content['caption'] = message.outgoing_content unless %w[audio sticker].include?(type)
    type_content['filename'] = attachment.file.filename if type == 'document'
    type_content['voice'] = true if voice_message?(type, attachment)
    type_content
  end

  def template_body_parameters(template_info)
    template_body = {
      name: template_info[:name],
      language: {
        policy: 'deterministic',
        code: template_info[:lang_code]
      }
    }

    # Enhanced template parameters structure
    # Note: Legacy format support (simple parameter arrays) has been removed
    # in favor of the enhanced component-based structure that supports
    # headers, buttons, and authentication templates.
    #
    # Expected payload format from frontend:
    # {
    #   processed_params: {
    #     body: { '1': 'John', '2': '123 Main St' },
    #     header: {
    #       media_url: 'https://...',
    #       media_type: 'image',
    #       media_name: 'filename.pdf' # Optional, for document templates only
    #     },
    #     buttons: [{ type: 'url', parameter: 'otp123456' }]
    #   }
    # }
    # This gets transformed into WhatsApp API component format:
    # [
    #   { type: 'body', parameters: [...] },
    #   { type: 'header', parameters: [...] },
    #   { type: 'button', sub_type: 'url', parameters: [...] }
    # ]
    template_body[:components] = template_info[:parameters] || []

    template_body
  end

  def whatsapp_reply_context(message)
    reply_to = message.content_attributes[:in_reply_to_external_id]
    return nil if reply_to.blank?

    {
      message_id: reply_to
    }
  end

  def send_interactive_text_message(phone_number, message)
    payload = create_payload_based_on_items(message)

    response = post_message(message, {
      messaging_product: 'whatsapp',
      **recipient_params(phone_number),
      interactive: payload,
      type: 'interactive'
    })

    process_response(response, message)
  end
end

Whatsapp::Providers::WhatsappCloudService.prepend_mod_with('Whatsapp::Providers::WhatsappCloudService')
