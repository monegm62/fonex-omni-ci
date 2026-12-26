# frozen_string_literal: true

module Omni
  # Sends one campaign message to Meta; Omni::WhatsappMarketingRoute chooses the address.
  # Uses a 15 s timeout and never logs phones, variables, tokens, or payloads.
  class WhatsappCloudSendAdapter
    TIMEOUT_SECONDS = 15
    def send_template(channel:, recipient:, campaign:, variables:)
      post(channel, build_payload(recipient, campaign, variables), marketing: campaign.template_category == 'MARKETING')
    end

    private

    # Whatever breaks once the request may have left (SSL, pipe, reset, parsing) is "unknown", never a retry.
    def post(channel, payload, marketing:)
      response = Omni::WhatsappMarketingRoute.deliver(channel: channel, body: payload, marketing: marketing) do |address, body|
        HTTParty.post(
          "#{api_base_path}/#{MetaGraph.version}/#{channel.provider_config['phone_number_id']}/#{address}",
          headers: {
            'Authorization' => "Bearer #{channel.provider_config['api_key']}",
            'Content-Type' => 'application/json'
          },
          body: body.to_json, timeout: TIMEOUT_SECONDS, open_timeout: TIMEOUT_SECONDS
        )
      end
      Omni::MetaErrorClassifier.classify_http(http_status: response.code, body: response.parsed_response)
    rescue StandardError => e
      Rails.logger.warn("[Omni::WhatsappCloudSendAdapter] no answer error=#{e.class}")
      Omni::MetaErrorClassifier.classify_http(http_status: nil, body: nil, timed_out: true)
    end

    def api_base_path
      ENV.fetch('WHATSAPP_CLOUD_BASE_URL', 'https://graph.facebook.com')
    end

    def build_payload(recipient, campaign, variables)
      target = if recipient.phone_e164.present?
                 { to: recipient.phone_e164.delete_prefix('+') }
               else
                 { recipient: recipient.bsuid_hmac }
               end
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        **target,
        type: 'template',
        biz_opaque_callback_data: "omni-cr:#{recipient.id}",
        template: {
          name: campaign.template_name,
          language: { policy: 'deterministic', code: campaign.template_language },
          components: build_components(campaign, variables)
        }
      }
    end

    def build_components(campaign, variables)
      components = []
      header = build_header_component(campaign)
      components << header if header
      body = build_body_component(campaign, variables)
      components << body if body
      button = build_button_component(button_params(campaign, variables))
      components << button if button
      components
    end

    def build_header_component(campaign)
      static_params = campaign.static_params || {}
      snapshot = campaign.template_snapshot || {}
      header_comp = Array(snapshot['components']).find { |c| c['type'].to_s.casecmp?('header') }
      return nil unless header_comp

      format = header_comp['format'].to_s.upcase
      if format == 'TEXT' && static_params['header_text'].present?
        { type: 'header', parameters: [header_text_param(campaign, header_comp, static_params['header_text'].to_s)] }
      elsif %w[IMAGE VIDEO DOCUMENT].include?(format)
        media = build_media_param(format.downcase, static_params)
        media ? { type: 'header', parameters: [media] } : nil
      end
    end

    def header_text_param(campaign, header_comp, text)
      name = header_comp['text'].to_s[/\{\{\s*([^}\s]+)\s*\}\}/, 1] if campaign.parameter_format == 'named'
      { type: 'text', parameter_name: name, text: text }.compact
    end

    def build_media_param(media_type, static_params)
      if static_params['header_media_id'].present?
        { type: media_type, media_type => { id: static_params['header_media_id'].to_s } }
      elsif static_params['header_media_url'].present?
        { type: media_type, media_type => { link: static_params['header_media_url'].to_s } }
      end
    end

    def build_body_component(campaign, variables)
      values = Array(variables).map(&:to_s)
      names = Omni::WhatsappTemplateSerializer.call(campaign.template_snapshot || {})[:body_variables]
      params = if campaign.parameter_format == 'named'
                 names.each_with_index.filter_map do |var_name, idx|
                   val = values[idx]
                   { type: 'text', parameter_name: var_name, text: val } if val.present?
                 end
               else
                 # Never more than the template has: extra CSV columns stay here.
                 values.first(names.size).map { |val| { type: 'text', text: val } }
               end
      params.empty? ? nil : { type: 'body', parameters: params }
    end

    # A store message's link differs per customer: it follows the body's values.
    def button_params(campaign, variables)
      static = campaign.static_params || {}
      return static unless campaign.origin == 'store_event' && static['button_index']

      body = Omni::WhatsappTemplateSerializer.call(campaign.template_snapshot || {})[:body_variables]
      static.merge('button_url_param' => Array(variables)[body.size])
    end

    def build_button_component(static_params)
      return nil if static_params['button_url_param'].blank?

      {
        type: 'button', sub_type: 'url', index: static_params['button_index'].to_i,
        parameters: [{ type: 'text', text: static_params['button_url_param'].to_s }]
      }
    end
  end
end
