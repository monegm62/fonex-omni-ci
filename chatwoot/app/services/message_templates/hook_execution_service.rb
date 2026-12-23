class MessageTemplates::HookExecutionService
  pattr_initialize [:message!]

  def perform
    return if conversation.last_incoming_message.blank?
    return if message.auto_reply_email?
    # A call is not a chat message; greetings, out-of-office and bot replies would reach the caller as SMS.
    return if message.voice_call?

    trigger_templates
  end

  private

  delegate :inbox, :conversation, to: :message

  def trigger_templates
    ::MessageTemplates::Template::OutOfOffice.new(conversation: conversation).perform if should_send_out_of_office_message?
    ::MessageTemplates::Template::Greeting.new(conversation: conversation).perform if should_send_greeting?
  end

  def should_send_out_of_office_message?
    return false if conversation.campaign.present?
    # should not send if its a tweet message
    return false if conversation.tweet?
    # should not send for outbound messages
    return false unless message.incoming?
    # prevents sending out-of-office message if an agent has sent a message in last 5 minutes
    # ensures better UX by not interrupting active conversations at the end of business hours
    return false if conversation.messages.outgoing.where(private: false).exists?(['created_at > ?', 5.minutes.ago])

    inbox.out_of_office? && sent_templates.today.empty? && inbox.out_of_office_message.present? &&
      # Omni hours set: they alone answer "open now?", and Omni sends its own notice.
      !::Omni::WorkingHours.configured_for?(conversation)
  end

  # A campaign message copied in on the customer's reply is not a greeting or out-of-office already sent here.
  def sent_templates
    conversation.messages.template.without_missed_call_messages
                .where("NULLIF(messages.content_attributes #>> '{}', '')::jsonb ->> 'campaign_id' IS NULL")
  end

  def first_message_from_contact?
    conversation.messages.outgoing.count.zero? && sent_templates.count.zero?
  end

  def should_send_greeting?
    return false if conversation.campaign.present?
    # should not send if its a tweet message
    return false if conversation.tweet?
    # should not send for outbound messages
    return false unless message.incoming?

    first_message_from_contact? && inbox.greeting_enabled? && inbox.greeting_message.present?
  end
end
MessageTemplates::HookExecutionService.prepend_mod_with('MessageTemplates::HookExecutionService')
