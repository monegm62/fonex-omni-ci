# frozen_string_literal: true

module Omni
  # What the Messenger, Instagram and WhatsApp send services share about Meta's answers.
  module MetaReplyDelivery
    # Codes: the screen has the words (metaSafety.server). A note for the team keeps the English beside its code.
    PAGE_BLOCKED = 'meta_page_blocked'
    NO_ANSWER = 'meta_no_answer'
    UNREACHABLE = 'meta_unreachable'
    REFUSED = 'meta_refused'
    NOTES = {
      REFUSED => 'Meta refused an automatic message. The conversation was handed over.',
      NO_ANSWER => 'Meta did not answer. The message may have arrived, so it was not sent again.',
      UNREACHABLE => 'Meta did not answer. Try again.'
    }.freeze
    TIMEOUTS = { open_timeout: 5, read_timeout: 15 }.freeze
    # Meta fetches the file before it answers.
    FILE_TIMEOUTS = { open_timeout: 5, read_timeout: 60 }.freeze

    # Nothing of the message left this server: SendReplyJob tries again.
    class NotConnected < StandardError
      WAITS = [10.seconds, 1.minute, 5.minutes].freeze
      ATTEMPTS = WAITS.size + 1
    end

    # The request never left, so sending again is safe.
    NOT_CONNECTED = [Net::OpenTimeout, Errno::ECONNREFUSED, Errno::EHOSTUNREACH, Errno::ENETUNREACH, SocketError].freeze
    # The request may have left: Meta can have delivered it, so it never goes out again by itself (ADR 0011).
    NETWORK_ERRORS = [Timeout::Error, SystemCallError, SocketError, IOError, OpenSSL::SSL::SSLError, Net::ProtocolError].freeze

    # Meta sends a copy of what we send. The message keeps one id, and a long text goes out in several.
    def self.sent_by_us?(message_id)
      message_id.present? && ::Redis::Alfred.get("omni:meta_sent:#{message_id}").present?
    end

    def self.remember_sent(message_id)
      ::Redis::Alfred.set("omni:meta_sent:#{message_id}", 1, ex: 1.day) if message_id.present?
    end

    # source_id: the one the message had before the request that failed. Another one means that the
    # report of that request was faster than its answer, and the message did arrive.
    def self.fail!(message, code, source_id: message.source_id)
      failed = message.with_lock { message.source_id == source_id && message.update!(status: :failed, external_error: code) }
      hand_to_people(message, code) if failed
      nil
    end

    # An automatic message that did not go: the bot believes it answered, and the customer got nothing.
    def self.hand_to_people(message, notice)
      conversation = message.conversation.reload
      return unless message.sender.is_a?(::AgentBot) && conversation.open? && Omni::AiChannelRuntime.available_to_ai?(conversation)

      Omni::AiHandoverService.new(account: message.account, conversation: conversation,
                                  actor: Omni::AiActor.new(agent_bot: message.sender, ai_agent_id: nil))
                             .call(reason: NOTES.fetch(notice), notice: notice)
    rescue StandardError => e
      Rails.logger.error("[MetaReplyDelivery] handover failed message_id=#{message.id} #{e.class}")
    end

    private

    def remember_sent(message_id) = MetaReplyDelivery.remember_sent(message_id)

    # True when Meta must not be asked; the message then says why it did not go.
    def stopped_on_blocked_page?
      return false if message.sender.is_a?(::User) || !Omni::ChannelConfig.find_by(inbox_id: inbox.id)&.meta_blocked?

      Messages::StatusUpdateService.new(message, 'failed', PAGE_BLOCKED).perform
      hand_automatic_reply_to_people
      true
    end

    def no_answer!(error)
      Rails.logger.warn("[MetaReplyDelivery] no answer message_id=#{message.id} #{error.class}")
      raise NotConnected, error.class.name if message.source_id.blank? && NOT_CONNECTED.any? { |kind| error.is_a?(kind) }

      MetaReplyDelivery.fail!(message, NO_ANSWER)
    end

    def hand_automatic_reply_to_people
      MetaReplyDelivery.hand_to_people(message, REFUSED)
    end

    def timeouts_for(content)
      content.dig(:message, :attachment) ? FILE_TIMEOUTS : TIMEOUTS
    end
  end
end
