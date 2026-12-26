class Instagram::BaseSendService < Base::SendOnChannelService
  include Facebook::HumanAgentTagHelpers
  include Omni::MetaReplyDelivery

  # Bytes: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api
  MAX_TEXT_BYTES = 1000

  pattr_initialize [:message!]

  private

  delegate :additional_attributes, to: :contact

  def perform_reply
    return if blocked_by_messaging_window? || stopped_on_blocked_page?

    # Fonex Omni: what comes after a part that did not go would make no sense to the customer.
    return unless send_attachments

    send_content if message.content.present?
  rescue *NETWORK_ERRORS => e
    no_answer!(e)
  rescue StandardError => e
    handle_error(e)
  end

  def send_attachments
    message.attachments.all? { |attachment| send_message(attachment_message_params(attachment)) }
  end

  # Fonex Omni: Meta refuses a longer text as a whole.
  def send_content
    result = nil
    Omni::TextParts.split(message.outgoing_content, limit: MAX_TEXT_BYTES, by: :bytesize).each do |part|
      @part = part
      result = send_message(message_params)
      break unless result
    end
    result
  end

  def handle_error(error)
    ChatwootExceptionTracker.new(error, account: message.account, user: message.sender).capture_exception
  end

  def message_params
    params = {
      recipient: { id: contact.get_source_id(inbox.id) },
      message: {
        text: @part || message.outgoing_content
      }
    }

    merge_human_agent_tag(params)
  end

  def attachment_message_params(attachment)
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

  def process_response(response, _message_content)
    parsed_response = response.parsed_response
    # Fonex Omni: a page of a gateway instead of Meta's answer.
    return Omni::MetaReplyDelivery.fail!(message, NO_ANSWER) unless parsed_response.is_a?(Hash)

    if response.success? && parsed_response['error'].blank?
      remember_sent(parsed_response['message_id'])
      message.update!(source_id: parsed_response['message_id'])
      parsed_response
    else
      external_error = external_error(parsed_response)
      Rails.logger.error("Instagram response: #{external_error} : message #{message.id}")
      Messages::StatusUpdateService.new(message, 'failed', external_error).perform
      hand_automatic_reply_to_people
      nil
    end
  end

  def external_error(response)
    error_message = response.dig('error', 'message')
    error_code = response.dig('error', 'code')

    # https://developers.facebook.com/docs/messenger-platform/error-codes
    # Access token has expired or become invalid. This may be due to a password change,
    # removal of the connected app from Instagram account settings, or other reasons.
    channel.authorization_error! if error_code == 190

    "#{error_code} - #{error_message}"
  end

  def attachment_type(attachment)
    return attachment.file_type if %w[image audio video file].include? attachment.file_type

    'file'
  end

  # Methods to be implemented by child classes
  def send_message(message_content)
    raise NotImplementedError, 'Subclasses must implement send_message'
  end

  def merge_human_agent_tag(params)
    raise NotImplementedError, 'Subclasses must implement merge_human_agent_tag'
  end
end
