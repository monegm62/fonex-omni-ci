# frozen_string_literal: true

module Omni
  # Mentions in a Whisper or a Note. Chatwoot's MentionService reads the markup and creates the
  # notification; here only people who may open the conversation count, and the mentioned
  # person's open tabs are told (every role: Collaborators get no Chatwoot cable events).
  module MentionNotice
    EVENT = 'omni.mention.created'
    MARKUP = %r{\[([^\[\]]+)\]\(mention://(?:user|team)/\d+/[^()\s]*\)}

    def self.install!
      ::Messages::MentionService.prepend(AudienceFilter) unless ::Messages::MentionService.include?(AudienceFilter)
      ::Notification.include(Announcer) unless ::Notification.include?(Announcer)
    end

    def self.announce!(notification)
      return unless notification.conversation_mention?

      conversation = notification.primary_actor
      ::ActionCableBroadcastJob.perform_later([notification.user.pubsub_token], EVENT, {
                                                account_id: notification.account_id, mention_id: notification.id,
                                                id: conversation.id, conversation_id: conversation.display_id,
                                                sender_name: sender_name(notification)
                                              })
    end

    def self.sender_name(notification)
      notification.secondary_actor.try(:sender).try(:name)
    end

    # The markup as a person reads it: "[@Mona](mention://user/7/Mona)" is "@Mona".
    def self.plain(text)
      text.to_s.gsub(MARKUP) { "@#{Regexp.last_match(1).delete_prefix('@')}" }
    end

    module Announcer
      extend ActiveSupport::Concern

      included { after_create_commit { Omni::MentionNotice.announce!(self) } }
    end

    module AudienceFilter
      private

      def filter_mentioned_ids_by_inbox
        ids = super
        return ids if ids.blank?

        Omni::ConversationAudience.new(message.conversation).users.where(id: ids).pluck(:id).map(&:to_s)
      end
    end
  end
end
