# frozen_string_literal: true

module Omni
  # Was this number's token made with the installation's own Meta app? Only then may the company leave the app
  # secret out. Meta checks a proof made with a secret against the app of the token, so no app id is needed.
  # https://developers.facebook.com/docs/graph-api/securing-requests
  module WhatsappAppCheck
    # Kept on the number while Meta has not said it: its page then tells that nothing has arrived yet.
    KEY = 'app_not_confirmed'

    module_function

    # :ours, :foreign, or nil when Meta did not say.
    def app_of(provider_config)
      token = provider_config['api_key'].to_s
      secret = GlobalConfigService.load('WHATSAPP_APP_SECRET', nil)
      return if token.blank? || secret.blank?

      answer = HTTParty.get(
        "#{ENV.fetch('WHATSAPP_CLOUD_BASE_URL', 'https://graph.facebook.com')}/#{MetaGraph.version}/#{provider_config['phone_number_id']}",
        headers: { 'Authorization' => "Bearer #{token}" },
        query: { fields: 'id', appsecret_proof: OpenSSL::HMAC.hexdigest('SHA256', secret, token) }, **Omni::MetaReplyDelivery::TIMEOUTS
      )
      return :ours if answer.success?

      error = answer.parsed_response.is_a?(Hash) ? answer.parsed_response['error'].to_h : {}
      :foreign if error['message'].to_s.include?('appsecret_proof')
    rescue *Omni::MetaReplyDelivery::NETWORK_ERRORS
      nil
    end
  end
end
