# The Messenger / Instagram messaging window, checked when the message is sent (bots, rules,
# macros, approvals, API and retries all pass through the send services).
# Inside 24 hours anything may go out. After that only the HUMAN_AGENT tag may: for a reply a
# person typed in the inbox, within 7 days, on an installation Meta approved for it.
# https://developers.facebook.com/docs/features-reference/human-agent/
module Facebook::HumanAgentTagHelpers
  private

  # True when Meta must not be called; the message is then marked failed with the reason.
  def blocked_by_messaging_window?
    return false unless outside_standard_messaging_window?
    return false if human_agent_tag_applicable?

    Messages::StatusUpdateService.new(message, 'failed', I18n.t('errors.messaging.outside_messaging_window')).perform
    true
  end

  # Every service says which installation setting switches the tag on.
  def human_agent_enabled?
    raise NotImplementedError, 'Senders must implement human_agent_enabled?'
  end

  def human_agent_tag_applicable?
    ActiveModel::Type::Boolean.new.cast(human_agent_enabled?) &&
      typed_by_a_person? &&
      outside_standard_messaging_window? &&
      last_incoming_message.present? &&
      last_incoming_message.created_at >= Conversations::MessageWindowService::MESSAGING_WINDOW_7_DAYS.ago
  end

  # `sender` alone is not enough: macros and API scripts send as a user too.
  def typed_by_a_person?
    message.sender.is_a?(User) && message.additional_attributes&.dig('typed_in_inbox') == true
  end

  # A conversation the customer never wrote in has no open window.
  def outside_standard_messaging_window?
    return true if last_incoming_message.nil?

    last_incoming_message.created_at < Conversations::MessageWindowService::MESSAGING_WINDOW_24_HOURS.ago
  end

  def last_incoming_message
    conversation.messages.incoming.last
  end
end
