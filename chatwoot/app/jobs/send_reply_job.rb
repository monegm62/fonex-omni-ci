class SendReplyJob < ApplicationJob
  queue_as :high
  # Fonex Omni: Meta could not be reached, so nothing went out yet.
  retry_on Omni::MetaReplyDelivery::NotConnected, wait: ->(tries) { Omni::MetaReplyDelivery::NotConnected::WAITS[tries - 1] },
                                                  attempts: Omni::MetaReplyDelivery::NotConnected::ATTEMPTS do |job, _error|
    message = Message.find_by(id: job.arguments.first)
    Omni::MetaReplyDelivery.fail!(message, Omni::MetaReplyDelivery::UNREACHABLE) if message
  end

  CHANNEL_SERVICES = {
    'Channel::TwitterProfile' => ::Twitter::SendOnTwitterService,
    'Channel::TwilioSms' => ::Twilio::SendOnTwilioService,
    'Channel::Line' => ::Line::SendOnLineService,
    'Channel::Telegram' => ::Telegram::SendOnTelegramService,
    'Channel::Whatsapp' => ::Whatsapp::SendOnWhatsappService,
    'Channel::Sms' => ::Sms::SendOnSmsService,
    'Channel::Instagram' => ::Instagram::SendOnInstagramService,
    'Channel::Tiktok' => ::Tiktok::SendOnTiktokService,
    'Channel::Email' => ::Email::SendOnEmailService,
    'Channel::WebWidget' => ::Messages::SendEmailNotificationService,
    'Channel::Api' => ::Messages::SendEmailNotificationService
  }.freeze

  def perform(message_id)
    message = Message.find(message_id)
    # Fonex Omni: nothing is sent for a suspended or closed company.
    return Omni::UnsentReply.mark!(message) unless Omni::CompanyStatus.active?(message.account_id)

    channel_name = message.conversation.inbox.channel.class.to_s

    Captain::Conversation::AgentMessageTranslationService.new(message: message).perform if message.content_attributes['translation_pending']

    return send_on_facebook_page(message) if channel_name == 'Channel::FacebookPage'

    service_class = CHANNEL_SERVICES[channel_name]
    return unless service_class

    service_class.new(message: message).perform
  end

  private

  def send_on_facebook_page(message)
    if message.conversation.additional_attributes['type'] == 'instagram_direct_message'
      ::Instagram::Messenger::SendOnInstagramService.new(message: message).perform
    else
      ::Facebook::SendOnFacebookService.new(message: message).perform
    end
  end
end
