class Whatsapp::Providers::WhatsappCloudContactInfoRequestService < Whatsapp::Providers::BaseService
  def self.perform(whatsapp_channel, identifier, message)
    new(whatsapp_channel: whatsapp_channel).perform(identifier, message)
  end

  def perform(identifier, message)
    response = HTTParty.post(
      "#{phone_id_path}/messages",
      headers: api_headers,
      body: {
        messaging_product: 'whatsapp',
        # Fonex Omni: the account Meta charges, when the number has more than one.
        **{ messaging_account_id: Omni::WhatsappMarketingRoute.new(whatsapp_channel).messaging_account_id }.compact,
        recipient_type: 'individual',
        **recipient_params(identifier),
        type: 'interactive',
        interactive: {
          type: 'request_contact_info',
          body: { text: message.outgoing_content },
          action: { name: 'request_contact_info' }
        }
      }.to_json
    )

    process_response(response, message)
  end

  private

  def phone_id_path
    base_url = ENV.fetch('WHATSAPP_CLOUD_BASE_URL', 'https://graph.facebook.com')
    "#{base_url}/#{MetaGraph.version}/#{whatsapp_channel.provider_config['phone_number_id']}"
  end

  def api_headers
    { 'Authorization' => "Bearer #{whatsapp_channel.provider_config['api_key']}", 'Content-Type' => 'application/json' }
  end

  def error_message(response)
    response.parsed_response.dig('error', 'message') if response.parsed_response.is_a?(Hash)
  end
end
