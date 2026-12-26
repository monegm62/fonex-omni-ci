class Instagram::SendOnInstagramService < Instagram::BaseSendService
  private

  def channel_class
    Channel::Instagram
  end

  # Deliver a message with the given payload.
  # https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api
  def send_message(message_content)
    access_token = channel.access_token
    query = { access_token: access_token }
    instagram_id = channel.instagram_id.presence || 'me'

    response = HTTParty.post(
      "#{channel.base_uri}/#{instagram_id}/messages",
      body: message_content,
      query: query,
      **timeouts_for(message_content)
    )

    process_response(response, message_content)
  end

  def human_agent_enabled?
    GlobalConfig.get('ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT')['ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT']
  end

  def merge_human_agent_tag(params)
    return params unless human_agent_tag_applicable?

    params[:messaging_type] = 'MESSAGE_TAG'
    params[:tag] = 'HUMAN_AGENT'
    params
  end
end
