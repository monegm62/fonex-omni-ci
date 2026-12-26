# frozen_string_literal: true

module Omni
  module Privacy
    # What was erased stays erased. A channel that delivers an old message again, a mailbox read once more, a
    # job that knew the contact and a person writing into a closed conversation all end here. Installed by the
    # engine; the contact's own row is kept by the database (trigger trg_omni_keep_erased_contact).
    module Guards
      def self.install!
        {
          '::Contact' => ContactGuard, '::Message' => MessageGuard, '::Conversation' => ConversationGuard,
          '::Avatar::AvatarFromUrlJob' => AvatarGuard,
          '::Messages::Facebook::MessageBuilder' => MessengerGuard, '::Instagram::BaseMessageText' => InstagramGuard,
          '::Imap::ImapMailbox' => MailboxGuard, '::Imap::BaseFetchEmailService' => MailFetchGuard, '::ReplyMailbox' => ReceivedMailGuard
        }.each do |name, guard|
          target = name.constantize
          target.prepend(guard) unless target.include?(guard)
        end
      end

      module ContactGuard
        # An erase writes its marker without the model. Sent by a visitor's page it would freeze the contact.
        def self.prepended(base)
          base.before_validation do
            sent = additional_attributes.to_h.key?('erased_at') && !additional_attributes_in_database.to_h.key?('erased_at')
            self.additional_attributes = additional_attributes.except('erased_at') if sent
          end
        end

        def omni_erased?
          additional_attributes.to_h.key?('erased_at')
        end
      end

      # A line of the system may still come. Anything else would be about, or for, a person who is gone.
      module MessageGuard
        def self.prepended(base)
          base.validate :omni_refuse_erased_conversation, on: :create
        end

        private

        def omni_refuse_erased_conversation
          return if activity? || !conversation&.additional_attributes.to_h.key?('erased_at')

          errors.add(:base, 'The data of this customer was erased')
        end
      end

      module ConversationGuard
        def self.prepended(base)
          base.scope :omni_not_erased, -> { where("conversations.additional_attributes ->> 'erased_at' IS NULL") }
          base.validate :omni_refuse_erased_contact, on: :create
          base.validate :omni_stay_closed_when_erased, on: :update, if: :status_changed?
        end

        private

        def omni_refuse_erased_contact
          errors.add(:base, 'The data of this customer was erased') if contact&.omni_erased?
        end

        def omni_stay_closed_when_erased
          errors.add(:base, 'The data of this customer was erased') if !resolved? && additional_attributes.to_h.key?('erased_at')
        end
      end

      module AvatarGuard
        private

        # The job may have read the contact before.
        def syncable_avatar?(avatarable, avatar_url)
          super && !(avatarable.is_a?(::Contact) && Omni::ErasedSubject.erased?('contact', avatarable.id))
        end
      end

      # WhatsApp asks inside Whatsapp::IncomingMessageBaseService: its message path may not grow by a statement.
      module MessengerGuard
        def perform
          super unless ErasedSource.repeat?(@inbox.id, response.identifier)
        end
      end

      # Asked before the sender's profile is read and a contact is made.
      module InstagramGuard
        private

        def inbox_channel(...)
          super
          @inbox = nil if @inbox && ErasedSource.repeat?(@inbox.id, @messaging.dig(:message, :mid))
        end
      end

      # The mailbox is read again and again: an erased message is still on the mail server.
      module MailboxGuard
        private

        def duplicate_email?
          super || ErasedSource.repeat?(@inbox.id, sanitize_mailbox_value(@processed_mail.message_id))
        end
      end

      module MailFetchGuard
        private

        def email_already_present?(channel, message_id)
          super || ErasedSource.repeat?(channel.inbox.id, message_id)
        end
      end

      module ReceivedMailGuard
        private

        def find_conversation
          inbox = ::EmailChannelFinder.new(mail).perform&.inbox
          super unless inbox && ErasedSource.repeat?(inbox.id, mail.message_id)
        end
      end
    end
  end
end
