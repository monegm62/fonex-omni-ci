# frozen_string_literal: true

module Omni
  module Csat
    # Sends the survey once a person resolved a conversation an agent answered in.
    class SurveySender
      def initialize(conversation, resolver)
        @conversation = conversation
        @resolver = resolver
      end

      def call
        return unless Omni::CompanyStatus.active?(@conversation.account_id)
        return unless Omni::Csat.enabled?(@conversation.account_id) && @conversation.resolved?

        channel = Omni::Csat.channel_of(@conversation)
        return unless channel && @conversation.contact_inbox && !@conversation.contact&.blocked? && agent_answered?

        # The row lock makes two resolves ask once.
        @conversation.contact_inbox.with_lock do
          next if asked_recently?
          next record_not_sent! unless ::Conversations::MessageWindowService.new(@conversation, automated: true).can_reply?

          send!(channel)
        end
      end

      private

      # A person's public reply since the resolve before this one.
      def agent_answered?
        replies = @conversation.messages.where(message_type: %i[outgoing template], private: false, sender_type: 'User')
        since = Omni::ConversationEvent.for_account(@conversation.account_id)
                                       .where(conversation_id: @conversation.id, event_type: 'resolved')
                                       .where('occurred_at < ?', @conversation.status_changed_at || Time.current)
                                       .maximum(:occurred_at)
        replies = replies.where('messages.created_at > ?', since) if since
        replies.exists?
      end

      def asked_recently?
        ::Message.input_csat.joins(:conversation)
                 .where(account_id: @conversation.account_id, inbox_id: @conversation.inbox_id,
                        conversations: { contact_id: @conversation.contact_id })
                 .where('messages.created_at > ?', Omni::Csat::ANSWER_WINDOW.ago).exists?
      end

      def record_not_sent!
        Omni::ConversationEvent.record!(
          account: @conversation.account, conversation: @conversation, event_type: 'csat_not_sent',
          summary: 'CSAT survey not sent due to outgoing message restrictions', metadata: { 'reason' => 'reply_window_closed' }
        )
        Omni::Csat.refresh(@conversation)
      end

      def send!(channel)
        locale = Omni::FlowMessagePayload.new(@conversation).language
        texts = Omni::Csat.texts(locale)
        items = Omni::Csat::RATINGS.keys.map { |key| { 'title' => texts[key.to_sym], 'value' => key } }
        @conversation.messages.create!(
          account_id: @conversation.account_id, inbox_id: @conversation.inbox_id,
          message_type: :template, content_type: :input_csat, content: texts[:question],
          content_attributes: { 'omni_csat' => true, 'omni_automated' => true, 'items' => items },
          additional_attributes: {
            'omni_csat_agent_id' => @conversation.assignee_id || @resolver&.id, 'omni_csat_locale' => locale, 'omni_csat_channel' => channel
          }
        )
      end
    end
  end
end
