# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # POST /flows/conversations: load a conversation, or load / create a contact's on a channel.
      class FlowsConversationsController < FlowsBaseController
        def create
          record = body['conversation_id'].present? ? conversation : contact_conversation
          config = flow_config!(record.inbox_id)
          facts = Omni::FlowMessagePayload.new(record)
          render json: {
            conversation_id: record.id, contact_id: record.contact_id, inbox_id: record.inbox_id,
            channel: Omni::InboundDispatcher.channel_of(record, config), language: facts.language, contact: facts.contact
          }
        end

        private

        def flow_config!(inbox_id)
          Omni::InboundDispatcher.channel_config(inbox_id) ||
            raise(Omni::FlowError.new('unsupported_channel', 'Flows do not run on this channel'))
        end

        # Only where the contact already has an address on the channel: none is invented.
        def contact_conversation
          # A flow that waited across a merge still holds the removed contact's id.
          contact_id = Omni::ContactMerge.resolve(service_account_id, body['contact_id'])
          contact = ::Contact.find_by!(account_id: service_account_id, id: contact_id)
          raise ActiveRecord::RecordNotFound if contact.omni_erased?

          inbox = ::Inbox.find_by!(account_id: service_account_id, id: body['inbox_id'])
          flow_config!(inbox.id)
          link = ::ContactInbox.where(contact_id: contact.id, inbox_id: inbox.id).order(:id).last
          raise Omni::FlowError.new('no_contact_inbox', 'The contact has never used this channel') unless link

          link.with_lock do
            scope = ::Conversation.where(account_id: service_account_id, contact_inbox_id: link.id)
            scope.where.not(status: :resolved).order(:id).last ||
              ::Conversation.create!(account_id: service_account_id, inbox: inbox, contact: contact, contact_inbox: link)
          end
        end
      end
    end
  end
end
