# frozen_string_literal: true

module Omni
  module Privacy
    # The contact's conversations, their messages with the files, and their public comments. The rows stay: the
    # reports count them.
    class ConversationSteps
      PART = 200
      # What a report or the inbox still reads of an emptied message.
      KEPT_ATTRIBUTES = %w[omni_kind omni_automated automation_rule_id external_echo].freeze

      # `final`: the last look, which also takes what was written on an emptied row since. A message that was
      # being sent, a transcript or a file that was being fetched ends only after the first look.
      def initialize(erased, pace, final: false)
        @erased = erased
        @pace = pace
        @final = final
      end

      # Nobody can answer the person here any more, so an open conversation is closed. Its marker makes
      # Omni::Privacy::Guards refuse new messages in it.
      def close_and_empty
        all = @erased.conversations
        left = all.where("additional_attributes ->> 'erased_at' IS NULL OR status <> ?", ::Conversation.statuses[:resolved])
        with_late_writes(left, all).where('id > ?', @pace.cursor.to_i).find_in_batches(batch_size: PART) do |rows|
          rows.each { |conversation| empty_conversation(conversation) }
          @pace.tick(rows.last.id)
        end
      end

      def empty_messages
        @pace.each_walk(message_scopes.keys) do |walk, place|
          all = message_scopes[walk]
          left = with_late_writes(all.where("additional_attributes ->> 'erased' IS NULL"), all)
          left.where('id > ?', place.to_i).pluck(:id).sort.each_slice(PART) do |ids|
            empty_part(ids)
            @pace.tick("#{walk}:#{ids.last}")
          end
        end
        late_files if @final
      end

      def empty_comments
        comments = Omni::SocialComment.where(account_id: @erased.account.id, conversation_id: @erased.conversations.select(:id))
        comments.where("metadata ->> 'erased' IS NULL").find_in_batches(batch_size: PART) do |rows|
          Omni::CommentRuleRun.where(social_comment_id: rows.map(&:id)).update_all(commenter_id: '')
          rows.each do |comment|
            empty_chat_copies(comment)
            empty_comment(comment)
          end
          @pace.tick
        end
      end

      private

      # Theirs, and what they wrote in a conversation of somebody else. Apart, because each has its own index.
      def message_scopes
        all = ::Message.unscoped.where(account_id: @erased.account.id)
        { 'talks' => all.where(conversation_id: @erased.conversations.select(:id)),
          'elsewhere' => all.where(sender_type: 'Contact', sender_id: @erased.contact_id) }
      end

      def with_late_writes(left, all)
        @final ? left.or(all.where(updated_at: @erased.erased_at..)) : left
      end

      # A file is no trace on its message, so all of them are looked for.
      def late_files
        message_scopes.each_value do |scope|
          ::Attachment.where(message_id: scope.select(:id)).ids.each_slice(PART) do |ids|
            Files.delete!('Attachment', ids)
            ::Attachment.where(id: ids).delete_all
            @pace.tick
          end
        end
      end

      def empty_conversation(conversation)
        values = {
          additional_attributes: conversation.additional_attributes.to_h.slice('channel_tag').merge('erased_at' => Time.current.iso8601),
          # The sales report reads the campaign from here.
          custom_attributes: conversation.custom_attributes.to_h.slice('campaign_id'),
          # An answer to an old e-mail names the conversation by its uuid.
          identifier: nil, uuid: SecureRandom.uuid
        }
        return conversation.update_columns(values) if conversation.resolved?

        # The usual way, so that queue, SLA, screens and reports hear of it.
        conversation.update!(values.merge(status: :resolved))
      end

      def empty_part(ids)
        messages = ::Message.unscoped.where(id: ids).to_a
        delete_files(messages)
        ::Message.transaction { messages.each { |message| message.update_columns(emptied(message)) } }
      end

      def delete_files(messages)
        attachments = ::Attachment.where(message_id: messages.map(&:id))
        Files.delete!('Attachment', attachments.ids)
        attachments.delete_all
        delete_received_mails(messages.filter_map(&:source_id).grep(/@/))
      end

      # The whole e-mail as it came in.
      def delete_received_mails(message_ids)
        # One e-mail to two companies is stored once.
        message_ids -= ::Message.unscoped.where(source_id: message_ids).where.not(account_id: @erased.account.id).pluck(:source_id)
        mails = ::ActionMailbox::InboundEmail.where(message_id: message_ids)
        Files.delete!('ActionMailbox::InboundEmail', mails.ids)
        mails.delete_all
      end

      def emptied(message)
        content = message.activity? ? @erased.scrub(message.content) : @erased.text(message.content, instead: deleted_text)
        kept = message.content_attributes.to_h.stringify_keys.slice(*KEPT_ATTRIBUTES)
        kept['deleted'] = true unless message.activity? || @erased.request.keep_text?
        {
          content: content, processed_message_content: content, content_attributes: kept,
          additional_attributes: message.additional_attributes.to_h.slice('campaign_id').merge('erased' => true),
          external_source_ids: {}, sentiment: {}, source_id: message.source_id.presence && ErasedSource.key(message.source_id)
        }
      end

      def deleted_text
        @deleted_text ||= I18n.t('conversations.messages.deleted', locale: @erased.account.locale.presence || I18n.default_locale)
      end

      # The comment and our private message, copied into this person's Messenger or Instagram chat. That chat belongs
      # to another contact, so it is not among theirs.
      def empty_chat_copies(comment)
        return if comment.dm_recipient_id.blank?

        links = ::ContactInbox.joins(:inbox).where(source_id: comment.dm_recipient_id, inboxes: { account_id: @erased.account.id })
        chat = ::Message.unscoped.where(account_id: @erased.account.id)
                        .where(conversation_id: ::Conversation.where(contact_inbox_id: links.select(:id)).select(:id))
        chat.where("(messages.content_attributes #>> '{}')::jsonb ->> 'comment_id' = ?", comment.id.to_s)
            .or(chat.where(source_id: comment.dm_message_id.presence || 'none'))
            .find_each { |message| message.update_columns(**emptied(message)) }
      end

      def empty_comment(comment)
        comment.update_columns(
          commenter_id: nil, commenter_name: @erased.pseudonym, body: @erased.text(comment.body, instead: ''), permalink_url: nil,
          parent_comment_id: nil, dm_recipient_id: nil, dm_message_id: nil, metadata: { 'erased' => true },
          external_comment_id: ErasedSource.key(comment.external_comment_id)
        )
      end
    end
  end
end
