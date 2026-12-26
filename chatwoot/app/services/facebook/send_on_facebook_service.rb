class Facebook::SendOnFacebookService < Base::SendOnChannelService
  include Facebook::HumanAgentTagHelpers
  include Omni::MetaReplyDelivery

  # "Less than 2000 characters": https://developers.facebook.com/docs/messenger-platform/reference/send-api/
  MAX_TEXT = 1999

  private

  def channel_class
    Channel::FacebookPage
  end

  def perform_reply
    return if blocked_by_messaging_window? || stopped_on_blocked_page?

    # Fonex Omni: what comes after a part that did not go would make no sense to the customer.
    return if message.content.present? && !send_text

    message.attachments.all? { |attachment| send_message_to_facebook(fb_attachment_message_params(attachment)) }
  rescue Facebook::Messenger::FacebookError => e
    # TODO : handle specific errors or else page will get disconnected
    handle_facebook_error(e)
    Messages::StatusUpdateService.new(message, 'failed', e.message).perform
    hand_automatic_reply_to_people
  rescue *NETWORK_ERRORS => e
    no_answer!(e)
  end

  # Fonex Omni: Meta refuses a longer text as a whole. Quick replies belong to one message.
  def send_text
    return send_message_to_facebook(fb_text_message_params) if message.content_type == 'input_select'

    Omni::TextParts.split(message.outgoing_content, limit: MAX_TEXT).all? do |part|
      @part = part
      send_message_to_facebook(fb_text_message_params)
    end
  end

  # Whether it went.
  def send_message_to_facebook(delivery_params)
    parsed_result = deliver_message(delivery_params)
    return false if parsed_result.nil?

    if parsed_result['error'].present?
      Messages::StatusUpdateService.new(message, 'failed', external_error(parsed_result)).perform
      Rails.logger.info "Facebook::SendOnFacebookService: Error sending message to Facebook : Page - #{channel.page_id} : #{parsed_result}"
      hand_automatic_reply_to_people
      return false
    end

    remember_sent(parsed_result['message_id'])
    message.update!(source_id: parsed_result['message_id']) if parsed_result['message_id'].present?
    true
  end

  def deliver_message(delivery_params)
    result = Facebook::Messenger::Bot.deliver(delivery_params, page_id: channel)
    JSON.parse(result)
  rescue JSON::ParserError
    Rails.logger.error "Facebook::SendOnFacebookService: Error parsing JSON response from Facebook : Page - #{channel.page_id} : #{result}"
    Omni::MetaReplyDelivery.fail!(message, NO_ANSWER)
  end

  def fb_text_message_params
    params = {
      recipient: { id: contact.get_source_id(inbox.id) },
      message: fb_text_message_payload
    }

    merge_human_agent_tag(params)
  end

  def fb_text_message_payload
    if message.content_type == 'input_select' && message.content_attributes['items'].any?
      {
        text: message.content,
        quick_replies: message.content_attributes['items'].map do |item|
          {
            content_type: 'text',
            payload: item['title'],
            title: item['title']
          }
        end
      }
    else
      { text: @part || message.outgoing_content }
    end
  end

  def external_error(response)
    # https://developers.facebook.com/docs/graph-api/guides/error-handling/
    error_message = response['error']['message']
    error_code = response['error']['code']

    "#{error_code} - #{error_message}"
  end

  def fb_attachment_message_params(attachment)
    params = {
      recipient: { id: contact.get_source_id(inbox.id) },
      message: {
        attachment: {
          type: attachment_type(attachment),
          payload: {
            url: attachment.download_url
          }
        }
      }
    }

    merge_human_agent_tag(params)
  end

  def human_agent_enabled?
    GlobalConfigService.load('ENABLE_MESSENGER_CHANNEL_HUMAN_AGENT', nil)
  end

  def merge_human_agent_tag(params)
    unless human_agent_tag_applicable?
      params[:messaging_type] = 'RESPONSE'
      return params
    end

    params[:messaging_type] = 'MESSAGE_TAG'
    params[:tag] = 'HUMAN_AGENT'
    params
  end

  def attachment_type(attachment)
    return attachment.file_type if %w[image audio video file].include? attachment.file_type

    'file'
  end

  def handle_facebook_error(exception)
    # Refer: https://github.com/jgorset/facebook-messenger/blob/64fe1f5cef4c1e3fca295b205037f64dfebdbcab/lib/facebook/messenger/error.rb
    return unless exception.to_s.include?('The session has been invalidated') || exception.to_s.include?('Error validating access token')

    channel.authorization_error!
  end
end
